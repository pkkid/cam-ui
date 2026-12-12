// Command fake-kvs stands in for a camera behind an AWS Kinesis Video
// Streams (KVS) style signaling channel, for Cam UI's e2e run on the fake
// Wyze and `pnpm dev:fake` (docs/testing.md, Paths on the fake). It is a
// dev helper, never shipped: `pnpm streamd` builds only streamd's main
// package.
//
//	fake-kvs --clips <dir> [--clip front-door] [--listen 127.0.0.1:0] [--mode play|silent]
//
// It listens on a loopback address only and prints one JSON line,
// {"event":"ready","origin":"ws://127.0.0.1:<port>"}; the fake Wyze's
// `signalingOrigin` points `get-streams` at that origin. Each websocket
// dial is one viewer: a Pion peer answers its SDP offer, trickles ICE
// candidates (loopback UDP only) and plays the demo clip
// (<dir>/<clip>.h264) at 15 fps until the peer connection ends, as a
// camera does after signaling closes.
//
// A dial must carry the pre-signed URL's X-Amz-ClientId and
// X-Amz-Signature (as KVS checks its URL); otherwise 403. `--mode silent`
// breaks signaling on purpose: it upgrades the websocket and never answers
// (streamd's dial times out).
//
// It exits when stdin closes (the parent went away) or on a signal. Logs go
// to stderr, one JSON line per dial, never the URL or a candidate.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	pion "github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
	"github.com/pkkid/cam-ui/streamd/internal/kinesis"
	"github.com/pkkid/cam-ui/streamd/internal/testpeer"
)

const fps = 15

var clipName = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

type server struct {
	api    *pion.API
	mode   string
	frames [][]byte // Annex B access units
	log    io.Writer
	lmu    sync.Mutex
}

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "fake-kvs: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("fake-kvs", flag.ContinueOnError)
	fs.SetOutput(stderr)
	listen := fs.String("listen", "127.0.0.1:0", "loopback address to listen on")
	clips := fs.String("clips", "", "the demo clips folder (test/fixtures/demo)")
	clip := fs.String("clip", "front-door", "the clip to play")
	mode := fs.String("mode", "play", "play, or silent (never answers)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *mode != "play" && *mode != "silent" {
		return fmt.Errorf("unknown --mode %q", *mode)
	}
	frames, err := loadClip(*clips, *clip)
	if err != nil {
		return err
	}
	ln, err := listenLoopback(*listen)
	if err != nil {
		return err
	}
	var outage atomic.Bool
	se := pion.SettingEngine{}
	link, err := testpeer.Install(&se, &outage)
	if err != nil {
		_ = ln.Close()
		return err
	}
	defer link.Close()
	api, err := cameraAPI(se)
	if err != nil {
		_ = ln.Close()
		return err
	}
	s := &server{mode: *mode, frames: frames, log: stderr, api: api}
	ready, _ := json.Marshal(map[string]string{"event": "ready", "origin": "ws://" + ln.Addr().String()})
	fmt.Fprintf(stdout, "%s\n", ready)

	srv := &http.Server{Handler: s, ReadHeaderTimeout: 10 * time.Second}
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	gone := make(chan struct{})
	go func() {
		scanner := bufio.NewScanner(stdin)
		for scanner.Scan() {
			switch scanner.Text() {
			case "pause":
				outage.Store(true)
			case "resume":
				outage.Store(false)
			}
		}
		close(gone)
	}()
	select {
	case <-gone:
		_ = srv.Close()
		return nil
	case err := <-served:
		return err
	}
}

// listenLoopback listens on addr, which must be a loopback IP literal.
func listenLoopback(addr string) (net.Listener, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return nil, fmt.Errorf("--listen must be a loopback address, got %q", addr)
	}
	return net.Listen("tcp", addr)
}

// loadClip reads <dir>/<name>.h264 and cuts it at each access unit
// delimiter (NAL type 9), which starts every frame of a demo clip.
func loadClip(dir, name string) ([][]byte, error) {
	if dir == "" {
		return nil, errors.New("--clips is required")
	}
	if !clipName.MatchString(name) {
		return nil, fmt.Errorf("bad clip name %q", name)
	}
	b, err := os.ReadFile(filepath.Join(dir, name+".h264"))
	if err != nil {
		return nil, err
	}
	var starts []int
	for i := 0; i+3 < len(b); i++ {
		if b[i] == 0 && b[i+1] == 0 && b[i+2] == 1 && b[i+3]&0x1f == 9 {
			s := i
			if i > 0 && b[i-1] == 0 {
				s = i - 1
			}
			starts = append(starts, s)
			i += 3
		}
	}
	if len(starts) == 0 {
		return nil, fmt.Errorf("%s.h264 has no access unit delimiters", name)
	}
	frames := make([][]byte, 0, len(starts))
	for i, s := range starts {
		end := len(b)
		if i+1 < len(starts) {
			end = starts[i+1]
		}
		frames = append(frames, b[s:end])
	}
	return frames, nil
}

func (s *server) logf(event string) {
	s.lmu.Lock()
	defer s.lmu.Unlock()
	line, _ := json.Marshal(map[string]string{"event": event, "mode": s.mode})
	fmt.Fprintf(s.log, "%s\n", line)
}

// cameraAPI is the camera's WebRTC stack: H.264 only, loopback UDP only.
func cameraAPI(se pion.SettingEngine) (*pion.API, error) {
	m := &pion.MediaEngine{}
	err := m.RegisterCodec(pion.RTPCodecParameters{
		RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"},
		PayloadType:        102,
	}, pion.RTPCodecTypeVideo)
	if err != nil {
		return nil, err
	}
	se.SetIncludeLoopbackCandidate(true)
	se.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	se.SetNetworkTypes([]pion.NetworkType{pion.NetworkTypeUDP4})
	return pion.NewAPI(pion.WithMediaEngine(m), pion.WithSettingEngine(se)), nil
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if q.Get("X-Amz-ClientId") == "" || q.Get("X-Amz-Signature") == "" {
		s.logf("refused")
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	ws, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	s.logf("dial")
	if s.mode == "silent" {
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
			}
		}
	}
	pc, err := s.api.NewPeerConnection(pion.Configuration{})
	if err != nil {
		return
	}
	track, err := pion.NewTrackLocalStaticSample(pion.RTPCodecCapability{MimeType: pion.MimeTypeH264, ClockRate: 90000}, "video", "camera")
	if err != nil {
		_ = pc.Close()
		return
	}
	if _, err := pc.AddTrack(track); err != nil {
		_ = pc.Close()
		return
	}
	// The camera plays until its peer connection ends, not when signaling
	// closes: the viewer closes signaling once connected.
	stop := make(chan struct{})
	var once sync.Once
	end := func() { once.Do(func() { close(stop); _ = pc.Close() }) }
	pc.OnConnectionStateChange(func(st pion.PeerConnectionState) {
		switch st {
		case pion.PeerConnectionStateConnected:
			s.logf("connected")
		case pion.PeerConnectionStateFailed, pion.PeerConnectionStateClosed, pion.PeerConnectionStateDisconnected:
			go end()
		}
	})
	go s.play(track, stop)
	// A viewer that never connects does not keep the peer forever.
	time.AfterFunc(30*time.Second, func() {
		if pc.ConnectionState() != pion.PeerConnectionStateConnected {
			end()
		}
	})

	var wmu sync.Mutex
	send := func(typ string, v any) {
		b, _ := json.Marshal(v)
		wmu.Lock()
		defer wmu.Unlock()
		_ = ws.WriteJSON(kinesis.Response{Type: typ, Payload: b})
	}
	pc.OnICECandidate(func(c *pion.ICECandidate) {
		if c != nil {
			send("ICE_CANDIDATE", c.ToJSON())
		}
	})
	for {
		var req kinesis.Request
		if ws.ReadJSON(&req) != nil {
			return
		}
		switch req.Action {
		case "SDP_OFFER":
			var sd pion.SessionDescription
			if json.Unmarshal(req.Payload, &sd) != nil || pc.SetRemoteDescription(sd) != nil {
				end()
				return
			}
			answer, err := pc.CreateAnswer(nil)
			if err != nil {
				end()
				return
			}
			send("SDP_ANSWER", answer)
			_ = pc.SetLocalDescription(answer)
		case "ICE_CANDIDATE":
			var ci pion.ICECandidateInit
			if json.Unmarshal(req.Payload, &ci) == nil {
				_ = pc.AddICECandidate(ci)
			}
		}
	}
}

// play sends the clip, looping at 15 fps, until stop.
func (s *server) play(track *pion.TrackLocalStaticSample, stop <-chan struct{}) {
	tick := time.NewTicker(time.Second / fps)
	defer tick.Stop()
	for n := 0; ; n++ {
		_ = track.WriteSample(media.Sample{Data: s.frames[n%len(s.frames)], Duration: time.Second / fps})
		select {
		case <-stop:
			return
		case <-tick.C:
		}
	}
}

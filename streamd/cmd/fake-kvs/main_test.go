package main

import (
	"bufio"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/AlexxIT/go2rtc/pkg/webrtc/kinesis"
	"github.com/gorilla/websocket"
	pion "github.com/pion/webrtc/v4"
)

var clipsDir = filepath.Join("..", "..", "..", "test", "fixtures", "demo")

// Test query values are built at runtime so no literal looks like a real credential.
var signedQuery = "?X-Amz-ClientId=viewer-" + strings.Repeat("z", 6) + "&X-Amz-Signature=" + strings.Repeat("ab", 16)

type helper struct {
	origin string
	stdin  *io.PipeWriter
	done   chan error
	logs   *syncBuf
}

type syncBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (s *syncBuf) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuf) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func startHelper(t *testing.T, args ...string) *helper {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	h := &helper{stdin: inW, done: make(chan error, 1), logs: &syncBuf{}}
	go func() { h.done <- run(append([]string{"--clips", clipsDir}, args...), inR, outW, h.logs) }()
	line, err := bufio.NewReader(outR).ReadString('\n')
	if err != nil {
		t.Fatalf("no ready line: %v (%s)", err, h.logs)
	}
	go func() { _, _ = io.Copy(io.Discard, outR) }()
	var ready struct{ Event, Origin string }
	if json.Unmarshal([]byte(line), &ready) != nil || ready.Event != "ready" || !strings.HasPrefix(ready.Origin, "ws://127.0.0.1:") {
		t.Fatalf("ready line: %q", line)
	}
	h.origin = ready.Origin
	t.Cleanup(func() { _ = inW.Close(); <-h.done })
	return h
}

// view dials the helper as streamd does (an SDP offer over signaling, ICE
// trickled both ways) and counts the H.264 RTP packets that arrive.
func view(t *testing.T, url string) (packets *atomic.Int32, connected chan struct{}) {
	t.Helper()
	ws, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = ws.Close() })
	api, err := cameraAPI()
	if err != nil {
		t.Fatal(err)
	}
	pc, err := api.NewPeerConnection(pion.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	if _, err := pc.AddTransceiverFromKind(pion.RTPCodecTypeVideo, pion.RTPTransceiverInit{Direction: pion.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	packets = &atomic.Int32{}
	pc.OnTrack(func(tr *pion.TrackRemote, _ *pion.RTPReceiver) {
		if !strings.EqualFold(tr.Codec().MimeType, pion.MimeTypeH264) {
			return
		}
		for {
			if _, _, err := tr.ReadRTP(); err != nil {
				return
			}
			packets.Add(1)
		}
	})
	connected = make(chan struct{})
	var once sync.Once
	pc.OnConnectionStateChange(func(s pion.PeerConnectionState) {
		if s == pion.PeerConnectionStateConnected {
			once.Do(func() { close(connected) })
		}
	})
	var wmu sync.Mutex
	send := func(action string, v any) {
		b, _ := json.Marshal(v)
		wmu.Lock()
		defer wmu.Unlock()
		_ = ws.WriteJSON(kinesis.Request{Action: action, ClientID: "viewer", Payload: b})
	}
	pc.OnICECandidate(func(c *pion.ICECandidate) {
		if c != nil {
			send("ICE_CANDIDATE", c.ToJSON())
		}
	})
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	send("SDP_OFFER", offer)
	go func() {
		for {
			var res kinesis.Response
			if ws.ReadJSON(&res) != nil {
				return
			}
			switch res.Type {
			case "SDP_ANSWER":
				var sd pion.SessionDescription
				if json.Unmarshal(res.Payload, &sd) == nil {
					_ = pc.SetRemoteDescription(sd)
				}
			case "ICE_CANDIDATE":
				var ci pion.ICECandidateInit
				if json.Unmarshal(res.Payload, &ci) == nil {
					_ = pc.AddICECandidate(ci)
				}
			}
		}
	}()
	return packets, connected
}

func TestPlaysTheClip(t *testing.T) {
	h := startHelper(t)
	packets, connected := view(t, h.origin+"/kvs/"+signedQuery)
	select {
	case <-connected:
	case <-time.After(10 * time.Second):
		t.Fatal("the peer connection never connected")
	}
	deadline := time.Now().Add(10 * time.Second)
	for packets.Load() < 30 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if n := packets.Load(); n < 30 {
		t.Fatalf("got %d H.264 packets", n)
	}
	logs := h.logs.String()
	if !strings.Contains(logs, `"event":"dial"`) || !strings.Contains(logs, `"event":"connected"`) {
		t.Fatalf("logs: %s", logs)
	}
	// Nothing from the URL or a candidate reaches the log.
	for _, s := range []string{"X-Amz", "viewer-", "candidate", "127.0.0.1"} {
		if strings.Contains(logs, s) {
			t.Fatalf("log carries %q: %s", s, logs)
		}
	}
}

func status(t *testing.T, url string) int {
	t.Helper()
	_, res, err := websocket.DefaultDialer.Dial(url, nil)
	if err == nil {
		return http.StatusSwitchingProtocols
	}
	if res == nil {
		t.Fatalf("dial: %v", err)
	}
	return res.StatusCode
}

func TestRefusesUnsignedURLs(t *testing.T) {
	h := startHelper(t)
	for _, q := range []string{"", "?X-Amz-ClientId=a", "?X-Amz-Signature=b"} {
		if got := status(t, h.origin+"/kvs/"+q); got != http.StatusForbidden {
			t.Errorf("%q: status %d, want 403", q, got)
		}
	}
}

func TestRefuseMode(t *testing.T) {
	h := startHelper(t, "--mode", "refuse")
	if got := status(t, h.origin+"/kvs/"+signedQuery); got != http.StatusForbidden {
		t.Fatalf("status %d, want 403", got)
	}
}

func TestSilentModeNeverAnswers(t *testing.T) {
	h := startHelper(t, "--mode", "silent")
	ws, _, err := websocket.DefaultDialer.Dial(h.origin+"/kvs/"+signedQuery, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	_ = ws.WriteJSON(kinesis.Request{Action: "SDP_OFFER", Payload: []byte(`{}`)})
	_ = ws.SetReadDeadline(time.Now().Add(time.Second))
	if _, msg, err := ws.ReadMessage(); err == nil {
		t.Fatalf("silent mode answered: %s", msg)
	} else if ne, ok := err.(net.Error); !ok || !ne.Timeout() {
		t.Fatalf("want a read timeout, got %v", err)
	}
}

func TestExitsWhenStdinCloses(t *testing.T) {
	h := startHelper(t)
	_ = h.stdin.Close()
	select {
	case err := <-h.done:
		h.done <- err // for the cleanup
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("still running after stdin closed")
	}
}

func TestRefusesBadArgs(t *testing.T) {
	for _, args := range [][]string{
		{"--clips", clipsDir, "--listen", "0.0.0.0:0"},
		{"--clips", clipsDir, "--listen", "192.0.2.1:0"},
		{"--clips", clipsDir, "--mode", "loud"},
		{"--clips", clipsDir, "--clip", "../secret"},
		{"--clip", "front-door"},
	} {
		if err := run(args, strings.NewReader(""), io.Discard, io.Discard); err == nil {
			t.Errorf("%v: no error", args)
		}
	}
}

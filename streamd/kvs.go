package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/interceptor"
	"github.com/pion/logging"
	"github.com/pion/rtcp"
	"github.com/pion/stun/v4"
	pion "github.com/pion/webrtc/v4"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264"
	"github.com/pkkid/cam-ui/streamd/internal/kinesis"
)

// The kvs source, "kvs:" plus one JSON object, is a brand-neutral camera
// that speaks WebRTC behind an AWS Kinesis Video Streams style signaling
// channel (docs/architecture/stream-server.md#kvs-source). streamd is the
// viewer: it sends a recvonly offer over the pre-signed URL with Pion through
// the worker's Kinesis client, takes the
// camera's H.264 into the camera's receiver, and closes the session 15 s
// after the last viewer leaves. The URL, client id and ICE servers are
// secrets: none of it, no candidate and no WebSocket or Pion error text is
// ever logged or put in an error.

const codeExpired = "expired" // the source was dialed at or after its expires

var (
	errKVSSource  = &codedError{"stream_error", "kvs source is malformed"}
	errKVSExpired = &codedError{codeExpired, "kvs source has expired"}
	errKVSAuth    = &codedError{codeAuth, "signaling refused the source"}
	errKVSTimeout = &codedError{codeTimeout, "signaling or ICE did not complete"}
	errKVSCodec   = &codedError{codeUnsupported, "camera video is not H.264"}
	errKVSStopped = &codedError{codeTimeout, "camera stopped sending video"}
	errKVSFailed  = &codedError{"stream_error", "camera stream failed"}
)

// Timings, as nanoseconds so tests can shorten them while players run.
var (
	idleClose    atomic.Int64 // after the last viewer leaves
	kvsDialLimit atomic.Int64 // signaling, ICE and the first video frame
	offerWait    atomic.Int64 // how long a viewer's offer waits for a dial
)

func init() {
	idleClose.Store(int64(15 * time.Second))
	kvsDialLimit.Store(int64(20 * time.Second))
	offerWait.Store(int64(10 * time.Second))
}

// kvsDevLoopback is the host's dev flag (--dev-loopback-signaling): it lets
// a source signal over ws:// or wss:// to a loopback address, for the fake
// KVS peer, and lets the camera leg use loopback candidates. The host
// passes it only with CAM_UI_FAKE_ORIGIN set.
var kvsDevLoopback atomic.Bool

const maxKVSSource = 16 << 10

var (
	kvsHost     = regexp.MustCompile(`^([a-z0-9-]+\.)*kinesisvideo\.[a-z0-9-]+\.amazonaws\.com$`)
	kvsClientID = regexp.MustCompile(`^[!-~]{1,256}$`) // printable ASCII, no spaces
	kvsICEURL   = regexp.MustCompile(`^(stun|turn|turns):[!-~]{1,500}$`)
)

// kvsSource is a checked kvs source.
type kvsSource struct {
	url      string
	clientID string
	ice      []pion.ICEServer
	expires  time.Time
}

// parseKVSSource checks a "kvs:" source. Its errors never include the
// source.
func parseKVSSource(src string) (*kvsSource, error) {
	i := strings.IndexByte(src, ':')
	if i < 0 || !strings.EqualFold(src[:i], "kvs") || len(src) > maxKVSSource {
		return nil, errKVSSource
	}
	var raw struct {
		URL      string `json:"url"`
		ClientID string `json:"clientId"`
		ICE      []struct {
			URLs       []string `json:"urls"`
			Username   string   `json:"username"`
			Credential string   `json:"credential"`
		} `json:"ice"`
		Expires string `json:"expires"`
	}
	dec := json.NewDecoder(strings.NewReader(src[i+1:]))
	dec.DisallowUnknownFields()
	if dec.Decode(&raw) != nil || dec.Decode(&struct{}{}) != io.EOF {
		return nil, errKVSSource
	}
	if !signalingURLOK(raw.URL) || !kvsClientID.MatchString(raw.ClientID) || len(raw.ICE) > 8 {
		return nil, errKVSSource
	}
	k := &kvsSource{url: raw.URL, clientID: raw.ClientID}
	for _, s := range raw.ICE {
		if len(s.URLs) == 0 || len(s.URLs) > 8 || len(s.Username) > 1024 || len(s.Credential) > 1024 {
			return nil, errKVSSource
		}
		for _, u := range s.URLs {
			uri, err := stun.ParseURI(u)
			if !kvsICEURL.MatchString(u) || err != nil || uri.Port < 1 || uri.Port > 65535 {
				return nil, errKVSSource
			}
			if uri.Scheme != stun.SchemeTypeSTUN && (s.Username == "" || s.Credential == "") {
				return nil, errKVSSource // Pion refuses TURN without them
			}
		}
		srv := pion.ICEServer{URLs: s.URLs, Username: s.Username}
		if s.Credential != "" {
			srv.Credential = s.Credential
		}
		k.ice = append(k.ice, srv)
	}
	exp, err := time.Parse(time.RFC3339, raw.Expires)
	if err != nil {
		return nil, errKVSSource
	}
	k.expires = exp
	return k, nil
}

// signalingURLOK allows wss:// to an AWS Kinesis Video signaling host on
// the default port, and, only under the dev flag, ws:// or wss:// to a
// loopback IP literal.
func signalingURLOK(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Opaque != "" || u.Fragment != "" || u.RawFragment != "" || strings.HasSuffix(u.Host, ":") {
		return false
	}
	host, port := u.Hostname(), u.Port()
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return kvsDevLoopback.Load() && (u.Scheme == "ws" || u.Scheme == "wss")
	}
	return u.Scheme == "wss" && kvsHost.MatchString(host) && (port == "" || port == "443")
}

// kvsCam is a kvs camera's source and session. Guarded by s.mu.
type kvsCam struct {
	src   *kvsSource
	open  bool   // a session is dialing or playing
	ready *latch // fired when the current dial is live or has failed

}

// latch is a channel closed once.
type latch struct {
	ch   chan struct{}
	once sync.Once
}

func newLatch() *latch { return &latch{ch: make(chan struct{})} }
func (s *latch) fire() { s.once.Do(func() { close(s.ch) }) }

// acceptKVS reads a kvs camera's source; the camera starts closed.
func (cam *camera) acceptKVS() error {
	src, err := parseKVSSource(cam.cfg.Source)
	if err != nil {
		return err
	}
	cam.kvs = &kvsCam{src: src}
	return nil
}

// swapKVS takes a changed kvs source for a camera already listed with
// the same path, so its viewers stay attached to the receiver while it
// redials. False when either source is not a usable kvs one. Caller holds
// s.mu.
func (s *Server) swapKVS(old *camera, c CameraConfig) bool {
	if old.kvs == nil || old.cfg.Path != c.Path || old.cfg.Source == c.Source {
		return false
	}
	src, err := parseKVSSource(c.Source)
	if err != nil {
		return false
	}
	old.cfg.Source, old.cfg.Quality = c.Source, c.Quality // id and path are unchanged
	old.kvs.src = src
	s.log.Info("source_changed", Entry{Camera: c.ID})
	s.restart(old)
	return true
}

// startKVS is restart for a kvs camera: it is halted already, and now
// closed. It dials at once only when viewers are attached (a changed
// source, a Retry while watched). Caller holds s.mu.
func (s *Server) startKVS(cam *camera) {
	cam.kvs.open = false
	cam.status.setClosed()
	if len(cam.viewers) > 0 {
		s.openKVS(cam)
	}
}

// openKVS starts a session for a closed camera and returns the signal of
// the dial in progress. Nil when the camera failed: it stays failed until
// restart or a changed source. Caller holds s.mu.
func (s *Server) openKVS(cam *camera) *latch {
	k := cam.kvs
	if k.open {
		return k.ready
	}
	if cam.status.State != "connecting" {
		return nil
	}
	k.open, k.ready = true, newLatch()
	if !time.Now().Before(k.src.expires) {
		k.open = false
		cam.status.setFailed("offline", codeExpired, errKVSExpired.Error())
		s.log.Warn("stream_error", Entry{Camera: cam.cfg.ID, Code: codeExpired, Msg: errKVSExpired.Error()})
		k.ready.fire()
		return k.ready
	}
	cam.input = &inputMeter{}
	cam.bytesPerSec.Store(-1)
	cam.framesPerSec.Store(-1)
	cam.stop, cam.done = make(chan struct{}), make(chan struct{})
	s.log.Info("kvs_open", Entry{Camera: cam.cfg.ID})
	go s.playKVS(cam, k.src, k.ready, cam.gen, cam.stop, cam.done)
	return k.ready
}

// quietLogs keeps Pion's own logging off: its messages can carry
// candidate addresses.
var quietLogs = &logging.DefaultLoggerFactory{Writer: io.Discard, DefaultLogLevel: logging.LogLevelDisabled, ScopeLevels: map[string]logging.LogLevel{}}

// kvsAPI builds the camera leg's WebRTC stack: negotiated codecs, Pion's
// default interceptors, no logs. It gathers on every interface (the
// camera may be anywhere), loopback too only under the dev flag.
func kvsAPI() (*pion.API, error) {
	m := &pion.MediaEngine{}
	if err := registerVideo(m, true); err != nil {
		return nil, err
	}
	i := &interceptor.Registry{}
	if err := pion.RegisterDefaultInterceptors(m, i); err != nil {
		return nil, err
	}
	se := pion.SettingEngine{LoggerFactory: quietLogs}
	se.SetIncludeLoopbackCandidate(kvsDevLoopback.Load())
	// A transient ICE disconnect no longer destroys a healthy peer. The
	// video watchdog decides when media has actually stopped.
	return pion.NewAPI(pion.WithMediaEngine(m), pion.WithInterceptorRegistry(i), pion.WithSettingEngine(se)), nil
}

// kvsDialer opens signaling; HandshakeTimeout bounds a server that
// accepts TCP but never upgrades.
var kvsDialer = &websocket.Dialer{HandshakeTimeout: 10 * time.Second}

// classifyKVS maps a signaling or ICE error to a coded one, keeping none
// of its text.
func classifyKVS(err error) error {
	var he *kinesis.HandshakeError
	var ne net.Error
	switch {
	case errors.As(err, &he):
		if he.StatusCode >= 400 && he.StatusCode < 500 {
			return errKVSAuth
		}
		return errKVSFailed
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &ne),
		strings.HasPrefix(err.Error(), "kinesis: peer connection"):
		return errKVSTimeout
	}
	return errKVSFailed
}

// routeOf names how media reaches streamd over a selected candidate
// pair: through a TURN relay, to a camera on a private address, or
// straight over the internet.
func routeOf(local, remote *pion.ICECandidate) string {
	if local.Typ == pion.ICECandidateTypeRelay || remote.Typ == pion.ICECandidateTypeRelay {
		return "relay"
	}
	if ip := net.ParseIP(remote.Address); ip != nil && (ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast()) {
		return "lan"
	}
	return "direct"
}

func selectedRoute(pc *pion.PeerConnection) *string {
	pair, err := pc.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || pair == nil || pair.Local == nil || pair.Remote == nil {
		return nil
	}
	return ptr(routeOf(pair.Local, pair.Remote))
}

func (s *Server) kvsFailed(cam *camera, report chan<- func(), ready *latch, err error) {
	code := errorCode(err)
	state := "offline"
	if code == codeUnsupported {
		state = "unsupported"
	}
	report <- func() {
		cam.kvs.open = false
		if cam.recv != nil {
			cam.recv.OnKeyframe(nil)
		}
		cam.status.setFailed(state, code, err.Error())
		if err == errKVSStopped {
			cam.status.LastError.Cause = "video_stopped"
		}
		s.log.Warn("stream_error", Entry{Camera: cam.cfg.ID, Code: code, Msg: err.Error()})
		ready.fire()
	}
}

// playKVS signals one session and feeds the camera's H.264 into its
// receiver until stop closes, the peer goes away or the video stops.
func (s *Server) playKVS(cam *camera, src *kvsSource, ready *latch, gen uint64, stop <-chan struct{}, done chan<- struct{}) {
	meter := cam.input
	defer close(done)
	// A halted dial leaves its waiters at once; every other end fires
	// ready from its report, after the status is applied.
	defer func() {
		select {
		case <-stop:
			ready.fire()
		default:
		}
	}()
	report := s.reporter(cam, gen)
	defer close(report)
	failed := func(err error) { s.kvsFailed(cam, report, ready, err) }

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		select {
		case <-stop:
			cancel()
		case <-ctx.Done():
		}
	}()
	dctx, dcancel := context.WithTimeout(ctx, time.Duration(kvsDialLimit.Load()))
	defer dcancel()

	api, err := kvsAPI()
	if err != nil {
		failed(errKVSFailed)
		return
	}
	pc, err := api.NewPeerConnection(pion.Configuration{ICEServers: src.ice})
	if err != nil {
		failed(errKVSFailed)
		return
	}

	// Frames go in under fmu, and none after the player returns, so two
	// players never touch the camera's feed at once.
	var fmu sync.Mutex
	closed := false
	defer func() {
		fmu.Lock()
		closed = true
		fmu.Unlock()
	}()
	type size struct{ w, h int }
	first := make(chan size, 1)
	sized := false
	var feed func(*core.Packet)
	var lastFrame time.Time
	var request atomic.Pointer[videoFeed]
	var fw, fh int
	input := func(p *core.Packet) {
		fmu.Lock()
		defer fmu.Unlock()
		if closed {
			return
		}
		if !sized {
			if w, h, ok := frameSize(p.Payload); ok {
				sized = true
				first <- size{w, h}
			} else if fw > 0 && h264.IsKeyframe(p.Payload) {
				sized = true
				first <- size{fw, fh}
			}
		}
		// A gap breaks the decoder's reference chain even when packets
		// start flowing again. Repair that chain on the existing peer.
		if !lastFrame.IsZero() && time.Since(lastFrame) >= time.Second && !h264.IsKeyframe(p.Payload) {
			if receiver := request.Load(); receiver != nil {
				receiver.RequestKeyframe()
			}
		}
		lastFrame = time.Now()
		feed(p)
	}
	var ssrc atomic.Uint32
	var codec *core.Codec // the H.264 the camera sends, set before any frame
	onTrack := func(remote *pion.TrackRemote, _ *pion.RTPReceiver) {
		rc := remote.Codec()
		if remote.Kind() == pion.RTPCodecTypeAudio {
			format := soundCodecs[strings.ToUpper(strings.TrimPrefix(strings.ToLower(rc.MimeType), "audio/"))]
			for format != 0 {
				pkt, _, err := remote.ReadRTP()
				if err != nil {
					return
				}
				fmu.Lock()
				if !closed {
					cam.audio.send(format, rc.ClockRate, rc.Channels, pkt.Payload)
				}
				fmu.Unlock()
			}
			return
		}
		if remote.Kind() != pion.RTPCodecTypeVideo || !strings.EqualFold(rc.MimeType, pion.MimeTypeH264) {
			return
		}
		ssrc.Store(uint32(remote.SSRC()))
		c := &core.Codec{Name: core.CodecH264, ClockRate: rc.ClockRate, FmtpLine: rc.SDPFmtpLine, PayloadType: uint8(rc.PayloadType)}
		fmu.Lock()
		if feed == nil {
			raw := *c
			raw.PayloadType = core.PayloadTypeRAW // the receiver holds AVCC frames, not RTP
			codec = &raw
			fw, fh = spsSize(c)
			feed = cam.wyzeFeed(codec)
		}
		fmu.Unlock()
		depay := h264.RTPDepay(c, input)
		var packets rtpMeter
		for {
			pkt, _, err := remote.ReadRTP()
			if err != nil {
				return
			}
			packets.observe(pkt)
			meter.packets(packets.stats)
			if len(pkt.Payload) > 0 {
				depay(pkt)
			}
		}
	}
	defer pc.Close()
	pc.OnTrack(onTrack)
	connected, gone := newLatch(), newLatch()
	pc.OnConnectionStateChange(func(st pion.PeerConnectionState) {
		switch st {
		case pion.PeerConnectionStateConnected:
			connected.fire()
		case pion.PeerConnectionStateFailed, pion.PeerConnectionStateClosed:
			gone.fire()
		}
	})
	if err := kinesis.Exchange(dctx, kvsDialer, src.url, src.clientID, pc, connected.ch, gone.ch); err != nil {
		if ctx.Err() == nil {
			failed(classifyKVS(err))
		}
		return
	}
	answer := pc.RemoteDescription()
	if answer == nil {
		failed(errKVSFailed)
		return
	}
	if !answersH264(answer) {
		failed(errKVSCodec)
		return
	}
	var sz size
	select {
	case <-stop:
		return
	case <-gone.ch:
		failed(errKVSTimeout)
		return
	case <-dctx.Done():
		if ctx.Err() == nil {
			failed(errKVSTimeout)
		}
		return
	case sz = <-first:
	}
	route := selectedRoute(pc)
	fmu.Lock()
	recvCodec := codec
	fmu.Unlock()
	report <- func() {
		cam.feed.Lock()
		if cam.recv == nil {
			cam.recv = newVideoFeed(recvCodec)
		}
		// The opening keyframe usually arrived before a viewer could join.
		// Ask for a fresh one on join or decoder feedback. Share the limit
		// across viewers and never block the video producer on feedback.
		var last atomic.Int64
		cam.recv.OnKeyframe(func() {
			if ctx.Err() != nil {
				return
			}
			now := time.Now().UnixNano()
			prev := last.Load()
			if now-prev < int64(500*time.Millisecond) || !last.CompareAndSwap(prev, now) {
				return
			}
			_ = pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: ssrc.Load()}})
		})
		request.Store(cam.recv)
		cam.feed.Unlock()
		cam.status.setLive("h264", sz.w, sz.h, 0)
		cam.status.Route = route
		msg := ""
		if route != nil {
			msg = *route
		}
		s.log.Info("live", Entry{Camera: cam.cfg.ID, Msg: msg})
		ready.fire()
	}

	stall := time.Duration(videoStall.Load())
	check := time.NewTicker(stall / 4)
	defer check.Stop()
	for {
		select {
		case <-stop:
			return
		case <-gone.ch:
			failed(errKVSStopped)
			return
		case <-check.C:
			if time.Since(time.Unix(0, cam.lastVideo.Load())) >= stall {
				failed(errKVSStopped)
				return
			}
		}
	}
}

// answersH264 reports whether the camera's answer sends H.264 video.
func answersH264(answer *pion.SessionDescription) bool {
	sd, err := answer.Unmarshal()
	if err != nil {
		return false
	}
	for _, md := range sd.MediaDescriptions {
		if md.MediaName.Media != "video" || md.MediaName.Port.Value == 0 {
			continue
		}
		media := core.UnmarshalMedia(md)
		if media.Direction != core.DirectionSendonly && media.Direction != core.DirectionSendRecv {
			continue
		}
		for _, codec := range media.Codecs {
			if codec.Name == core.CodecH264 {
				return true
			}
		}
	}
	return false
}

// frameSize reads the width and height from an AVCC frame's SPS, if it
// carries one.
func frameSize(avcc []byte) (int, int, bool) {
	for b := avcc; len(b) > 4; {
		n := int(b[0])<<24 | int(b[1])<<16 | int(b[2])<<8 | int(b[3])
		if n <= 0 || 4+n > len(b) {
			break
		}
		if nal := b[4 : 4+n]; h264.NALUType(b) == h264.NALUTypeSPS {
			if sps := h264.DecodeSPS(nal); sps != nil {
				return int(sps.Width()), int(sps.Height()), true
			}
		}
		b = b[4+n:]
	}
	return 0, 0, false
}

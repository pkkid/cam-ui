package main

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
)

func TestParsePTZ(t *testing.T) {
	good := map[string]ptzRequest{
		`{"direction":"left"}`:          {Direction: "left", Steps: 1},
		`{"direction":"up","steps":5}`:  {Direction: "up", Steps: 5},
		`{"pan":-180,"tilt":90}`:        {Goto: true, Pan: -180, Tilt: 90},
		`{"pan":0,"tilt":0}`:            {Goto: true},
		`{"home":true}`:                 {Home: true},
		` {"direction":"down"} ` + "\n": {Direction: "down", Steps: 1},
	}
	for body, want := range good {
		got, err := parsePTZ(strings.NewReader(body))
		if err != nil || got != want {
			t.Errorf("%s: %+v %v, want %+v", body, got, err, want)
		}
	}
	for _, body := range []string{
		``, `{}`, `null`, `[]`, `{"direction":"north"}`, `{"direction":"LEFT"}`,
		`{"direction":"left","steps":0}`, `{"direction":"left","steps":6}`, `{"direction":"left","steps":1.5}`,
		`{"steps":2}`, `{"pan":90}`, `{"tilt":10}`, `{"pan":181,"tilt":0}`, `{"pan":0,"tilt":-91}`,
		`{"pan":1.5,"tilt":0}`, `{"home":false}`, `{"home":"yes"}`, `{"home":true,"direction":"left"}`,
		`{"pan":1,"tilt":1,"home":true}`, `{"pan":1,"tilt":1,"steps":1}`, `{"direction":"left","pan":1,"tilt":1}`,
		`{"direction":"left","speed":9}`, `{"home":true}{"home":true}`, `{"home":true}]`, `{"home":true}}`,
		`{"pan":-9223372036854775808,"tilt":0}`,
	} {
		if got, err := parsePTZ(strings.NewReader(body)); err == nil {
			t.Errorf("%s accepted: %+v", body, got)
		}
	}
}

// Each request shape becomes its K-command frame, byte for byte.
func TestKCommandBytes(t *testing.T) {
	const hdr = "484c0500" // "HL", version 5, reserved
	for _, tc := range []struct {
		req  ptzRequest
		want string
	}{
		// K11000 (0x2af8), 5 bytes: pan i16, tilt i16, speed.
		{ptzRequest{Direction: "left", Steps: 1}, hdr + "f82a0500" + "0000000000000000" + "f6ff" + "0000" + "05"},
		{ptzRequest{Direction: "right", Steps: 5}, hdr + "f82a0500" + "0000000000000000" + "3200" + "0000" + "05"},
		{ptzRequest{Direction: "up", Steps: 2}, hdr + "f82a0500" + "0000000000000000" + "0000" + "0a00" + "05"},
		{ptzRequest{Direction: "down", Steps: 5}, hdr + "f82a0500" + "0000000000000000" + "0000" + "e7ff" + "05"},
		// K11004 (0x2afc), 1 byte: both axes.
		{ptzRequest{Home: true}, hdr + "fc2a0100" + "0000000000000000" + "03"},
		// K11018 (0x2b0a), 7 bytes: field u32, vertical u8 (90 level), horizontal u16 (0 to 359).
		{ptzRequest{Goto: true, Pan: 90, Tilt: 10}, hdr + "0a2b0700" + "0000000000000000" + "00000000" + "64" + "5a00"},
		{ptzRequest{Goto: true, Pan: -90, Tilt: -90}, hdr + "0a2b0700" + "0000000000000000" + "00000000" + "00" + "0e01"},
		{ptzRequest{Goto: true, Pan: 180, Tilt: 90}, hdr + "0a2b0700" + "0000000000000000" + "00000000" + "b4" + "b400"},
		{ptzRequest{Goto: true, Pan: -180, Tilt: 0}, hdr + "0a2b0700" + "0000000000000000" + "00000000" + "5a" + "b400"},
	} {
		if got := hex.EncodeToString(kCommand(tc.req)); got != tc.want {
			t.Errorf("%+v:\n got %s\nwant %s", tc.req, got, tc.want)
		}
	}
}

func TestSourcePTZ(t *testing.T) {
	for src, want := range map[string]bool{
		"demo:front-door?ptz=true":          true,
		"demo:front-door":                   false,
		"demo:front-door?ptz=1":             false,
		"demo:front-door?ptz=true&ptz=true": false,
		wyzeURL("192.0.2.7", "ptz", "true"): true,
		wyzeURL("192.0.2.7"):                false,
	} {
		if got := sourcePTZ(src); got != want {
			t.Errorf("%s: %v", src, got)
		}
	}
}

// stubSession is a camera session that records the frames it is sent.
type stubSession struct {
	*fakeProducer
	mu     sync.Mutex
	frames [][]byte
	fail   error
}

func (s *stubSession) WriteIOCtrl(frame []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail != nil {
		return s.fail
	}
	s.frames = append(s.frames, append([]byte(nil), frame...))
	return nil
}

func (s *stubSession) sent() [][]byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([][]byte(nil), s.frames...)
}

// stubWyze swaps the dialer for one that plays a demo clip as a stub
// session, and returns that session once dialed.
func stubWyze(t *testing.T) func() *stubSession {
	t.Helper()
	ch := make(chan *stubSession, 4)
	setDialer(t, func(string) (wyzeProducer, error) {
		c, err := loadClip(testDemoDir, "front-door", "hd")
		if err != nil {
			return nil, err
		}
		s := &stubSession{fakeProducer: &fakeProducer{
			medias: []*core.Media{{Kind: core.KindVideo, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{c.codec}}},
			clip:   c, stop: make(chan struct{}),
		}}
		ch <- s
		return s, nil
	})
	return func() *stubSession {
		select {
		case s := <-ch:
			return s
		case <-time.After(3 * time.Second):
			t.Fatal("no dial")
			return nil
		}
	}
}

// Done when: each request shape reaches a stub Wyze session as the right
// K-command bytes, and nothing about the camera reaches the logs.
func TestPTZWyzeSendsKCommands(t *testing.T) {
	session := stubWyze(t)
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "pan", Source: wyzeURL("192.0.2.7", "ptz", "true"), Path: "tutk"}}})
	s := session()
	h.waitFor("pan", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })

	bodies := []string{`{"direction":"left","steps":2}`, `{"direction":"up"}`, `{"pan":90,"tilt":10}`, `{"home":true}`}
	reqs := []ptzRequest{{Direction: "left", Steps: 2}, {Direction: "up", Steps: 1}, {Goto: true, Pan: 90, Tilt: 10}, {Home: true}}
	for _, b := range bodies {
		if res, body := h.post("/cameras/pan/ptz", "application/json", b); res.StatusCode != 204 {
			t.Fatalf("%s: %d %s", b, res.StatusCode, body)
		}
	}
	got := s.sent()
	if len(got) != len(reqs) {
		t.Fatalf("frames: %d", len(got))
	}
	for i, r := range reqs {
		if !bytes.Equal(got[i], kCommand(r)) {
			t.Errorf("%s: sent %x", bodies[i], got[i])
		}
	}
	// A bad body sends nothing.
	if res, _ := h.post("/cameras/pan/ptz", "application/json", `{"direction":"sideways"}`); res.StatusCode != 400 {
		t.Errorf("bad body: %d", res.StatusCode)
	}
	if n := len(s.sent()); n != len(reqs) {
		t.Errorf("bad body sent a frame: %d", n)
	}
	// Wyze cameras report no virtual position.
	if c := h.camera("pan"); c.PTZ != nil {
		t.Errorf("wyze position: %+v", c.PTZ)
	}

	// A failed write answers 502 with a fixed message; the session's error text is not logged.
	s.mu.Lock()
	s.fail = errors.New("write udp 192.0.2.7:32761: " + testENR)
	s.mu.Unlock()
	if res, body := h.post("/cameras/pan/ptz", "application/json", `{"home":true}`); res.StatusCode != 502 || strings.Contains(body, testENR) {
		t.Errorf("failed write: %d %s", res.StatusCode, body)
	}

	logs := h.stderr.String()
	if found := secretsIn(logs, "192.0.2.7"); len(found) > 0 {
		t.Errorf("logs contain %q:\n%s", found, logs)
	}
	for _, f := range got {
		if strings.Contains(logs, hex.EncodeToString(f)) || strings.Contains(logs, string(f)) {
			t.Errorf("logs contain a frame:\n%s", logs)
		}
	}
}

// A Wyze camera that is not connected answers 409 and sends nothing.
func TestPTZWyzeNotConnected(t *testing.T) {
	setDialer(t, func(string) (wyzeProducer, error) {
		return nil, fmt.Errorf("wyze: connect failed: %w", errors.New("discovery timeout"))
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "pan", Source: wyzeURL("192.0.2.7", "ptz", "true")}}})
	h.waitFor("pan", 3*time.Second, func(c CameraStatus) bool { return c.State == "offline" })
	if res, body := h.post("/cameras/pan/ptz", "application/json", `{"home":true}`); res.StatusCode != 409 || !strings.Contains(body, "not_connected") {
		t.Errorf("offline: %d %s", res.StatusCode, body)
	}
}

// Done when: a demo camera with ptz moves and reports its position.
func TestPTZDemoMoves(t *testing.T) {
	h := startDemo(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "pan", Source: "demo:front-door?ptz=true", Path: "demo"}}})
	c := h.waitFor("pan", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	if c.PTZ == nil || *c.PTZ != (PTZPosition{}) {
		t.Fatalf("start: %+v", c.PTZ)
	}
	_, raw := h.status()
	if !strings.Contains(raw, `"ptz":{"pan":0,"tilt":0}`) {
		t.Errorf("status: %s", raw)
	}
	for _, step := range []struct {
		body string
		want PTZPosition
	}{
		{`{"direction":"left","steps":2}`, PTZPosition{-20, 0}},
		{`{"direction":"up"}`, PTZPosition{-20, 5}},
		{`{"direction":"down","steps":3}`, PTZPosition{-20, -10}},
		{`{"pan":175,"tilt":88}`, PTZPosition{175, 88}},
		{`{"direction":"right","steps":5}`, PTZPosition{180, 88}}, // clamped
		{`{"direction":"up","steps":5}`, PTZPosition{180, 90}},
		{`{"home":true}`, PTZPosition{}},
	} {
		if res, body := h.post("/cameras/pan/ptz", "application/json", step.body); res.StatusCode != 204 {
			t.Fatalf("%s: %d %s", step.body, res.StatusCode, body)
		}
		if c := h.camera("pan"); c.PTZ == nil || *c.PTZ != step.want {
			t.Errorf("%s: %+v, want %+v", step.body, c.PTZ, step.want)
		}
	}
	// The position survives a restart and a quality switch.
	h.post("/cameras/pan/ptz", "application/json", `{"pan":30,"tilt":-5}`)
	h.post("/cameras/pan/quality", "application/json", `{"quality":"sd"}`)
	h.post("/cameras/pan/restart", "application/json", "")
	if c := h.camera("pan"); c.PTZ == nil || *c.PTZ != (PTZPosition{30, -5}) {
		t.Errorf("after restart: %+v", c.PTZ)
	}
	if res, _ := h.post("/cameras/pan/ptz", "application/json", `{"pan":200,"tilt":0}`); res.StatusCode != 400 {
		t.Errorf("out of range: %d", res.StatusCode)
	}
}

// Done when: a camera that cannot pan, or whose source was refused, answers
// 501; an unknown id answers 404, as on every camera route.
func TestPTZNotSupported(t *testing.T) {
	stubWyze(t)
	h := startDemo(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{
		{ID: "fixed", Source: "demo:front-door"},
		{ID: "wyze", Source: wyzeURL("192.0.2.7")},
		{ID: "refused", Source: "rtsp://192.0.2.9/stream?ptz=true"},
		{ID: "bad-demo", Source: "demo:../x?ptz=true"},
		{ID: "bad-wyze", Source: "wyze://192.0.2.7?uid=x&ptz=true"},
	}})
	h.waitFor("wyze", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	for _, id := range []string{"fixed", "wyze", "refused", "bad-demo", "bad-wyze"} {
		res, body := h.post("/cameras/"+id+"/ptz", "application/json", `{"home":true}`)
		if res.StatusCode != 501 || !strings.Contains(body, "not_supported") {
			t.Errorf("%s: %d %s", id, res.StatusCode, body)
		}
		if c := h.camera(id); c.PTZ != nil {
			t.Errorf("%s reports a position: %+v", id, c.PTZ)
		}
	}
	if res, _ := h.post("/cameras/nope/ptz", "application/json", `{"home":true}`); res.StatusCode != 404 {
		t.Errorf("unknown id: %d", res.StatusCode)
	}
	// A camera that cannot pan answers 501 even for a bad body.
	if res, _ := h.post("/cameras/fixed/ptz", "application/json", `nope`); res.StatusCode != 501 {
		t.Errorf("bad body, fixed camera: %d", res.StatusCode)
	}
}

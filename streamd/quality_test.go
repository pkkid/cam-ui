package main

import (
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
	"github.com/pkkid/cam-ui/streamd/internal/camera/wyze"
)

// A session with the same live resolution control as wyze.Client. The
// server must observe new SPS dimensions without another camera login.
type adaptiveProducer struct {
	*fakeProducer
	clips   map[byte]*clip
	updates chan byte
}

func (p *adaptiveProducer) WriteIOCtrl([]byte) error { return nil }
func (p *adaptiveProducer) SetResolution(q byte) error {
	select {
	case p.updates <- q:
	case <-p.stop:
	}
	return nil
}
func (p *adaptiveProducer) Start() error {
	tick := time.NewTicker(time.Second / demoFPS)
	defer tick.Stop()
	current := p.clip
	n := 0
	var stamp uint32
	for {
		select {
		case <-p.stop:
			return nil
		case q := <-p.updates:
			current = p.clips[q]
			n = 0
		case <-tick.C:
			p.track.Input(&core.Packet{Header: rtp.Header{Timestamp: stamp}, Payload: current.frames[n%len(current.frames)]})
			n++
			stamp += demoTicks
		}
	}
}

func TestSlowResolutionChangeLeavesStatusResponsive(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	defer close(release)
	cam := &camera{
		cfg:    CameraConfig{ID: "w", Quality: "hd"},
		status: CameraStatus{State: "live"},
		wyze:   &wyzeSource{},
		resize: func(q byte) error { close(started); <-release; return nil },
	}
	s := &Server{cameras: map[string]*camera{"w": cam}, order: []string{"w"}}
	go func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.changeQuality(cam, "sd")
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("quality change never started")
	}
	ready := make(chan []CameraStatus, 1)
	go func() { ready <- s.Status() }()
	select {
	case got := <-ready:
		if len(got) != 1 || got[0].State != "live" {
			t.Fatal("quality request interrupted status")
		}
	case <-time.After(time.Second):
		t.Fatal("quality request blocked other camera operations")
	}
}

func TestLiveQualityRoundTrip(t *testing.T) {
	var dials atomic.Int32
	clips := map[byte]*clip{}
	for q, name := range map[byte]string{0: "hd", wyze.FrameSize360P: "sd"} {
		c, err := loadClip(testDemoDir, "front-door", name)
		if err != nil {
			t.Fatal(err)
		}
		clips[q] = c
	}
	setDialer(t, func(raw string) (wyzeProducer, error) {
		dials.Add(1)
		u, _ := url.Parse(raw)
		c := clips[0]
		if u.Query().Get("subtype") == "sd" {
			c = clips[wyze.FrameSize360P]
		}
		p := &fakeProducer{medias: []*core.Media{{Kind: core.KindVideo, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{c.codec}}}, clip: c, stop: make(chan struct{})}
		return &adaptiveProducer{p, clips, make(chan byte, 1)}, nil
	})
	h := start(t)
	h.hello()
	config := CameraConfig{ID: "w", Source: wyzeURL("192.0.2.7"), Path: "tutk", Quality: "sd"}
	list := func() { h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{config}}) }
	list()
	waitWidth := func(w int) {
		h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" && c.Width != nil && *c.Width == w })
	}
	waitWidth(640)
	v := newViewer(t, h, "w")
	v.frames(5, 4*time.Second)
	config.Quality = "hd"
	list()
	waitWidth(1280)
	if res, body := h.post("/cameras/w/quality", "application/json", `{"quality":"sd"}`); res.StatusCode != 204 {
		t.Fatal(body)
	}
	waitWidth(640)
	before := v.count()
	h.eventually(func() bool { return v.count() >= before+4 })
	t.Logf("SD to HD to SD: %d camera dial(s), %d attached viewer(s)", dials.Load(), h.camera("w").Viewers)
	if dials.Load() != 1 || h.camera("w").Viewers != 1 {
		t.Fatal("quality change broke session continuity")
	}
}

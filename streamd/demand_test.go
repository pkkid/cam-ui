package main

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// Exercise the actual list, status, offer, detach and expiry paths. Only
// the camera producer is simulated. No packets leave loopback.
func TestWallDemand(t *testing.T) {
	old := idleClose.Swap(int64(700 * time.Millisecond))
	t.Cleanup(func() { idleClose.Store(old) })
	dials := fakeWyze(t, nil)
	h := start(t)
	h.hello()
	var list []map[string]any
	for i := 1; i <= 12; i++ {
		list = append(list, map[string]any{"id": fmt.Sprintf("c%d", i), "source": wyzeURL(fmt.Sprintf("192.0.2.%d", i)), "path": "tutk", "onDemand": true})
	}
	h.send(map[string]any{"type": "cameras", "cameras": list})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), `"event":"applied"`) })
	for range 3 {
		h.status()
	}
	time.Sleep(150 * time.Millisecond)
	t.Logf("12 configured LAN cameras, no viewers: %d dials", len(dials()))
	if len(dials()) != 0 {
		t.Fatal("opening the account started unwatched cameras")
	}
	a := newViewer(t, h, "c1")
	b := newViewer(t, h, "c1")
	a.frames(3, 4*time.Second)
	b.frames(3, 4*time.Second)
	if len(dials()) != 1 || h.camera("c1").Viewers != 2 {
		t.Fatal("two viewers did not share one camera session")
	}
	a.pc.Close()
	b.pc.Close()
	h.eventually(func() bool { return h.camera("c1").Viewers == 0 })
	c := newViewer(t, h, "c1")
	c.frames(3, 4*time.Second)
	if len(dials()) != 1 {
		t.Fatal("warm return redialed")
	}
	c.pc.Close()
	h.eventually(func() bool { return h.camera("c1").Viewers == 0 })
	h.eventually(func() bool { return h.camera("c1").State == "connecting" })
	d := newViewer(t, h, "c1")
	d.frames(3, 4*time.Second)
	if len(dials()) != 2 {
		t.Fatal("expected one fresh dial after expiry")
	}
	t.Log("two viewers and warm return shared one dial, idle expiry followed by one fresh dial")
}

// The first keyframe opens the camera leg before the viewer can send.
// Withhold every later frame so a lost startup IDR cannot go unnoticed.
func TestLANOpeningKeyframe(t *testing.T) {
	setDialer(t, func(raw string) (wyzeProducer, error) {
		p, err := newFakeProducer(raw)
		if err != nil {
			return nil, err
		}
		p.(*fakeProducer).videoFrames = 1
		return p, nil
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "k", Source: wyzeURL("192.0.2.1"), Path: "tutk", OnDemand: true}}})
	h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.State == "connecting" })
	newViewer(t, h, "k").frames(1, 3*time.Second)
}

// At each wall size, require media on every peer, including viewers that
// were already playing when the wall grew. The last step releases them all.
func TestWallDemandScale(t *testing.T) {
	dials := fakeWyze(t, nil)
	h := start(t)
	h.hello()
	var cameras []CameraConfig
	for i := 1; i <= 12; i++ {
		cameras = append(cameras, CameraConfig{ID: fmt.Sprintf("c%d", i), Source: wyzeURL(fmt.Sprintf("192.0.2.%d", i)), Path: "tutk", Quality: "sd", OnDemand: true})
	}
	h.send(map[string]any{"type": "cameras", "cameras": cameras})
	h.eventually(func() bool { s, _ := h.status(); return len(s.Cameras) == len(cameras) })
	var wall []*viewer
	for _, n := range []int{1, 4, 12} {
		start := time.Now()
		for len(wall) < n {
			wall = append(wall, newViewer(t, h, cameras[len(wall)].ID))
		}
		targets := make([]int, n)
		for i, v := range wall {
			targets[i] = v.count() + 3
		}
		for i, v := range wall {
			v.frames(targets[i], 5*time.Second)
		}
		s, _ := h.status()
		if got := len(dials()); got != n {
			t.Fatalf("%d visible cameras: %d dials", n, got)
		}
		for i, c := range s.Cameras {
			if i < n && (c.State != "live" || c.Viewers != 1) || i >= n && c.Viewers != 0 {
				t.Fatalf("unexpected state at %d visible cameras: %s, %d viewers", n, c.State, c.Viewers)
			}
		}
		t.Logf("%d visible cameras: %d dials, all receiving H.264 after %v", n, n, time.Since(start))
	}
	for _, v := range wall {
		v.pc.Close()
	}
	h.eventually(func() bool {
		s, _ := h.status()
		for _, c := range s.Cameras {
			if c.Viewers != 0 {
				return false
			}
		}
		return true
	})
}

// The repeatable release check measures transport readiness separately
// from Electron presentation. Include signaling, source startup and the
// viewer offer. Require a parameter set and IDR, not just any RTP traffic.
func TestColdStarts(t *testing.T) {
	if os.Getenv("CAM_UI_COLD_STARTS") != "1" {
		t.Skip("run pnpm test:streaming:cold")
	}
	const runs = 30
	for _, path := range []string{"lan", "kvs"} {
		t.Run(path, func(t *testing.T) {
			var times []time.Duration
			for i := range runs {
				t.Run(fmt.Sprint(i+1), func(t *testing.T) {
					var h *harness
					if path == "lan" {
						fakeWyze(t, nil)
						h = start(t)
						h.hello()
						h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "k", Source: wyzeURL("192.0.2.1"), Path: "tutk", OnDemand: true}}})
					} else {
						h = startDev(t)
						f := newFakeKVS(t, "")
						kvsCameras(h, f.source(time.Now().Add(time.Hour)))
					}
					h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.State == "connecting" })
					begin := time.Now()
					v := newViewer(t, h, "k")
					v.frames(1, 5*time.Second)
					times = append(times, time.Since(begin))
				})
			}
			slices.Sort(times)
			if len(times) == 0 {
				t.Fatal("no successful starts")
			}
			p95 := times[(len(times)*95+99)/100-1]
			t.Logf("%s: %d/%d cold starts, p95 to H.264 parameter set and IDR %v", path, len(times), runs, p95)
			if len(times) < runs-1 || p95 > 3*time.Second {
				t.Error("cold start gate missed")
			}
		})
	}
}

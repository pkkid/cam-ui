package main

import (
	"strings"
	"testing"
	"time"
)

func (h *harness) camera(id string) CameraStatus {
	h.t.Helper()
	s, raw := h.status()
	for _, c := range s.Cameras {
		if c.ID == id {
			return c
		}
	}
	h.t.Fatalf("no camera %q in %s", id, raw)
	return CameraStatus{}
}

// waitFor polls a camera's status for up to d. A camera not listed yet (a
// list sent on stdin that the server has not applied) is waited for too.
func (h *harness) waitFor(id string, d time.Duration, ok func(CameraStatus) bool) CameraStatus {
	h.t.Helper()
	var c CameraStatus
	var raw string
	for deadline := time.Now().Add(d); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		var s statusBody
		s, raw = h.status()
		for _, cam := range s.Cameras {
			if cam.ID == id {
				if c = cam; ok(c) {
					return c
				}
			}
		}
	}
	h.t.Fatalf("camera %q never matched: %+v in %s", id, c, raw)
	return c
}

// A live demo camera reports real state, codec, size, fps and a measured
// bitrate near the clip's.
func TestStatusLiveDemo(t *testing.T) {
	h := startDemo(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{
		{ID: "hd", Source: "demo:front-door", Path: "demo", Quality: "hd"},
		{ID: "sd", Source: "demo:front-door", Path: "demo", Quality: "sd"},
	}})
	hd := h.waitFor("hd", 4*time.Second, func(c CameraStatus) bool { return c.Kbps != nil })
	if hd.State != "live" || *hd.Codec != "h264" || *hd.Width != 1280 || *hd.Height != 720 || *hd.FPS != 15 || hd.Since == nil || hd.LastError != nil || hd.Viewers != 0 || hd.Route != nil {
		t.Errorf("hd: %+v", hd)
	}
	// About 1 Mbps for HD and 250 kbps for SD (README); allow wide margins.
	if *hd.Kbps < 400 || *hd.Kbps > 2500 {
		t.Errorf("hd kbps %v", *hd.Kbps)
	}
	sd := h.waitFor("sd", 4*time.Second, func(c CameraStatus) bool { return c.Kbps != nil })
	if *sd.Width != 640 || *sd.Height != 360 || *sd.Kbps < 80 || *sd.Kbps > 700 {
		t.Errorf("sd: %+v kbps %v", sd, *sd.Kbps)
	}
}

// Resending the list leaves a running camera alone; a changed quality in
// the list switches its clip; a dropped camera leaves /status.
func TestStatusAcrossListUpdates(t *testing.T) {
	h := startDemo(t)
	h.hello()
	list := []CameraConfig{{ID: "a", Source: "demo:garage", Quality: "hd"}, {ID: "b", Source: "demo:shed", Quality: "hd"}}
	h.send(map[string]any{"type": "cameras", "cameras": list})
	a := h.waitFor("a", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	time.Sleep(1100 * time.Millisecond) // since has one-second resolution
	h.send(map[string]any{"type": "cameras", "cameras": list})
	h.eventually(func() bool { return strings.Count(h.stderr.String(), `"event":"cameras"`) == 2 })
	if again := h.camera("a"); again.State != "live" || *again.Since != *a.Since {
		t.Errorf("resend restarted the camera: %+v then %+v", a, again)
	}
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "a", Source: "demo:garage", Quality: "sd"}}})
	h.eventually(func() bool { s, _ := h.status(); return len(s.Cameras) == 1 })
	a2 := h.waitFor("a", 3*time.Second, func(c CameraStatus) bool { return c.Width != nil && *c.Width == 640 })
	if a2.State != "live" || *a2.Height != 360 {
		t.Errorf("after quality change: %+v", a2)
	}
}

// kbps is measured from what the camera's source plays, not from what
// viewers pull: it is a number with or without a viewer, and the viewer
// count follows who is attached.
func TestStatusKbpsWithViewer(t *testing.T) {
	h := demoCamera(t, CameraConfig{ID: "front", Source: "demo:front-door", Quality: "hd"})
	before := h.waitFor("front", 4*time.Second, func(c CameraStatus) bool { return c.Kbps != nil })
	if before.Viewers != 0 {
		t.Errorf("viewers before %d, want 0", before.Viewers)
	}
	v := newViewer(t, h, "front")
	v.frames(16, 10*time.Second)
	c := h.camera("front")
	if c.Viewers != 1 || c.Kbps == nil || *c.Kbps < 400 || *c.Kbps > 2500 {
		t.Fatalf("with a viewer: viewers %d kbps %v", c.Viewers, c.Kbps)
	}
	t.Logf("with a viewer: viewers=%d kbps=%v", c.Viewers, *c.Kbps)
}

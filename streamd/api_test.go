package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestStatusNeedsToken(t *testing.T) {
	h := start(t)
	// Before hello nothing is accepted, not even an empty bearer.
	for _, tok := range []string{"", testToken} {
		if res := h.get("/status", tok); res.StatusCode != http.StatusUnauthorized {
			t.Fatalf("before hello, token %q: %d", tok, res.StatusCode)
		}
	}
	h.hello()
	for name, tok := range map[string]string{"missing": "", "wrong": strings.Repeat("x", len(testToken)), "prefix": testToken[:40], "longer": testToken + "0"} {
		res := h.get("/status", tok)
		if res.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s token: %d", name, res.StatusCode)
		}
	}
	// Other routes are guarded too, before routing.
	for _, p := range []string{"/cameras/a/snapshot", "/nope"} {
		if res := h.get(p, ""); res.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s without token: %d", p, res.StatusCode)
		}
	}
	res := h.get("/status", testToken)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("with token: %d", res.StatusCode)
	}
	if res.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Error("CORS header set")
	}
}

func TestHelloOnlyOnce(t *testing.T) {
	h := start(t)
	h.hello()
	other := strings.Repeat("y", 64)
	h.send(map[string]string{"type": "hello", "token": other})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), "bad_token") })
	if res := h.get("/status", other); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("second hello replaced the token: %d", res.StatusCode)
	}
}

func TestShortTokenRefused(t *testing.T) {
	h := start(t)
	h.send(map[string]string{"type": "hello", "token": "short"})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), "bad_token") })
	if res := h.get("/status", "short"); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("short token accepted: %d", res.StatusCode)
	}
}

type statusBody struct {
	Cameras []CameraStatus `json:"cameras"`
}

func (h *harness) status() (statusBody, string) {
	h.t.Helper()
	res := h.get("/status", testToken)
	raw, _ := io.ReadAll(res.Body)
	var s statusBody
	if err := json.Unmarshal(raw, &s); err != nil {
		h.t.Fatalf("status body %q: %v", raw, err)
	}
	return s, string(raw)
}

func TestStatusFromCameraList(t *testing.T) {
	h := startDemo(t)
	h.hello()
	if s, raw := h.status(); len(s.Cameras) != 0 || !strings.Contains(raw, `"cameras":[]`) {
		t.Fatalf("empty list: %s", raw)
	}
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{
		{ID: "front", Source: "demo:front-door?secret=SRC-MARKER", Path: "demo", Quality: "hd"},
		{ID: "back", Source: "exec:rm -rf / SRC-MARKER", Quality: "sd"},
	}})
	h.eventually(func() bool { s, _ := h.status(); return len(s.Cameras) == 2 })
	s, raw := h.status()
	if strings.Contains(raw, "SRC-MARKER") || strings.Contains(raw, `"source":`) {
		t.Errorf("status leaks the source: %s", raw)
	}
	front, back := s.Cameras[0], s.Cameras[1]
	if front.ID != "front" || front.State != "live" || front.Path == nil || *front.Path != "demo" || front.LastError != nil {
		t.Errorf("front: %+v", front)
	}
	if back.ID != "back" || back.State != "unsupported" || back.LastError == nil || back.LastError.Code != "stream_error" {
		t.Errorf("back: %+v", back)
	}
	for _, key := range []string{"state", "path", "route", "codec", "width", "height", "fps", "kbps", "viewers", "since", "lastError"} {
		if !strings.Contains(raw, `"`+key+`":`) {
			t.Errorf("status lacks %q: %s", key, raw)
		}
	}
	// A new list replaces the old one.
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "back", Source: "demo:back"}}})
	// "back" names no clip: listed, but offline with the reason.
	h.eventually(func() bool {
		s, _ := h.status()
		return len(s.Cameras) == 1 && s.Cameras[0].State == "offline" && s.Cameras[0].LastError != nil && s.Cameras[0].LastError.Code == "stream_error"
	})
}

func TestCameraRoutesNotYet(t *testing.T) {
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "front", Source: "demo:front"}}})
	h.eventually(func() bool { s, _ := h.status(); return len(s.Cameras) == 1 })
	if res := h.get("/cameras/front/snapshot", testToken); res.StatusCode != http.StatusNotImplemented {
		t.Errorf("known camera: %d", res.StatusCode)
	}
	if res := h.get("/cameras/nope/snapshot", testToken); res.StatusCode != http.StatusNotFound {
		t.Errorf("unknown camera: %d", res.StatusCode)
	}
}

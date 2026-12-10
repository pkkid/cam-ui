package main

import (
	"strings"
	"testing"
	"time"
)

// M6.8: night vision, status light, flip and the logo join the Wyze frame
// table (settings.go) only where a public, non-AGPL source shows the
// K-command and its payload. The search found none
// (docs/wyze-api/endpoints.md#camera-session-settings), so the table stays
// empty and a Wyze camera sends nothing for any setting, even when its
// source lists them all.
func TestWyzeSettingFramesEmpty(t *testing.T) {
	for name := range settingValues {
		if wyzeSettingFrames[name] != nil {
			t.Errorf("%s has a Wyze frame with no recorded source", name)
		}
	}
	if len(wyzeSettingFrames) != 0 {
		t.Errorf("wyzeSettingFrames has %d entries, want 0", len(wyzeSettingFrames))
	}

	session := stubWyze(t)
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "cam", Source: wyzeURL("192.0.2.7", "settings", "night_vision,status_light,flip,logo"), Path: "tutk"}}})
	s := session()
	h.waitFor("cam", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	for _, body := range []string{
		`{"name":"night_vision","value":"auto"}`,
		`{"name":"night_vision","value":"off"}`,
		`{"name":"status_light","value":false}`,
		`{"name":"flip","value":true}`,
		`{"name":"logo","value":false}`,
	} {
		res, out := h.post("/cameras/cam/settings", "application/json", body)
		if res.StatusCode != 501 || !strings.Contains(out, "not_supported") {
			t.Errorf("%s: %d %s", body, res.StatusCode, out)
		}
	}
	if got := s.sent(); len(got) != 0 {
		t.Errorf("sent %d frames over the session: %x", len(got), got)
	}
}

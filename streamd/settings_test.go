package main

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestParseSetting(t *testing.T) {
	good := map[string]settingRequest{
		`{"name":"night_vision","value":"auto"}`:   {"night_vision", "auto"},
		`{"name":"night_vision","value":"on"}`:     {"night_vision", "on"},
		`{"name":"night_vision","value":"off"}`:    {"night_vision", "off"},
		`{"name":"status_light","value":true}`:     {"status_light", true},
		`{"name":"flip","value":false}`:            {"flip", false},
		`{"value":true,"name":"logo"}`:             {"logo", true},
		` {"name":"logo","value": false } ` + "\n": {"logo", false},
	}
	for body, want := range good {
		got, err := parseSetting(strings.NewReader(body))
		if err != nil || got != want {
			t.Errorf("%s: %+v %v, want %+v", body, got, err, want)
		}
	}
	for _, body := range []string{
		``, `{}`, `null`, `[]`, `{"name":"flip"}`, `{"value":true}`, `{"name":"flip","value":null}`,
		`{"name":"flip","value":"true"}`, `{"name":"flip","value":1}`, `{"name":"night_vision","value":"dim"}`,
		`{"name":"night_vision","value":"AUTO"}`, `{"name":"night_vision","value":true}`, `{"name":"spotlight","value":true}`,
		`{"name":"FLIP","value":true}`, `{"name":"flip","value":true,"extra":1}`, `{"name":"flip","value":true}{}`,
		`{"name":["flip"],"value":true}`, `{"name":"flip","value":true}]`,
	} {
		if got, err := parseSetting(strings.NewReader(body)); err == nil {
			t.Errorf("%s accepted: %+v", body, got)
		}
	}
}

func TestSourceSettings(t *testing.T) {
	for src, want := range map[string]string{
		"demo:front-door?settings=night_vision,flip":            "flip night_vision",
		"demo:front-door?ptz=true&settings=logo":                "logo",
		"demo:front-door?settings=status_light,spotlight,,FLIP": "status_light",
		"demo:front-door":                                                  "",
		"demo:front-door?settings=":                                        "",
		"demo:front-door?settings=flip&settings=logo":                      "",
		wyzeURL("192.0.2.7", "settings", "night_vision,status_light,flip"): "flip night_vision status_light",
		wyzeURL("192.0.2.7"):                                               "",
	} {
		got := sourceSettings(src)
		var names []string
		for _, n := range []string{"flip", "logo", "night_vision", "status_light"} {
			if got[n] {
				names = append(names, n)
			}
		}
		if strings.Join(names, " ") != want || len(got) != len(names) {
			t.Errorf("%s: %v, want %q", src, got, want)
		}
	}
}

// inProcess runs a Server behind httptest, so a test can look at a demo
// camera's kept values, which GET /status does not report.
func inProcess(t *testing.T, logs *bytes.Buffer) (*Server, func(path, body string) (int, string)) {
	t.Helper()
	srv := NewServer(NewLogger(logs), testDemoDir)
	srv.auth.Set(testToken)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		ts.Close()
		srv.Close()
	})
	post := func(path, body string) (int, string) {
		req, _ := http.NewRequest("POST", ts.URL+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+testToken)
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("POST %s: %v", path, err)
		}
		defer res.Body.Close()
		var out bytes.Buffer
		_, _ = out.ReadFrom(res.Body)
		return res.StatusCode, out.String()
	}
	return srv, post
}

// Done when: a demo camera keeps each value it is sent, and the value
// survives a restart, a quality switch and a resent camera list.
func TestSettingsDemoKeepsValues(t *testing.T) {
	var logs bytes.Buffer
	srv, post := inProcess(t, &logs)
	list := []CameraConfig{
		{ID: "cam", Source: "demo:front-door?settings=night_vision,status_light,flip,logo", Path: "demo"},
		{ID: "plain", Source: "demo:front-door", Path: "demo"},
	}
	srv.SetCameras(list)
	for _, body := range []string{
		`{"name":"night_vision","value":"on"}`,
		`{"name":"status_light","value":false}`,
		`{"name":"flip","value":true}`,
		`{"name":"logo","value":false}`,
	} {
		if code, out := post("/cameras/cam/settings", body); code != 204 {
			t.Fatalf("%s: %d %s", body, code, out)
		}
	}
	want := map[string]any{"night_vision": "on", "status_light": false, "flip": true, "logo": false}
	kept := func(when string) {
		t.Helper()
		srv.mu.RLock()
		got := srv.cameras["cam"].demoSettings
		srv.mu.RUnlock()
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%s: %v, want %v", when, got, want)
		}
	}
	kept("after the writes")

	post("/cameras/cam/restart", "")
	kept("after a restart")
	post("/cameras/cam/quality", `{"quality":"sd"}`)
	kept("after a quality switch")
	srv.SetCameras(list)
	kept("after the list is resent")

	// A bad body is 400 and changes nothing; a setting the source does not list is 501.
	for body, code := range map[string]int{
		`{"name":"night_vision","value":"dim"}`: 400,
		`{"name":"flip","value":"yes"}`:         400,
		`nope`:                                  400,
	} {
		if got, out := post("/cameras/cam/settings", body); got != code || !strings.Contains(out, "bad_request") {
			t.Errorf("%s: %d %s", body, got, out)
		}
	}
	kept("after bad bodies")
	if code, out := post("/cameras/plain/settings", `{"name":"flip","value":true}`); code != 501 || !strings.Contains(out, "not_supported") {
		t.Errorf("unlisted: %d %s", code, out)
	}
	if code, _ := post("/cameras/nope/settings", `{"name":"flip","value":true}`); code != 404 {
		t.Errorf("unknown id: %d", code)
	}

	// Nothing about a setting reaches the log.
	for _, word := range []string{"setting", "night_vision", "status_light", "flip", "logo"} {
		if strings.Contains(logs.String(), word) {
			t.Errorf("logs mention %q:\n%s", word, logs.String())
		}
	}
}

// Done when: a setting the source does not list, or one with no Wyze frame
// yet, answers 501; so does a refused source; an unknown id is 404.
func TestSettingsNotSupported(t *testing.T) {
	stubWyze(t)
	h := startDemo(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{
		{ID: "demo", Source: "demo:front-door?settings=flip"},
		{ID: "wyze", Source: wyzeURL("192.0.2.7", "settings", "night_vision,status_light,flip,logo")},
		{ID: "refused", Source: "rtsp://192.0.2.9/stream?settings=flip"},
	}})
	h.waitFor("wyze", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	for _, tc := range []struct{ id, body string }{
		{"demo", `{"name":"logo","value":true}`},
		{"wyze", `{"name":"flip","value":true}`}, // listed, but no Wyze frame yet
		{"wyze", `{"name":"night_vision","value":"auto"}`},
		{"refused", `{"name":"flip","value":true}`},
	} {
		res, body := h.post("/cameras/"+tc.id+"/settings", "application/json", tc.body)
		if res.StatusCode != 501 || !strings.Contains(body, "not_supported") {
			t.Errorf("%s %s: %d %s", tc.id, tc.body, res.StatusCode, body)
		}
	}
	if res, _ := h.post("/cameras/nope/settings", "application/json", `{"name":"flip","value":true}`); res.StatusCode != 404 {
		t.Errorf("unknown id: %d", res.StatusCode)
	}
}

// withFrame gives one setting a Wyze frame for the test. Call it before
// starting the server, so its handlers never race the table.
func withFrame(t *testing.T, name string) []byte {
	t.Helper()
	frame := hlFrame(0xfff0, []byte(name))
	old, had := wyzeSettingFrames[name]
	wyzeSettingFrames[name] = func(v any) []byte {
		if b, ok := v.(bool); ok && b {
			return append(append([]byte(nil), frame...), 1)
		}
		return append(append([]byte(nil), frame...), 0)
	}
	t.Cleanup(func() {
		if had {
			wyzeSettingFrames[name] = old
		} else {
			delete(wyzeSettingFrames, name)
		}
	})
	return frame
}

// Done when: a Wyze setting with a frame goes over the open session (the
// one pan and tilt use), a failed write answers 502 with a fixed message,
// and nothing about the camera or the setting reaches the logs.
func TestSettingsWyzeSendsFrames(t *testing.T) {
	frame := withFrame(t, "status_light")
	session := stubWyze(t)
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "cam", Source: wyzeURL("192.0.2.7", "ptz", "true", "settings", "status_light"), Path: "tutk"}}})
	s := session()
	h.waitFor("cam", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })

	if res, body := h.post("/cameras/cam/settings", "application/json", `{"name":"status_light","value":true}`); res.StatusCode != 204 {
		t.Fatalf("set: %d %s", res.StatusCode, body)
	}
	// Pan and settings share the one session.
	if res, body := h.post("/cameras/cam/ptz", "application/json", `{"home":true}`); res.StatusCode != 204 {
		t.Fatalf("ptz: %d %s", res.StatusCode, body)
	}
	got := s.sent()
	if len(got) != 2 || !bytes.Equal(got[0], append(append([]byte(nil), frame...), 1)) || !bytes.Equal(got[1], kCommand(ptzRequest{Home: true})) {
		t.Fatalf("frames: %x", got)
	}
	// A bad body or an unlisted setting sends nothing.
	h.post("/cameras/cam/settings", "application/json", `{"name":"status_light","value":"on"}`)
	h.post("/cameras/cam/settings", "application/json", `{"name":"flip","value":true}`)
	if n := len(s.sent()); n != 2 {
		t.Errorf("sent %d frames", n)
	}

	s.mu.Lock()
	s.fail = errors.New("write udp 192.0.2.7:32761: " + testENR)
	s.mu.Unlock()
	if res, body := h.post("/cameras/cam/settings", "application/json", `{"name":"status_light","value":false}`); res.StatusCode != 502 || strings.Contains(body, testENR) || !strings.Contains(body, "stream_error") {
		t.Errorf("failed write: %d %s", res.StatusCode, body)
	}

	logs := h.stderr.String()
	if found := secretsIn(logs, "192.0.2.7"); len(found) > 0 {
		t.Errorf("logs contain %q:\n%s", found, logs)
	}
	if strings.Contains(logs, "status_light") || strings.Contains(logs, "setting") || strings.Contains(logs, hex.EncodeToString(frame)) {
		t.Errorf("logs mention the setting:\n%s", logs)
	}
}

// Done when: a Wyze camera with no open session answers 409 not_connected.
func TestSettingsWyzeNotConnected(t *testing.T) {
	withFrame(t, "flip")
	setDialer(t, func(string) (wyzeProducer, error) {
		return nil, fmt.Errorf("wyze: connect failed: %w", errors.New("discovery timeout"))
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "cam", Source: wyzeURL("192.0.2.7", "settings", "flip")}}})
	h.waitFor("cam", 3*time.Second, func(c CameraStatus) bool { return c.State == "offline" })
	if res, body := h.post("/cameras/cam/settings", "application/json", `{"name":"flip","value":true}`); res.StatusCode != 409 || !strings.Contains(body, "not_connected") {
		t.Errorf("offline: %d %s", res.StatusCode, body)
	}
}

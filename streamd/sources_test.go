package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestSourceAllowlist(t *testing.T) {
	if _, err := checkSource("demo:front-door"); err != nil {
		t.Errorf("demo refused: %v", err)
	}
	if _, err := checkSource("DEMO://front"); err != nil {
		t.Errorf("scheme case: %v", err)
	}
	if s, err := checkSource("Wyze://192.0.2.7?uid=X"); err != nil || s != "wyze" {
		t.Errorf("wyze refused: %s %v", s, err)
	}
	refused := []string{
		"exec:ffmpeg -i x", "ffmpeg:rtsp://x", "echo:/bin/sh", "expr:let x", "ngrok:x",
		"pinggy:x", "webtorrent:x", "EXEC:x",
		// Not listed yet, so refused too.
		"rtsp://cam/1", "http://x", "tapo://x",
	}
	for _, src := range refused {
		_, err := checkSource(src)
		if err != errSchemeRefused {
			t.Errorf("%q: %v", src, err)
		}
	}
	for _, src := range []string{"", "front-door", ":x", "1x:y", "/dev/video0"} {
		if _, err := checkSource(src); err != errNoScheme {
			t.Errorf("%q: %v", src, err)
		}
	}
	for s := range deniedSchemes {
		if allowedSchemes[s] {
			t.Errorf("%s is both denied and allowed", s)
		}
	}
}

// Source URLs carry camera keys: nothing the server logs may contain one,
// whether the source was accepted or refused.
func TestNoSourceInLogs(t *testing.T) {
	h := start(t)
	h.hello()
	secret := "SECRET-ENR-1234"
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{
		{ID: "a", Source: "demo:clip?enr=" + secret},
		{ID: "b", Source: "wyze://10.0.0.9?uid=X&enr=" + secret + "&mac=AABB"},
		{ID: "c", Source: "exec:" + secret},
		{ID: "", Source: "demo:" + secret},
	}})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), `"event":"cameras"`) })
	h.stdin.Write([]byte(`{"type":"cameras","cameras":[{"id":"d","source":"` + secret + "\n"))
	h.stdin.Close()
	h.wait(3e9)
	logs := h.stderr.String()
	for _, bad := range []string{secret, "10.0.0.9", "AABB", "wyze://", "demo:", testToken} {
		if strings.Contains(logs, bad) {
			t.Errorf("logs contain %q:\n%s", bad, logs)
		}
	}
	if !strings.Contains(logs, `"camera":"b"`) || !strings.Contains(logs, "source_refused") {
		t.Errorf("refusal not logged by camera id:\n%s", logs)
	}
}

func TestLoggerScrubsURLs(t *testing.T) {
	var buf bytes.Buffer
	NewLogger(&buf).Warn("x", Entry{Msg: "failed wyze://1.2.3.4?enr=k and demo:clip at 127.0.0.1:80 ok"})
	out := buf.String()
	if strings.Contains(out, "enr") || strings.Contains(out, "demo:clip") || !strings.Contains(out, "127.0.0.1:80") {
		t.Errorf("scrub: %s", out)
	}
}

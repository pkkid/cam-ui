package main

import (
	"net"
	"strings"
	"testing"
	"time"
)

// Done when (M6): the window's answer for a camera on a kvs: source with
// STUN and TURN servers carries loopback host candidates only: nothing
// from the brand's ICE servers (no server-reflexive or relay candidate, no
// TURN address) and no planted signaling or ICE value. The renderer leg
// stays loopback whatever the camera leg uses.
func TestKVSViewerAnswerLoopbackOnly(t *testing.T) {
	h := startDev(t)
	f := newFakeKVS(t, "")
	kvsCameras(h, f.source(time.Now().Add(time.Hour)))
	h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return true })

	v := newViewer(t, h, "k")
	v.frames(3, 5*time.Second)

	lines := []string{}
	for _, l := range strings.Split(v.answer, "\n") {
		if l = strings.TrimSpace(l); strings.HasPrefix(l, "a=candidate:") {
			lines = append(lines, l)
		}
	}
	if len(lines) == 0 {
		t.Fatalf("answer has no candidates:\n%s", v.answer)
	}
	for _, l := range lines {
		fs := strings.Fields(strings.TrimPrefix(l, "a="))
		if len(fs) < 8 || fs[6] != "typ" {
			t.Errorf("unexpected candidate %q", l)
			continue
		}
		if ip := net.ParseIP(fs[4]); ip == nil || !ip.IsLoopback() {
			t.Errorf("non-loopback candidate %q", l)
		}
		if fs[7] != "host" {
			t.Errorf("candidate from an ICE server %q", l)
		}
		if fs[5] == "9" {
			t.Errorf("candidate on the source's TURN port %q", l)
		}
	}
	host := strings.TrimPrefix(f.srv.URL, "http://")
	for _, s := range []string{kvsSecretSig, kvsSecretUser, kvsSecretPass, kvsClient, host, "X-Amz", "turn:", "stun:"} {
		if strings.Contains(v.answer, s) {
			t.Errorf("answer contains %q", s)
		}
	}
}

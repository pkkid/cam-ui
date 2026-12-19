package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264"
	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk"
	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk/dtls"
)

// Invented values; tests check that none of them is ever logged.
const (
	testUID   = "TESTUID0123456789ABC"
	testENR   = "TestEnrSecret+/=42"
	testMAC   = "D03F27A1B2C3"
	testModel = "WYZE_CAKP2JFUS"
)

// No test broadcasts on a real interface: a LAN search goes nowhere unless
// a test points it at loopback (searchAt).
func init() {
	none := func() ([]dtls.SearchTarget, error) { return nil, nil }
	searchTargets.Store(&none)
}

// searchAt points LAN searches at one loopback address for the rest of the
// test, as if it were the only interface's broadcast address.
func searchAt(t *testing.T, addr *net.UDPAddr) {
	_, lo, _ := net.ParseCIDR("127.0.0.0/8")
	f := func() ([]dtls.SearchTarget, error) { return []dtls.SearchTarget{{Addr: addr, Net: lo}}, nil }
	old := searchTargets.Swap(&f)
	t.Cleanup(func() { searchTargets.Store(old) })
}

func wyzeURL(host string, extra ...string) string {
	q := url.Values{"uid": {testUID}, "enr": {testENR}, "mac": {testMAC}, "model": {testModel}, "dtls": {"true"}}
	for i := 0; i+1 < len(extra); i += 2 {
		q.Set(extra[i], extra[i+1])
	}
	return "wyze://" + host + "?" + q.Encode()
}

// secretsIn lists the parts of a Wyze source found in text.
func secretsIn(text string, host string) []string {
	var found []string
	for _, s := range []string{testUID, testENR, url.QueryEscape(testENR), testMAC, testModel, "wyze://", host, "enr=", "uid="} {
		if s != "" && strings.Contains(text, s) {
			found = append(found, s)
		}
	}
	return found
}

func TestParseWyzeSource(t *testing.T) {
	good := []string{
		wyzeURL("192.168.1.20"),
		wyzeURL("10.0.0.5:32761"),
		"WYZE://192.168.1.20/?uid=" + testUID + "&enr=" + url.QueryEscape(testENR) + "&mac=d03f27a1b2c3&dtls=true",
		wyzeURL("192.168.1.20", "verbose", "true", "subtype", "sd"), // extras are dropped
	}
	for _, src := range good {
		w, err := parseWyzeSource(src)
		if err != nil {
			t.Errorf("%q refused: %v", src, err)
			continue
		}
		for _, q := range []string{"hd", "sd"} {
			u, err := url.Parse(w.url(q))
			if err != nil || u.Scheme != "wyze" {
				t.Fatalf("rebuilt %q: %v", w.url(q), err)
			}
			v := u.Query()
			if v.Get("verbose") != "" || v.Get("subtype") != q || v.Get("dtls") != "true" || v.Get("uid") != testUID || v.Get("enr") != testENR {
				t.Errorf("rebuilt %q at %s", w.url(q), q)
			}
		}
	}

	malformed := []string{
		"wyze:192.168.1.20",
		"wyze://cam.local?uid=" + testUID + "&enr=x&mac=" + testMAC + "&dtls=true",
		"wyze://localhost?uid=" + testUID + "&enr=x&mac=" + testMAC + "&dtls=true",
		wyzeURL("[::1]:32761"),
		wyzeURL("0.0.0.0"),
		wyzeURL("224.0.0.1"),
		wyzeURL("255.255.255.255"),
		wyzeURL("192.168.1.20:0"),
		wyzeURL("192.168.1.20:70000"),
		wyzeURL("192.168.1.20:"),
		wyzeURL("user@192.168.1.20"),
		"wyze://192.168.1.20/path?uid=" + testUID + "&enr=x&mac=" + testMAC + "&dtls=true",
		wyzeURL("192.168.1.20") + "#frag",
		"wyze://192.168.1.20?enr=x&mac=" + testMAC + "&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&mac=" + testMAC + "&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&uid=OTHER&enr=x&mac=" + testMAC + "&dtls=true",
		"wyze://192.168.1.20?uid=bad-uid&enr=x&mac=" + testMAC + "&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=a%20b&mac=" + testMAC + "&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=nothex&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=A..........B&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=D0:3F:27:A1:B2&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=D0:3F:27:A1:B2:C3&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=" + testMAC + "&model=a/b&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=" + testMAC + "&dtls=true&dtls=true",
		"wyze://192.168.1.20?uid=" + testUID + "&enr=%zz&mac=" + testMAC + "&dtls=true",
	}
	for _, src := range malformed {
		_, err := parseWyzeSource(src)
		if err != errWyzeSource {
			t.Errorf("%q: %v, want malformed", src, err)
		}
	}
	for _, src := range []string{
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=" + testMAC,
		"wyze://192.168.1.20?uid=" + testUID + "&enr=x&mac=" + testMAC + "&dtls=false",
	} {
		if _, err := parseWyzeSource(src); err != errWyzeNoDTLS {
			t.Errorf("%q: %v, want no DTLS", src, err)
		}
	}
}

type timeoutErr struct{}

func (timeoutErr) Error() string   { return "i/o timeout" }
func (timeoutErr) Timeout() bool   { return true }
func (timeoutErr) Temporary() bool { return true }

// The error texts are go2rtc v1.10.0's (pkg/wyze/client.go,
// pkg/tutk/dtls/conn_dtls.go).
func TestClassifyWyze(t *testing.T) {
	if classifyWyze(fmt.Errorf("wyze: probe: %w", io.EOF)) != errWyzeProbe {
		t.Fatal("media probe reported as address failure")
	}
	cases := map[string]error{
		codeUnsupported: errors.New("wyze: only DTLS cameras are supported"),
		codeTimeout:     fmt.Errorf("wyze: connect failed: %w", errors.New("discovery timeout")),
		codeAuth:        fmt.Errorf("wyze: connect failed: %w", fmt.Errorf("dtls: client handshake failed: %w", context.DeadlineExceeded)),
		"stream_error":  errors.New("something new"),
	}
	for want, err := range cases {
		if got := errorCode(classifyWyze(err)); got != want {
			t.Errorf("%v: %s, want %s", err, got, want)
		}
	}
	for _, s := range []string{"wyze: av login failed: x", "wyze: K10001 failed: x", "wyze: K10002 failed: x", "wyze: K10003 parse failed: x"} {
		if got := errorCode(classifyWyze(errors.New(s))); got != codeAuth {
			t.Errorf("%s: %s", s, got)
		}
	}
	for _, err := range []error{fmt.Errorf("wyze: probe: %w", io.EOF), fmt.Errorf("wyze: connect failed: %w", timeoutErr{}), fmt.Errorf("wyze: search failed: %w", dtls.ErrSearchTimeout)} {
		if got := errorCode(classifyWyze(err)); got != codeTimeout {
			t.Errorf("%v: %s", err, got)
		}
	}
	// The coded message is fixed: go2rtc's text (which may name the host)
	// never comes through.
	if msg := classifyWyze(errors.New("wyze: invalid URL: parse \"wyze://10.1.2.3?enr=k\"")).Error(); strings.Contains(msg, "10.1.2.3") {
		t.Errorf("message leaks: %s", msg)
	}
}

// tutkStub is a local UDP stand-in for a camera. Silent, it never answers
// (a camera that is not at that IP); otherwise it answers TUTK discovery
// and the session request, then ignores the DTLS handshake (a camera that
// refuses the keys it was given).
func tutkStub(t *testing.T, silent bool) string {
	t.Helper()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	go func() {
		buf := make([]byte, 2048)
		for {
			n, addr, err := conn.ReadFromUDP(buf)
			if err != nil {
				return
			}
			if silent || n < 16 {
				continue
			}
			var res uint16
			switch binary.LittleEndian.Uint16(tutk.ReverseTransCodeBlob(buf[:n])[8:]) {
			case 0x0601: // discovery request
				res = 0x0602
			case 0x0402: // session request
				res = 0x0404
			default:
				continue
			}
			pkt := make([]byte, 16)
			copy(pkt, "\x04\x02\x1a\x02")
			binary.LittleEndian.PutUint16(pkt[8:], res)
			_, _ = conn.WriteToUDP(tutk.TransCodeBlob(pkt), addr)
		}
	}()
	return conn.LocalAddr().String()
}

// captureStdout sends os.Stdout to a buffer for the rest of the test, to
// prove go2rtc prints nothing (it prints the host and UID when verbose).
func captureStdout(t *testing.T) func() string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stdout
	os.Stdout = w
	var buf strings.Builder
	copied := make(chan struct{})
	go func() { _, _ = io.Copy(&buf, r); close(copied) }()
	restore := sync.OnceFunc(func() { os.Stdout = old; w.Close(); <-copied })
	t.Cleanup(restore)
	return func() string { restore(); return buf.String() }
}

// Done when: connect failures against a local stub map to the right
// lastError codes, and no part of the URL reaches stderr or stdout.
func TestWyzeConnectFailures(t *testing.T) {
	stdout := captureStdout(t)
	silent, refusing := tutkStub(t, true), tutkStub(t, false)
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{
		{ID: "gone", Source: wyzeURL(silent, "verbose", "true"), Path: "tutk", Quality: "hd"},
		{ID: "badkey", Source: wyzeURL(refusing, "verbose", "true"), Path: "tutk", Quality: "sd"},
	}})
	if c := h.camera("gone"); c.State != "connecting" {
		t.Errorf("gone starts %+v", c)
	}
	failed := func(c CameraStatus) bool { return c.State != "connecting" }
	gone := h.waitFor("gone", 15*time.Second, failed)
	badkey := h.waitFor("badkey", 15*time.Second, failed)
	if gone.State != "offline" || gone.LastError == nil || gone.LastError.Code != codeTimeout {
		t.Errorf("gone: %+v %+v", gone, gone.LastError)
	}
	if badkey.State != "offline" || badkey.LastError == nil || badkey.LastError.Code != codeAuth {
		t.Errorf("badkey: %+v %+v", badkey, badkey.LastError)
	}
	_, raw := h.status()
	logs := h.stderr.String()
	for name, text := range map[string]string{"stderr": logs, "stdout": stdout(), "status": raw} {
		for _, host := range []string{silent, refusing} {
			if found := secretsIn(text, host); len(found) > 0 {
				t.Errorf("%s contains %q:\n%s", name, found, text)
			}
		}
	}
	for _, want := range []string{`"camera":"gone","code":"timeout"`, `"camera":"badkey","code":"auth"`} {
		if !strings.Contains(logs, want) {
			t.Errorf("no %s in logs:\n%s", want, logs)
		}
	}
}

// Done when: a malformed wyze:// camera is refused (unsupported, with a
// stream_error), one without DTLS is unsupported, and neither is logged.
func TestWyzeRefused(t *testing.T) {
	dials := fakeWyze(t, nil)
	h := start(t)
	h.hello()
	bad := "wyze://192.0.2.7?uid=" + testUID + "&enr=" + url.QueryEscape(testENR) + "&mac=" + testMAC + "&model=" + testModel + "&dtls=true&uid=" + testUID
	nodtls := "wyze://192.0.2.7?uid=" + testUID + "&enr=" + url.QueryEscape(testENR) + "&mac=" + testMAC + "&model=" + testModel
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{
		{ID: "bad", Source: bad}, {ID: "old", Source: nodtls},
	}})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), `"event":"cameras"`) })
	if c := h.camera("bad"); c.State != "unsupported" || c.LastError == nil || c.LastError.Code != "stream_error" {
		t.Errorf("bad: %+v", c)
	}
	if c := h.camera("old"); c.State != "unsupported" || c.LastError == nil || c.LastError.Code != codeUnsupported {
		t.Errorf("old: %+v", c)
	}
	if res, body := h.post("/cameras/bad/restart", "application/json", ""); res.StatusCode != 501 {
		t.Errorf("restart refused camera: %d %s", res.StatusCode, body)
	}
	if n := len(dials()); n != 0 {
		t.Errorf("dialed %d times", n)
	}
	if found := secretsIn(h.stderr.String(), "192.0.2.7"); len(found) > 0 {
		t.Errorf("logs contain %q:\n%s", found, h.stderr)
	}
}

// fakeProducer plays a demo clip as a Wyze producer would: one AVCC frame
// per packet into the track go2rtc hands out, 90 kHz timestamps from 0.
type fakeProducer struct {
	medias []*core.Media
	clip   *clip
	mu     sync.Mutex
	track  *core.Receiver
	stop   chan struct{}
	once   sync.Once
	// videoFrames > 0: only that many video frames, then the session runs on
	// without video, as when a camera keeps sending only audio.
	videoFrames int
}

func (p *fakeProducer) GetMedias() []*core.Media { return p.medias }

func (p *fakeProducer) GetTrack(media *core.Media, codec *core.Codec) (*core.Receiver, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.track = core.NewReceiver(media, codec)
	return p.track, nil
}

func (p *fakeProducer) Start() error {
	tick := time.NewTicker(time.Second / demoFPS)
	defer tick.Stop()
	for n := 0; ; n++ {
		select {
		case <-p.stop:
			return io.EOF
		case <-tick.C:
		}
		p.mu.Lock()
		tr := p.track
		p.mu.Unlock()
		if tr != nil && (p.videoFrames == 0 || n < p.videoFrames) {
			tr.Input(&rtp.Packet{Header: rtp.Header{SequenceNumber: uint16(n), Timestamp: uint32(n) * demoTicks}, Payload: p.clip.frames[n%len(p.clip.frames)]})
		}
	}
}

func (p *fakeProducer) Stop() error { p.once.Do(func() { close(p.stop) }); return nil }

// setDialer swaps the Wyze dialer for the rest of the test.
func setDialer(t *testing.T, d wyzeDialer) {
	old := dialWyze.Swap(&d)
	t.Cleanup(func() { dialWyze.Store(old) })
}

// fakeWyze swaps the dialer for one that plays demo clips (HD or SD by
// the URL's subtype), or answers with the next of fails while any are
// left. It returns the URLs dialed so far.
func fakeWyze(t *testing.T, fails []error, codec ...string) func() []string {
	t.Helper()
	var mu sync.Mutex
	var urls []string
	setDialer(t, func(raw string) (wyzeProducer, error) {
		mu.Lock()
		urls = append(urls, raw)
		var fail error
		if len(fails) > 0 {
			fail, fails = fails[0], fails[1:]
		}
		mu.Unlock()
		if fail != nil {
			return nil, fail
		}
		return newFakeProducer(raw, codec...)
	})
	return func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), urls...)
	}
}

// newFakeProducer plays the demo clip at the URL's subtype, in the codec
// given (H.264 by default).
func newFakeProducer(raw string, codec ...string) (wyzeProducer, error) {
	u, _ := url.Parse(raw)
	c, err := loadClip(testDemoDir, "front-door", u.Query().Get("subtype"))
	if err != nil {
		return nil, err
	}
	vc := c.codec
	if len(codec) > 0 {
		vc = &core.Codec{Name: codec[0], ClockRate: 90000}
	}
	return &fakeProducer{
		medias: []*core.Media{{Kind: core.KindVideo, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{vc}}},
		clip:   c, stop: make(chan struct{}),
	}, nil
}

// Done when: a wyze:// camera is accepted and plays into the same receiver
// and WebRTC path as demo, at HD and SD, with nothing of its URL logged.
func TestWyzePlays(t *testing.T) {
	dials := fakeWyze(t, nil)
	src := wyzeURL("192.0.2.7", "verbose", "true")
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: src, Path: "tutk", Quality: "hd"}}})
	c := h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	if *c.Codec != "h264" || *c.Width != 1280 || *c.Height != 720 || c.LastError != nil || *c.Path != "tutk" || c.Route == nil || *c.Route != "lan" {
		t.Errorf("live: %+v", c)
	}
	c = h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.Kbps != nil && c.FPS != nil })
	if c.Input == nil || c.Input.Keyframes == 0 {
		t.Errorf("missing source diagnostics: %+v", c.Input)
	}
	if *c.FPS < 13 || *c.FPS > 17 || *c.Kbps < 400 {
		t.Errorf("measured fps %v kbps %v", *c.FPS, *c.Kbps)
	}

	v := newViewer(t, h, "w")
	stamps, _ := v.frames(10, 5*time.Second)
	for i := 1; i < len(stamps); i++ {
		if d := stamps[i] - stamps[i-1]; d != demoTicks {
			t.Errorf("frame %d: timestamp step %d", i, d)
			break
		}
	}

	// A quality switch redials at SD; the viewer stays on and frames carry on.
	if res, body := h.post("/cameras/w/quality", "application/json", `{"quality":"sd"}`); res.StatusCode != 204 {
		t.Fatalf("quality: %d %s", res.StatusCode, body)
	}
	h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" && c.Width != nil && *c.Width == 640 })
	before := v.count()
	h.eventually(func() bool { return v.count() > before+5 })
	if c := h.camera("w"); c.Viewers != 1 {
		t.Errorf("viewers after switch: %d", c.Viewers)
	}

	got := dials()
	if len(got) != 2 {
		t.Fatalf("dials: %d", len(got))
	}
	for i, want := range []string{"hd", "sd"} {
		u, _ := url.Parse(got[i])
		if q := u.Query(); q.Get("subtype") != want || q.Get("verbose") != "" || u.Host != "192.0.2.7" {
			t.Errorf("dial %d: subtype %q verbose %q host %q", i, q.Get("subtype"), q.Get("verbose"), u.Host)
		}
	}
	if found := secretsIn(h.stderr.String(), "192.0.2.7"); len(found) > 0 {
		t.Errorf("logs contain %q:\n%s", found, h.stderr)
	}
}

// A camera that streams something other than H.264 is unsupported, and a
// failed camera plays once restarted.
func TestWyzeCodecAndRestart(t *testing.T) {
	fakeWyze(t, []error{nil}, core.CodecH265)
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL("192.0.2.7")}}})
	c := h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State != "connecting" })
	if c.State != "unsupported" || c.LastError == nil || c.LastError.Code != codeUnsupported {
		t.Errorf("h265: %+v", c)
	}

	fakeWyze(t, []error{fmt.Errorf("wyze: connect failed: %w", errors.New("discovery timeout"))})
	if res, _ := h.post("/cameras/w/restart", "application/json", ""); res.StatusCode != 204 {
		t.Fatalf("restart: %d", res.StatusCode)
	}
	c = h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "offline" })
	if c.LastError == nil || c.LastError.Code != codeTimeout {
		t.Errorf("timeout: %+v", c)
	}
	if res, _ := h.post("/cameras/w/restart", "application/json", ""); res.StatusCode != 204 {
		t.Fatalf("restart: %d", res.StatusCode)
	}
	h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" && c.LastError == nil })
}

// A camera dropped while it is still dialing leaves no player behind and
// its late result changes nothing.
func TestWyzeDroppedWhileDialing(t *testing.T) {
	release := make(chan struct{})
	setDialer(t, func(string) (wyzeProducer, error) { <-release; return nil, errors.New("discovery timeout") })
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL("192.0.2.7")}}})
	h.waitFor("w", time.Second, func(c CameraStatus) bool { return c.State == "connecting" })
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{}})
	h.eventually(func() bool { return strings.Count(h.stderr.String(), `"event":"cameras"`) == 2 })
	close(release)
	time.Sleep(100 * time.Millisecond)
	if s, raw := h.status(); len(s.Cameras) != 0 {
		t.Errorf("status: %s", raw)
	}
	if strings.Contains(h.stderr.String(), `"event":"stream_error"`) {
		t.Errorf("late dial result logged:\n%s", h.stderr)
	}
}

// A bare IDR gets the active producer's SPS and PPS, so a viewer attached
// before a quality switch never gets the other resolution's; frames that
// carry their own, and other frames, pass unchanged.
func TestWithParams(t *testing.T) {
	sd, err := loadClip(testDemoDir, "front-door", "sd")
	if err != nil {
		t.Fatal(err)
	}
	ps := h264.JoinNALU(h264.GetParameterSet(sd.codec.FmtpLine))
	full := sd.frames[0]
	var idr []byte
	for _, nalu := range h264.SplitNALU(full) {
		if h264.NALUType(nalu) == h264.NALUTypeIFrame {
			idr = h264.JoinNALU(nalu[4:])
		}
	}
	if len(ps) == 0 || idr == nil {
		t.Fatal("clip has no parameter sets or IDR")
	}
	got := withParams(idr, ps)
	if types := h264.NALUTypes(got); len(types) != 3 || types[0] != h264.NALUTypeSPS || types[2] != h264.NALUTypeIFrame {
		t.Errorf("bare IDR became %v", types)
	}
	sps, _ := h264.GetParameterSet(sd.codec.FmtpLine)
	if s := h264.DecodeSPS(got[4 : 4+len(sps)]); s == nil || s.Width() != 640 {
		t.Errorf("prepended SPS is not the SD one")
	}
	if got := withParams(full, ps); !bytes.Equal(got, full) {
		t.Errorf("keyframe with its own SPS changed")
	}
	if p := sd.frames[1]; !bytes.Equal(withParams(p, ps), p) {
		t.Errorf("P-frame changed")
	}
}

// A producer that ends at once leaves the camera failed, never live: the
// probe alone does not establish playback.
func TestWyzeNoVideoNeverLive(t *testing.T) {
	setDialer(t, func(string) (wyzeProducer, error) {
		c, err := loadClip(testDemoDir, "front-door", "hd")
		if err != nil {
			return nil, err
		}
		p := &fakeProducer{medias: []*core.Media{{Kind: core.KindVideo, Codecs: []*core.Codec{c.codec}}}, clip: c, stop: make(chan struct{})}
		p.Stop()
		return p, nil
	})
	h := start(t)
	h.hello()
	for i := 0; i < 20; i++ {
		id := fmt.Sprintf("w%d", i)
		h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: id, Source: wyzeURL("192.0.2.7")}}})
		c := h.waitFor(id, 3*time.Second, func(c CameraStatus) bool { return c.LastError != nil })
		if c.State != "offline" || c.LastError == nil || c.LastError.Code != codeTimeout {
			t.Fatalf("round %d: %+v", i, c)
		}
		if c.LastError.Cause != "media_probe" {
			t.Fatal("reported a stall without any video")
		}
		logs := h.stderr.String()
		live, failed := `"event":"live","camera":"`+id+`"`, `"event":"stream_error","camera":"`+id+`"`
		if strings.Contains(logs, live) || strings.Count(logs, failed) != 1 {
			t.Fatalf("round %d: unexpected playback status:\n%s", i, logs)
		}
	}
}

// The Wyze producer returns a read deadline without closing the DTLS
// session. Model the same read loop and keep the original track and clock.
type gapProducer struct {
	*fakeProducer
	reads  atomic.Int32
	frame  int
	gap    chan struct{}
	resume bool
}

func (p *gapProducer) Start() error {
	read := p.reads.Add(1)
	tick := time.NewTicker(time.Second / demoFPS)
	defer tick.Stop()
	for {
		if p.frame == demoFPS {
			if read == 1 {
				close(p.gap)
				if !p.resume {
					return os.ErrDeadlineExceeded
				}
				select {
				case <-p.stop:
					return io.EOF
				case <-time.After(core.ConnDeadline):
					return os.ErrDeadlineExceeded
				}
			}
			if !p.resume {
				return os.ErrDeadlineExceeded
			}
			select {
			case <-p.stop:
				return io.EOF
			case <-time.After(1300 * time.Millisecond):
			}
		}
		select {
		case <-p.stop:
			return io.EOF
		case <-tick.C:
			p.track.Input(&rtp.Packet{Header: rtp.Header{Timestamp: uint32(p.frame) * demoTicks}, Payload: p.clip.frames[p.frame%5]})
			p.frame++
		}
	}
}

func TestWyzeReadDeadline(t *testing.T) {
	for _, resume := range []bool{true, false} {
		t.Run(fmt.Sprintf("resume=%t", resume), func(t *testing.T) {
			src := wyzeURL("192.0.2.7", "subtype", "hd")
			prod, err := newFakeProducer(src)
			if err != nil {
				t.Fatal(err)
			}
			p := &gapProducer{fakeProducer: prod.(*fakeProducer), gap: make(chan struct{}), resume: resume}
			setDialer(t, func(string) (wyzeProducer, error) { return p, nil })
			h := start(t)
			h.hello()
			h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: src}}})
			h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
			v := newViewer(t, h, "w")
			v.frames(3, 3*time.Second)
			select {
			case <-p.gap:
			case <-time.After(2 * time.Second):
				t.Fatal("gap never started")
			}
			if !resume {
				c := h.waitFor("w", core.ConnDeadline+2*time.Second, func(c CameraStatus) bool { return c.State == "offline" })
				if c.LastError == nil || c.LastError.Cause != "video_stopped" || p.reads.Load() != 2 {
					t.Fatalf("expected one bounded read retry, got %d reads and %+v", p.reads.Load(), c.LastError)
				}
				return
			}
			time.Sleep(core.ConnDeadline + 300*time.Millisecond)
			if h.camera("w").State != "live" {
				t.Fatal("read deadline tore down the camera")
			}
			before := v.count()
			h.eventually(func() bool { return v.count() >= before+3 })
			if p.reads.Load() != 2 || h.camera("w").Viewers != 1 {
				t.Fatal("failed to resume the original reader")
			}
		})
	}
}

// A camera whose video stops while its session runs on (audio only) stops
// being live: it ends as timeout, and the log says so without the source.
func TestWyzeVideoStoppedNotLive(t *testing.T) {
	// Long enough that a slow -race machine still sees the camera live before it stops.
	old := videoStall.Swap(int64(time.Second))
	t.Cleanup(func() { videoStall.Store(old) })
	setDialer(t, func(string) (wyzeProducer, error) {
		c, err := loadClip(testDemoDir, "front-door", "hd")
		if err != nil {
			return nil, err
		}
		medias := []*core.Media{
			{Kind: core.KindVideo, Codecs: []*core.Codec{c.codec}},
			{Kind: core.KindAudio, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{{Name: core.CodecPCMA, ClockRate: 8000}}},
		}
		return &fakeProducer{medias: medias, clip: c, stop: make(chan struct{}), videoFrames: 5}, nil
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL("192.0.2.7")}}})
	h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	c := h.waitFor("w", 5*time.Second, func(c CameraStatus) bool { return c.State != "live" })
	if c.State != "offline" || c.LastError == nil || c.LastError.Code != codeTimeout || c.LastError.Cause != "video_stopped" || c.LastError.Message != errWyzeStopped.msg {
		t.Fatalf("after the video stopped: %+v", c)
	}
	if leaked := secretsIn(h.stderr.String(), "192.0.2.7"); len(leaked) > 0 {
		t.Errorf("log carries %v", leaked)
	}
}

// Restarts and quality switches while a dial is running never dial the
// same camera twice at once.
func TestWyzeDialsDoNotOverlap(t *testing.T) {
	var mu sync.Mutex
	var now, peak, calls int
	setDialer(t, func(string) (wyzeProducer, error) {
		mu.Lock()
		now, calls = now+1, calls+1
		peak = max(peak, now)
		mu.Unlock()
		time.Sleep(150 * time.Millisecond)
		mu.Lock()
		now--
		mu.Unlock()
		return nil, errors.New("discovery timeout")
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL("192.0.2.7"), Quality: "hd"}}})
	for _, q := range []string{"sd", "hd", "sd"} {
		if res, _ := h.post("/cameras/w/quality", "application/json", `{"quality":"`+q+`"}`); res.StatusCode != 204 {
			t.Fatalf("quality: %d", res.StatusCode)
		}
	}
	h.post("/cameras/w/restart", "application/json", "")
	// A new source for the same id, then the camera dropped and added back.
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL("192.0.2.8"), Quality: "hd"}}})
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{}})
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL("192.0.2.9"), Quality: "hd"}}})
	h.eventually(func() bool { return strings.Count(h.stderr.String(), `"event":"cameras"`) == 4 })
	h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "offline" })
	mu.Lock()
	defer mu.Unlock()
	if peak != 1 || calls == 0 {
		t.Errorf("peak concurrent dials %d over %d calls", peak, calls)
	}
}

// A refused camera resent at another quality stays refused as it was.
func TestRefusedCameraQualityChange(t *testing.T) {
	fakeWyze(t, nil)
	h := start(t)
	h.hello()
	nodtls := "wyze://192.0.2.7?uid=" + testUID + "&enr=x&mac=" + testMAC
	for _, q := range []string{"hd", "sd"} {
		h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "old", Source: nodtls, Quality: q}, {ID: "bad", Source: "exec:x", Quality: q}}})
	}
	h.eventually(func() bool { return strings.Count(h.stderr.String(), `"event":"cameras"`) == 2 })
	if c := h.camera("old"); c.State != "unsupported" || c.LastError.Code != codeUnsupported {
		t.Errorf("old: %+v %+v", c, c.LastError)
	}
	if c := h.camera("bad"); c.State != "unsupported" || c.LastError.Code != "stream_error" || c.LastError.Message != errSchemeRefused.Error() {
		t.Errorf("bad: %+v %+v", c, c.LastError)
	}
}

// setSearcher swaps the LAN searcher for the rest of the test.
func setSearcher(t *testing.T, f wyzeSearcher) {
	old := searchWyze.Swap(&f)
	t.Cleanup(func() { searchWyze.Store(old) })
}

// M6.9: a camera that does not answer at its reported IP is searched for
// once; found, it plays on the LAN route and later dials go straight to the
// found address. Neither address nor UID is logged.
func TestWyzeLANSearch(t *testing.T) {
	const stale, found = "192.0.2.7", "192.0.2.50:32761"
	var mu sync.Mutex
	var dials []string
	searches := 0
	setDialer(t, func(raw string) (wyzeProducer, error) {
		mu.Lock()
		dials = append(dials, raw)
		mu.Unlock()
		if u, _ := url.Parse(raw); u.Host == stale {
			return nil, fmt.Errorf("wyze: connect failed: %w", errors.New("discovery timeout"))
		}
		return newFakeProducer(raw)
	})
	setSearcher(t, func(raw string) (wyzeProducer, string, error) {
		mu.Lock()
		searches++
		mu.Unlock()
		p, err := newFakeProducer(raw)
		return p, found, err
	})
	stdout := captureStdout(t)
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL(stale), Path: "tutk", Quality: "hd"}}})
	c := h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	if c.Route == nil || *c.Route != "lan" || *c.Width != 1280 || c.LastError != nil {
		t.Errorf("live: %+v", c)
	}

	if res, body := h.post("/cameras/w/quality", "application/json", `{"quality":"sd"}`); res.StatusCode != 204 {
		t.Fatalf("quality: %d %s", res.StatusCode, body)
	}
	h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" && c.Width != nil && *c.Width == 640 })

	mu.Lock()
	if searches != 1 || len(dials) != 2 {
		t.Errorf("searches %d, dials %d", searches, len(dials))
	}
	if len(dials) == 2 {
		if u, _ := url.Parse(dials[1]); u.Host != found || u.Query().Get("subtype") != "sd" {
			t.Errorf("redial went to %q at %q", u.Host, u.Query().Get("subtype"))
		}
	}
	mu.Unlock()
	logs := h.stderr.String()
	if !strings.Contains(logs, `"event":"lan_search","camera":"w"`) {
		t.Errorf("no lan_search in logs:\n%s", logs)
	}
	_, raw := h.status()
	for name, text := range map[string]string{"stderr": logs, "stdout": stdout(), "status": raw} {
		for _, host := range []string{stale, "192.0.2.50"} {
			if f := secretsIn(text, host); len(f) > 0 {
				t.Errorf("%s contains %q:\n%s", name, f, text)
			}
		}
	}
}

// A search that finds nothing reports timeout (so the engine's stale-IP
// refresh still runs); a camera that answered at its IP (refused its keys,
// or sent no video) is not searched for.
func TestWyzeSearchFails(t *testing.T) {
	var fail error = fmt.Errorf("wyze: connect failed: %w", errors.New("discovery timeout"))
	var mu sync.Mutex
	searches := 0
	setDialer(t, func(string) (wyzeProducer, error) { mu.Lock(); defer mu.Unlock(); return nil, fail })
	setSearcher(t, func(string) (wyzeProducer, string, error) {
		mu.Lock()
		searches++
		mu.Unlock()
		return nil, "", fmt.Errorf("wyze: search failed: %w", dtls.ErrSearchTimeout)
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "w", Source: wyzeURL("192.0.2.7")}}})
	c := h.waitFor("w", 3*time.Second, func(c CameraStatus) bool { return c.State == "offline" })
	if c.LastError == nil || c.LastError.Code != codeTimeout {
		t.Errorf("searched: %+v", c)
	}

	mu.Lock()
	fail = fmt.Errorf("wyze: connect failed: %w", errors.New("dtls: client handshake failed: x"))
	mu.Unlock()
	if res, _ := h.post("/cameras/w/restart", "application/json", ""); res.StatusCode != 204 {
		t.Fatalf("restart: %d", res.StatusCode)
	}
	c = h.waitFor("w", 3*time.Second, func(c CameraStatus) bool {
		return c.State == "offline" && c.LastError != nil && c.LastError.Code == codeAuth
	})

	// A camera that answered at its IP but sent no video in the probe is a
	// timeout too, but nothing to search for.
	mu.Lock()
	fail = fmt.Errorf("wyze: probe: %w", io.EOF)
	mu.Unlock()
	if res, _ := h.post("/cameras/w/restart", "application/json", ""); res.StatusCode != 204 {
		t.Fatalf("restart: %d", res.StatusCode)
	}
	c = h.waitFor("w", 3*time.Second, func(c CameraStatus) bool {
		return c.State == "offline" && c.LastError != nil && c.LastError.Code == codeTimeout
	})
	mu.Lock()
	defer mu.Unlock()
	if searches != 1 {
		t.Errorf("searches: %d", searches)
	}
	if strings.Contains(h.stderr.String(), "lan_search") {
		t.Errorf("logged a search that found nothing:\n%s", h.stderr)
	}
}

// The real searcher sends go2rtc's IOTC discovery for the camera's UID to
// the search target, with the auth key field empty, and reports timeout
// when nothing answers. The target is a silent loopback socket standing in
// for an interface's broadcast address.
func TestWyzeSearchSends(t *testing.T) {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	searchAt(t, conn.LocalAddr().(*net.UDPAddr))
	got := make(chan []byte, 256)
	go func() {
		buf := make([]byte, 2048)
		for {
			n, _, err := conn.ReadFromUDP(buf)
			if err != nil {
				return
			}
			got <- tutk.ReverseTransCodeBlob(append([]byte(nil), buf[:n]...))
		}
	}()
	w, err := parseWyzeSource(wyzeURL("192.0.2.7", "verbose", "true"))
	if err != nil {
		t.Fatal(err)
	}
	stdout := captureStdout(t)
	_, found, err := (*searchWyze.Load())(w.url("hd")) // as playWyze passes it: verbose dropped
	if errorCode(classifyWyze(err)) != codeTimeout || found != "" {
		t.Errorf("search: %q %v", found, err)
	}
	if out := stdout(); out != "" {
		t.Errorf("printed: %q", out)
	}
	if len(got) < 10 {
		t.Fatalf("%d requests", len(got))
	}
	for len(got) > 0 {
		req := <-got
		if len(req) != 88 || binary.LittleEndian.Uint16(req[8:]) != 0x0601 || req[16+48] != 1 {
			t.Fatalf("not a stage 1 discovery: %d bytes", len(req))
		}
		body := req[16:]
		if string(body[:len(testUID)]) != testUID {
			t.Errorf("request does not name the UID")
		}
		for _, b := range body[58:72] {
			if b != 0 {
				t.Fatalf("auth key field not empty")
			}
		}
	}
}

func TestFoundHost(t *testing.T) {
	for in, want := range map[string]string{"192.168.1.20:32761": "192.168.1.20:32761", "[::ffff:10.0.0.5]:40000": "10.0.0.5:40000"} {
		if got, ok := foundHost(in); !ok || got != want {
			t.Errorf("%s: %q %v", in, got, ok)
		}
	}
	for _, in := range []string{"", "192.168.1.20", "[::1]:32761", "192.168.1.20:0", "host:1"} {
		if got, ok := foundHost(in); ok {
			t.Errorf("%s accepted as %q", in, got)
		}
	}
}

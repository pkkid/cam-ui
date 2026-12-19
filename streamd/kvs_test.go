package main

import (
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/rtcp"
	pion "github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264/annexb"
	"github.com/pkkid/cam-ui/streamd/internal/kinesis"
	"github.com/pkkid/cam-ui/streamd/internal/testpeer"
)

// Test values are built at runtime so no literal looks like a real
// credential to secret scanners.
var (
	kvsSecretSig  = strings.Repeat("ab", 16) + "sig"
	kvsSecretUser = "turnuser-" + strings.Repeat("x", 6)
	kvsSecretPass = "turnpass-" + strings.Repeat("y", 6)
	kvsClient     = "viewer-" + strings.Repeat("z", 6)
)

func kvsSourceJSON(url, client string, ice []map[string]any, expires time.Time) string {
	b, _ := json.Marshal(map[string]any{"url": url, "clientId": client, "ice": ice, "expires": expires.UTC().Format(time.RFC3339)})
	return "kvs:" + string(b)
}

// devSignaling turns the dev flag on for one test, as the host does with
// CAM_UI_FAKE_ORIGIN set, and shortens the session timings.
func devSignaling(t *testing.T) {
	t.Helper()
	prev := []int64{idleClose.Load(), kvsDialLimit.Load(), offerWait.Load()}
	idleClose.Store(int64(400 * time.Millisecond))
	kvsDialLimit.Store(int64(5 * time.Second))
	offerWait.Store(int64(6 * time.Second))
	t.Cleanup(func() {
		idleClose.Store(prev[0])
		kvsDialLimit.Store(prev[1])
		offerWait.Store(prev[2])
		kvsDevLoopback.Store(false)
	})
}

func startDev(t *testing.T) *harness {
	t.Helper()
	devSignaling(t)
	h := start(t, "--dev-loopback-signaling")
	h.hello()
	return h
}

// fakeKVS is an in-test signaling channel with a Pion peer as the camera
// behind it, playing a demo clip.
type fakeKVS struct {
	outage   atomic.Bool
	t        *testing.T
	srv      *httptest.Server
	mode     string // "" plays, "refuse" answers 403, "silent" never answers, "h265" sends no H.264
	dials    atomic.Int32
	requests atomic.Int32
	mu       sync.Mutex
	clients  []string
	peers    []*pion.PeerConnection
}

func newFakeKVS(t *testing.T, mode string) *fakeKVS {
	t.Helper()
	f := &fakeKVS{t: t, mode: mode}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

// source is the camera's kvs source: the fake's ws:// URL with a planted
// signature, the planted client id, and STUN and TURN servers with planted
// credentials (unreachable; the session pairs host candidates).
func (f *fakeKVS) source(expires time.Time) string {
	u := "ws" + strings.TrimPrefix(f.srv.URL, "http") + "/signal?X-Amz-Signature=" + kvsSecretSig
	ice := []map[string]any{{"urls": []string{"stun:127.0.0.1:9", "turn:127.0.0.1:9?transport=udp"}, "username": kvsSecretUser, "credential": kvsSecretPass}}
	return kvsSourceJSON(u, kvsClient, ice, expires)
}

func (f *fakeKVS) peer() *pion.PeerConnection {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.peers) == 0 {
		return nil
	}
	return f.peers[len(f.peers)-1]
}

func cameraAPI(t *testing.T, mime string, outage *atomic.Bool) *pion.API {
	m := &pion.MediaEngine{}
	pt := pion.PayloadType(102)
	fmtp := "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"
	if mime == pion.MimeTypeH265 {
		pt, fmtp = 49, ""
	}
	if err := m.RegisterCodec(pion.RTPCodecParameters{RTPCodecCapability: pion.RTPCodecCapability{MimeType: mime, ClockRate: 90000, SDPFmtpLine: fmtp}, PayloadType: pt}, pion.RTPCodecTypeVideo); err != nil {
		t.Fatal(err)
	}
	se := pion.SettingEngine{}
	if outage != nil {
		link, err := testpeer.Install(&se, outage)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = link.Close() })
	}
	se.SetIncludeLoopbackCandidate(true)
	se.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	se.SetNetworkTypes([]pion.NetworkType{pion.NetworkTypeUDP4})
	return pion.NewAPI(pion.WithMediaEngine(m), pion.WithSettingEngine(se))
}

func (f *fakeKVS) serve(w http.ResponseWriter, r *http.Request) {
	f.dials.Add(1)
	if f.mode == "refuse" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	up := websocket.Upgrader{}
	ws, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	if f.mode == "silent" {
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
			}
		}
	}
	mime := pion.MimeTypeH264
	if f.mode == "h265" {
		mime = pion.MimeTypeH265
	}
	var outage *atomic.Bool
	if f.mode == "loss" {
		outage = &f.outage
	}
	pc, err := cameraAPI(f.t, mime, outage).NewPeerConnection(pion.Configuration{})
	if err != nil {
		return
	}
	f.mu.Lock()
	f.peers = append(f.peers, pc)
	f.mu.Unlock()
	track, _ := pion.NewTrackLocalStaticSample(pion.RTPCodecCapability{MimeType: mime, ClockRate: 90000}, "video", "camera")
	sender, err := pc.AddTrack(track)
	if err != nil {
		return
	}
	go func() {
		for {
			packets, _, err := sender.ReadRTCP()
			if err != nil {
				return
			}
			for _, packet := range packets {
				if pli, ok := packet.(*rtcp.PictureLossIndication); ok && pli.MediaSSRC == uint32(sender.GetParameters().Encodings[0].SSRC) {
					f.requests.Add(1)
				}
			}
		}
	}()
	// The camera plays until its peer connection ends, not when
	// signaling closes: streamd closes signaling once connected.
	stop := make(chan struct{})
	var once sync.Once
	end := func() { once.Do(func() { close(stop) }) }
	f.t.Cleanup(func() { end(); _ = pc.Close() })
	pc.OnConnectionStateChange(func(st pion.PeerConnectionState) {
		if ended(st) {
			end()
		}
	})
	if mime == pion.MimeTypeH264 {
		go playClip(f.t, track, stop)
	}

	var wmu sync.Mutex
	send := func(typ string, v any) {
		b, _ := json.Marshal(v)
		wmu.Lock()
		defer wmu.Unlock()
		_ = ws.WriteJSON(kinesis.Response{Type: typ, Payload: b})
	}
	pc.OnICECandidate(func(c *pion.ICECandidate) {
		if c != nil && f.mode != "complete" {
			send("ICE_CANDIDATE", c.ToJSON())
		}
	})
	for {
		var req kinesis.Request
		if ws.ReadJSON(&req) != nil {
			return // the viewer closes signaling once connected; media goes on
		}
		f.mu.Lock()
		f.clients = append(f.clients, req.ClientID)
		f.mu.Unlock()
		switch req.Action {
		case "SDP_OFFER":
			var sd pion.SessionDescription
			if json.Unmarshal(req.Payload, &sd) != nil || pc.SetRemoteDescription(sd) != nil {
				return
			}
			answer, err := pc.CreateAnswer(nil)
			if err != nil {
				return
			}
			if f.mode == "complete" {
				// Send all remote candidates in the answer and close signaling
				// immediately. Connectivity checks can still be in flight.
				done := pion.GatheringCompletePromise(pc)
				if pc.SetLocalDescription(answer) != nil {
					return
				}
				<-done
				send("SDP_ANSWER", pc.LocalDescription())
				return
			}
			send("SDP_ANSWER", answer)
			_ = pc.SetLocalDescription(answer)
		case "ICE_CANDIDATE":
			var ci pion.ICECandidateInit
			if json.Unmarshal(req.Payload, &ci) == nil {
				_ = pc.AddICECandidate(ci)
			}
		}
	}
}

// playClip sends the HD front door clip, looping at 15 fps, until stop.
// The peer stays up after signaling closes, as a camera's does.
func playClip(t *testing.T, track *pion.TrackLocalStaticSample, stop <-chan struct{}) {
	c, err := loadClip(testDemoDir, "front-door", "hd")
	if err != nil {
		t.Error(err)
		return
	}
	tick := time.NewTicker(time.Second / demoFPS)
	defer tick.Stop()
	for n := 0; ; n++ {
		_ = track.WriteSample(media.Sample{Data: annexb.DecodeAVCC(c.frames[n%len(c.frames)], true), Duration: time.Second / demoFPS})
		select {
		case <-stop:
			return
		case <-tick.C:
		}
	}
}

func kvsCameras(h *harness, src string) {
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "k", Source: src, Path: "webrtc", Quality: "hd"}}})
}

// secretsInLogs lists every planted secret found in the logs, plus any
// candidate line or the signaling address.
func secretsInLogs(logs, signalingHost string) []string {
	var found []string
	for _, s := range []string{kvsSecretSig, kvsSecretUser, kvsSecretPass, kvsClient, signalingHost, "candidate", "X-Amz", "127.0.0.1:9"} {
		if strings.Contains(logs, s) {
			found = append(found, s)
		}
	}
	return found
}

// Done when: a kvs camera stays closed until its first viewer, then goes
// live with a route and plays the camera's frames; it closes after the
// last viewer leaves and dials again on the next one; nothing secret is
// logged.
func TestKVSLazyLiveAndIdle(t *testing.T) {
	h := startDev(t)
	f := newFakeKVS(t, "")
	kvsCameras(h, f.source(time.Now().Add(time.Hour)))

	c := h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return true })
	time.Sleep(300 * time.Millisecond)
	c = h.camera("k")
	if c.State != "connecting" || c.Since != nil || c.Codec != nil || c.Width != nil || c.Viewers != 0 || c.LastError != nil || f.dials.Load() != 0 {
		t.Fatalf("before a viewer: %+v, dials %d", c, f.dials.Load())
	}

	v := newViewer(t, h, "k")
	c = h.camera("k")
	if c.State != "live" || c.Route == nil || *c.Route != "lan" || *c.Codec != "h264" || c.Width == nil || *c.Width != 1280 || *c.Height != 720 || c.Viewers != 1 || c.Since == nil || *c.Path != "webrtc" {
		t.Fatalf("live: %+v", c)
	}
	v.frames(10, 5*time.Second)
	// KVS has one quality. Even a direct quality change must not force
	// another signaling handshake on a healthy peer.
	if res, body := h.post("/cameras/k/quality", "application/json", `{"quality":"sd"}`); res.StatusCode != 204 {
		t.Fatal(body)
	}
	beforeQuality := v.count()
	h.eventually(func() bool { return v.count() > beforeQuality+3 })
	if f.dials.Load() != 1 {
		t.Errorf("dials: %d", f.dials.Load())
	}
	f.mu.Lock()
	for _, id := range f.clients {
		if id != kvsClient {
			t.Errorf("signaling got client id %q", id)
		}
	}
	f.mu.Unlock()
	c = h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.Kbps != nil && c.FPS != nil })
	if c.Input == nil || c.Input.Keyframes == 0 {
		t.Errorf("missing source diagnostics: %+v", c.Input)
	}
	if *c.FPS < 12 || *c.FPS > 18 {
		t.Errorf("fps %v", *c.FPS)
	}

	// The last viewer leaves: the session closes after the idle delay.
	_ = v.pc.Close()
	h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.Viewers == 0 })
	if c := h.camera("k"); c.State != "live" {
		t.Errorf("closed before the idle delay: %+v", c)
	}
	c = h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.State == "connecting" })
	if c.Since != nil || c.Route != nil || c.Codec != nil || c.LastError != nil {
		t.Errorf("closed: %+v", c)
	}
	peer := f.peer()
	h.eventually(func() bool { return ended(peer.ConnectionState()) })

	// The next viewer dials again.
	v = newViewer(t, h, "k")
	v.frames(5, 5*time.Second)
	if f.dials.Load() != 2 {
		t.Errorf("dials after reopen: %d", f.dials.Load())
	}

	// A changed source redials with the viewer still attached.
	f2 := newFakeKVS(t, "")
	kvsCameras(h, f2.source(time.Now().Add(time.Hour)))
	h.eventually(func() bool { return f2.dials.Load() == 1 })
	h.waitFor("k", 5*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	before := v.count()
	h.eventually(func() bool { return v.count() > before+5 })
	if c := h.camera("k"); c.Viewers != 1 {
		t.Errorf("viewers after a changed source: %d", c.Viewers)
	}

	host := strings.TrimPrefix(f.srv.URL, "http://")
	if found := secretsInLogs(h.stderr.String(), host); len(found) > 0 {
		t.Errorf("logs contain %q:\n%s", found, h.stderr)
	}
}

func TestKVSCompleteAnswer(t *testing.T) {
	h := startDev(t)
	f := newFakeKVS(t, "complete")
	kvsCameras(h, f.source(time.Now().Add(time.Hour)))
	h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.State == "connecting" })
	v := newViewer(t, h, "k")
	v.frames(5, 5*time.Second)
	if f.dials.Load() != 1 {
		t.Fatal("a complete answer caused another signaling request")
	}
}

func TestKVSTemporaryOutage(t *testing.T) {
	h := startDev(t)
	f := newFakeKVS(t, "loss")
	kvsCameras(h, f.source(time.Now().Add(time.Hour)))
	h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.State == "connecting" })
	v := newViewer(t, h, "k")
	v.frames(8, 5*time.Second)
	f.outage.Store(true)
	time.Sleep(300 * time.Millisecond)
	before := v.count()
	time.Sleep(6 * time.Second)
	if v.count() != before {
		t.Fatal("packet interruption was ineffective")
	}
	f.outage.Store(false)
	resumed := time.Now()
	if c := h.camera("k"); c.State != "live" {
		t.Fatalf("session torn down during short outage: %s", c.State)
	}
	h.eventually(func() bool { return v.count() >= before+3 })
	if f.dials.Load() != 1 || h.camera("k").Viewers != 1 {
		t.Fatal("the connection was replaced")
	}
	t.Logf("3 new viewer frames in %s after a 6.3s packet gap, on the original session", time.Since(resumed))
}

func TestKVSRequestsKeyframes(t *testing.T) {
	h := startDev(t)
	f := newFakeKVS(t, "")
	kvsCameras(h, f.source(time.Now().Add(time.Hour)))
	h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.State == "connecting" })
	v := newViewer(t, h, "k")
	h.eventually(func() bool { return f.requests.Load() > 0 })
	v.frames(5, 5*time.Second)
	time.Sleep(600 * time.Millisecond)
	before := f.requests.Load()
	tr := v.pc.GetReceivers()[0].Track()
	for i := 0; i < 8; i++ {
		if err := v.pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: uint32(tr.SSRC())}}); err != nil {
			t.Fatal(err)
		}
	}
	h.eventually(func() bool { return f.requests.Load() > before })
	time.Sleep(100 * time.Millisecond)
	if f.requests.Load() != before+1 || f.dials.Load() != 1 {
		t.Fatalf("requests before %d, after %d, dials %d", before, f.requests.Load(), f.dials.Load())
	}
	t.Logf("8 viewer PLIs resulted in 1 upstream request on the same peer")
}

// Done when: an expired source fails with expired and never dials; a
// refused signaling is auth; no answer is timeout; no H.264 is
// unsupported. A failed camera stays failed for the next viewer until
// restart.
func TestKVSFailures(t *testing.T) {
	cases := []struct {
		mode, code, state string
		expires           time.Duration
	}{
		{"", codeExpired, "offline", -time.Minute},
		{"refuse", codeAuth, "offline", time.Hour},
		{"silent", codeTimeout, "offline", time.Hour},
		{"h265", codeUnsupported, "unsupported", time.Hour},
	}
	for _, tc := range cases {
		t.Run(tc.code, func(t *testing.T) {
			h := startDev(t)
			kvsDialLimit.Store(int64(time.Second))
			f := newFakeKVS(t, tc.mode)
			kvsCameras(h, f.source(time.Now().Add(tc.expires)))
			h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return true })
			_, res, _ := offerFrom(t, h, "k", viewerOpts{})
			if res.StatusCode != http.StatusServiceUnavailable {
				t.Fatalf("offer: %d", res.StatusCode)
			}
			c := h.camera("k")
			if c.State != tc.state || c.LastError == nil || c.LastError.Code != tc.code || c.Since != nil {
				t.Fatalf("status: %+v %+v", c, c.LastError)
			}
			dials := f.dials.Load()
			if tc.code == codeExpired && dials != 0 {
				t.Errorf("an expired source dialed %d times", dials)
			}
			// Another viewer does not redial a failed camera.
			offerFrom(t, h, "k", viewerOpts{})
			if f.dials.Load() != dials {
				t.Errorf("redialed a failed camera")
			}
			// Restart clears it; the next viewer dials again.
			if res, _ := h.post("/cameras/k/restart", "", ""); res.StatusCode != http.StatusNoContent {
				t.Fatalf("restart: %d", res.StatusCode)
			}
			if c := h.camera("k"); c.State != "connecting" || c.LastError != nil {
				t.Errorf("after restart: %+v", c)
			}
			host := strings.TrimPrefix(f.srv.URL, "http://")
			if found := secretsInLogs(h.stderr.String(), host); len(found) > 0 {
				t.Errorf("logs contain %q:\n%s", found, h.stderr)
			}
		})
	}
}

// Done when: a non-wss or foreign-host URL is refused, and a loopback one
// is refused without the dev flag.
func TestParseKVSSource(t *testing.T) {
	exp := time.Now().Add(time.Hour)
	aws := "wss://v-1234abcd.kinesisvideo.us-west-2.amazonaws.com/?X-Amz-Signature=" + kvsSecretSig
	ice := []map[string]any{{"urls": []string{"stun:stun.kinesisvideo.us-west-2.amazonaws.com:443", "turns:203.0.113.5:443?transport=tcp"}, "username": kvsSecretUser, "credential": kvsSecretPass}}
	good := kvsSourceJSON(aws, kvsClient, ice, exp)
	k, err := parseKVSSource(good)
	if err != nil || k.url != aws || k.clientID != kvsClient || len(k.ice) != 1 || k.ice[0].Username != kvsSecretUser || !k.expires.Equal(exp.Truncate(time.Second)) {
		t.Fatalf("good source: %+v %v", k, err)
	}
	if _, err := parseKVSSource(kvsSourceJSON(aws, kvsClient, nil, exp)); err != nil {
		t.Errorf("no ICE servers: %v", err)
	}

	bad := map[string]string{
		"ws to aws":             kvsSourceJSON(strings.Replace(aws, "wss:", "ws:", 1), kvsClient, ice, exp),
		"https":                 kvsSourceJSON(strings.Replace(aws, "wss:", "https:", 1), kvsClient, ice, exp),
		"foreign host":          kvsSourceJSON("wss://signal.example.com/", kvsClient, ice, exp),
		"suffix trick":          kvsSourceJSON("wss://x.kinesisvideo.us-west-2.amazonaws.com.example.com/", kvsClient, ice, exp),
		"no kinesisvideo":       kvsSourceJSON("wss://s3.us-west-2.amazonaws.com/", kvsClient, ice, exp),
		"odd port":              kvsSourceJSON("wss://v.kinesisvideo.us-west-2.amazonaws.com:8443/", kvsClient, ice, exp),
		"user info":             kvsSourceJSON("wss://u:p@v.kinesisvideo.us-west-2.amazonaws.com/", kvsClient, ice, exp),
		"fragment":              kvsSourceJSON(aws+"#x", kvsClient, ice, exp),
		"public ip":             kvsSourceJSON("wss://203.0.113.5/", kvsClient, ice, exp),
		"loopback, no flag":     kvsSourceJSON("ws://127.0.0.1:1234/", kvsClient, ice, exp),
		"loopback wss, no flag": kvsSourceJSON("wss://[::1]:1234/", kvsClient, ice, exp),
		"localhost name":        kvsSourceJSON("ws://localhost:1234/", kvsClient, ice, exp),
		"client with space":     kvsSourceJSON(aws, "a b", ice, exp),
		"empty client":          kvsSourceJSON(aws, "", ice, exp),
		"http ice":              kvsSourceJSON(aws, kvsClient, []map[string]any{{"urls": []string{"http://x"}}}, exp),
		"turn bad port":         kvsSourceJSON(aws, kvsClient, []map[string]any{{"urls": []string{"turn:relay.example:abc"}, "username": "u", "credential": "p"}}, exp),
		"turn port too big":     kvsSourceJSON(aws, kvsClient, []map[string]any{{"urls": []string{"turn:relay.example:65536"}, "username": "u", "credential": "p"}}, exp),
		"turn no credential":    kvsSourceJSON(aws, kvsClient, []map[string]any{{"urls": []string{"turns:relay.example:443"}, "username": "u"}}, exp),
		"no ice urls":           kvsSourceJSON(aws, kvsClient, []map[string]any{{"urls": []string{}}}, exp),
		"unknown field":         strings.Replace(good, `"url"`, `"verbose":true,"url"`, 1),
		"trailing":              good + "{}",
		"not json":              "kvs:" + aws,
		"bad expires":           strings.Replace(good, exp.UTC().Format(time.RFC3339), "tomorrow", 1),
		"no expires":            strings.Replace(good, `"expires"`, `"x"`, 1),
		"too long":              kvsSourceJSON(aws+strings.Repeat("a", maxKVSSource), kvsClient, ice, exp),
	}
	for name, src := range bad {
		if _, err := parseKVSSource(src); !errors.Is(err, errKVSSource) {
			t.Errorf("%s: %v", name, err)
		} else if strings.Contains(err.Error(), kvsSecretSig) || strings.Contains(err.Error(), kvsClient) {
			t.Errorf("%s: error carries the source", name)
		}
	}

	kvsDevLoopback.Store(true)
	defer kvsDevLoopback.Store(false)
	for _, u := range []string{"ws://127.0.0.1:1234/", "wss://127.0.0.1:1234/", "ws://[::1]:1234/"} {
		if _, err := parseKVSSource(kvsSourceJSON(u, kvsClient, nil, exp)); err != nil {
			t.Errorf("%s with the dev flag: %v", u, err)
		}
	}
	for _, u := range []string{"ws://192.0.2.1:1234/", "ws://signal.example.com/", "http://127.0.0.1:1234/"} {
		if _, err := parseKVSSource(kvsSourceJSON(u, kvsClient, nil, exp)); err == nil {
			t.Errorf("%s accepted with the dev flag", u)
		}
	}
}

// A refused kvs source leaves the camera unsupported with stream_error,
// and a loopback one without the dev flag is refused.
func TestKVSRefusedSource(t *testing.T) {
	h := start(t)
	h.hello()
	kvsCameras(h, kvsSourceJSON("ws://127.0.0.1:1/?X-Amz-Signature="+kvsSecretSig, kvsClient, nil, time.Now().Add(time.Hour)))
	c := h.waitFor("k", 3*time.Second, func(c CameraStatus) bool { return c.State == "unsupported" })
	if c.LastError == nil || c.LastError.Code != "stream_error" {
		t.Fatalf("refused: %+v", c)
	}
	if res, _ := h.post("/cameras/k/webrtc", "application/sdp", "v=0\r\n"); res.StatusCode != http.StatusNotImplemented {
		t.Errorf("offer to a refused camera: %d", res.StatusCode)
	}
	if found := secretsInLogs(h.stderr.String(), "127.0.0.1:1/"); len(found) > 0 {
		t.Errorf("logs contain %q:\n%s", found, h.stderr)
	}
}

func TestRouteOf(t *testing.T) {
	c := func(typ pion.ICECandidateType, addr string) *pion.ICECandidate {
		return &pion.ICECandidate{Typ: typ, Address: addr}
	}
	host, srflx, relay := pion.ICECandidateTypeHost, pion.ICECandidateTypeSrflx, pion.ICECandidateTypeRelay
	cases := []struct {
		local, remote *pion.ICECandidate
		want          string
	}{
		{c(host, "192.168.1.5"), c(host, "192.168.1.9"), "lan"},
		{c(host, "10.0.0.5"), c(pion.ICECandidateTypePrflx, "10.0.5.9"), "lan"},
		{c(srflx, "198.51.100.1"), c(srflx, "203.0.113.9"), "direct"},
		{c(host, "192.168.1.5"), c(srflx, "203.0.113.9"), "direct"},
		{c(relay, "198.51.100.1"), c(srflx, "203.0.113.9"), "relay"},
		{c(host, "192.168.1.5"), c(relay, "192.168.1.9"), "relay"},
	}
	for _, tc := range cases {
		if got := routeOf(tc.local, tc.remote); got != tc.want {
			t.Errorf("%s %s -> %s %s: %s, want %s", tc.local.Typ, tc.local.Address, tc.remote.Typ, tc.remote.Address, got, tc.want)
		}
	}
}

func TestClassifyKVS(t *testing.T) {
	cases := map[error]string{
		&kinesis.HandshakeError{StatusCode: 403}:      codeAuth,
		&kinesis.HandshakeError{StatusCode: 401}:      codeAuth,
		&kinesis.HandshakeError{StatusCode: 502}:      "stream_error",
		errors.New("kinesis: peer connection failed"): codeTimeout,
		timeoutErr{}:                 codeTimeout,
		errors.New("something else"): "stream_error",
	}
	for err, want := range cases {
		if got := errorCode(classifyKVS(err)); got != want {
			t.Errorf("%v: %s, want %s", err, got, want)
		}
	}
}

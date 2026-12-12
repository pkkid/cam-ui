package main

import (
	"bytes"
	"io"
	"maps"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	pion "github.com/pion/webrtc/v4"
)

func (h *harness) post(path, contentType, body string) (*http.Response, string) {
	h.t.Helper()
	res := h.request("POST", path, testToken, contentType, body)
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return res, string(raw)
}

// viewer is a Pion client standing in for the renderer: it offers to
// receive video and depacketizes what arrives.
type viewer struct {
	t      *testing.T
	pc     *pion.PeerConnection
	talk   *pion.DataChannel
	listen *pion.DataChannel
	answer string

	mu     sync.Mutex
	stamps []uint32    // distinct RTP timestamps, in arrival order
	times  []time.Time // when each first arrived
	nals   map[byte]int
	pts    map[uint8]bool // RTP payload types received
	mime   string
}

// viewerOpts changes the client: its video codecs, in offer order, and
// whether it also sends video (as a browser with a camera would).
type viewerOpts struct {
	codecs []pion.RTPCodecParameters
	sends  bool
	talk   string
	listen bool
}

func newViewer(t *testing.T, h *harness, camera string) *viewer {
	t.Helper()
	v, res, body := offerFrom(t, h, camera, viewerOpts{})
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("webrtc: %d %s", res.StatusCode, body)
	}
	return v
}

// offerFrom posts a Pion client's offer and applies the answer on 201.
func offerFrom(t *testing.T, h *harness, camera string, o viewerOpts) (*viewer, *http.Response, string) {
	t.Helper()
	m := &pion.MediaEngine{}
	if o.codecs == nil {
		if err := m.RegisterDefaultCodecs(); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range o.codecs {
		if err := m.RegisterCodec(c, pion.RTPCodecTypeVideo); err != nil {
			t.Fatal(err)
		}
	}
	se := pion.SettingEngine{}
	se.SetIncludeLoopbackCandidate(true)
	se.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	se.SetNetworkTypes([]pion.NetworkType{pion.NetworkTypeUDP4})
	api := pion.NewAPI(pion.WithMediaEngine(m), pion.WithSettingEngine(se))
	pc, err := api.NewPeerConnection(pion.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	v := &viewer{t: t, pc: pc, nals: map[byte]int{}, pts: map[uint8]bool{}}
	if o.listen {
		v.listen, err = pc.CreateDataChannel("listen", nil)
		if err != nil {
			t.Fatal(err)
		}
	}
	if o.talk != "" {
		v.talk, err = pc.CreateDataChannel("talk:"+o.talk, nil)
		if err != nil {
			t.Fatal(err)
		}
	}
	if o.sends {
		stop := make(chan struct{})
		t.Cleanup(func() { close(stop) })
		for _, mt := range []string{pion.MimeTypeH264, pion.MimeTypeOpus} {
			clock := uint32(90000)
			if mt == pion.MimeTypeOpus {
				clock = 48000
			}
			track, err := pion.NewTrackLocalStaticRTP(pion.RTPCodecCapability{MimeType: mt, ClockRate: clock}, mt, "client")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := pc.AddTransceiverFromTrack(track, pion.RTPTransceiverInit{Direction: pion.RTPTransceiverDirectionSendrecv}); err != nil {
				t.Fatal(err)
			}
			go func() { // junk media toward the server
				for seq := uint16(0); ; seq++ {
					select {
					case <-stop:
						return
					case <-time.After(2 * time.Millisecond):
					}
					_ = track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: uint32(seq) * 450}, Payload: []byte{0x41, 1, 2, 3}})
				}
			}()
		}
	} else if _, err := pc.AddTransceiverFromKind(pion.RTPCodecTypeVideo, pion.RTPTransceiverInit{Direction: pion.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	pc.OnTrack(func(tr *pion.TrackRemote, _ *pion.RTPReceiver) {
		v.mu.Lock()
		v.mime = tr.Codec().MimeType
		v.mu.Unlock()
		var depack codecs.H264Packet
		for {
			pkt, _, err := tr.ReadRTP()
			if err != nil {
				return
			}
			annexb, _ := depack.Unmarshal(pkt.Payload)
			v.mu.Lock()
			v.pts[pkt.PayloadType] = true
			if n := len(v.stamps); n == 0 || v.stamps[n-1] != pkt.Timestamp {
				v.stamps = append(v.stamps, pkt.Timestamp)
				v.times = append(v.times, time.Now())
			}
			for _, nal := range bytes.Split(annexb, []byte{0, 0, 0, 1}) {
				if len(nal) > 0 {
					v.nals[nal[0]&0x1f]++
				}
			}
			v.mu.Unlock()
		}
	})
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gathered := pion.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	<-gathered
	res, body := h.post("/cameras/"+camera+"/webrtc", "application/sdp", pc.LocalDescription().SDP)
	if res.StatusCode != http.StatusCreated {
		return v, res, body
	}
	if ct := res.Header.Get("Content-Type"); ct != "application/sdp" {
		t.Errorf("answer content type %q", ct)
	}
	v.answer = body
	if err := pc.SetRemoteDescription(pion.SessionDescription{Type: pion.SDPTypeAnswer, SDP: body}); err != nil {
		t.Fatalf("answer: %v\n%s", err, body)
	}
	return v, res, body
}

// frames waits until n distinct frames have arrived, with at least one IDR
// and its SPS, and returns their timestamps and arrival times.
func (v *viewer) frames(n int, d time.Duration) ([]uint32, []time.Time) {
	v.t.Helper()
	for deadline := time.Now().Add(d); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		v.mu.Lock()
		got, idr, sps := len(v.stamps), v.nals[5], v.nals[7]
		v.mu.Unlock()
		if got >= n && idr > 0 && sps > 0 {
			v.mu.Lock()
			defer v.mu.Unlock()
			return append([]uint32(nil), v.stamps...), append([]time.Time(nil), v.times...)
		}
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	v.t.Fatalf("got %d frames, NAL types %v, state %s", len(v.stamps), v.nals, v.pc.ConnectionState())
	return nil, nil
}

func (v *viewer) count() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return len(v.stamps)
}

// candidates returns the address of every candidate line in an SDP.
func candidates(sdp string) []string {
	var out []string
	for _, line := range strings.Split(sdp, "\n") {
		line = strings.TrimSpace(line)
		if f := strings.Fields(strings.TrimPrefix(line, "a=")); strings.HasPrefix(line, "a=candidate:") && len(f) >= 5 {
			out = append(out, f[4])
		}
	}
	return out
}

func demoCamera(t *testing.T, cams ...CameraConfig) *harness {
	t.Helper()
	h := startDemo(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": cams})
	for _, c := range cams {
		h.waitFor(c.ID, 3*time.Second, func(s CameraStatus) bool { return s.State != "connecting" })
	}
	return h
}

// Done when: a Pion client negotiates against a demo camera and receives
// H.264 frames, paced at 15 fps, and the answer has loopback candidates only.
func TestWebRTCDemoVideo(t *testing.T) {
	h := demoCamera(t, CameraConfig{ID: "front", Source: "demo:front-door", Path: "demo", Quality: "hd"})
	v := newViewer(t, h, "front")

	addrs := candidates(v.answer)
	if len(addrs) == 0 {
		t.Fatalf("answer has no candidates:\n%s", v.answer)
	}
	for _, a := range addrs {
		if ip := net.ParseIP(a); ip == nil || !ip.IsLoopback() {
			t.Errorf("non-loopback candidate %q in answer", a)
		}
	}
	if !strings.Contains(v.answer, "H264/90000") {
		t.Errorf("answer without H.264:\n%s", v.answer)
	}

	stamps, times := v.frames(31, 10*time.Second)
	if v.mime != pion.MimeTypeH264 {
		t.Errorf("track codec %s", v.mime)
	}
	for i := 1; i < len(stamps); i++ {
		if d := stamps[i] - stamps[i-1]; d != demoTicks {
			t.Errorf("frame %d: timestamp step %d, want %d", i, d, demoTicks)
			break
		}
	}
	// 30 frame intervals at 15 fps is 2 s of wall time.
	if el := times[30].Sub(times[0]); el < 1700*time.Millisecond || el > 2600*time.Millisecond {
		t.Errorf("30 frames took %v, want about 2s", el)
	}
	if c := h.camera("front"); c.Viewers != 1 {
		t.Errorf("viewers %d", c.Viewers)
	}
	if !strings.Contains(h.stderr.String(), `"event":"viewer_joined"`) {
		t.Errorf("no viewer_joined log")
	}
}

// Several viewers share one camera; a viewer that leaves is uncounted.
func TestWebRTCSeveralViewers(t *testing.T) {
	h := demoCamera(t, CameraConfig{ID: "front", Source: "demo:driveway", Quality: "sd"})
	a, b := newViewer(t, h, "front"), newViewer(t, h, "front")
	a.frames(16, 10*time.Second)
	b.frames(16, 10*time.Second)
	if c := h.camera("front"); c.Viewers != 2 {
		t.Errorf("viewers %d, want 2", c.Viewers)
	}
	_ = a.pc.Close()
	h.waitFor("front", 20*time.Second, func(c CameraStatus) bool { return c.Viewers == 1 })
	b.frames(b.count()+15, 5*time.Second) // b still plays
}

// Done when: quality switches change the reported resolution. A viewer
// stays connected across the switch and a restart, on one timeline.
func TestQualityAndRestart(t *testing.T) {
	h := demoCamera(t, CameraConfig{ID: "front", Source: "demo:front-door", Quality: "hd"})
	v := newViewer(t, h, "front")
	v.frames(5, 10*time.Second)

	if c := h.camera("front"); *c.Width != 1280 || *c.Height != 720 {
		t.Fatalf("hd: %dx%d", *c.Width, *c.Height)
	}
	if res, body := h.post("/cameras/front/quality", "application/json", `{"quality":"sd"}`); res.StatusCode != http.StatusNoContent {
		t.Fatalf("quality sd: %d %s", res.StatusCode, body)
	}
	if c := h.camera("front"); c.State != "live" || *c.Width != 640 || *c.Height != 360 {
		t.Errorf("after sd: %+v", c)
	}
	if res, _ := h.post("/cameras/front/quality", "application/json", `{"quality":"hd"}`); res.StatusCode != http.StatusNoContent {
		t.Fatalf("quality hd: %d", res.StatusCode)
	}
	if c := h.camera("front"); *c.Width != 1280 || *c.Height != 720 {
		t.Errorf("after hd: %dx%d", *c.Width, *c.Height)
	}
	if res, _ := h.post("/cameras/front/restart", "", ""); res.StatusCode != http.StatusNoContent {
		t.Fatalf("restart: %d", res.StatusCode)
	}
	if c := h.camera("front"); c.State != "live" || c.Viewers != 1 {
		t.Errorf("after restart: %+v", c)
	}
	stamps, _ := v.frames(v.count()+20, 10*time.Second)
	for i := 1; i < len(stamps); i++ {
		if d := stamps[i] - stamps[i-1]; d != demoTicks {
			t.Errorf("frame %d: timestamp step %d across switches", i, d)
			break
		}
	}
	for _, body := range []string{`{"quality":"4k"}`, `{}`, `nope`} {
		if res, _ := h.post("/cameras/front/quality", "application/json", body); res.StatusCode != http.StatusBadRequest {
			t.Errorf("quality %s: %d", body, res.StatusCode)
		}
	}
}

func TestCameraRouteErrors(t *testing.T) {
	h := demoCamera(t,
		CameraConfig{ID: "front", Source: "demo:front-door"},
		CameraConfig{ID: "gone", Source: "demo:no-such-clip"},
		CameraConfig{ID: "bad", Source: "exec:true"},
	)
	cases := []struct {
		path, ctype, body string
		code              int
	}{
		{"/cameras/nope/webrtc", "application/sdp", "v=0", 404},
		{"/cameras/nope/restart", "", "", 404},
		{"/cameras/nope/quality", "application/json", `{"quality":"sd"}`, 404},
		{"/cameras/front/webrtc", "text/plain", "v=0", 415},
		{"/cameras/front/webrtc", "application/sdp", "", 400},
		{"/cameras/front/webrtc", "application/sdp", "not sdp", 400},
		{"/cameras/front/webrtc", "application/sdp", strings.Repeat("a", maxOfferBytes+1), 400},
		{"/cameras/gone/webrtc", "application/sdp", "v=0", 503},
		{"/cameras/bad/webrtc", "application/sdp", "v=0", 501},
		{"/cameras/bad/restart", "", "", 501},
		{"/cameras/front/ptz", "application/json", `{"home":true}`, 501},
	}
	for _, c := range cases {
		res, body := h.post(c.path, c.ctype, c.body)
		if res.StatusCode != c.code {
			t.Errorf("%s (%s): %d %s, want %d", c.path, c.ctype, res.StatusCode, body, c.code)
		}
	}
	// An audio-only offer has nothing to attach.
	if res, _ := h.post("/cameras/front/webrtc", "application/sdp", audioOnlyOffer); res.StatusCode != http.StatusBadRequest {
		t.Errorf("audio-only offer: %d", res.StatusCode)
	}
	// Restarting a camera with no clip tries again and stays offline.
	if res, _ := h.post("/cameras/gone/restart", "", ""); res.StatusCode != http.StatusNoContent {
		t.Errorf("restart gone: %d", res.StatusCode)
	}
	if c := h.camera("gone"); c.State != "offline" || c.LastError == nil {
		t.Errorf("gone: %+v", c)
	}
}

const audioOnlyOffer = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" +
	"a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF\r\n" +
	"m=audio 9 UDP/TLS/RTP/SAVPF 0\r\nc=IN IP4 0.0.0.0\r\na=mid:0\r\na=recvonly\r\na=ice-ufrag:abcd\r\na=ice-pwd:abcdefghijklmnopqrstuvwx\r\na=setup:actpass\r\na=rtpmap:0 PCMU/8000\r\n"

func h264Codec(pt uint8, fmtp string) pion.RTPCodecParameters {
	return pion.RTPCodecParameters{
		RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: fmtp},
		PayloadType:        pion.PayloadType(pt),
	}
}

// The answer carries exactly the payload type the video is sent with, even
// when the offer lists other H.264 codecs first; an offer with only
// packetization-mode 0 is refused.
func TestWebRTCNegotiatedPayloadType(t *testing.T) {
	h := demoCamera(t, CameraConfig{ID: "front", Source: "demo:shed", Quality: "sd"})
	v, res, body := offerFrom(t, h, "front", viewerOpts{codecs: []pion.RTPCodecParameters{
		h264Codec(112, "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032"),
		h264Codec(111, "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"),
	}})
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("webrtc: %d %s", res.StatusCode, body)
	}
	v.frames(16, 10*time.Second)
	v.mu.Lock()
	pts := maps.Clone(v.pts)
	v.mu.Unlock()
	if len(pts) != 1 || !pts[111] {
		t.Errorf("payload types %v, want only 111", pts)
	}
	if !strings.Contains(body, "a=rtpmap:111 H264/90000") || strings.Contains(body, "a=rtpmap:112 ") ||
		!strings.Contains(body, "a=rtcp-fb:111 nack\r\n") || !strings.Contains(body, "a=rtcp-fb:111 nack pli") {
		t.Errorf("answer codecs:\n%s", body)
	}

	_, res, body = offerFrom(t, h, "front", viewerOpts{codecs: []pion.RTPCodecParameters{
		h264Codec(102, "level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f"),
	}})
	if res.StatusCode != http.StatusBadRequest {
		t.Errorf("mode 0 only: %d %s", res.StatusCode, body)
	}
}

// A peer that also sends media still gets video, and what it sends is
// ignored (run with -race: go2rtc would read it into shared counters).
func TestWebRTCIgnoresInboundMedia(t *testing.T) {
	h := demoCamera(t, CameraConfig{ID: "front", Source: "demo:shed", Quality: "sd"})
	v, res, body := offerFrom(t, h, "front", viewerOpts{sends: true})
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("webrtc: %d %s", res.StatusCode, body)
	}
	v.frames(31, 10*time.Second)
}

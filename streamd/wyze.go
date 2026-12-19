package main

import (
	"bytes"
	"errors"
	"net"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/rtp"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264"
	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk/dtls"
	"github.com/pkkid/cam-ui/streamd/internal/camera/wyze"
)

// The Wyze source, "wyze://<ip>[:port]?uid=..&enr=..&mac=..&model=..&dtls=true",
// is built by the Wyze backend for the LAN TUTK path.
// When the camera does not answer at that IP, streamd searches the LAN for
// its UID once and plays the
// camera it finds there, still on the LAN.
// The URL carries the camera's keys, so no part of it is ever logged or
// put in an error; failures become fixed messages with a code the engine
// can act on (docs/architecture/stream-server.md#wyze-paths-per-camera).

// Error codes a Wyze camera can report in lastError, beside stream_error.
const (
	codeTimeout     = "timeout"     // the camera did not answer on its IP: maybe a stale IP
	codeAuth        = "auth"        // the camera answered but refused its keys (enr, mac)
	codeUnsupported = "unsupported" // the camera cannot play on this path (no DTLS, not H.264)
)

// codedError is a failure with a lastError code and a fixed message that
// never carries any part of the source.
type codedError struct{ code, msg string }

func (e *codedError) Error() string { return e.msg }

var (
	errWyzeSource  = &codedError{"stream_error", "wyze source is malformed"}
	errWyzeNoDTLS  = &codedError{codeUnsupported, "camera firmware without DTLS is not supported"}
	errWyzeCodec   = &codedError{codeUnsupported, "camera video is not H.264"}
	errWyzeTimeout = &codedError{codeTimeout, "camera did not answer on the LAN"}
	errWyzeAuth    = &codedError{codeAuth, "camera refused its keys"}
	errWyzeProbe   = &codedError{codeTimeout, "camera answered but media negotiation did not finish"}
	errWyzeStopped = &codedError{codeTimeout, "camera stopped sending video"}
	errWyzeFailed  = &codedError{"stream_error", "camera stream failed"}
)

// videoStall is how long a live Wyze camera may send no video before its
// player ends with errWyzeStopped. Audio alone keeps the LAN reader
// running, so without this a camera whose video stopped would stay live.
// Nanoseconds; tests shorten it.
var videoStall atomic.Int64

func init() { videoStall.Store(int64(10 * time.Second)) }

// errorCode is the lastError code for an error: its own when it has one.
func errorCode(err error) string {
	var ce *codedError
	if errors.As(err, &ce) {
		return ce.code
	}
	return "stream_error"
}

var (
	wyzeUID   = regexp.MustCompile(`^[A-Za-z0-9]{1,64}$`)
	wyzeMAC   = regexp.MustCompile(`^[0-9A-Fa-f]{12}$`) // as Wyze reports it; the client hashes it uppercased, so no other spelling
	wyzeModel = regexp.MustCompile(`^[A-Za-z0-9_.-]{0,64}$`)
	wyzeENR   = regexp.MustCompile(`^[!-~]{1,256}$`) // printable ASCII, no spaces
)

// wyzeSource is a checked Wyze source: an IPv4 address (and port) and the
// query the client reads. Anything else in the URL (verbose, subtype) is
// dropped before dialing.
type wyzeSource struct {
	host string
	uid  string
	enr  string
	mac  string
	mdl  string
}

// parseWyzeSource checks a "wyze://" source. Its errors never include the
// source.
func parseWyzeSource(src string) (*wyzeSource, error) {
	u, err := url.Parse(src)
	if err != nil || !strings.EqualFold(u.Scheme, "wyze") || u.Opaque != "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.Fragment != "" || u.RawFragment != "" {
		return nil, errWyzeSource
	}
	ip := net.ParseIP(u.Hostname())
	if ip == nil || ip.To4() == nil || ip.IsUnspecified() || ip.IsMulticast() || ip.Equal(net.IPv4bcast) {
		return nil, errWyzeSource
	}
	host := ip.To4().String()
	if p := u.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 {
			return nil, errWyzeSource
		}
		host += ":" + strconv.Itoa(n)
	} else if strings.HasSuffix(u.Host, ":") {
		return nil, errWyzeSource
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return nil, errWyzeSource
	}
	one := func(key string, required bool, ok *regexp.Regexp) (string, bool) {
		v := q[key]
		if len(v) > 1 || (required && len(v) == 0) {
			return "", false
		}
		if len(v) == 0 {
			return "", true
		}
		return v[0], ok.MatchString(v[0])
	}
	w := &wyzeSource{host: host}
	var ok [4]bool
	w.uid, ok[0] = one("uid", true, wyzeUID)
	w.enr, ok[1] = one("enr", true, wyzeENR)
	w.mac, ok[2] = one("mac", true, wyzeMAC)
	w.mdl, ok[3] = one("model", false, wyzeModel)
	if !ok[0] || !ok[1] || !ok[2] || !ok[3] {
		return nil, errWyzeSource
	}
	switch d := q["dtls"]; {
	case len(d) > 1:
		return nil, errWyzeSource
	case len(d) == 0 || d[0] != "true":
		return nil, errWyzeNoDTLS // the LAN client plays DTLS firmware only
	}
	return w, nil
}

// url is the source the client dials, at a quality ("sd", else HD).
func (w *wyzeSource) url(quality string) string {
	q := url.Values{"uid": {w.uid}, "enr": {w.enr}, "mac": {w.mac}, "dtls": {"true"}, "subtype": {"hd"}}
	if w.mdl != "" {
		q.Set("model", w.mdl)
	}
	if quality == "sd" {
		q.Set("subtype", "sd")
	}
	return "wyze://" + w.host + "?" + q.Encode()
}

// wyzeProducer delivers video on one authenticated LAN session. Tests
// swap the dialer for a fake.
type wyzeProducer interface {
	GetMedias() []*core.Media
	GetTrack(media *core.Media, codec *core.Codec) (*core.Receiver, error)
	Start() error
	Stop() error
}

// ioSession accepts raw K-command frames on the same camera session.
type ioSession interface {
	WriteIOCtrl(frame []byte) error
}

var _ ioSession = (*wyze.Client)(nil)

// The real producer and simulated controls both use the existing session.
func sessionOf(prod wyzeProducer) ioSession {
	session, _ := prod.(ioSession)
	return session
}

// sessionHolder is a Wyze camera's open session, shared by pan and tilt
// (ptz.go) and settings (settings.go), while one is open. Its own lock, so
// a request never waits on s.mu while a camera is sent a frame, and frames
// from both go out one at a time.
type sessionHolder struct {
	// SetResolution and StartIntercom wait for replies on the same channel.
	// Serialize those waits outside the server and audio locks.
	exchange sync.Mutex
	talkState
	mu      sync.Mutex
	session ioSession
}

func (h *sessionHolder) set(s ioSession) {
	h.mu.Lock()
	h.endTalk()
	h.session = s
	h.mu.Unlock()
}

// send writes one frame to the open session, if any.
func (h *sessionHolder) send(frame []byte) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.session == nil {
		return errNotConnected
	}
	return h.session.WriteIOCtrl(frame)
}

// errNotConnected answers 409 not_connected: no session is open.
var errNotConnected = errors.New("camera is not connected")

type wyzeDialer func(rawURL string) (wyzeProducer, error)

// dialWyze holds the dialer; atomic so a test can swap it while players run.
var dialWyze atomic.Pointer[wyzeDialer]

func init() {
	d := wyzeDialer(func(rawURL string) (wyzeProducer, error) {
		client, err := wyze.Dial(rawURL)
		if err != nil {
			return nil, err
		}
		return openLAN(client, rawURL)
	})
	dialWyze.Store(&d)
}

// wyzeSearcher dials a camera found by a LAN search for its UID, and
// returns the address ("ip:port") it was found at. The URL's host is not
// used.
type wyzeSearcher func(rawURL string) (wyzeProducer, string, error)

// searchWyze holds the searcher; atomic so a test can swap it.
var searchWyze atomic.Pointer[wyzeSearcher]

// searchTargets lists where a search is sent: the directed broadcast
// address of each up IPv4 interface. Tests point it at loopback, so no
// test ever broadcasts on a real interface.
var searchTargets atomic.Pointer[func() ([]dtls.SearchTarget, error)]

func init() {
	t := dtls.SearchTargets
	searchTargets.Store(&t)
	s := wyzeSearcher(func(rawURL string) (wyzeProducer, string, error) {
		targets, err := (*searchTargets.Load())()
		if err != nil || len(targets) == 0 {
			return nil, "", errWyzeTimeout
		}
		client, err := wyze.DialSearch(rawURL, targets)
		if err != nil {
			return nil, "", err
		}
		p, err := openLAN(client, rawURL)
		if err != nil {
			return nil, "", err
		}
		found, ok := foundHost(client.RemoteAddr().String())
		if !ok {
			_ = p.Stop()
			return nil, "", errWyzeFailed
		}
		return p, found, nil
	})
	searchWyze.Store(&s)
}

// foundHost is a search's "ip:port" when it is an IPv4 address and a port,
// as a wyze:// source holds them.
func foundHost(addr string) (string, bool) {
	h, p, err := net.SplitHostPort(addr)
	if err != nil {
		return "", false
	}
	ip := net.ParseIP(h).To4()
	n, err := strconv.Atoi(p)
	if ip == nil || err != nil || n < 1 || n > 65535 {
		return "", false
	}
	return ip.String() + ":" + strconv.Itoa(n), true
}

// classifyWyze maps transport failures to safe codes and discards raw text.
func classifyWyze(err error) error {
	if err == nil {
		return nil
	}
	var ce *codedError
	if errors.As(err, &ce) {
		return ce
	}
	s := err.Error()
	var ne net.Error
	switch {
	case strings.Contains(s, "only DTLS"):
		return errWyzeNoDTLS
	// The camera answered discovery but the DTLS handshake (its PSK comes
	// from enr) or the K-auth that follows failed: its keys are wrong.
	case strings.Contains(s, "handshake failed"), strings.Contains(s, "av login"),
		strings.Contains(s, "K10001"), strings.Contains(s, "K10002"), strings.Contains(s, "K10003"):
		return errWyzeAuth
	case strings.Contains(s, "wyze: probe"):
		return errWyzeProbe
	case errors.Is(err, dtls.ErrSearchTimeout),
		strings.Contains(s, "discovery timeout"),
		errors.As(err, &ne) && ne.Timeout():
		return errWyzeTimeout
	}
	return errWyzeFailed
}

// h264Video is a producer's H.264 video media and codec, if it has one.
func h264Video(medias []*core.Media) (*core.Media, *core.Codec) {
	for _, m := range medias {
		if m.Kind != core.KindVideo {
			continue
		}
		for _, c := range m.Codecs {
			if c.Name == core.CodecH264 {
				return m, c
			}
		}
	}
	return nil, nil
}

// spsSize is the width and height an H.264 codec's SPS names, or 0, 0.
func spsSize(codec *core.Codec) (int, int) {
	sps, _ := h264.GetParameterSet(codec.FmtpLine)
	if len(sps) == 0 {
		return 0, 0
	}
	if s := h264.DecodeSPS(sps); s != nil {
		return int(s.Width()), int(s.Height())
	}
	return 0, 0
}

// changeQuality runs under s.mu for both configuration and control requests.
// A camera that ignores a live switch keeps its working stream. Its next
// dial still uses the new preference. A KVS source has only one quality.
func (s *Server) changeQuality(cam *camera, quality string) {
	if cam.cfg.Quality == quality {
		return
	}
	cam.cfg.Quality = quality
	if cam.clip != "" {
		s.restart(cam)
		return
	}
	if cam.wyze == nil {
		return
	}
	resize := cam.resize
	if resize == nil || cam.status.State != "live" {
		s.restart(cam)
		return
	}
	gen := cam.gen
	go func() {
		cam.session.exchange.Lock()
		defer cam.session.exchange.Unlock()
		s.mu.RLock()
		current := cam.gen == gen && cam.cfg.Quality == quality && cam.status.State == "live"
		s.mu.RUnlock()
		if !current {
			return
		}
		var q byte
		if quality == "sd" {
			q = wyze.FrameSize360P
		}
		if err := resize(q); err != nil {
			s.log.Warn("quality", Entry{Camera: cam.cfg.ID, Msg: "live quality change was not acknowledged"})
		}
	}()
}

// startWyze starts a Wyze player for the camera at its quality. Caller
// holds s.mu; the camera is already halted and "connecting".
func (s *Server) startWyze(cam *camera) {
	if cam.onDemand() {
		cam.lanReady = newLatch()
	}
	cam.input = &inputMeter{}
	cam.bytesPerSec.Store(-1)
	cam.framesPerSec.Store(-1)
	cam.stop, cam.done = make(chan struct{}), make(chan struct{})
	prev, dialing := s.dialing[cam.cfg.ID], make(chan struct{})
	s.dialing[cam.cfg.ID] = dialing
	go s.playWyze(cam, cam.wyze.url(cam.cfg.Quality), cam.cfg.Quality, cam.gen, prev, dialing, cam.stop, cam.done)
}

// reporter applies a player's status changes in order, each only if the
// camera was not restarted, halted or dropped since. It runs on its own
// goroutine so a player never waits on s.mu (halt holds it while it waits
// for the player). Close the channel when the player ends.
func (s *Server) reporter(cam *camera, gen uint64) chan<- func() {
	ch := make(chan func(), 4) // live, optional Talk and terminal status
	go func() {
		for apply := range ch {
			s.mu.Lock()
			if cam.gen == gen && s.cameras[cam.cfg.ID] == cam {
				apply()
				if cam.lanReady != nil && cam.status.State != "connecting" {
					cam.lanReady.fire()
				}
			}
			s.mu.Unlock()
		}
	}()
	return ch
}

func (s *Server) wyzeFailed(cam *camera, report chan<- func(), err error) {
	code := errorCode(err)
	state := "offline"
	if code == codeUnsupported {
		state = "unsupported"
	}
	report <- func() {
		cam.status.setFailed(state, code, err.Error())
		switch err {
		case errWyzeProbe:
			cam.status.LastError.Cause = "media_probe"
		case errWyzeStopped:
			cam.status.LastError.Cause = "video_stopped"
		}
		s.log.Warn("stream_error", Entry{Camera: cam.cfg.ID, Code: code, Msg: err.Error()})
	}
}

// playWyze connects to the camera, then feeds its H.264 into the camera's
// receiver until stop closes or the camera stops sending. The dial cannot
// be cancelled, so a stop during it returns at once and the dial is closed
// when it ends. Connections to one camera never overlap: each dial waits
// for the one before (prev), and dialing closes once this connection is
// closed or failed.
func (s *Server) playWyze(cam *camera, src, quality string, gen uint64, prev <-chan struct{}, dialing chan<- struct{}, stop <-chan struct{}, done chan<- struct{}) {
	defer close(done)
	report := s.reporter(cam, gen)
	defer close(report)
	dial, search := *dialWyze.Load(), *searchWyze.Load()
	type dialed struct {
		prod  wyzeProducer
		found string // the address a LAN search found the camera at, if one did
		err   error
	}
	ch := make(chan dialed) // unbuffered: the player or the dial owns the producer, never both
	go func() {
		handed := false // once handed to the player, the player closes dialing
		defer func() {
			if !handed {
				close(dialing)
			}
		}()
		if prev != nil {
			<-prev // even when stopped, so the next dial waits for the one before
		}
		select {
		case <-stop:
			return
		default:
		}
		p, err := dial(src)
		found := ""
		if err != nil && strings.Contains(err.Error(), "discovery timeout") {
			// Nothing answered at the IP Wyze reported (a probe that got no
			// video is not this): search the LAN for it once.
			select {
			case <-stop:
				return
			default:
			}
			p, found, err = search(src)
		}
		select {
		case ch <- dialed{p, found, err}:
			handed = true
		case <-stop:
			if p != nil {
				_ = p.Stop()
			}
		}
	}()
	var d dialed
	select {
	case <-stop:
		return
	case d = <-ch:
	}
	defer close(dialing) // runs after every prod.Stop below
	if d.err != nil {
		s.wyzeFailed(cam, report, classifyWyze(d.err))
		return
	}
	prod := d.prod
	media, codec := h264Video(prod.GetMedias())
	if media == nil {
		_ = prod.Stop()
		s.wyzeFailed(cam, report, errWyzeCodec)
		return
	}
	if lan, ok := prod.(*lanProducer); ok {
		lan.meter = cam.input
		lan.audio = cam.audio.send
		lan.onVoice = func() { report <- func() { cam.status.Talk = true } }
	} else {
		cam.audio.attach(prod)
	}
	track, err := prod.GetTrack(media, codec)
	if err != nil {
		_ = prod.Stop()
		s.wyzeFailed(cam, report, errWyzeFailed)
		return
	}
	feed := cam.wyzeFeed(codec)
	session := sessionOf(prod)
	cam.session.set(session)
	_, canTalk := voiceOf(session)

	width, height := spsSize(codec)
	// Dial returns after probing the codecs. The producer can still end
	// without delivering any frames. Only announce live from its first
	// actual video packet, or the engine clears the recovery budget early.
	announced := false
	track.Input = func(p *core.Packet) {
		if !announced {
			announced = true
			report <- func() {
				cam.feed.Lock()
				if cam.recv == nil {
					cam.recv = newVideoFeed(codec)
				}
				cam.feed.Unlock()
				cam.status.setLive("h264", width, height, 0)
				cam.status.Talk = canTalk
				if control, ok := session.(interface{ SetResolution(byte) error }); ok {
					cam.resize = control.SetResolution
				}
				cam.status.Route = ptr("lan") // The Wyze source is LAN TUTK only, searched or not
				if d.found != "" {
					// Redials go to the found address until the source changes.
					cam.wyze.host = d.found
					s.log.Info("lan_search", Entry{Camera: cam.cfg.ID, Msg: "found the camera by a LAN search"})
				}
				s.log.Info("live", Entry{Camera: cam.cfg.ID, Msg: quality})
			}
		}
		feed(p)
	}
	stopped := func() {
		if announced {
			s.wyzeFailed(cam, report, errWyzeStopped)
		} else {
			s.wyzeFailed(cam, report, errWyzeProbe)
		}
	}

	stall := time.Duration(videoStall.Load())
	cam.lastVideo.Store(time.Now().UnixNano())
	ended := make(chan error, 1)
	// The LAN producer's Start is a read loop. A five-second packet deadline
	// returns without closing DTLS. Re-enter on that same producer only
	// after actual video progress. A second timeout without video, a hard
	// error or the watchdog ends the session as usual.
	go func() {
		for {
			before := cam.lastVideo.Load()
			err := prod.Start()
			last := cam.lastVideo.Load()
			if !errors.Is(err, os.ErrDeadlineExceeded) || last == before || time.Since(time.Unix(0, last)) >= stall {
				ended <- err
				return
			}
			select {
			case <-stop:
				ended <- err
				return
			default:
			}
		}
	}()
	check := time.NewTicker(stall / 4)
	defer check.Stop()
	for {
		select {
		case <-stop:
			cam.session.set(nil)
			_ = prod.Stop()
			<-ended
			return
		case <-ended:
			cam.session.set(nil)
			_ = prod.Stop()
			stopped()
			return
		case <-check.C:
			// Video stopped while the session lives on (audio still coming): not live any more.
			if time.Since(time.Unix(0, cam.lastVideo.Load())) < stall {
				continue
			}
			cam.session.set(nil)
			_ = prod.Stop()
			<-ended
			stopped()
			return
		}
	}
}

// withParams puts this producer's SPS and PPS before a keyframe that has
// none. The camera's receiver keeps the codec of its first player, and
// the WebRTC sender prepends that codec's SPS and PPS to a bare IDR,
// which after a quality switch would be the other resolution's.
func withParams(payload, ps []byte) []byte {
	if len(ps) == 0 || !h264.IsKeyframe(payload) || bytes.IndexByte(h264.NALUTypes(payload), h264.NALUTypeSPS) >= 0 {
		return payload
	}
	return h264.Join(ps, payload)
}

// wyzeFeed returns the producer track's input: each frame goes into the
// camera's receiver with its RTP timestamp moved to carry on from the
// previous player, and the bitrate and frame rate are measured each
// second. It runs on the producer's goroutine only.
func (cam *camera) wyzeFeed(codec *core.Codec) func(*core.Packet) {
	ps := h264.JoinNALU(h264.GetParameterSet(codec.FmtpLine))
	var first uint32
	started := false
	meter := cam.input
	base := cam.ts
	window := time.Now()
	var size, frames int64
	return func(p *core.Packet) {
		if !started {
			first, started = p.Timestamp, true
		}
		ts := base + (p.Timestamp - first)
		// A live resize changes the in-band SPS. Never prepend the old
		// resolution to a later IDR that has no parameter sets of its own.
		if w, h, ok := frameSize(p.Payload); ok {
			cam.size.Store(uint64(w)<<32 | uint64(h))
			c := h264.AVCCToCodec(p.Payload)
			sps, pps := h264.GetParameterSet(c.FmtpLine)
			if len(sps) > 0 && len(pps) > 0 {
				ps = h264.JoinNALU(sps, pps)
			} else {
				ps = nil
			}
		}
		payload := withParams(p.Payload, ps)
		if h264.IsKeyframe(payload) {
			meter.key(time.Now())
		}
		cam.feed.Lock()
		packet := &rtp.Packet{Header: rtp.Header{SequenceNumber: p.SequenceNumber, Timestamp: ts}, Payload: payload}
		// The probe's IDR can precede even the first receiver's creation.
		cam.startup.push(packet, time.Now())
		if cam.recv != nil {
			cam.recv.WriteRTP(packet)
		}
		cam.feed.Unlock()
		cam.ts = ts + 90000/20 // the next player starts a frame later
		cam.lastVideo.Store(time.Now().UnixNano())
		size += int64(len(p.Payload))
		frames++
		if el := time.Since(window); el >= time.Second {
			cam.bytesPerSec.Store(int64(float64(size) / el.Seconds()))
			cam.framesPerSec.Store(int64(float64(frames)/el.Seconds() + 0.5))
			size, frames, window = 0, 0, time.Now()
		}
	}
}

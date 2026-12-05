package main

import (
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/AlexxIT/go2rtc/pkg/core"
	"github.com/AlexxIT/go2rtc/pkg/webrtc"
	pion "github.com/pion/webrtc/v4"
)

const (
	maxOfferBytes = 64 << 10
	answerTimeout = 5 * time.Second
)

// Media is served on loopback only: host candidates on 127.0.0.1, UDP,
// no STUN or TURN, so video never leaves the machine
// (docs/architecture/security.md).
var (
	rtcOnce sync.Once
	rtcAPI  *pion.API
	rtcErr  error
)

func webrtcAPI() (*pion.API, error) {
	rtcOnce.Do(func() {
		rtcAPI, rtcErr = webrtc.NewServerAPI("", "", &webrtc.Filters{
			Loopback: true,
			IPs:      []string{"127.0.0.1"},
			Networks: []string{"udp4"},
		})
	})
	return rtcAPI, rtcErr
}

func isLoopbackCandidate(c *pion.ICECandidate) bool {
	ip := net.ParseIP(c.Address)
	return ip != nil && ip.IsLoopback()
}

// handleWebRTC is POST /cameras/{id}/webrtc: an SDP offer in
// (application/sdp), the answer out with its candidates inside (201,
// application/sdp), WHEP-style. Each call is one more viewer of the
// camera's receiver.
func (s *Server) handleWebRTC(w http.ResponseWriter, r *http.Request) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/sdp" {
		writeError(w, http.StatusUnsupportedMediaType, "bad_request", "offer must be application/sdp")
		return
	}
	offer, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxOfferBytes))
	if err != nil || len(offer) == 0 {
		writeError(w, http.StatusBadRequest, "bad_request", "offer is missing or too large")
		return
	}

	s.mu.RLock()
	cam := s.lookup(w, r)
	var recv *core.Receiver
	live := false
	if cam != nil {
		recv, live = cam.recv, cam.status.State == "live"
	}
	s.mu.RUnlock()
	if cam == nil {
		return
	}
	if !live || recv == nil {
		writeError(w, http.StatusServiceUnavailable, "stream_error", "camera is not live")
		return
	}

	conn, pc, answer, err := s.answer(string(offer), cam, recv)
	if err != nil {
		s.log.Warn("webrtc", Entry{Camera: cam.cfg.ID, Code: "bad_offer", Msg: err.Error()})
		writeError(w, http.StatusBadRequest, "bad_offer", err.Error())
		return
	}

	s.mu.Lock()
	if s.cameras[cam.cfg.ID] != cam { // the camera left the list meanwhile
		s.mu.Unlock()
		cam.detach(conn)
		writeError(w, http.StatusNotFound, "not_found", "unknown camera")
		return
	}
	cam.viewers[conn] = struct{}{}
	n := len(cam.viewers)
	s.mu.Unlock()
	s.log.Info("viewer_joined", Entry{Camera: cam.cfg.ID, Count: &n})

	if ended(pc.ConnectionState()) { // ended before it was counted
		s.dropViewer(cam, conn)
	}

	w.Header().Set("Content-Type", "application/sdp")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusCreated)
	_, _ = io.WriteString(w, answer)
}

func ended(st pion.PeerConnectionState) bool {
	return st == pion.PeerConnectionStateDisconnected || st == pion.PeerConnectionStateFailed || st == pion.PeerConnectionStateClosed
}

// answer builds a viewer for an offer: a go2rtc WebRTC consumer whose
// video track reads the camera's receiver. When the connection disconnects,
// fails or closes, the viewer is dropped.
func (s *Server) answer(offer string, cam *camera, recv *core.Receiver) (*webrtc.Conn, *pion.PeerConnection, string, error) {
	api, err := webrtcAPI()
	if err != nil {
		return nil, nil, "", errors.New("webrtc is not available")
	}
	pc, err := api.NewPeerConnection(pion.Configuration{})
	if err != nil {
		return nil, nil, "", errors.New("webrtc is not available")
	}
	conn := webrtc.NewConn(pc)
	conn.Mode = core.ModePassiveConsumer
	conn.Listen(func(msg any) {
		if st, ok := msg.(pion.PeerConnectionState); ok && ended(st) {
			s.dropViewer(cam, conn)
		}
	})
	fail := func(msg string) (*webrtc.Conn, *pion.PeerConnection, string, error) {
		cam.detach(conn)
		return nil, nil, "", errors.New(msg)
	}
	if err := conn.SetOffer(offer); err != nil {
		return fail("offer is not valid SDP")
	}
	attached := false
	for _, media := range conn.GetMedias() {
		if media.Kind != core.KindVideo || media.Direction != core.DirectionSendonly {
			continue
		}
		if codec := pickH264(media); codec != nil {
			cam.feed.Lock()
			err := conn.AddTrack(media, codec, recv)
			cam.feed.Unlock()
			if err == nil {
				attached = true
				break
			}
		}
	}
	if !attached {
		return fail("offer has no H.264 video to receive")
	}

	type result struct {
		sdp string
		err error
	}
	ch := make(chan result, 1)
	go func() {
		sdp, err := conn.GetCompleteAnswer(nil, isLoopbackCandidate)
		ch <- result{sdp, err}
	}()
	select {
	case res := <-ch:
		if res.err != nil {
			return fail("could not answer the offer")
		}
		return conn, pc, res.sdp, nil
	case <-time.After(answerTimeout):
		return fail("timed out gathering candidates")
	}
}

// pickH264 chooses the offered H.264 codec closest to the clips:
// packetization-mode 1 and a Baseline profile first, then any H.264.
func pickH264(media *core.Media) *core.Codec {
	var fallback *core.Codec
	for _, c := range media.Codecs {
		if c.Name != core.CodecH264 {
			continue
		}
		fmtp := strings.ToLower(c.FmtpLine)
		if strings.Contains(fmtp, "packetization-mode=1") && strings.Contains(fmtp, "profile-level-id=42") {
			return c
		}
		if fallback == nil || (!strings.Contains(strings.ToLower(fallback.FmtpLine), "packetization-mode=1") && strings.Contains(fmtp, "packetization-mode=1")) {
			fallback = c
		}
	}
	return fallback
}

// dropViewer forgets a viewer and closes its connection.
func (s *Server) dropViewer(cam *camera, conn *webrtc.Conn) {
	s.mu.Lock()
	_, had := cam.viewers[conn]
	delete(cam.viewers, conn)
	n := len(cam.viewers)
	s.mu.Unlock()
	if had {
		cam.detach(conn)
		s.log.Info("viewer_left", Entry{Camera: cam.cfg.ID, Count: &n})
	}
}

// detach closes a viewer's connection, unhooking its sender from the
// camera's receiver under the feed lock.
func (cam *camera) detach(conn *webrtc.Conn) {
	cam.feed.Lock()
	defer cam.feed.Unlock()
	_ = conn.Stop()
}

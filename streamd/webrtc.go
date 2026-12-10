package main

import (
	"errors"
	"io"
	"mime"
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
	if cam.kvs != nil && !live { // lazy: the first viewer opens the session
		s.waitKVS(r.Context(), cam)
		s.mu.RLock()
		recv, live = cam.recv, cam.status.State == "live"
		s.mu.RUnlock()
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
	// A viewer only receives. go2rtc would read any media the peer sends
	// into shared receivers; ignore it instead.
	pc.OnTrack(func(*pion.TrackRemote, *pion.RTPReceiver) {})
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
	if !attachVideo(pc, conn, cam, recv) {
		return fail("offer has no H.264 packetization-mode 1 video to receive")
	}

	gathered := pion.GatheringCompletePromise(pc)
	if _, err := conn.GetAnswer(); err != nil {
		return fail("could not answer the offer")
	}
	select {
	case <-gathered: // the local description now holds every candidate
		return conn, pc, pc.LocalDescription().SDP, nil
	case <-time.After(answerTimeout):
		return fail("timed out gathering candidates")
	}
}

// attachVideo sends the camera to the offer's first video section that
// offers H.264 with packetization-mode 1 (what go2rtc's packetizer sends),
// Baseline first. The transceiver is pinned to that one codec, so the
// answer carries exactly the payload type the sender writes.
func attachVideo(pc *pion.PeerConnection, conn *webrtc.Conn, cam *camera, recv *core.Receiver) bool {
	for _, media := range conn.GetMedias() {
		if media.Kind != core.KindVideo || media.Direction != core.DirectionSendonly {
			continue
		}
		var tr *pion.RTPTransceiver
		for _, t := range pc.GetTransceivers() {
			if t.Mid() == media.ID {
				tr = t
			}
		}
		if tr == nil {
			continue
		}
		for _, codec := range h264Candidates(media) {
			pref := pion.RTPCodecParameters{
				RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: codec.FmtpLine, RTCPFeedback: videoFeedback},
				PayloadType:        pion.PayloadType(codec.PayloadType),
			}
			if tr.SetCodecPreferences([]pion.RTPCodecParameters{pref}) != nil {
				continue // not a codec Pion can negotiate
			}
			cam.feed.Lock()
			err := conn.AddTrack(media, codec, recv)
			cam.feed.Unlock()
			if err == nil {
				return true
			}
		}
	}
	return false
}

// videoFeedback is the RTCP feedback go2rtc registers for H.264. A pinned
// codec must carry it, or Pion answers with none (no NACK or PLI).
var videoFeedback = []pion.RTCPFeedback{{Type: "goog-remb"}, {Type: "ccm", Parameter: "fir"}, {Type: "nack"}, {Type: "nack", Parameter: "pli"}}

// h264Candidates lists a media's H.264 codecs with packetization-mode 1,
// Baseline profiles first.
func h264Candidates(media *core.Media) []*core.Codec {
	var base, other []*core.Codec
	for _, c := range media.Codecs {
		fmtp := strings.ToLower(c.FmtpLine)
		if c.Name != core.CodecH264 || !strings.Contains(fmtp, "packetization-mode=1") {
			continue
		}
		if strings.Contains(fmtp, "profile-level-id=42") {
			base = append(base, c)
		} else {
			other = append(other, c)
		}
	}
	return append(base, other...)
}

// dropViewer forgets a viewer and closes its connection.
func (s *Server) dropViewer(cam *camera, conn *webrtc.Conn) {
	s.mu.Lock()
	_, had := cam.viewers[conn]
	delete(cam.viewers, conn)
	n := len(cam.viewers)
	if had && n == 0 && cam.kvs != nil && s.cameras[cam.cfg.ID] == cam {
		s.armIdle(cam) // close the session 30 s after the last viewer
	}
	s.mu.Unlock()
	if had {
		cam.detach(conn)
		s.log.Info("viewer_left", Entry{Camera: cam.cfg.ID, Count: &n})
	}
}

// detach unhooks a viewer's senders from the camera's receiver under the
// feed lock, then closes its connection outside it.
func (cam *camera) detach(conn *webrtc.Conn) {
	cam.feed.Lock()
	for _, sender := range conn.Senders {
		sender.Close()
	}
	cam.feed.Unlock()
	_ = conn.Close()
}

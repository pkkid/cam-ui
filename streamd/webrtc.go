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

	"github.com/pion/interceptor"
	"github.com/pion/rtp"
	pion "github.com/pion/webrtc/v4"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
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

// Negotiate only the formats understood by the two camera paths.
// Keep the payload assignments used by existing Wyze offers.
func registerVideo(m *pion.MediaEngine, cloud bool) error {
	for i, profile := range []string{"42001f", "42e01f", "640032"} {
		codec := pion.RTPCodecParameters{
			RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=" + profile, RTCPFeedback: videoFeedback},
			PayloadType:        pion.PayloadType(96 + i),
		}
		if err := m.RegisterCodec(codec, pion.RTPCodecTypeVideo); err != nil {
			return err
		}
	}
	if cloud {
		// Keep H.265 in the offer to distinguish unsupported firmware from timeout.
		if err := m.RegisterCodec(pion.RTPCodecParameters{RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeH265, ClockRate: 90000, RTCPFeedback: videoFeedback}, PayloadType: 100}, pion.RTPCodecTypeVideo); err != nil {
			return err
		}
	}
	// Accept sendrecv offers containing audio without consuming inbound tracks.
	for _, c := range []pion.RTPCodecParameters{
		{RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeOpus, ClockRate: 48000, Channels: 2, SDPFmtpLine: "minptime=10;useinbandfec=1"}, PayloadType: 101},
		{RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypePCMU, ClockRate: 8000}, PayloadType: 0},
		{RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypePCMA, ClockRate: 8000}, PayloadType: 8},
	} {
		if err := m.RegisterCodec(c, pion.RTPCodecTypeAudio); err != nil {
			return err
		}
	}
	return nil
}

func webrtcAPI() (*pion.API, error) {
	rtcOnce.Do(func() {
		m := &pion.MediaEngine{}
		if rtcErr = registerVideo(m, false); rtcErr != nil {
			return
		}
		i := &interceptor.Registry{}
		if rtcErr = pion.RegisterDefaultInterceptors(m, i); rtcErr != nil {
			return
		}
		se := pion.SettingEngine{LoggerFactory: quietLogs}
		se.SetIncludeLoopbackCandidate(true)
		se.SetIPFilter(func(ip net.IP) bool { return ip.Equal(net.IPv4(127, 0, 0, 1)) })
		se.SetNetworkTypes([]pion.NetworkType{pion.NetworkTypeUDP4})
		rtcAPI = pion.NewAPI(pion.WithMediaEngine(m), pion.WithInterceptorRegistry(i), pion.WithSettingEngine(se))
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

	s.mu.Lock()
	cam := s.lookup(w, r)
	if cam == nil {
		s.mu.Unlock()
		return
	}
	var ready *latch
	if cam.onDemand() {
		ready = s.reserve(cam)
		defer s.releaseOffer(cam)
	}
	s.mu.Unlock()
	waitSource(r.Context(), ready)
	if r.Context().Err() != nil {
		return
	}
	s.mu.RLock()
	recv, live := cam.recv, s.cameras[cam.cfg.ID] == cam && cam.status.State == "live"
	s.mu.RUnlock()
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
	if s.cameras[cam.cfg.ID] != cam || r.Context().Err() != nil { // the camera or its caller left meanwhile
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

// One local peer per visible player. Media is bounded independently of
// signaling and a stalled viewer can never block another viewer.
func (s *Server) answer(offer string, cam *camera, recv *videoFeed) (*localViewer, *pion.PeerConnection, string, error) {
	api, err := webrtcAPI()
	if err != nil {
		return nil, nil, "", errors.New("webrtc is not available")
	}
	pc, err := api.NewPeerConnection(pion.Configuration{})
	if err != nil {
		return nil, nil, "", errors.New("webrtc is not available")
	}
	conn := &localViewer{pc: pc, pending: cam.wyze != nil, frames: make(chan *rtp.Packet, queueFrames)}
	fail := func(msg string) (*localViewer, *pion.PeerConnection, string, error) {
		cam.detach(conn)
		return nil, nil, "", errors.New(msg)
	}
	pc.OnDataChannel(func(dc *pion.DataChannel) {
		if dc.Label() == "listen" {
			cam.audio.channel(dc)
			return
		}
		cam.session.channel(dc)
	})
	pc.OnConnectionStateChange(func(st pion.PeerConnectionState) {
		if st == pion.PeerConnectionStateConnected {
			cam.feed.Lock()
			if _, attached := recv.subscribers[conn]; attached && conn.pending {
				cam.startup.join(conn, time.Now())
			}
			cam.feed.Unlock()
			recv.RequestKeyframe()
		} else if ended(st) {
			s.dropViewer(cam, conn)
		}
	})
	if pc.SetRemoteDescription(pion.SessionDescription{Type: pion.SDPTypeOffer, SDP: offer}) != nil {
		return fail("offer is not valid SDP")
	}
	track, sender := attachVideo(pc)
	if track == nil {
		return fail("offer has no H.264 packetization-mode 1 video to receive")
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return fail("could not answer the offer")
	}
	gathered := pion.GatheringCompletePromise(pc)
	if pc.SetLocalDescription(answer) != nil {
		return fail("could not apply the answer")
	}
	select {
	case <-gathered:
		cam.feed.Lock()
		recv.subscribers[conn] = struct{}{}
		cam.feed.Unlock()
		go conn.send(track, recv.codec)
		go feedback(sender, recv)
		return conn, pc, pc.LocalDescription().SDP, nil
	case <-time.After(answerTimeout):
		return fail("timed out gathering candidates")
	}
}

// Pin the payload type offered by this viewer. A video-only connection
// cannot accidentally subscribe to an incoming microphone track.
func attachVideo(pc *pion.PeerConnection) (*pion.TrackLocalStaticRTP, *pion.RTPSender) {
	sd, err := pc.RemoteDescription().Unmarshal()
	if err != nil {
		return nil, nil
	}
	for _, md := range sd.MediaDescriptions {
		if md.MediaName.Media != "video" || md.MediaName.Port.Value == 0 {
			continue
		}
		media := core.UnmarshalMedia(md)
		if media.Direction != core.DirectionRecvonly && media.Direction != core.DirectionSendRecv {
			continue
		}
		for _, tr := range pc.GetTransceivers() {
			if tr.Mid() != media.ID {
				continue
			}
			for _, c := range h264Candidates(media) {
				pref := pion.RTPCodecParameters{RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: c.FmtpLine, RTCPFeedback: videoFeedback}, PayloadType: pion.PayloadType(c.PayloadType)}
				if tr.SetCodecPreferences([]pion.RTPCodecParameters{pref}) != nil {
					continue
				}
				track, err := pion.NewTrackLocalStaticRTP(pref.RTPCodecCapability, "video", "camera")
				if err != nil {
					continue
				}
				sender, err := pc.AddTrack(track)
				if err == nil {
					return track, sender
				}
			}
		}
	}
	return nil, nil
}

// videoFeedback is the H.264 feedback set. A pinned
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
func (s *Server) dropViewer(cam *camera, conn *localViewer) {
	s.mu.Lock()
	_, had := cam.viewers[conn]
	delete(cam.viewers, conn)
	n := len(cam.viewers)
	if had && n == 0 && cam.onDemand() && s.cameras[cam.cfg.ID] == cam {
		s.armIdle(cam) // close the session 15 s after the last viewer
	}
	s.mu.Unlock()
	if had {
		cam.detach(conn)
		s.log.Info("viewer_left", Entry{Camera: cam.cfg.ID, Count: &n})
	}
}

func (cam *camera) detach(conn *localViewer) {
	cam.feed.Lock()
	if _, ok := cam.recv.subscribers[conn]; ok {
		delete(cam.recv.subscribers, conn)
		close(conn.frames)
	}
	cam.feed.Unlock()
	_ = conn.pc.Close()
}

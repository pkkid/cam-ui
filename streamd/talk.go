package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	pion "github.com/pion/webrtc/v4"
	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk"
)

// The producer discovers the return codec when it probes the camera.
// The viewer encodes at that rate. No transcoding or recording in streamd.
type intercom interface {
	ioSession
	GetBackchannelCodec() (byte, uint32, uint8)
	StartIntercom() error
	StopIntercom() error
	WriteAudio(byte, []byte, uint32, uint32, uint8) error
}

type voiceFormat struct {
	Codec string `json:"codec"`
	Rate  uint32 `json:"rate"`
}

func voiceOf(session ioSession) (voiceFormat, bool) {
	c, ok := session.(intercom)
	if !ok {
		return voiceFormat{}, false
	}
	codec, rate, channels := c.GetBackchannelCodec()
	if channels > 1 || rate < 8000 || rate > 48000 {
		return voiceFormat{}, false
	}
	switch codec {
	case tutk.CodecPCML:
		return voiceFormat{"pcm", rate}, true
	case tutk.CodecAACAlt, tutk.CodecAACADTS, tutk.CodecAACRaw, tutk.CodecAACLATM:
		return voiceFormat{"aac", rate}, true
	}
	return voiceFormat{}, false
}

// Each hold belongs to one viewer on one camera session. Its data channel
// closing, a new session or a lost stop command must never leave Talk on.
type talkState struct {
	channels map[string]*pion.DataChannel
	active   *pion.DataChannel
	deadline *time.Timer
	samples  uint64
}

func (h *sessionHolder) channel(dc *pion.DataChannel) {
	id, ok := strings.CutPrefix(dc.Label(), "talk:")
	if !ok || len(id) != 36 {
		_ = dc.Close()
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.channels == nil {
		h.channels = make(map[string]*pion.DataChannel)
	}
	if h.channels[id] != nil {
		_ = dc.Close()
		return
	}
	h.channels[id] = dc
	dc.OnClose(func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.active == dc {
			h.endTalk()
		}
		delete(h.channels, id)
	})
	dc.OnMessage(func(m pion.DataChannelMessage) {
		if m.IsString || len(m.Data) == 0 || len(m.Data) > 8192 {
			return
		}
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.active != dc {
			return
		}
		if !h.forward(m.Data) {
			h.endTalk()
			go dc.SendText("failed")
		}
	})
}

// Called only under the session lock. Timestamps are microseconds from
// the start of this press, independent of packet arrival jitter.
func (h *sessionHolder) forward(data []byte) bool {
	c, ok := h.session.(intercom)
	if !ok {
		return false
	}
	codec, rate, channels := c.GetBackchannelCodec()
	n := uint64(1024)
	if codec == tutk.CodecPCML {
		if len(data) != 320 {
			return false
		}
		n = 160
	} else if len(data) < 7 || data[0] != 0xff || data[1]&0xf0 != 0xf0 {
		return false
	}
	stamp := uint32(h.samples * 1000000 / uint64(rate))
	h.samples += n
	return c.WriteAudio(codec, data, stamp, rate, channels) == nil
}

func (h *sessionHolder) endTalk() {
	if h.active == nil {
		return
	}
	h.active = nil
	h.deadline.Stop()
	if c, ok := h.session.(intercom); ok {
		_ = c.StopIntercom()
	}
}

func (s *Server) handleTalk(w http.ResponseWriter, r *http.Request) {
	s.mu.RLock()
	cam := s.lookup(w, r)
	live := cam != nil && cam.status.State == "live"
	s.mu.RUnlock()
	if cam == nil {
		return
	}
	h := &cam.session
	if r.PathValue("action") == "start" {
		h.exchange.Lock()
		defer h.exchange.Unlock()
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	dc := h.channels[r.PathValue("viewer")]
	switch r.PathValue("action") {
	case "stop":
		if dc != nil && h.active == dc {
			h.endTalk()
		}
		w.WriteHeader(http.StatusNoContent)
		return
	case "start":
	default:
		writeError(w, 400, "bad_request", "invalid talk action")
		return
	}
	if !live || dc == nil || dc.ReadyState() != pion.DataChannelStateOpen || h.active != nil {
		writeError(w, 409, "not_connected", "talk viewer is not ready")
		return
	}
	format, ok := voiceOf(h.session)
	if !ok {
		writeError(w, 501, "not_supported", "no supported speaker")
		return
	}
	c := h.session.(intercom)
	if err := c.StartIntercom(); err != nil {
		_ = c.StopIntercom()
		writeError(w, 502, "stream_error", "could not open speaker")
		return
	}
	h.active, h.samples = dc, 0
	h.deadline = time.AfterFunc(35*time.Second, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.active == dc {
			h.endTalk()
		}
	})
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(format)
}

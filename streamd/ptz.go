package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
)

// Pan and tilt: POST /cameras/{id}/ptz takes exactly one of
//
//	{"direction":"left","steps":2}  a relative move, steps 1 to 5 (default 1)
//	{"pan":90,"tilt":10}            an absolute position in degrees
//	{"home":true}                   back to the home position
//
// A camera can pan only when its source says so with "ptz=true" in its
// query (the engine adds it from the camera's capabilities), so streamd
// never decides by brand or model. Demo cameras move a virtual position
// that GET /status reports; Wyze cameras get K-commands over the TUTK
// session that is already streaming. See
// docs/architecture/stream-server.md#pan-and-tilt.

// The ranges and step sizes match the demo backend (src/core/demo/backend.ts).
const (
	ptzPanLimit  = 180 // pan is -180 to 180 degrees
	ptzTiltLimit = 90  // tilt is -90 to 90 degrees
	ptzPanStep   = 10  // degrees per step
	ptzTiltStep  = 5
	ptzMaxSteps  = 5 // a Wyze relative move stays within pan ±50, tilt ±25
)

// ptzRequest is one decoded request: exactly one of a move, a goto or home.
type ptzRequest struct {
	Direction string // "up", "down", "left" or "right"; "" unless a move
	Steps     int
	Pan, Tilt int
	Goto      bool
	Home      bool
}

var errPTZRequest = errors.New(`send one of {"direction":"up|down|left|right","steps":1-5}, {"pan":-180..180,"tilt":-90..90} or {"home":true}`)

// parsePTZ reads a request body. Anything but exactly one well-formed shape
// is refused, so a typo can never move a camera somewhere unintended.
func parsePTZ(r io.Reader) (ptzRequest, error) {
	var body struct {
		Direction *string `json:"direction"`
		Steps     *int    `json:"steps"`
		Pan       *int    `json:"pan"`
		Tilt      *int    `json:"tilt"`
		Home      *bool   `json:"home"`
	}
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil || dec.Decode(&struct{}{}) != io.EOF {
		return ptzRequest{}, errPTZRequest
	}
	move, abs, home := body.Direction != nil, body.Pan != nil || body.Tilt != nil, body.Home != nil
	switch {
	case move && !abs && !home:
		req := ptzRequest{Direction: *body.Direction, Steps: 1}
		if body.Steps != nil {
			req.Steps = *body.Steps
		}
		switch req.Direction {
		case "up", "down", "left", "right":
		default:
			return ptzRequest{}, errPTZRequest
		}
		if req.Steps < 1 || req.Steps > ptzMaxSteps {
			return ptzRequest{}, errPTZRequest
		}
		return req, nil
	case abs && !move && !home && body.Steps == nil:
		if body.Pan == nil || body.Tilt == nil || !inRange(*body.Pan, ptzPanLimit) || !inRange(*body.Tilt, ptzTiltLimit) {
			return ptzRequest{}, errPTZRequest
		}
		return ptzRequest{Goto: true, Pan: *body.Pan, Tilt: *body.Tilt}, nil
	case home && !move && !abs && body.Steps == nil && *body.Home:
		return ptzRequest{Home: true}, nil
	}
	return ptzRequest{}, errPTZRequest
}

func inRange(v, limit int) bool { return v >= -limit && v <= limit }

// delta is a move's pan and tilt change in degrees.
func (req ptzRequest) delta() (pan, tilt int) {
	switch req.Direction {
	case "left":
		return -ptzPanStep * req.Steps, 0
	case "right":
		return ptzPanStep * req.Steps, 0
	case "up":
		return 0, ptzTiltStep * req.Steps
	case "down":
		return 0, -ptzTiltStep * req.Steps
	}
	return 0, 0
}

// PTZPosition is a demo camera's virtual position in GET /status.
type PTZPosition struct {
	Pan  int `json:"pan"`
	Tilt int `json:"tilt"`
}

// apply moves a virtual position as a request says, clamped to the ranges.
func (p PTZPosition) apply(req ptzRequest) PTZPosition {
	switch {
	case req.Home:
		return PTZPosition{}
	case req.Goto:
		return PTZPosition{Pan: req.Pan, Tilt: req.Tilt}
	}
	dp, dt := req.delta()
	return PTZPosition{Pan: clampInt(p.Pan+dp, ptzPanLimit), Tilt: clampInt(p.Tilt+dt, ptzTiltLimit)}
}

func clampInt(v, limit int) int {
	return max(-limit, min(limit, v))
}

// sourcePTZ reports whether a source's query says the camera can pan.
func sourcePTZ(source string) bool {
	i := strings.IndexByte(source, '?')
	if i < 0 {
		return false
	}
	q, err := url.ParseQuery(source[i+1:])
	return err == nil && len(q["ptz"]) == 1 && q.Get("ptz") == "true"
}

// Wyze K-commands for pan and tilt (open question 4). Each is an HL frame:
// "HL", version 5, the command (u16 LE) at 4, the payload length (u16 LE)
// at 6, then the payload from byte 16, as go2rtc's pkg/wyze builds its own.
// The cameras send no reply that is known for these, so they are written
// without waiting; success means the frame was sent.
const (
	kCmdPTZRelative = 11000 // [pan i16][tilt i16][speed u8]
	kCmdPTZReset    = 11004 // [axes u8]: 3 is both
	kCmdPTZAbsolute = 11018 // [field u32][vertical u8][horizontal u16]
	ptzSpeed        = 5     // 1 to 10
	ptzResetBoth    = 3
)

func hlFrame(cmd uint16, payload []byte) []byte {
	b := make([]byte, 16+len(payload))
	copy(b, "HL")
	b[2] = 5
	binary.LittleEndian.PutUint16(b[4:], cmd)
	binary.LittleEndian.PutUint16(b[6:], uint16(len(payload)))
	copy(b[16:], payload)
	return b
}

// kCommand is the frame a Wyze camera gets for a request.
func kCommand(req ptzRequest) []byte {
	switch {
	case req.Home:
		return hlFrame(kCmdPTZReset, []byte{ptzResetBoth})
	case req.Goto:
		// The camera counts pan 0 to 359 and tilt 0 to 180 with 90 level, as
		// its position reply (K11007) reads; ours are centred on 0.
		p := make([]byte, 7)
		p[4] = byte(req.Tilt + ptzTiltLimit)
		binary.LittleEndian.PutUint16(p[5:], uint16((req.Pan+360)%360))
		return hlFrame(kCmdPTZAbsolute, p)
	}
	dp, dt := req.delta()
	p := make([]byte, 5)
	binary.LittleEndian.PutUint16(p[0:], uint16(int16(dp)))
	binary.LittleEndian.PutUint16(p[2:], uint16(int16(dt)))
	p[4] = ptzSpeed
	return hlFrame(kCmdPTZRelative, p)
}

// ptzSession is a camera session that takes raw K-command frames: go2rtc's
// wyze.Client (through the pkkid/go2rtc patch in PATCHES.md), or a test stub.
type ptzSession interface {
	WriteIOCtrl(frame []byte) error
}

// ptzState is a camera's pan and tilt: the demo position, or the Wyze
// session while one is open. Its own lock, so a move never waits on s.mu
// while a camera is sent a frame.
type ptzState struct {
	mu      sync.Mutex
	session ptzSession
}

func (p *ptzState) set(s ptzSession) {
	p.mu.Lock()
	p.session = s
	p.mu.Unlock()
}

// send writes one frame to the open session, if any.
func (p *ptzState) send(frame []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.session == nil {
		return errPTZNotConnected
	}
	return p.session.WriteIOCtrl(frame)
}

var (
	errPTZNotConnected = errors.New("camera is not connected")
	errPTZFailed       = errors.New("camera did not take the move")
)

// handlePTZ answers POST /cameras/{id}/ptz.
func (s *Server) handlePTZ(w http.ResponseWriter, r *http.Request) {
	req, reqErr := parsePTZ(http.MaxBytesReader(w, r.Body, 1<<10))
	s.mu.Lock()
	cam := s.lookup(w, r)
	if cam == nil {
		s.mu.Unlock()
		return
	}
	if !cam.canPTZ {
		s.mu.Unlock()
		writeError(w, http.StatusNotImplemented, "not_supported", "camera cannot pan or tilt")
		return
	}
	if reqErr != nil {
		s.mu.Unlock()
		writeError(w, http.StatusBadRequest, "bad_request", reqErr.Error())
		return
	}
	if cam.wyze == nil { // demo: move the virtual position
		pos := cam.status.PTZ.apply(req)
		cam.status.PTZ = &pos
		s.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	id := cam.cfg.ID
	s.mu.Unlock()
	if err := cam.ptz.send(kCommand(req)); err != nil {
		if errors.Is(err, errPTZNotConnected) {
			writeError(w, http.StatusConflict, "not_connected", errPTZNotConnected.Error())
			return
		}
		// go2rtc's error text is not logged: keep only a fixed message.
		s.log.Warn("ptz", Entry{Camera: id, Code: "stream_error", Msg: errPTZFailed.Error()})
		writeError(w, http.StatusBadGateway, "stream_error", errPTZFailed.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

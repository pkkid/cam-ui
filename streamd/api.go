package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

// camera is one configured camera and, once it plays, its video. recv is
// the camera's compressed video feed: it outlives restarts and quality
// switches, so viewers stay attached to it while the player behind it
// changes.
type camera struct {
	lanReady      *latch
	offersPending int
	idle          *time.Timer
	cfg           CameraConfig
	clip          string      // demo clip name; "" unless a demo source
	wyze          *wyzeSource // nil unless a Wyze source
	kvs           *kvsCam     // nil unless a kvs source (kvs.go)
	canPTZ        bool        // the source says "ptz=true" (ptz.go)
	audio         listeners
	resize        func(byte) error // live LAN quality control, guarded by s.mu
	size          atomic.Uint64    // latest in-band video width and height
	session       sessionHolder    // the Wyze session pan, tilt and settings go over (wyze.go)
	// offers is the settings the source lists ("settings=night_vision,flip",
	// settings.go); demoSettings keeps a demo camera's values, as its
	// virtual pan position, across restarts and quality switches.
	offers       map[string]bool
	demoSettings map[string]any
	status       CameraStatus
	viewers      map[*localViewer]struct{}

	recv *videoFeed
	// feed serializes frame publication and subscriber changes.
	feed    sync.Mutex
	startup lanStartup // guarded by feed

	stop chan struct{} // closes the running player
	done chan struct{} // closed when that player has returned
	gen  uint64        // bumped on every halt, so a stale player's report is dropped

	// Touched only by the running player; players never overlap.
	ts           uint32
	bytesPerSec  atomic.Int64 // last second's bytes, -1 until measured
	input        *inputMeter
	framesPerSec atomic.Int64 // last second's frames when the source does not say, -1 until measured
	lastVideo    atomic.Int64 // unix nanoseconds of the player's last video frame (or of going live, before the first)
}

// Server holds the camera list and handles private control requests.
type Server struct {
	auth    Auth
	log     *Logger
	demoDir string
	mu      sync.RWMutex
	cameras map[string]*camera
	order   []string
	// dialing holds, per camera id, a channel closed once that id's last
	// Wyze connection is closed or failed, so connections to one camera
	// never overlap, across restarts and replaced sources alike.
	dialing map[string]chan struct{}
}

func NewServer(log *Logger, demoDir string) *Server {
	return &Server{log: log, demoDir: demoDir, cameras: map[string]*camera{}, dialing: map[string]chan struct{}{}}
}

var errBadCamera = errors.New("camera needs an id")

// SetCameras replaces the camera list. A camera resent with the same
// source and path keeps playing (and keeps its viewers); a changed quality
// switches its clip. A camera whose source is refused stays listed as
// unsupported with a stream_error, so the engine sees why.
func (s *Server) SetCameras(list []CameraConfig) {
	s.mu.Lock()
	next := map[string]*camera{}
	var order []string
	var drop []func()
	for _, c := range list {
		if c.ID == "" || next[c.ID] != nil {
			s.log.Warn("camera", Entry{Code: "bad_camera", Msg: errBadCamera.Error()})
			continue
		}
		if c.Quality != "sd" {
			c.Quality = "hd"
		}
		order = append(order, c.ID)
		if old := s.cameras[c.ID]; old != nil && old.cfg.Source == c.Source && old.cfg.Path == c.Path && old.cfg.OnDemand == c.OnDemand {
			next[c.ID] = old
			s.changeQuality(old, c.Quality)
			continue
		}
		if old := s.cameras[c.ID]; old != nil && s.swapKVS(old, c) { // viewers stay attached
			next[c.ID] = old
			continue
		}
		cam := &camera{cfg: c, status: CameraStatus{ID: c.ID, State: "connecting"}, viewers: map[*localViewer]struct{}{}}
		if c.Path != "" {
			cam.status.Path = ptr(c.Path)
		}
		if err := s.accept(cam); err != nil {
			code := errorCode(err)
			cam.status.setFailed("unsupported", code, err.Error())
			s.log.Warn("source_refused", Entry{Camera: c.ID, Code: code, Msg: err.Error()})
		} else {
			s.restart(cam)
		}
		next[c.ID] = cam
	}
	for id, old := range s.cameras {
		if next[id] != old {
			drop = append(drop, s.retire(old))
		}
	}
	s.cameras, s.order = next, order
	s.mu.Unlock()
	for _, closeViewers := range drop {
		closeViewers()
	}
	n := len(order)
	s.log.Info("cameras", Entry{Count: &n})
}

// accept checks a camera's source against the allowlist and reads what the
// player needs from it.
func (s *Server) accept(cam *camera) error {
	scheme, err := checkSource(cam.cfg.Source)
	if err != nil {
		return err
	}
	if scheme == "wyze" {
		if cam.wyze, err = parseWyzeSource(cam.cfg.Source); err != nil {
			return err
		}
		cam.canPTZ = sourcePTZ(cam.cfg.Source)
		cam.offers = sourceSettings(cam.cfg.Source)
		return nil
	}
	if scheme == "kvs" {
		return cam.acceptKVS()
	}
	name, err := demoClipName(cam.cfg.Source)
	if err != nil {
		return err
	}
	cam.clip = name
	cam.offers, cam.demoSettings = sourceSettings(cam.cfg.Source), map[string]any{}
	if cam.canPTZ = sourcePTZ(cam.cfg.Source); cam.canPTZ {
		cam.status.PTZ = &PTZPosition{}
	}
	return nil
}

// restart stops the camera's player, if any, and starts it again at the
// camera's quality. Viewers stay attached. Caller holds s.mu.
func (s *Server) restart(cam *camera) {
	cam.halt()
	cam.status.Talk = false
	cam.status.State, cam.status.Since = "connecting", nil
	if cam.wyze != nil {
		if cam.onDemand() && len(cam.viewers) == 0 {
			cam.status.setClosed()
			return
		}
		s.startWyze(cam)
		return
	}
	if cam.kvs != nil {
		s.startKVS(cam)
		return
	}
	c, err := loadClip(s.demoDir, cam.clip, cam.cfg.Quality)
	if err != nil {
		cam.status.setFailed("offline", "stream_error", err.Error())
		s.log.Warn("stream_error", Entry{Camera: cam.cfg.ID, Code: "stream_error", Msg: err.Error()})
		return
	}
	if cam.recv == nil {
		cam.recv = newVideoFeed(c.codec)
	}
	cam.status.setLive("h264", c.width, c.height, demoFPS)
	cam.input = &inputMeter{}
	cam.bytesPerSec.Store(-1)
	cam.stop, cam.done = make(chan struct{}), make(chan struct{})
	go cam.play(c, cam.stop, cam.done)
	s.log.Info("live", Entry{Camera: cam.cfg.ID, Msg: cam.cfg.Quality})
}

// halt stops the player and waits for it, so two never feed the receiver.
func (cam *camera) halt() {
	cam.disarmIdle()
	if cam.lanReady != nil {
		cam.lanReady.fire()
		cam.lanReady = nil
	}
	cam.gen++
	cam.resize = nil
	if cam.kvs != nil && cam.recv != nil {
		cam.recv.OnKeyframe(nil)
	}
	if cam.stop == nil {
		return
	}
	close(cam.stop)
	<-cam.done
	cam.feed.Lock()
	cam.startup = lanStartup{}
	cam.feed.Unlock()
	cam.stop, cam.done = nil, nil
	cam.size.Store(0)
}

// retire stops a camera that left the list and returns a func that closes
// its viewers, for the caller to run outside the lock. Caller holds s.mu.
func (s *Server) retire(cam *camera) func() {
	cam.halt()
	conns := make([]*localViewer, 0, len(cam.viewers))
	for conn := range cam.viewers {
		conns = append(conns, conn)
	}
	clear(cam.viewers)
	return func() {
		for _, conn := range conns {
			cam.detach(conn)
		}
	}
}

// Close stops every camera and closes every viewer.
func (s *Server) Close() {
	s.mu.Lock()
	var drop []func()
	for _, cam := range s.cameras {
		drop = append(drop, s.retire(cam))
	}
	s.cameras, s.order = map[string]*camera{}, nil
	s.mu.Unlock()
	for _, closeViewers := range drop {
		closeViewers()
	}
}

// Status returns every camera's status in the order the engine sent them.
func (s *Server) Status() []CameraStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]CameraStatus, 0, len(s.order))
	for _, id := range s.order {
		out = append(out, s.cameras[id].snapshot())
	}
	return out
}

// lookup finds a camera for a /cameras/{id}/... route, answering 404 for an
// unknown one and 501 for one whose source was refused. Caller holds s.mu.
func (s *Server) lookup(w http.ResponseWriter, r *http.Request) *camera {
	cam := s.cameras[r.PathValue("id")]
	if cam == nil {
		writeError(w, http.StatusNotFound, "not_found", "unknown camera")
		return nil
	}
	if cam.clip == "" && cam.wyze == nil && cam.kvs == nil {
		writeError(w, http.StatusNotImplemented, "not_supported", "camera source is not supported")
		return nil
	}
	return cam
}

// Handler is the HTTP API; every route needs the bearer token. No CORS
// headers are ever set, so a web page cannot read it.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"cameras": s.Status()})
	})
	mux.HandleFunc("POST /cameras/{id}/webrtc", s.handleWebRTC)
	mux.HandleFunc("POST /cameras/{id}/talk/{viewer}/{action}", s.handleTalk)
	mux.HandleFunc("POST /cameras/{id}/restart", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if cam := s.lookup(w, r); cam != nil {
			s.log.Info("restart", Entry{Camera: cam.cfg.ID})
			s.restart(cam)
			w.WriteHeader(http.StatusNoContent)
		}
	})
	mux.HandleFunc("POST /cameras/{id}/quality", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Quality string `json:"quality"`
		}
		err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&body)
		s.mu.Lock()
		defer s.mu.Unlock()
		cam := s.lookup(w, r)
		if cam == nil {
			return
		}
		if err != nil || (body.Quality != "hd" && body.Quality != "sd") {
			writeError(w, http.StatusBadRequest, "bad_request", `quality must be "hd" or "sd"`)
			return
		}
		s.changeQuality(cam, body.Quality)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /cameras/{id}/ptz", s.handlePTZ)
	mux.HandleFunc("POST /cameras/{id}/settings", s.handleSetting)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "no such route")
	})
	return s.auth.Require(mux)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, errCode, msg string) {
	writeJSON(w, code, map[string]any{"error": map[string]string{"code": errCode, "message": msg}})
}

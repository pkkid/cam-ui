package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"
)

// LastError is a camera's most recent failure.
type LastError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	At      string `json:"at"`
}

// CameraStatus is one camera in GET /status. Field names follow
// StreamStatus in docs/architecture/data-model.md.
type CameraStatus struct {
	ID        string     `json:"id"`
	State     string     `json:"state"`
	Path      *string    `json:"path"`
	Route     *string    `json:"route"`
	Codec     *string    `json:"codec"`
	Width     *int       `json:"width"`
	Height    *int       `json:"height"`
	FPS       *float64   `json:"fps"`
	Kbps      *float64   `json:"kbps"`
	Viewers   int        `json:"viewers"`
	Since     *string    `json:"since"`
	LastError *LastError `json:"lastError"`
}

type camera struct {
	cfg    CameraConfig
	status CameraStatus
}

// Server holds the camera list and answers the HTTP API.
type Server struct {
	auth    Auth
	log     *Logger
	mu      sync.RWMutex
	cameras map[string]*camera
	order   []string
}

func NewServer(log *Logger) *Server {
	return &Server{log: log, cameras: map[string]*camera{}}
}

var errBadCamera = errors.New("camera needs an id")

// SetCameras replaces the camera list. A camera whose source is refused
// stays listed as unsupported with a stream_error, so the engine sees why.
func (s *Server) SetCameras(list []CameraConfig) {
	next := map[string]*camera{}
	var order []string
	now := time.Now().UTC().Format(time.RFC3339)
	for _, c := range list {
		if c.ID == "" || next[c.ID] != nil {
			s.log.Warn("camera", Entry{Code: "bad_camera", Msg: errBadCamera.Error()})
			continue
		}
		st := CameraStatus{ID: c.ID, State: "connecting"}
		if c.Path != "" {
			p := c.Path
			st.Path = &p
		}
		if _, err := checkSource(c.Source); err != nil {
			st.State = "unsupported"
			st.LastError = &LastError{Code: "stream_error", Message: err.Error(), At: now}
			s.log.Warn("source_refused", Entry{Camera: c.ID, Code: "stream_error", Msg: err.Error()})
		}
		next[c.ID] = &camera{cfg: c, status: st}
		order = append(order, c.ID)
	}
	s.mu.Lock()
	s.cameras, s.order = next, order
	s.mu.Unlock()
	n := len(order)
	s.log.Info("cameras", Entry{Count: &n})
}

// Status returns every camera's status in the order the engine sent them.
func (s *Server) Status() []CameraStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]CameraStatus, 0, len(s.order))
	for _, id := range s.order {
		out = append(out, s.cameras[id].status)
	}
	return out
}

func (s *Server) has(id string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cameras[id] != nil
}

// Handler is the HTTP API; every route needs the bearer token. No CORS
// headers are ever set, so a web page cannot read it.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"cameras": s.Status()})
	})
	notYet := func(w http.ResponseWriter, r *http.Request) {
		if !s.has(r.PathValue("id")) {
			writeError(w, http.StatusNotFound, "not_found", "unknown camera")
			return
		}
		writeError(w, http.StatusNotImplemented, "not_supported", "not implemented yet")
	}
	for _, p := range []string{
		"POST /cameras/{id}/webrtc", "POST /cameras/{id}/restart",
		"POST /cameras/{id}/quality", "POST /cameras/{id}/ptz",
		"GET /cameras/{id}/snapshot",
	} {
		mux.HandleFunc(p, notYet)
	}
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

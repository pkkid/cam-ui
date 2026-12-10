package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

// Camera settings over the camera session: POST /cameras/{id}/settings
// takes exactly
//
//	{"name":"night_vision","value":"auto"}  "auto", "on" or "off"
//	{"name":"status_light","value":true}    status_light, flip and logo take true or false
//
// A camera takes a setting only when its source lists it in its query
// ("settings=night_vision,flip"; the engine adds it from the camera's
// capabilities), so streamd never decides by brand or model. Demo cameras
// keep the value, as they keep their virtual pan position; Wyze cameras
// get the setting's K-command over the session that is already streaming
// (the holder in wyze.go, shared with pan and tilt). Nothing about a
// setting is logged: the value says what someone did to a camera at home.
// See docs/architecture/stream-server.md#settings.

// settingValues checks each setting's value; its keys are every setting
// streamd knows.
var settingValues = map[string]func(json.RawMessage) (any, bool){
	"night_vision": func(raw json.RawMessage) (any, bool) {
		var v string
		if json.Unmarshal(raw, &v) != nil || (v != "auto" && v != "on" && v != "off") {
			return nil, false
		}
		return v, true
	},
	"status_light": boolValue,
	"flip":         boolValue,
	"logo":         boolValue,
}

// boolValue takes only JSON true or false: never "true", 1 or null.
func boolValue(raw json.RawMessage) (any, bool) {
	switch string(raw) {
	case "true":
		return true, true
	case "false":
		return false, true
	}
	return nil, false
}

// wyzeSettingFrames builds each setting's K-command frame for a Wyze
// session. Empty: a setting joins only with a public, non-AGPL source for
// its command (M6.8, docs/wyze-api/endpoints.md). A setting without a
// frame answers 501 on a Wyze camera even when its source lists it.
var wyzeSettingFrames = map[string]func(value any) []byte{}

// settingRequest is one decoded request: a known setting and its checked value.
type settingRequest struct {
	Name  string
	Value any // string for night_vision, bool for the others
}

var (
	errSettingRequest = errors.New(`send {"name":"night_vision","value":"auto|on|off"} or {"name":"status_light|flip|logo","value":true|false}`)
	errSettingOffered = errors.New("camera does not offer that setting")
	errSettingFailed  = errors.New("camera did not take the setting")
)

// parseSetting reads a request body. Anything but exactly one well-formed
// shape is refused, so a typo can never change a camera.
func parseSetting(r io.Reader) (settingRequest, error) {
	var body struct {
		Name  *string         `json:"name"`
		Value json.RawMessage `json:"value"`
	}
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil || dec.Decode(&struct{}{}) != io.EOF || body.Name == nil || body.Value == nil {
		return settingRequest{}, errSettingRequest
	}
	check := settingValues[*body.Name]
	if check == nil {
		return settingRequest{}, errSettingRequest
	}
	v, ok := check(body.Value)
	if !ok {
		return settingRequest{}, errSettingRequest
	}
	return settingRequest{Name: *body.Name, Value: v}, nil
}

// sourceSettings is the settings a source's query lists: one "settings"
// key, comma separated. Names streamd does not know are skipped.
func sourceSettings(source string) map[string]bool {
	q := sourceQuery(source)
	if len(q["settings"]) != 1 {
		return nil
	}
	out := map[string]bool{}
	for _, name := range strings.Split(q.Get("settings"), ",") {
		if settingValues[name] != nil {
			out[name] = true
		}
	}
	return out
}

// handleSetting answers POST /cameras/{id}/settings: 204 sent (or kept, on
// a demo camera), 400 a bad body, 501 a setting the camera does not offer,
// 409 not_connected while no session is open, 502 a failed write.
func (s *Server) handleSetting(w http.ResponseWriter, r *http.Request) {
	req, reqErr := parseSetting(http.MaxBytesReader(w, r.Body, 1<<10))
	s.mu.Lock()
	cam := s.lookup(w, r)
	if cam == nil {
		s.mu.Unlock()
		return
	}
	if reqErr != nil {
		s.mu.Unlock()
		writeError(w, http.StatusBadRequest, "bad_request", reqErr.Error())
		return
	}
	if !cam.offers[req.Name] {
		s.mu.Unlock()
		writeError(w, http.StatusNotImplemented, "not_supported", errSettingOffered.Error())
		return
	}
	if cam.wyze == nil { // demo: keep the value
		cam.demoSettings[req.Name] = req.Value
		s.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.mu.Unlock()
	frame := wyzeSettingFrames[req.Name]
	if frame == nil {
		writeError(w, http.StatusNotImplemented, "not_supported", errSettingOffered.Error())
		return
	}
	if err := cam.session.send(frame(req.Value)); err != nil {
		if errors.Is(err, errNotConnected) {
			writeError(w, http.StatusConflict, "not_connected", errNotConnected.Error())
			return
		}
		// Fixed message, and no log line: go2rtc's error text may carry the camera's address.
		writeError(w, http.StatusBadGateway, "stream_error", errSettingFailed.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

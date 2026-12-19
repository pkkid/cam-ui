package main

import (
	"math"
	"time"
)

// LastError is a camera's most recent failure.
type LastError struct {
	Cause   string `json:"cause,omitempty"`
	Code    string `json:"code"`
	Message string `json:"message"`
	At      string `json:"at"`
}

// CameraStatus is one camera in GET /status. Field names follow
// StreamStatus in docs/architecture/data-model.md.
type CameraStatus struct {
	Input     *InputStatus `json:"input,omitempty"`
	OnDemand  bool         `json:"onDemand,omitempty"`
	Talk      bool         `json:"talk,omitempty"`
	ID        string       `json:"id"`
	State     string       `json:"state"`
	Path      *string      `json:"path"`
	Route     *string      `json:"route"`
	Codec     *string      `json:"codec"`
	Width     *int         `json:"width"`
	Height    *int         `json:"height"`
	FPS       *float64     `json:"fps"`
	Kbps      *float64     `json:"kbps"`
	Viewers   int          `json:"viewers"`
	Since     *string      `json:"since"`
	LastError *LastError   `json:"lastError"`
	// PTZ is a demo camera's virtual pan and tilt; absent for other cameras.
	PTZ *PTZPosition `json:"ptz,omitempty"`
}

func now() string { return time.Now().UTC().Format(time.RFC3339) }

func ptr[T any](v T) *T { return &v }

func positive[T int | float64](v T) *T {
	if v <= 0 {
		return nil
	}
	return &v
}

// setLive marks a camera as playing video of the given shape. A width,
// height or fps of 0 is unknown (null).
func (st *CameraStatus) setLive(codec string, width, height int, fps float64) {
	st.State = "live"
	st.Codec, st.Width, st.Height, st.FPS = ptr(codec), positive(width), positive(height), positive(fps)
	st.Kbps = nil
	if st.Since == nil {
		st.Since = ptr(now())
	}
	st.LastError = nil
}

// setFailed marks a camera as not playing, with the reason. Video fields
// go back to unknown.
func (st *CameraStatus) setFailed(state, code, msg string) {
	st.Talk = false
	st.State = state
	st.Route, st.Codec, st.Width, st.Height, st.FPS, st.Kbps, st.Since = nil, nil, nil, nil, nil, nil, nil
	st.LastError = &LastError{Code: code, Message: msg, At: time.Now().UTC().Format(time.RFC3339Nano)}
}

// setClosed marks a lazy camera with no session open: connecting, with
// no video fields and no error, since null.
func (st *CameraStatus) setClosed() {
	st.Talk = false
	st.State = "connecting"
	st.Route, st.Codec, st.Width, st.Height, st.FPS, st.Kbps, st.Since = nil, nil, nil, nil, nil, nil, nil
	st.LastError = nil
}

// snapshot is the status as GET /status reports it: the stored fields plus
// the live counters (viewers, measured bitrate).
func (c *camera) snapshot() CameraStatus {
	st := c.status
	st.OnDemand = c.onDemand()
	st.Viewers = len(c.viewers)
	if st.State == "live" {
		st.Input = c.input.snapshot()
		if size := c.size.Load(); size != 0 {
			st.Width, st.Height = ptr(int(size>>32)), ptr(int(uint32(size)))
		}
		if b := c.bytesPerSec.Load(); b >= 0 {
			st.Kbps = ptr(math.Round(float64(b)*8/1000*10) / 10)
		}
		if f := c.framesPerSec.Load(); st.FPS == nil && f > 0 {
			st.FPS = ptr(float64(f))
		}
	}
	return st
}

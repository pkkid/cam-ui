package main

import (
	"bufio"
	"encoding/json"
	"io"
)

// maxLine bounds one stdin message (a camera list is a few KB).
const maxLine = 4 << 20

// CameraConfig is one camera from a "cameras" message. Source is secret: it
// stays in memory and never reaches logs, errors or the HTTP API.
type CameraConfig struct {
	OnDemand bool   `json:"onDemand,omitempty"`
	ID       string `json:"id"`
	Source   string `json:"source"`
	Path     string `json:"path"`
	Quality  string `json:"quality"`
}

type message struct {
	controlRequest
	Type    string         `json:"type"`
	Token   string         `json:"token"`
	Cameras []CameraConfig `json:"cameras"`
	// Seq numbers a "cameras" message; the "applied" log line echoes it once
	// the list (sources included) is in /status.
	Seq *int64 `json:"seq"`
}

// readStdin applies messages until stdin closes or a quit arrives. Bad lines
// are logged by type only, never by content.
func readStdin(r io.Reader, srv *Server, log *Logger, pipe *controlPipe) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), maxLine)
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var m message
		if err := json.Unmarshal(line, &m); err != nil {
			log.Warn("stdin", Entry{Code: "bad_message"})
			continue
		}
		switch m.Type {
		case "hello":
			if !srv.auth.Set(m.Token) {
				log.Warn("hello", Entry{Code: "bad_token"})
				continue
			}
			log.Info("hello", Entry{})
		case "cameras":
			srv.SetCameras(m.Cameras)
			// SetCameras returns once the list is in /status: the engine waits
			// for this line, not for the ids, to know new sources are in use.
			log.Info("applied", Entry{Seq: m.Seq})
		case "request":
			pipe.submit(m.controlRequest, m.Token)
		case "cancel":
			pipe.cancel(m.ID)
		case "quit":
			log.Info("quit", Entry{})
			return
		default:
			log.Warn("stdin", Entry{Code: "unknown_type"})
		}
	}
	if err := sc.Err(); err != nil {
		log.Error("stdin", Entry{Code: "read_failed"})
		return
	}
	log.Info("stdin_closed", Entry{})
}

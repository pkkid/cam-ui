package main

import (
	"encoding/json"
	"io"
	"strings"
	"sync"
	"time"
)

// Logger writes one JSON line per event to stderr. Its fields are fixed on
// purpose: there is no free-form map, so a source URL, key or token cannot
// be logged by accident. Msg is scrubbed of anything that looks like a URL.
type Logger struct {
	mu  sync.Mutex
	out io.Writer
}

// Entry is one log line. Camera is a camera id, never a source.
type Entry struct {
	Level  string `json:"level"`
	Event  string `json:"event"`
	Camera string `json:"camera,omitempty"`
	Code   string `json:"code,omitempty"`
	Msg    string `json:"msg,omitempty"`
	Count  *int   `json:"count,omitempty"`
	Port   int    `json:"port,omitempty"`
	// Seq echoes a "cameras" message's sequence number ("applied").
	Seq *int64 `json:"seq,omitempty"`
}

func NewLogger(out io.Writer) *Logger { return &Logger{out: out} }

func (l *Logger) Log(e Entry) {
	if e.Level == "" {
		e.Level = "info"
	}
	e.Msg = scrub(e.Msg)
	line, err := json.Marshal(struct {
		Time string `json:"time"`
		Entry
	}{time.Now().UTC().Format(time.RFC3339Nano), e})
	if err != nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.out.Write(append(line, '\n'))
}

func (l *Logger) Info(event string, e Entry)  { e.Level, e.Event = "info", event; l.Log(e) }
func (l *Logger) Warn(event string, e Entry)  { e.Level, e.Event = "warn", event; l.Log(e) }
func (l *Logger) Error(event string, e Entry) { e.Level, e.Event = "error", event; l.Log(e) }

// scrub replaces any word that carries a scheme ("x://" or "x:" followed by
// more text, as go2rtc sources do) with "[redacted]".
func scrub(s string) string {
	if s == "" {
		return s
	}
	words := strings.Fields(s)
	for i, w := range words {
		if j := strings.Index(w, ":"); j > 0 && j < len(w)-1 && isScheme(w[:j]) {
			words[i] = "[redacted]"
		}
	}
	return strings.Join(words, " ")
}

func isScheme(s string) bool {
	for i, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z':
		case i > 0 && (r >= '0' && r <= '9' || r == '+' || r == '-' || r == '.'):
		default:
			return false
		}
	}
	return true
}

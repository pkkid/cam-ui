package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// The only control transport is the parent's inherited pipes. Reuse the
// route validators and status codes in memory, without any listening socket.
type controlRequest struct {
	ID          int64  `json:"id"`
	Method      string `json:"method"`
	Path        string `json:"path"`
	ContentType string `json:"contentType"`
	Body        string `json:"body"`
}

type controlReply struct {
	ID          int64  `json:"id"`
	Status      int    `json:"status"`
	ContentType string `json:"contentType,omitempty"`
	Body        string `json:"body,omitempty"`
}

type response struct {
	header http.Header
	status int
	bytes.Buffer
}

func (r *response) Header() http.Header  { return r.header }
func (r *response) WriteHeader(code int) { r.status = code }

type controlPipe struct {
	ctx     context.Context
	handler http.Handler
	stop    context.CancelFunc
	mu      sync.Mutex
	pending map[int64]context.CancelFunc
	workers sync.WaitGroup
	write   sync.Mutex
	out     *json.Encoder
}

func newControlPipe(ctx context.Context, h http.Handler, w io.Writer, stop context.CancelFunc) *controlPipe {
	return &controlPipe{ctx: ctx, handler: h, stop: stop, pending: make(map[int64]context.CancelFunc), out: json.NewEncoder(w)}
}

func (p *controlPipe) reply(r controlReply) {
	p.write.Lock()
	defer p.write.Unlock()
	if p.out.Encode(r) != nil {
		p.stop()
	}
}

func (p *controlPipe) cancel(id int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if cancel := p.pending[id]; cancel != nil {
		cancel()
	}
}

func (p *controlPipe) submit(call controlRequest, token string) {
	p.mu.Lock()
	if p.ctx.Err() != nil || call.ID <= 0 || p.pending[call.ID] != nil {
		p.mu.Unlock()
		return
	}
	if len(p.pending) >= 64 {
		p.mu.Unlock()
		p.reply(controlReply{ID: call.ID, Status: 503})
		return
	}
	ctx, cancel := context.WithTimeout(p.ctx, 15*time.Second)
	p.pending[call.ID] = cancel
	p.workers.Add(1)
	p.mu.Unlock()

	// A camera waiting on media must never block stdin or another status read.
	go func() {
		defer p.workers.Done()
		defer func() { p.mu.Lock(); delete(p.pending, call.ID); p.mu.Unlock(); cancel() }()
		result := controlReply{ID: call.ID, Status: 400}
		if (call.Method == "GET" || call.Method == "POST") && strings.HasPrefix(call.Path, "/") {
			req, err := http.NewRequestWithContext(ctx, call.Method, call.Path, strings.NewReader(call.Body))
			if err == nil {
				req.Header.Set("Authorization", "Bearer "+token)
				req.Header.Set("Content-Type", call.ContentType)
				wr := &response{header: make(http.Header), status: http.StatusOK}
				p.handler.ServeHTTP(wr, req)
				result.Status = wr.status
				result.ContentType = wr.header.Get("Content-Type")
				result.Body = wr.String()
			}
		}
		if ctx.Err() == nil {
			p.reply(result)
		}
	}()
}

func (p *controlPipe) wait() {
	// After cancellation submit cannot register any more work.
	p.mu.Lock()
	p.mu.Unlock()
	drained := make(chan struct{})
	go func() { p.workers.Wait(); close(drained) }()
	select {
	case <-drained:
	case <-time.After(2 * time.Second):
	}
}

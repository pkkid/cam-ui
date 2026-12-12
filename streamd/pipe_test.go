package main

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestControlPipeCancellation(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	entered, left := make(chan struct{}), make(chan struct{})
	var out syncBuffer
	p := newControlPipe(ctx, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			close(entered)
			<-r.Context().Done()
			close(left)
			return
		}
		w.WriteHeader(204)
	}), &out, stop)
	p.submit(controlRequest{ID: 1, Method: "GET", Path: "/slow"}, "")
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("slow request never entered")
	}
	p.submit(controlRequest{ID: 2, Method: "GET", Path: "/status"}, "")
	deadline := time.Now().Add(time.Second)
	for !strings.Contains(out.String(), `"id":2,"status":204`) {
		if time.Now().After(deadline) {
			t.Fatal("fast reply stuck behind slow call")
		}
		time.Sleep(time.Millisecond)
	}
	p.cancel(1)
	select {
	case <-left:
	case <-time.After(time.Second):
		t.Fatal("caller cancellation did not reach the worker")
	}
	stop()
	p.wait()
	if strings.Contains(out.String(), `"id":1`) {
		t.Fatal("cancelled request sent a reply")
	}
}

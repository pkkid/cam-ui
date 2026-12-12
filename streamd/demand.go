package main

import (
	"context"
	"time"
)

func (cam *camera) onDemand() bool {
	return cam.kvs != nil || (cam.wyze != nil && cam.cfg.OnDemand)
}

// An offer is a lease until the viewer joins or negotiation fails.
// Call under s.mu. Failed cameras wait for the engine's bounded retry.
func (s *Server) reserve(cam *camera) *latch {
	cam.offersPending++
	cam.disarmIdle()
	if cam.status.State != "connecting" {
		return nil
	}
	if cam.kvs != nil {
		return s.openKVS(cam)
	}
	if cam.stop == nil {
		s.startWyze(cam)
	}
	return cam.lanReady
}

func (s *Server) releaseOffer(cam *camera) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cam.offersPending--
	if s.cameras[cam.cfg.ID] == cam {
		s.armIdle(cam)
	}
}

func waitSource(ctx context.Context, ready *latch) {
	if ready == nil {
		return
	}
	t := time.NewTimer(time.Duration(offerWait.Load()))
	defer t.Stop()
	select {
	case <-ready.ch:
	case <-t.C:
	case <-ctx.Done():
	}
}

// A fired timer can already be waiting for the lock. Invalidate it too.
func (cam *camera) disarmIdle() {
	if cam.idle != nil {
		cam.idle.Stop()
		cam.idle = nil
	}
}

func (s *Server) armIdle(cam *camera) {
	if len(cam.viewers) > 0 || cam.offersPending > 0 || cam.stop == nil || !cam.onDemand() {
		return
	}
	cam.disarmIdle()
	var timer *time.Timer
	timer = time.AfterFunc(time.Duration(idleClose.Load()), func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if cam.idle != timer || s.cameras[cam.cfg.ID] != cam {
			return
		}
		cam.idle = nil
		// Preserve failures. Only a deliberate retry can reset that budget.
		if cam.status.State != "live" && cam.status.State != "connecting" {
			return
		}
		cam.halt()
		cam.status.setClosed()
		if cam.kvs != nil {
			cam.kvs.open = false
			s.log.Info("kvs_closed", Entry{Camera: cam.cfg.ID})
		} else {
			s.log.Info("lan_closed", Entry{Camera: cam.cfg.ID})
		}
	})
	cam.idle = timer
}

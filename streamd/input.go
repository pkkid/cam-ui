package main

import (
	"sync"
	"time"

	"github.com/pion/rtp"
	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk"
)

// One source session, independent of the number of local players.
type InputStatus struct {
	tutk.VideoStats
	Keyframes  uint64 `json:"keyframes"`
	IntervalMS *int64 `json:"intervalMs"`
}

type inputMeter struct {
	mu      sync.Mutex
	status  InputStatus
	lastKey time.Time
}

func (m *inputMeter) snapshot() *InputStatus {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.status
	return &s
}

func (m *inputMeter) key(now time.Time) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.lastKey.IsZero() {
		m.status.IntervalMS = ptr(now.Sub(m.lastKey).Milliseconds())
	}
	m.lastKey = now
	m.status.Keyframes++
}

func (m *inputMeter) packets(stats tutk.VideoStats) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.status.VideoStats = stats
	m.mu.Unlock()
}

// Track just headers, never payloads. Account for a gap only after 64
// sequence numbers have passed it. This does not delay media delivery.
type rtpMeter struct {
	stats         tutk.VideoStats
	next, highest uint16
	started       bool
	pending       [64]struct {
		seen, marker bool
		timestamp    uint32
	}
	frame         uint32
	open, damaged bool
}

func (r *rtpMeter) observe(p *rtp.Packet) {
	if !r.started {
		r.started, r.next, r.highest = true, p.SequenceNumber, p.SequenceNumber
	}
	distance := int(int16(p.SequenceNumber - r.next))
	if distance < 0 {
		return
	}
	for distance >= len(r.pending) {
		r.consume()
		distance--
	}
	slot := &r.pending[p.SequenceNumber%64]
	if slot.seen {
		return
	}
	if int16(p.SequenceNumber-r.highest) < 0 {
		r.stats.Reordered++
	} else {
		r.highest = p.SequenceNumber
	}
	slot.seen, slot.timestamp, slot.marker = true, p.Timestamp, p.Marker
	for r.pending[r.next%64].seen {
		r.consume()
	}
}

func (r *rtpMeter) consume() {
	slot := &r.pending[r.next%64]
	r.next++
	if !slot.seen {
		r.stats.Missing++
		r.damaged = true
		return
	}
	slot.seen = false
	if r.open && slot.timestamp != r.frame {
		r.stats.Incomplete++
		r.damaged = false
	}
	r.open, r.frame = !slot.marker, slot.timestamp
	if slot.marker && r.damaged {
		r.stats.Incomplete++
		r.damaged = false
	}
}

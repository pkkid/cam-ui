package main

import (
	"testing"
	"time"

	"github.com/pion/rtp"
)

func TestInputMeter(t *testing.T) {
	var m inputMeter
	start := time.Now()
	m.key(start)
	first := m.snapshot()
	m.key(start.Add(2 * time.Second))
	if s := m.snapshot(); first.IntervalMS != nil || s.Keyframes != 2 || *s.IntervalMS != 2000 {
		t.Fatal("keyframe interval")
	}

	var r rtpMeter
	push := func(n uint16, marker bool) {
		r.observe(&rtp.Packet{Header: rtp.Header{SequenceNumber: n, Timestamp: 42, Marker: marker}})
	}
	push(65534, false)
	push(0, true)
	push(0, true)
	push(65535, false)
	push(1, false)
	for i := 3; i < 66; i++ {
		push(uint16(i), true)
	}
	if r.stats.Missing != 0 || r.stats.Incomplete != 0 {
		t.Fatal("premature loss", r.stats)
	}
	push(66, true)
	push(2, false)
	m.packets(r.stats)
	if s := m.snapshot(); s.Missing != 1 || s.Incomplete != 1 || s.Reordered != 1 {
		t.Fatal("loss after reorder window", s)
	}
}

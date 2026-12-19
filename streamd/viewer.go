package main

import (
	"sync/atomic"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	pion "github.com/pion/webrtc/v4"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264"
)

// Frames remain compressed. cam.feed serializes publication and subscriber
// changes, never a network write. The camera clock survives viewer changes.
type videoFeed struct {
	codec       *core.Codec
	subscribers map[*localViewer]struct{}
	repair      atomic.Pointer[func()]
}

func newVideoFeed(codec *core.Codec) *videoFeed {
	return &videoFeed{codec: codec, subscribers: make(map[*localViewer]struct{})}
}

func (f *videoFeed) OnKeyframe(fn func()) {
	if fn == nil {
		f.repair.Store(nil)
	} else {
		f.repair.Store(&fn)
	}
}
func (f *videoFeed) RequestKeyframe() {
	if fn := f.repair.Load(); fn != nil {
		go (*fn)()
	}
}

const queueFrames = 8

// LAN cameras do not handle the viewer's keyframe requests. Bridge just
// the setup delay with a recent IDR and its uninterrupted dependencies.
// All packets are immutable and owned by this producer generation.
const startupAge = 350 * time.Millisecond
const startupBytes = 2 << 20

type lanStartup struct {
	since  time.Time
	frames []*rtp.Packet
	bytes  int
}

func (b *lanStartup) push(p *rtp.Packet, now time.Time) {
	if h264.IsKeyframe(p.Payload) {
		*b = lanStartup{since: now}
	} else {
		n := len(b.frames)
		if n == 0 {
			return
		}
		if now.Sub(b.since) > startupAge || n >= queueFrames-1 || p.SequenceNumber != b.frames[n-1].SequenceNumber+1 {
			*b = lanStartup{}
			return
		}
	}
	if len(p.Payload) > startupBytes-b.bytes {
		*b = lanStartup{}
		return
	}
	b.frames = append(b.frames, p)
	b.bytes += len(p.Payload)
}

// Called once under cam.feed when the local peer can actually send.
// Never enqueue a delta on its own or serve an old picture after a gap.
func (b *lanStartup) join(v *localViewer, now time.Time) {
	v.pending = false
	v.needsKey = len(b.frames) == 0 || now.Sub(b.since) > startupAge
	if !v.needsKey {
		for _, p := range b.frames {
			v.frames <- p
		}
	}
}

type localViewer struct {
	pending  bool // LAN viewer still negotiating, guarded by cam.feed
	pc       *pion.PeerConnection
	frames   chan *rtp.Packet
	needsKey bool // protected by cam.feed
}

func (f *videoFeed) WriteRTP(p *rtp.Packet) {
	for v := range f.subscribers {
		if v.pending {
			continue
		}
		if len(v.frames) == cap(v.frames) {
			// An overloaded viewer should never replay a backlog of stale pictures.
			for len(v.frames) > 0 {
				select {
				case <-v.frames:
				default:
				}
			}
			v.needsKey = true
			if !h264.IsKeyframe(p.Payload) {
				f.RequestKeyframe()
			}
		}
		if v.needsKey {
			if !h264.IsKeyframe(p.Payload) {
				continue
			}
			v.needsKey = false
		}
		v.frames <- p // single producer, only the viewer can remove frames
	}
}

func (v *localViewer) send(track *pion.TrackLocalStaticRTP, codec *core.Codec) {
	packetize := h264.RepairAVCC(codec, h264.RTPPay(1200, func(p *rtp.Packet) { _ = track.WriteRTP(p) }))
	for p := range v.frames {
		packetize(p)
	}
}

func feedback(sender *pion.RTPSender, feed *videoFeed) {
	for {
		packets, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		for _, p := range packets {
			switch p.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				feed.RequestKeyframe()
			}
		}
	}
}

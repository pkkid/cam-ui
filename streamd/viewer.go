package main

import (
	"sync/atomic"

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

type localViewer struct {
	pc       *pion.PeerConnection
	frames   chan *rtp.Packet
	needsKey bool // protected by cam.feed
}

func (f *videoFeed) WriteRTP(p *rtp.Packet) {
	for v := range f.subscribers {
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

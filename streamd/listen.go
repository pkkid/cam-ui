package main

import (
	"encoding/binary"
	"sync"

	pion "github.com/pion/webrtc/v4"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
)

// AAC and raw PCM are not browser WebRTC audio codecs. Carry the original
// frames over the viewer's local peer, only while it asks for sound. Keep
// network writes off the producer goroutine shared with video.
type listeners struct {
	mu     sync.Mutex
	active map[*pion.DataChannel]chan []byte
}

func (l *listeners) channel(dc *pion.DataChannel) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.active == nil {
		l.active = make(map[*pion.DataChannel]chan []byte)
	}
	stop := func() {
		if q := l.active[dc]; q != nil {
			delete(l.active, dc)
			close(q)
		}
	}
	dc.OnClose(func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		stop()
	})
	dc.OnMessage(func(m pion.DataChannelMessage) {
		l.mu.Lock()
		defer l.mu.Unlock()
		if !m.IsString || string(m.Data) != "on" || dc.ReadyState() != pion.DataChannelStateOpen {
			stop()
			return
		}
		if l.active[dc] != nil {
			return
		}
		q := make(chan []byte, 3)
		l.active[dc] = q
		go func() {
			for data := range q {
				if dc.BufferedAmount() < 16384 {
					if err := dc.Send(data); err != nil {
						return
					}
				}
			}
		}()
	})
}

var soundCodecs = map[string]byte{core.CodecPCML: 1, core.CodecAAC: 2, core.CodecOpus: 3, core.CodecPCMU: 4, core.CodecPCMA: 5}

// Four-byte header shared with useCameraAudio: format, channels, rate (big endian).
func (l *listeners) send(format byte, rate uint32, channels uint16, payload []byte) {
	if format == 0 || rate < 8000 || rate > 48000 || channels > 2 || len(payload) == 0 || len(payload) > 8192 {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.active) == 0 {
		return
	}
	data := make([]byte, 4+len(payload))
	data[0], data[1] = format, byte(max(channels, 1))
	binary.BigEndian.PutUint16(data[2:], uint16(rate))
	copy(data[4:], payload)
	for _, q := range l.active {
		select {
		case q <- data:
		default:
		}
	}
}

func (l *listeners) attach(prod wyzeProducer) {
	for _, media := range prod.GetMedias() {
		if media.Kind != core.KindAudio || media.Direction != core.DirectionRecvonly {
			continue
		}
		for _, codec := range media.Codecs {
			format := soundCodecs[codec.Name]
			if format == 0 {
				continue
			}
			track, err := prod.GetTrack(media, codec)
			if err != nil {
				continue
			}
			track.Input = func(p *core.Packet) { l.send(format, codec.ClockRate, uint16(codec.Channels), p.Payload) }
			return
		}
	}
}

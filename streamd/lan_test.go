package main

import (
	"io"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264/annexb"
	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk"
)

type scriptedPackets struct{ packets []*tutk.Packet }

func (*scriptedPackets) SetDeadline(time.Time) error { return nil }
func (s *scriptedPackets) ReadPacket() (*tutk.Packet, error) {
	if len(s.packets) == 0 {
		return nil, io.EOF
	}
	p := s.packets[0]
	s.packets = s.packets[1:]
	return p, nil
}

func TestLANVideoIndependentOfAudio(t *testing.T) {
	clip, err := loadClip(testDemoDir, "front-door", "hd")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name  string
		sound *tutk.Packet
		voice string
	}{
		{"video only", nil, ""},
		{"late PCM", &tutk.Packet{Codec: tutk.CodecPCML, SampleRate: 16000, Channels: 1, Payload: []byte{1, 2}}, "pcm"},
		{"late AAC", &tutk.Packet{Codec: tutk.CodecAACADTS, Payload: []byte{0xff, 0xf1, 0x60, 0x40, 1, 0x3f, 0xfc, 1, 2}}, "aac"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			video := func(i int) *tutk.Packet {
				return &tutk.Packet{Codec: tutk.CodecH264, Payload: annexb.DecodeAVCC(clip.frames[i], true), Timestamp: uint32(i + 1)}
			}
			reader := &scriptedPackets{[]*tutk.Packet{video(0)}}
			p := &lanProducer{reader: reader, intercom: true}
			if err := p.probe(); err != nil {
				t.Fatal("valid picture should complete startup on its own", err)
			}
			if _, ok := voiceOf(p); ok {
				t.Fatal("advertised Talk before learning the format")
			}
			var frames, samples, updates int
			p.track.Input = func(packet *rtp.Packet) {
				frames++
				if packet.Timestamp != uint32(frames) || (frames == 1 && !h264.IsKeyframe(packet.Payload)) {
					t.Fatal("lost or repeated startup frame")
				}
			}
			p.onVoice = func() { updates++ }
			p.audio = func(_ byte, rate uint32, channels uint16, data []byte) {
				samples++
				if frames != 1 || rate != 16000 || channels != 1 || string(data) != "\x01\x02" {
					t.Fatal("incorrect audio framing or delivery order")
				}
			}
			if tc.sound != nil {
				reader.packets = append(reader.packets, tc.sound)
			}
			reader.packets = append(reader.packets, video(1))
			if err := p.Start(); err != io.EOF {
				t.Fatal(err)
			}
			voice, ok := voiceOf(p)
			want := 0
			if tc.sound != nil {
				want = 1
			}
			if frames != 2 || samples != want || updates != want || ok != (want == 1) || voice.Codec != tc.voice {
				t.Fatalf("frames=%d audio=%d updates=%d voice=%v", frames, samples, updates, voice)
			}
		})
	}
}

func TestLANRejectsUnusableVideo(t *testing.T) {
	for _, tc := range []struct {
		codec byte
		want  error
	}{{tutk.CodecH265, errWyzeCodec}, {tutk.CodecPCML, errWyzeProbe}} {
		p := &lanProducer{reader: &scriptedPackets{[]*tutk.Packet{{Codec: tc.codec}}}}
		if err := p.probe(); err != tc.want {
			t.Fatalf("got %v, want %v", err, tc.want)
		}
	}
}

func TestViewerBackpressure(t *testing.T) {
	c, err := loadClip(testDemoDir, "front-door", "hd")
	if err != nil {
		t.Fatal(err)
	}
	if !h264.IsKeyframe(c.frames[0]) || h264.IsKeyframe(c.frames[1]) {
		t.Fatal("expected a keyframe followed by a delta frame")
	}
	feed := newVideoFeed(c.codec)
	requested := make(chan struct{}, 1)
	feed.OnKeyframe(func() { requested <- struct{}{} })
	slow, fast := &localViewer{frames: make(chan *rtp.Packet, queueFrames)}, &localViewer{frames: make(chan *rtp.Packet, queueFrames)}
	feed.subscribers[slow] = struct{}{}
	feed.subscribers[fast] = struct{}{}
	for i := range queueFrames + 5 {
		frame := &rtp.Packet{Header: rtp.Header{Timestamp: uint32(i)}, Payload: c.frames[1]}
		feed.WriteRTP(frame)
		if len(fast.frames) != 1 || <-fast.frames != frame {
			t.Fatal("healthy viewer stalled")
		}
	}
	if len(slow.frames) != 0 || !slow.needsKey {
		t.Fatal("stale backlog survived overflow")
	}
	select {
	case <-requested:
	case <-time.After(time.Second):
		t.Fatal("no repair request")
	}
	key := &rtp.Packet{Payload: c.frames[0]}
	feed.WriteRTP(key)
	if slow.needsKey || len(slow.frames) != 1 || <-slow.frames != key || len(fast.frames) != 1 || <-fast.frames != key {
		t.Fatal("viewers did not converge on the next keyframe")
	}
}

func TestLANStartup(t *testing.T) {
	c, err := loadClip(testDemoDir, "front-door", "sd")
	if err != nil {
		t.Fatal(err)
	}
	f := newVideoFeed(c.codec)
	v := &localViewer{pending: true, frames: make(chan *rtp.Packet, queueFrames)}
	f.subscribers[v] = struct{}{}
	now := time.Now()
	var b lanStartup
	for i := range 3 {
		p := &rtp.Packet{Header: rtp.Header{SequenceNumber: uint16(i)}, Payload: c.frames[i]}
		b.push(p, now)
		f.WriteRTP(p)
	}
	if len(v.frames) != 0 {
		t.Fatal("sent video before local peer connected")
	}
	b.join(v, now.Add(100*time.Millisecond))
	if v.pending || v.needsKey || len(v.frames) != 3 {
		t.Fatal("missing initial keyframe or dependencies")
	}
	for i := range 3 {
		p := <-v.frames
		if p.SequenceNumber != uint16(i) || h264.IsKeyframe(p.Payload) != (i == 0) {
			t.Fatal("incorrect startup order")
		}
	}
	b.join(v, now.Add(time.Second))
	if !v.needsKey || len(v.frames) != 0 {
		t.Fatal("replayed a stale picture")
	}
	b.push(&rtp.Packet{Header: rtp.Header{SequenceNumber: 4}, Payload: c.frames[4]}, now)
	b.join(v, now)
	if !v.needsKey || len(v.frames) != 0 {
		t.Fatal("replayed an incomplete sequence")
	}
	f.WriteRTP(&rtp.Packet{Payload: c.frames[5]})
	f.WriteRTP(&rtp.Packet{Payload: c.frames[0]})
	if len(v.frames) != 1 || !h264.IsKeyframe((<-v.frames).Payload) {
		t.Fatal("did not resume at next keyframe")
	}
	for i := range queueFrames {
		b.push(&rtp.Packet{Header: rtp.Header{SequenceNumber: uint16(i)}, Payload: c.frames[i]}, now)
	}
	if len(b.frames) != 0 {
		t.Fatal("unbounded startup queue")
	}
}

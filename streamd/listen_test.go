package main

import (
	"bytes"
	"testing"
	"time"

	pion "github.com/pion/webrtc/v4"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
)

type soundProducer struct {
	*fakeProducer
	sound *core.Receiver
}

func (p *soundProducer) GetTrack(media *core.Media, codec *core.Codec) (*core.Receiver, error) {
	if media.Kind == core.KindAudio {
		p.sound = core.NewReceiver(media, codec)
		return p.sound, nil
	}
	return p.fakeProducer.GetTrack(media, codec)
}

func (p *soundProducer) Start() error {
	if p.sound != nil {
		go func() {
			tick := time.NewTicker(time.Second / 50)
			defer tick.Stop()
			for {
				select {
				case <-p.stop:
					return
				case <-tick.C:
					p.sound.Input(&core.Packet{Payload: []byte{1, 2, 3, 4}})
				}
			}
		}()
	}
	return p.fakeProducer.Start()
}

func TestListen(t *testing.T) {
	setDialer(t, func(raw string) (wyzeProducer, error) {
		prod, err := newFakeProducer(raw)
		if err != nil {
			return nil, err
		}
		p := &soundProducer{fakeProducer: prod.(*fakeProducer)}
		p.medias = append(p.medias, &core.Media{Kind: core.KindAudio, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{{Name: core.CodecPCML, ClockRate: 16000}}})
		return p, nil
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "cam", Source: wyzeURL("192.0.2.7"), Path: "tutk"}}})
	h.waitFor("cam", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" })
	v, res, body := offerFrom(t, h, "cam", viewerOpts{listen: true})
	if res.StatusCode != 201 {
		t.Fatal(body)
	}
	open := make(chan struct{})
	frames := make(chan []byte, 10)
	v.listen.OnMessage(func(m pion.DataChannelMessage) {
		select {
		case frames <- m.Data:
		default:
		}
	})
	v.listen.OnOpen(func() { close(open) })
	select {
	case <-open:
	case <-time.After(3 * time.Second):
		t.Fatal("no listen channel")
	}
	silent := func() {
		t.Helper()
		select {
		case <-frames:
			t.Fatal("received sound while muted")
		case <-time.After(120 * time.Millisecond):
		}
	}
	silent()
	if err := v.listen.SendText("on"); err != nil {
		t.Fatal(err)
	}
	select {
	case data := <-frames:
		if !bytes.Equal(data, []byte{1, 1, 62, 128, 1, 2, 3, 4}) {
			t.Fatalf("unexpected audio frame %v", data)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no sound")
	}
	if err := v.listen.SendText("off"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(120 * time.Millisecond)
	for len(frames) > 0 {
		<-frames
	}
	silent()
}

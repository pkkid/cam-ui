package main

import (
	"testing"
	"time"

	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk"
)

type stubSpeaker struct {
	*stubSession
	codec  byte
	events chan int
}

func (s *stubSpeaker) GetBackchannelCodec() (byte, uint32, uint8) { return s.codec, 16000, 1 }
func (s *stubSpeaker) StartIntercom() error                       { s.events <- -1; return nil }
func (s *stubSpeaker) StopIntercom() error                        { s.events <- -2; return nil }
func (s *stubSpeaker) WriteAudio(_ byte, _ []byte, ts uint32, _ uint32, _ uint8) error {
	s.events <- int(ts)
	return nil
}

func TestTalkChannel(t *testing.T) {
	stubWyze(t)
	dial := *dialWyze.Load()
	events := make(chan int, 12)
	setDialer(t, func(raw string) (wyzeProducer, error) {
		producer, err := dial(raw)
		if err != nil {
			return nil, err
		}
		return &stubSpeaker{producer.(*stubSession), tutk.CodecPCML, events}, nil
	})
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "cam", Source: wyzeURL("192.0.2.7"), Path: "tutk"}}})
	h.waitFor("cam", 3*time.Second, func(c CameraStatus) bool { return c.State == "live" && c.Talk })
	const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	const route = "/cameras/cam/talk/" + id + "/"
	if r, _ := h.post(route+"start", "", ""); r.StatusCode != 409 {
		t.Fatal("no viewer", r.StatusCode)
	}
	v, res, body := offerFrom(t, h, "cam", viewerOpts{talk: id})
	if res.StatusCode != 201 {
		t.Fatal(body)
	}
	open := make(chan struct{})
	v.talk.OnOpen(func() { close(open) })
	select {
	case <-open:
	case <-time.After(3 * time.Second):
		t.Fatal("channel never opened")
	}
	want := func(n int) {
		t.Helper()
		select {
		case got := <-events:
			if got != n {
				t.Fatalf("got %d, want %d", got, n)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("missing %d", n)
		}
	}
	for i := 0; i < 2; i++ {
		if r, body := h.post(route+"start", "", ""); r.StatusCode != 200 {
			t.Fatal(r.StatusCode, body)
		}
		want(-1)
		for _, stamp := range []int{0, 10000} {
			if err := v.talk.Send(make([]byte, 320)); err != nil {
				t.Fatal(err)
			}
			want(stamp)
		}
		if i == 0 {
			if r, _ := h.post(route+"stop", "", ""); r.StatusCode != 204 {
				t.Fatal(r.StatusCode)
			}
		} else if err := v.pc.Close(); err != nil {
			t.Fatal(err)
		}
		want(-2)
	}
}

func TestTalkAAC(t *testing.T) {
	s := &stubSpeaker{codec: tutk.CodecAACADTS, events: make(chan int, 2)}
	if format, ok := voiceOf(s); !ok || format.Codec != "aac" {
		t.Fatal(format)
	}
	h := sessionHolder{session: s}
	if h.forward(make([]byte, 7)) {
		t.Fatal("accepted invalid frame")
	}
	for _, stamp := range []int{0, 64000} {
		if !h.forward([]byte{0xff, 0xf1, 0x60, 0x40, 0x01, 0x1f, 0xfc, 0}) || <-s.events != stamp {
			t.Fatal("wrong AAC timestamp")
		}
	}
}

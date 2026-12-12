package main

import (
	"testing"
	"testing/synctest"
	"time"

	pion "github.com/pion/webrtc/v4"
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

func TestTalkBurst(t *testing.T) {
	for _, test := range []struct {
		name     string
		codec    byte
		frame    []byte
		interval time.Duration
	}{
		{"pcm", tutk.CodecPCML, make([]byte, 320), 10 * time.Millisecond},
		{"aac", tutk.CodecAACADTS, []byte{0xff, 0xf1, 0x60, 0x40, 0x01, 0x1f, 0xfc, 0}, 64 * time.Millisecond},
	} {
		t.Run(test.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := &stubSpeaker{codec: test.codec, events: make(chan int, 8)}
				h := &sessionHolder{session: s}
				dc := &pion.DataChannel{}
				start := time.Now()
				h.mu.Lock()
				h.beginTalk(dc, test.codec, 16000)
				h.enqueue(test.frame)
				h.enqueue(test.frame)
				h.mu.Unlock()
				for i := 0; i < 2; i++ {
					want := time.Duration(i) * test.interval
					if stamp := <-s.events; stamp != int(want.Microseconds()) || time.Since(start) != 20*time.Millisecond+want {
						t.Fatalf("stamp %d at %v", stamp, time.Since(start))
					}
				}
				h.mu.Lock()
				h.enqueue(test.frame)
				h.endTalk()
				if <-s.events != -2 {
					t.Fatal("missing stop")
				}
				h.beginTalk(dc, test.codec, 16000)
				h.mu.Unlock()
				time.Sleep(2*test.interval + 20*time.Millisecond)
				h.mu.Lock()
				if len(s.events) != 0 {
					t.Fatal("audio from previous press escaped")
				}
				h.enqueue(test.frame)
				h.mu.Unlock()
				if <-s.events != 0 {
					t.Fatal("new press did not restart timestamps")
				}
				h.mu.Lock()
				h.endTalk()
				h.mu.Unlock()
			})
		})
	}
}

func TestTalkDropsOldAudioUnderLoad(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &stubSpeaker{codec: tutk.CodecPCML, events: make(chan int, 2)}
		h := &sessionHolder{session: s}
		h.mu.Lock()
		defer h.mu.Unlock()
		h.beginTalk(&pion.DataChannel{}, s.codec, 16000)
		data := make([]byte, 320)
		for i := 0; i < 100; i++ {
			data[0] = byte(i)
			h.enqueue(data)
		}
		if len(h.pace.pending) != 12 || h.pace.pending[0][0] != 88 {
			t.Fatal("expected only the latest 120 ms")
		}
		h.endTalk()
	})
}

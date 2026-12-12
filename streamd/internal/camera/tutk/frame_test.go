package tutk

import "testing"

func TestFragmentsRecover(t *testing.T) {
	h := NewFrameHandler(false)
	defer h.Close()
	push := func(frame uint32, index uint16, b byte) {
		hdr := &PacketHeader{FrameNo: frame, PktIdx: index, PktTotal: 2}
		h.handleVideo(ChannelIVideo, hdr, []byte{b}, &FrameInfo{FrameNo: frame, CodecID: CodecH264, PayloadSize: 2})
	}
	check := func(frame uint32) {
		t.Helper()
		select {
		case pkt := <-h.Recv():
			if pkt.FrameNo != frame || string(pkt.Payload) != "ab" {
				t.Fatal("corrupt reconstruction")
			}
		default:
			t.Fatal("missing frame")
		}
	}
	push(0, 0, 'a')
	push(0, 1, 'b')
	check(0)
	push(1, 1, 'x')
	push(2, 0, 'x')
	push(3, 0, 'a')
	push(3, 1, 'b')
	check(3)
	if len(h.output) != 0 {
		t.Fatal("published partial or out of order frame")
	}
}

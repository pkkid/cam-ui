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

func TestFragmentReorder(t *testing.T) {
	h := NewFrameHandler(false)
	defer h.Close()
	push := func(n uint32, idx uint16, b byte) {
		hdr := PacketHeader{FrameNo: n, PktIdx: idx, PktTotal: 4}
		var fi *FrameInfo
		if idx == 3 {
			fi = &FrameInfo{FrameNo: n, CodecID: CodecH264, PayloadSize: 4}
		}
		data := []byte{b}
		h.handleVideo(ChannelIVideo, &hdr, data, fi)
		data[0] = 'x'
	}
	push(1, 0, 'a')
	push(1, 2, 'c')
	push(1, 3, 'd') // missing fragment, never deliver
	push(2, 3, 'd') // end with metadata arrives first
	push(2, 0, 'a')
	push(1, 1, 'x') // late fragment
	push(1, 0, 'x') // late start
	push(2, 0, 'x') // duplicate
	push(2, 2, 'c')
	push(2, 2, 'x')
	if len(h.output) != 0 {
		t.Fatal("partial frame")
	}
	push(2, 1, 'b')
	push(2, 3, 'd')
	if len(h.output) != 1 {
		t.Fatal("wrong delivery count")
	}
	if p := <-h.Recv(); p.FrameNo != 2 || string(p.Payload) != "abcd" {
		t.Fatal("incorrect reconstruction")
	} else if p.Stats != (VideoStats{Missing: 1, Incomplete: 1, Reordered: 4}) {
		t.Fatalf("unexpected source stats: %+v", p.Stats)
	}
}

func TestFragmentBounds(t *testing.T) {
	var cs channelState
	for i := uint16(1); i < 1000; i++ {
		cs.add(&PacketHeader{PktTotal: 1000, PktIdx: i}, []byte{1}, nil)
	}
	if len(cs.pending) != reorderWindow || cs.pendingBytes != reorderWindow {
		t.Fatal("unbounded reorder window")
	}
	cs.add(&PacketHeader{PktTotal: 1000}, make([]byte, maxFrameBytes), nil)
	if cs.waitSeq != 0 {
		t.Fatal("accepted oversized frame")
	}
	cs.add(&PacketHeader{PktTotal: 1}, []byte{1}, nil)
	if cs.waitSeq != 0 {
		t.Fatal("accepted inconsistent packet count")
	}
	if !cs.add(&PacketHeader{FrameNo: 1, PktTotal: 1}, []byte{1}, &FrameInfo{}) || len(cs.pending) != 0 || cs.pendingBytes != 0 {
		t.Fatal("did not release invalid frame")
	}
}

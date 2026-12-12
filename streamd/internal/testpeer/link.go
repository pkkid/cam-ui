// Package testpeer supplies loopback-only camera test fixtures.
package testpeer

import (
	"io"
	"net"
	"sync/atomic"
	"time"

	pion "github.com/pion/webrtc/v4"
)

// Interrupt only this fake peer's outbound media and ICE traffic. Nothing
// about the host network or other tests changes.
type interruptedLink struct {
	net.PacketConn
	outage *atomic.Bool
}

func (l *interruptedLink) WriteTo(b []byte, addr net.Addr) (int, error) {
	if l.outage.Load() {
		return len(b), nil
	}
	return l.PacketConn.WriteTo(b, addr)
}

// Install routes a fake camera's UDP writes through a controllable link.
// Keep the fake itself alive long enough to observe the viewer's response.
func Install(se *pion.SettingEngine, outage *atomic.Bool) (io.Closer, error) {
	udp, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	mux := pion.NewICEUDPMux(nil, &interruptedLink{udp, outage})
	se.SetICEUDPMux(mux)
	se.SetICETimeouts(20*time.Second, 25*time.Second, 2*time.Second)
	return mux, nil
}

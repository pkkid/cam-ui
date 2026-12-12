// Package kinesis handles the short-lived signaling exchange only. The
// caller owns the Pion peer before, during and after signaling.
package kinesis

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gorilla/websocket"
	pion "github.com/pion/webrtc/v4"
)

type Request struct {
	Action   string `json:"action"`
	ClientID string `json:"recipientClientId"`
	Payload  []byte `json:"messagePayload"`
}

type Response struct {
	Payload []byte `json:"messagePayload"`
	Type    string `json:"messageType"`
}

type HandshakeError struct{ StatusCode int }

func (*HandshakeError) Error() string { return "signaling refused" }

var errSignal = errors.New("camera signaling failed")

// Exchange sends an offer before any local candidates. The answer and
// candidates may arrive in either order. A signaling socket may disappear
// after the answer while ICE is still checking a perfectly usable route.
func Exchange(ctx context.Context, dialer *websocket.Dialer, url, client string, pc *pion.PeerConnection, connected, gone <-chan struct{}) error {
	ws, res, err := dialer.DialContext(ctx, url, http.Header{})
	if err != nil {
		if res != nil {
			res.Body.Close()
			return &HandshakeError{res.StatusCode}
		}
		return err
	}
	defer ws.Close()
	stop := context.AfterFunc(ctx, func() { _ = ws.Close() })
	defer stop()
	ws.SetReadLimit(256 << 10)
	if deadline, ok := ctx.Deadline(); ok {
		_ = ws.SetWriteDeadline(deadline)
	}
	send := func(action string, v any) error {
		body, err := json.Marshal(v)
		if err != nil {
			return errSignal
		}
		return ws.WriteJSON(Request{Action: action, ClientID: client, Payload: body})
	}

	done := make(chan struct{})
	defer close(done)
	candidates := make(chan pion.ICECandidateInit, 64)
	var local <-chan pion.ICECandidateInit = candidates
	pc.OnICECandidate(func(c *pion.ICECandidate) {
		if c == nil {
			return
		}
		select {
		case candidates <- c.ToJSON():
		case <-done:
		case <-ctx.Done():
		}
	})
	defer pc.OnICECandidate(nil)
	for _, kind := range []pion.RTPCodecType{pion.RTPCodecTypeVideo, pion.RTPCodecTypeAudio} {
		if _, err := pc.AddTransceiverFromKind(kind, pion.RTPTransceiverInit{Direction: pion.RTPTransceiverDirectionRecvonly}); err != nil {
			return errSignal
		}
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil || pc.SetLocalDescription(offer) != nil || send("SDP_OFFER", offer) != nil {
		return errSignal
	}

	remote := make(chan Response)
	go func() {
		defer close(remote)
		for {
			_, b, err := ws.ReadMessage()
			if err != nil {
				return
			}
			var msg Response
			if json.Unmarshal(b, &msg) != nil {
				continue
			}
			select {
			case remote <- msg:
			case <-done:
				return
			}
		}
	}()
	var early []pion.ICECandidateInit
	answered := false
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-connected:
			return nil
		case <-gone:
			return context.DeadlineExceeded
		case c := <-local:
			if send("ICE_CANDIDATE", c) != nil {
				// Drain answers already queued by the reader before deciding.
				local = nil
			}
		case msg, open := <-remote:
			if !open {
				if !answered {
					return errSignal
				}
				remote = nil
				local = nil
				continue
			}
			switch msg.Type {
			case "SDP_ANSWER":
				var answer pion.SessionDescription
				if answered || json.Unmarshal(msg.Payload, &answer) != nil {
					return errSignal
				}
				answer.Type = pion.SDPTypeAnswer
				if pc.SetRemoteDescription(answer) != nil {
					return errSignal
				}
				answered = true
				for _, c := range early {
					if pc.AddICECandidate(c) != nil {
						return errSignal
					}
				}
				early = nil
			case "ICE_CANDIDATE":
				var c pion.ICECandidateInit
				if json.Unmarshal(msg.Payload, &c) != nil {
					return errSignal
				}
				if !answered {
					if len(early) >= 64 {
						return errSignal
					}
					early = append(early, c)
				} else if pc.AddICECandidate(c) != nil {
					return errSignal
				}
			}
		}
	}
}

// Package core describes only the media consumed by the camera worker.
package core

import (
	"strconv"
	"strings"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/sdp/v3"
)

const (
	KindVideo         = "video"
	KindAudio         = "audio"
	DirectionRecvonly = "recvonly"
	DirectionSendonly = "sendonly"
	DirectionSendRecv = "sendrecv"
	CodecH264         = "H264"
	CodecH265         = "H265"
	CodecAAC          = "MPEG4-GENERIC"
	CodecOpus         = "OPUS"
	CodecPCMA         = "PCMA"
	CodecPCMU         = "PCMU"
	CodecPCML         = "PCML"
	PayloadTypeRAW    = 255
	ConnDeadline      = 5 * time.Second
)

type Packet = rtp.Packet
type HandlerFunc func(*Packet)
type Codec struct {
	Name        string
	ClockRate   uint32
	Channels    uint8
	FmtpLine    string
	PayloadType uint8
}
type Media struct {
	ID, Kind, Direction string
	Codecs              []*Codec
}
type Receiver struct{ Input HandlerFunc }

func NewReceiver(_ *Media, _ *Codec) *Receiver { return &Receiver{} }

func Between(s, begin, end string) string {
	_, tail, ok := strings.Cut(s, begin)
	if !ok {
		return ""
	}
	value, _, _ := strings.Cut(tail, end)
	return value
}

// Only dynamic video codecs are negotiated here. The payload type must
// appear in the media section and its rtpmap must identify the codec.
func UnmarshalMedia(md *sdp.MediaDescription) *Media {
	m := &Media{Kind: md.MediaName.Media}
	m.ID, _ = md.Attribute("mid")
	for _, a := range md.Attributes {
		switch a.Key {
		case DirectionSendRecv, DirectionSendonly, DirectionRecvonly:
			m.Direction = a.Key
		}
	}
	for _, pt := range md.MediaName.Formats {
		n, err := strconv.ParseUint(pt, 10, 7)
		if err != nil {
			continue
		}
		codec := &Codec{PayloadType: uint8(n)}
		for _, a := range md.Attributes {
			id, value, ok := strings.Cut(a.Value, " ")
			if !ok || id != pt {
				continue
			}
			switch a.Key {
			case "rtpmap":
				name, rate, _ := strings.Cut(value, "/")
				if rate == "90000" {
					codec.Name = strings.ToUpper(name)
					codec.ClockRate = 90000
				}
			case "fmtp":
				codec.FmtpLine = value
			}
		}
		if codec.Name != "" {
			m.Codecs = append(m.Codecs, codec)
		}
	}
	return m
}

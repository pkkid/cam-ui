package main

import (
	"net/url"
	"sync/atomic"
	"time"

	"github.com/pion/rtp"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264/annexb"
	"github.com/pkkid/cam-ui/streamd/internal/camera/tutk"
	"github.com/pkkid/cam-ui/streamd/internal/camera/wyze"
)

// A LAN session can send perfectly usable video without ever sending
// audio. Discover the two formats independently on the same packet reader.
type lanProducer struct {
	*wyze.Client
	reader   packetReader
	meter    *inputMeter
	video    *core.Media
	track    core.Receiver
	first    *rtp.Packet
	voice    atomic.Pointer[soundFormat]
	audio    func(byte, uint32, uint16, []byte)
	onVoice  func()
	intercom bool
}

type packetReader interface {
	SetDeadline(time.Time) error
	ReadPacket() (*tutk.Packet, error)
}

type soundFormat struct {
	codec    byte
	rate     uint32
	channels uint8
}

func openLAN(client *wyze.Client, raw string) (*lanProducer, error) {
	u, err := url.Parse(raw)
	if err != nil {
		_ = client.Close()
		return nil, errWyzeSource
	}
	var resolution byte
	if u.Query().Get("subtype") == "sd" {
		resolution = wyze.FrameSize360P
	}
	// Some firmware sends video without acknowledging a resolution request.
	_ = client.SetResolution(resolution)
	p := &lanProducer{Client: client, reader: client, intercom: client.SupportsIntercom()}
	if err := p.probe(); err != nil {
		_ = client.Close()
		return nil, err
	}
	return p, nil
}

func (p *lanProducer) probe() error {
	if p.reader.SetDeadline(time.Now().Add(core.ConnDeadline)) != nil {
		return errWyzeProbe
	}
	defer p.reader.SetDeadline(time.Time{})
	for {
		pkt, err := p.reader.ReadPacket()
		if err != nil {
			return errWyzeProbe
		}
		if pkt == nil {
			continue
		}
		switch pkt.Codec {
		case tutk.CodecH265, tutk.CodecMJPEG:
			return errWyzeCodec
		case tutk.CodecH264:
			frame := lanVideo(pkt)
			if _, _, ok := frameSize(frame.Payload); !ok {
				continue
			}
			p.video = &core.Media{Kind: core.KindVideo, Direction: core.DirectionRecvonly, Codecs: []*core.Codec{h264.AVCCToCodec(frame.Payload)}}
			p.first = frame
			return nil
		default:
			p.sound(pkt)
		}
	}
}

func lanVideo(pkt *tutk.Packet) *rtp.Packet {
	return &rtp.Packet{Header: rtp.Header{Timestamp: pkt.Timestamp, SequenceNumber: uint16(pkt.FrameNo)}, Payload: annexb.EncodeToAVCC(pkt.Payload)}
}
func (p *lanProducer) GetMedias() []*core.Media { return []*core.Media{p.video} }
func (p *lanProducer) GetTrack(_ *core.Media, _ *core.Codec) (*core.Receiver, error) {
	return &p.track, nil
}
func (p *lanProducer) Stop() error { return p.Close() }

func (p *lanProducer) Start() error {
	if p.first != nil {
		p.track.Input(p.first)
		p.first = nil
	}
	for {
		if err := p.reader.SetDeadline(time.Now().Add(core.ConnDeadline)); err != nil {
			return err
		}
		pkt, err := p.reader.ReadPacket()
		if err != nil {
			return err
		}
		if pkt == nil {
			continue
		}
		if pkt.Codec == tutk.CodecH264 {
			p.meter.packets(pkt.Stats)
			if frame := lanVideo(pkt); len(frame.Payload) > 0 {
				p.track.Input(frame)
			}
		} else {
			p.sound(pkt)
		}
	}
}

func (p *lanProducer) GetBackchannelCodec() (byte, uint32, uint8) {
	if v := p.voice.Load(); v != nil {
		return v.codec, v.rate, v.channels
	}
	return 0, 0, 0
}

func (p *lanProducer) sound(pkt *tutk.Packet) {
	data, rate, channels := pkt.Payload, pkt.SampleRate, pkt.Channels
	var name string
	switch pkt.Codec {
	case tutk.CodecPCML:
		name = core.CodecPCML
	case tutk.CodecPCMU:
		name = core.CodecPCMU
	case tutk.CodecPCMA:
		name = core.CodecPCMA
	case tutk.CodecOpus:
		name, rate, channels = core.CodecOpus, 48000, 2
	case tutk.CodecAACRaw, tutk.CodecAACAlt, tutk.CodecAACADTS, tutk.CodecAACLATM:
		name = core.CodecAAC
		if hz, count, n := tutk.ADTS(data); n > 0 {
			data, rate, channels = data[n:], hz, count
		}
	default:
		return
	}
	if len(data) == 0 || rate < 8000 || rate > 48000 || channels > 2 {
		return
	}
	if p.intercom && channels <= 1 && (name == core.CodecAAC || name == core.CodecPCML) && p.voice.Load() == nil {
		p.voice.Store(&soundFormat{pkt.Codec, rate, 1})
		if p.onVoice != nil {
			p.onVoice()
		}
	}
	if p.audio != nil {
		p.audio(soundCodecs[name], rate, uint16(channels), data)
	}
}

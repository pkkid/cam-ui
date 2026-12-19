package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/pion/rtp"
	"github.com/pkkid/cam-ui/streamd/internal/camera/core"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264"
	"github.com/pkkid/cam-ui/streamd/internal/camera/h264/annexb"
)

// The demo source, "demo:<clip>", loops a bundled clip from
// test/fixtures/demo (format: test/fixtures/demo/README.md) as if it were a
// live camera: <clip>.h264 for HD, <clip>-sd.h264 for SD.

const (
	demoFPS      = 15
	demoTicks    = 90000 / demoFPS // 90 kHz RTP clock per frame
	maxClipBytes = 16 << 20
)

// clipName is the only shape a clip name may have, so a source can never
// name a file outside the clip folder ("..", "/", "\", ":" all fail).
var clipName = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

var (
	errBadClip     = errors.New("demo source needs a clip name of lowercase letters, digits and dashes")
	errNoDemoDir   = errors.New("demo clips folder not found")
	errClipMissing = errors.New("demo clip not found")
	errClipFormat  = errors.New("demo clip is not H.264 Annex B with an SPS first")
)

// demoClipName returns the clip of a "demo:<clip>" source. A query
// ("?...") is ignored.
func demoClipName(source string) (string, error) {
	rest := source[strings.IndexByte(source, ':')+1:]
	if i := strings.IndexByte(rest, '?'); i >= 0 {
		rest = rest[:i]
	}
	if len(rest) > 64 || !clipName.MatchString(rest) {
		return "", errBadClip
	}
	return rest, nil
}

// clipPath is the file for a clip at a quality ("sd" or anything else, HD).
func clipPath(dir, name, quality string) string {
	if quality == "sd" {
		name += "-sd"
	}
	return filepath.Join(dir, name+".h264")
}

// findDemoDir returns the clip folder: the --clips flag when given,
// else the first that exists of <binary dir>/../demo (packaged:
// resources/bin next to resources/demo) and <binary dir>/../../test/fixtures/demo
// (dev: resources/bin in the repo). Empty when none exists.
func findDemoDir(flagValue string) string {
	if flagValue != "" {
		return flagValue
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	bin := filepath.Dir(exe)
	for _, dir := range []string{
		filepath.Join(bin, "..", "demo"),
		filepath.Join(bin, "..", "..", "test", "fixtures", "demo"),
	} {
		if fi, err := os.Stat(dir); err == nil && fi.IsDir() {
			return dir
		}
	}
	return ""
}

// clip is a demo clip in memory: one AVCC access unit per frame.
type clip struct {
	frames        [][]byte
	codec         *core.Codec
	width, height int
}

func loadClip(dir, name, quality string) (*clip, error) {
	if dir == "" {
		return nil, errNoDemoDir
	}
	path := clipPath(dir, name, quality)
	fi, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, errClipMissing
	} else if err != nil || !fi.Mode().IsRegular() || fi.Size() > maxClipBytes {
		return nil, errClipFormat
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, errClipMissing
	}
	c := &clip{}
	for _, au := range splitAccessUnits(data) {
		if avcc := annexb.EncodeToAVCC(au); len(avcc) > 0 {
			c.frames = append(c.frames, avcc)
		}
	}
	if len(c.frames) == 0 || h264.NALUType(c.frames[0]) != h264.NALUTypeSPS {
		return nil, errClipFormat
	}
	first := c.frames[0]
	size := annexb.AVCCNALUSize(first)
	if size <= 4 {
		return nil, errClipFormat
	}
	sps := h264.DecodeSPS(first[4:size])
	if sps == nil {
		return nil, errClipFormat
	}
	c.codec = h264.AVCCToCodec(first)
	c.width, c.height = int(sps.Width()), int(sps.Height())
	return c, nil
}

// splitAccessUnits cuts an Annex B stream at each access unit delimiter
// (NAL type 9), which starts every frame of a demo clip.
func splitAccessUnits(b []byte) [][]byte {
	var starts []int
	for i := 0; i+3 < len(b); i++ {
		if b[i] == 0 && b[i+1] == 0 && b[i+2] == 1 && b[i+3]&0x1f == 9 {
			s := i
			if i > 0 && b[i-1] == 0 {
				s = i - 1 // four-byte start code
			}
			starts = append(starts, s)
			i += 3
		}
	}
	out := make([][]byte, 0, len(starts))
	for i, s := range starts {
		end := len(b)
		if i+1 < len(starts) {
			end = starts[i+1]
		}
		out = append(out, b[s:end])
	}
	return out
}

// play sends the clip's frames into the camera's receiver at 15 fps, from
// the first frame, looping, until stop closes. The RTP timestamp carries on
// from the previous player, so viewers see one continuous stream across
// restarts and quality switches.
func (cam *camera) play(c *clip, stop <-chan struct{}, done chan<- struct{}) {
	defer close(done)
	tick := time.NewTicker(time.Second / demoFPS)
	defer tick.Stop()
	var sent int64
	for n := 0; ; n++ {
		frame := c.frames[n%len(c.frames)]
		if h264.IsKeyframe(frame) {
			cam.input.key(time.Now())
		}
		cam.feed.Lock()
		cam.recv.WriteRTP(&rtp.Packet{Header: rtp.Header{Timestamp: cam.ts}, Payload: frame})
		cam.feed.Unlock()
		cam.ts += demoTicks
		sent += int64(len(frame))
		if (n+1)%demoFPS == 0 { // a second of video: report its bitrate
			cam.bytesPerSec.Store(sent)
			sent = 0
		}
		select {
		case <-stop:
			return
		case <-tick.C:
		}
	}
}

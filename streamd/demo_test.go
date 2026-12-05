package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/AlexxIT/go2rtc/pkg/h264"
)

// testDemoDir is the committed clip folder, relative to streamd/.
var testDemoDir = filepath.Join("..", "test", "fixtures", "demo")

// startDemo runs the server with the committed demo clips.
func startDemo(t *testing.T) *harness {
	t.Helper()
	return start(t, "--listen", "127.0.0.1:0", "--demo-dir", testDemoDir)
}

func TestDemoClipName(t *testing.T) {
	ok := map[string]string{
		"demo:front-door":      "front-door",
		"DEMO:shed":            "shed",
		"demo:backyard-night":  "backyard-night",
		"demo:living-room?x=1": "living-room",
		"demo:cam2":            "cam2",
	}
	for src, want := range ok {
		got, err := demoClipName(src)
		if err != nil || got != want {
			t.Errorf("%q: got %q, %v; want %q", src, got, err, want)
		}
	}
	for _, src := range []string{
		"demo:", "demo:../etc/passwd", "demo:..", "demo:a/b", `demo:a\b`, "demo:/abs",
		"demo:Front", "demo:-x", "demo:x-", "demo:a--b", "demo:a.h264", "demo:%2e%2e",
		"demo:c:x", "demo:" + strings.Repeat("a", 65), "demo:a b", "demo://front-door",
	} {
		if got, err := demoClipName(src); err == nil {
			t.Errorf("%q accepted as %q", src, got)
		}
	}
}

func TestClipPathStaysInFolder(t *testing.T) {
	dir := filepath.Join("some", "clips")
	for _, q := range []string{"hd", "sd", ""} {
		p := clipPath(dir, "front-door", q)
		if filepath.Dir(p) != dir {
			t.Errorf("%s: %s outside %s", q, p, dir)
		}
	}
	if p := clipPath(dir, "front-door", "sd"); filepath.Base(p) != "front-door-sd.h264" {
		t.Errorf("sd path %s", p)
	}
	if p := clipPath(dir, "front-door", "hd"); filepath.Base(p) != "front-door.h264" {
		t.Errorf("hd path %s", p)
	}
}

// Every committed clip loads as the README describes: 150 frames, an IDR
// with SPS and PPS every 15, HD 1280x720 and SD 640x360.
func TestLoadCommittedClips(t *testing.T) {
	files, _ := filepath.Glob(filepath.Join(testDemoDir, "*.h264"))
	if len(files) == 0 {
		t.Fatal("no clips in " + testDemoDir)
	}
	for _, f := range files {
		name := strings.TrimSuffix(filepath.Base(f), ".h264")
		quality := "hd"
		if base, ok := strings.CutSuffix(name, "-sd"); ok {
			name, quality = base, "sd"
		}
		c, err := loadClip(testDemoDir, name, quality)
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		w, h := 1280, 720
		if quality == "sd" {
			w, h = 640, 360
		}
		if c.width != w || c.height != h {
			t.Errorf("%s: %dx%d", f, c.width, c.height)
		}
		if len(c.frames) != 150 {
			t.Errorf("%s: %d frames", f, len(c.frames))
		}
		if c.codec.Name != "H264" || !strings.Contains(c.codec.FmtpLine, "profile-level-id=42c0") {
			t.Errorf("%s: codec %s %s", f, c.codec.Name, c.codec.FmtpLine)
		}
		for i, fr := range c.frames {
			types := h264.NALUTypes(fr)
			key := h264.IsKeyframe(fr)
			if key != (i%15 == 0) {
				t.Errorf("%s frame %d: keyframe %v (%v)", f, i, key, types)
				break
			}
			if key && (types[0] != h264.NALUTypeSPS || types[1] != h264.NALUTypePPS) {
				t.Errorf("%s frame %d: keyframe without SPS, PPS first: %v", f, i, types)
			}
			for _, nt := range types {
				if nt == 9 {
					t.Errorf("%s frame %d: AUD left in", f, i)
				}
			}
		}
	}
}

func TestLoadClipErrors(t *testing.T) {
	if _, err := loadClip("", "front-door", "hd"); err != errNoDemoDir {
		t.Errorf("no dir: %v", err)
	}
	if _, err := loadClip(testDemoDir, "nope", "hd"); err != errClipMissing {
		t.Errorf("missing: %v", err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "junk.h264"), []byte("not video at all"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadClip(dir, "junk", "hd"); err != errClipFormat {
		t.Errorf("junk: %v", err)
	}
	if err := os.Mkdir(filepath.Join(dir, "folder.h264"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := loadClip(dir, "folder", "hd"); err != errClipFormat {
		t.Errorf("folder: %v", err)
	}
}

func TestFindDemoDir(t *testing.T) {
	if got := findDemoDir("/x/y"); got != "/x/y" {
		t.Errorf("flag: %q", got)
	}
	// The test binary lives in a temp folder with no clips beside it.
	if got := findDemoDir(""); got != "" {
		if _, err := os.Stat(got); err != nil {
			t.Errorf("found a folder that does not exist: %q", got)
		}
	}
}

// Without a clip folder a demo camera is listed offline with the reason.
func TestDemoWithoutClips(t *testing.T) {
	h := start(t, "--listen", "127.0.0.1:0", "--demo-dir", t.TempDir())
	h.hello()
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{{ID: "front", Source: "demo:front-door"}}})
	h.eventually(func() bool { s, _ := h.status(); return len(s.Cameras) == 1 })
	s, _ := h.status()
	c := s.Cameras[0]
	if c.State != "offline" || c.LastError == nil || c.LastError.Code != "stream_error" || c.Width != nil {
		t.Errorf("status: %+v", c)
	}
	if !strings.Contains(h.stderr.String(), `"event":"stream_error"`) {
		t.Errorf("no stream_error log: %s", h.stderr)
	}
}

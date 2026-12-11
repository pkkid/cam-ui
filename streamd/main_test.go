package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
)

const testToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// TestMain doubles as a stand-in parent process for the parent-death test,
// so it needs no external program on any OS.
func TestMain(m *testing.M) {
	if os.Getenv("CAM_UI_STREAMD_TEST_SLEEPER") == "1" {
		time.Sleep(time.Minute)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// syncBuffer is a bytes.Buffer safe for the logger and the test to share.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

type harness struct {
	t      *testing.T
	port   int
	stdin  *io.PipeWriter
	stderr *syncBuffer
	done   chan int
	cancel context.CancelFunc
}

// start runs the server in-process and waits for its ready line.
func start(t *testing.T, args ...string) *harness {
	t.Helper()
	if len(args) == 0 {
		args = []string{"--listen", "127.0.0.1:0"}
	}
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	h := &harness{t: t, stdin: inW, stderr: &syncBuffer{}, done: make(chan int, 1)}
	ctx, cancel := context.WithCancel(context.Background())
	h.cancel = cancel
	go func() {
		h.done <- run(ctx, args, inR, outW, h.stderr)
		outW.Close()
	}()
	line, err := bufio.NewReader(outR).ReadString('\n')
	if err != nil {
		t.Fatalf("no ready line: %v; stderr: %s", err, h.stderr)
	}
	go io.Copy(io.Discard, outR)
	var ready struct {
		Ready bool `json:"ready"`
		Port  int  `json:"port"`
	}
	if err := json.Unmarshal([]byte(line), &ready); err != nil || !ready.Ready || ready.Port == 0 {
		t.Fatalf("bad ready line %q", line)
	}
	h.port = ready.Port
	t.Cleanup(func() {
		cancel()
		inW.Close()
		h.wait(5 * time.Second)
	})
	return h
}

func (h *harness) send(v any) {
	h.t.Helper()
	b, _ := json.Marshal(v)
	if _, err := h.stdin.Write(append(b, '\n')); err != nil {
		h.t.Fatalf("stdin write: %v", err)
	}
}

func (h *harness) hello() {
	h.send(map[string]string{"type": "hello", "token": testToken})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), `"event":"hello"`) })
}

func (h *harness) wait(d time.Duration) (int, bool) {
	select {
	case code := <-h.done:
		h.done <- code
		return code, true
	case <-time.After(d):
		return 0, false
	}
}

func (h *harness) eventually(ok func() bool) {
	h.t.Helper()
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if ok() {
			return
		}
	}
	h.t.Fatalf("condition not met; stderr: %s", h.stderr)
}

func (h *harness) get(path, token string) *http.Response {
	h.t.Helper()
	req, _ := http.NewRequest("GET", fmt.Sprintf("http://127.0.0.1:%d%s", h.port, path), nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatalf("GET %s: %v", path, err)
	}
	h.t.Cleanup(func() { res.Body.Close() })
	return res
}

func TestCheckListen(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:0", "127.0.0.1:8080", "[::1]:0"} {
		if err := checkListen(addr); err != nil {
			t.Errorf("%s refused: %v", addr, err)
		}
	}
	for _, addr := range []string{"0.0.0.0:0", ":0", "[::]:0", "localhost:0", "192.168.1.20:0", "10.0.0.1:0", "127.0.0.1", "127.0.0.1:x"} {
		if err := checkListen(addr); err == nil {
			t.Errorf("%s accepted", addr)
		}
	}
}

func TestRefusesNonLoopbackListen(t *testing.T) {
	for _, addr := range []string{"0.0.0.0:0", ":0", "localhost:0"} {
		var out, errOut bytes.Buffer
		code := run(context.Background(), []string{"--listen", addr}, strings.NewReader(""), &out, &errOut)
		if code != 2 || out.Len() != 0 || !strings.Contains(errOut.String(), "bad_listen") {
			t.Errorf("%s: code %d, stdout %q, stderr %q", addr, code, out.String(), errOut.String())
		}
	}
}

// The default listen binds loopback only: another interface's address does
// not reach it.
func TestBindsLoopbackOnly(t *testing.T) {
	h := start(t, "--parent-pid", "0")
	conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", h.port))
	if err != nil {
		t.Fatalf("loopback dial: %v", err)
	}
	conn.Close()
	addrs, _ := net.InterfaceAddrs()
	tried := 0
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok || ipn.IP.IsLoopback() || ipn.IP.To4() == nil || ipn.IP.IsLinkLocalUnicast() {
			continue
		}
		tried++
		c, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", ipn.IP, h.port), time.Second)
		if err == nil {
			c.Close()
			t.Errorf("reachable on %s", ipn.IP)
		}
	}
	if tried == 0 {
		t.Log("no non-loopback IPv4 interface to try")
	}
}

func TestExitsWhenStdinCloses(t *testing.T) {
	h := start(t)
	h.stdin.Close()
	if code, ok := h.wait(3 * time.Second); !ok || code != 0 {
		t.Fatalf("did not exit cleanly on stdin close (ok=%v code=%d)", ok, code)
	}
	if !strings.Contains(h.stderr.String(), `"event":"stdin_closed"`) {
		t.Errorf("no stdin_closed log: %s", h.stderr)
	}
}

func TestExitsOnQuit(t *testing.T) {
	h := start(t)
	h.send(map[string]string{"type": "quit"})
	if _, ok := h.wait(3 * time.Second); !ok {
		t.Fatal("did not exit on quit")
	}
}

func TestExitsWhenParentDies(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	parent := exec.Command(exe, "-test.run=^$")
	parent.Env = append(os.Environ(), "CAM_UI_STREAMD_TEST_SLEEPER=1")
	if err := parent.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = parent.Process.Kill() })
	h := start(t, "--listen", "127.0.0.1:0", "--parent-pid", fmt.Sprint(parent.Process.Pid))
	if _, ok := h.wait(2 * parentPollInterval); ok {
		t.Fatal("exited while the parent was alive")
	}
	_ = parent.Process.Kill()
	_ = parent.Wait()
	if _, ok := h.wait(5 * time.Second); !ok {
		t.Fatal("still running after the parent died")
	}
	if !strings.Contains(h.stderr.String(), `"event":"parent_exited"`) {
		t.Errorf("no parent_exited log: %s", h.stderr)
	}
}

// Every stderr line is one JSON object.
func TestLogsAreJSONLines(t *testing.T) {
	h := start(t)
	h.hello()
	h.send(map[string]string{"type": "nonsense"})
	h.stdin.Write([]byte("not json\n"))
	h.stdin.Close()
	h.wait(3 * time.Second)
	for _, line := range strings.Split(strings.TrimSpace(h.stderr.String()), "\n") {
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil || m["event"] == nil || m["level"] == nil {
			t.Errorf("not a JSON log line: %q", line)
		}
	}
}

func TestBadArgsLogJSON(t *testing.T) {
	var out, errOut bytes.Buffer
	code := run(context.Background(), []string{"--parent-pid", "wyze://SECRET-ARG"}, strings.NewReader(""), &out, &errOut)
	var m map[string]any
	if code != 2 || json.Unmarshal(errOut.Bytes(), &m) != nil || m["code"] != "bad_args" || strings.Contains(errOut.String(), "SECRET-ARG") {
		t.Errorf("code %d, stderr %q", code, errOut.String())
	}
}

func TestAppliedEchoesSeq(t *testing.T) {
	h := start(t)
	h.hello()
	h.send(map[string]any{"type": "cameras", "seq": 7, "cameras": []CameraConfig{{ID: "front", Source: "demo:front-door"}}})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), `"event":"applied","seq":7`) })
	// The echo comes after the list is in /status.
	res := h.get("/status", testToken)
	var st struct {
		Cameras []struct {
			ID string `json:"id"`
		} `json:"cameras"`
	}
	if err := json.NewDecoder(res.Body).Decode(&st); err != nil || len(st.Cameras) != 1 || st.Cameras[0].ID != "front" {
		t.Fatalf("status after applied: %+v, %v", st, err)
	}
	// A list without seq still applies, and its echo carries none; the source never reaches the log.
	h.send(map[string]any{"type": "cameras", "seq": 8, "cameras": []CameraConfig{}})
	h.eventually(func() bool { return strings.Contains(h.stderr.String(), `"seq":8`) })
	h.send(map[string]any{"type": "cameras", "cameras": []CameraConfig{}})
	h.eventually(func() bool { return strings.Count(h.stderr.String(), `"event":"applied"`) == 3 })
	if strings.Contains(h.stderr.String(), "demo:front-door") {
		t.Errorf("a source reached the log: %s", h.stderr)
	}
}

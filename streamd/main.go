// Command cam-ui-streamd serves Cam UI's camera video. See
// docs/architecture/stream-server.md for the process contract.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

// run is main without the process globals, so tests can drive it.
func run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	log := NewLogger(stderr)
	fs := flag.NewFlagSet("cam-ui-streamd", flag.ContinueOnError)
	fs.SetOutput(io.Discard) // stderr carries JSON lines only
	listen := fs.String("listen", "127.0.0.1:0", "loopback address to listen on")
	parentPID := fs.Int("parent-pid", 0, "exit when this process exits")
	demoDir := fs.String("clips", "", "folder of demo clips (default: found next to the binary)")
	devSignaling := fs.Bool("dev-loopback-signaling", false, "allow kvs signaling to a loopback address (the fake KVS peer)")
	if err := fs.Parse(args); err != nil {
		log.Error("args", Entry{Code: "bad_args", Msg: "invalid arguments"}) // never echo values
		return 2
	}
	if err := checkListen(*listen); err != nil {
		log.Error("listen", Entry{Code: "bad_listen", Msg: err.Error()})
		return 2
	}
	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		log.Error("listen", Entry{Code: "listen_failed", Msg: err.Error()})
		return 1
	}
	port := ln.Addr().(*net.TCPAddr).Port
	kvsDevLoopback.Store(*devSignaling)

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	srv := NewServer(log, findDemoDir(*demoDir))
	hs := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	go func() {
		if err := hs.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("serve", Entry{Code: "serve_failed"})
			cancel()
		}
	}()

	ready, _ := json.Marshal(struct {
		Ready bool `json:"ready"`
		Port  int  `json:"port"`
	}{true, port})
	if _, err := fmt.Fprintf(stdout, "%s\n", ready); err != nil {
		log.Error("ready", Entry{Code: "stdout_failed"})
		return 1
	}
	log.Info("ready", Entry{Port: port})

	go func() {
		readStdin(stdin, srv, log)
		cancel()
	}()
	watchParent(ctx, *parentPID, func() {
		log.Info("parent_exited", Entry{})
		cancel()
	})

	<-ctx.Done()
	shut, done := context.WithTimeout(context.Background(), 2*time.Second)
	defer done()
	_ = hs.Shutdown(shut)
	srv.Close()
	log.Info("exit", Entry{})
	return 0
}

// checkListen allows only a loopback IP literal with a port. Host names
// (even "localhost") are refused, since they can resolve elsewhere.
func checkListen(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return errors.New("listen must be host:port")
	}
	if _, err := strconv.ParseUint(port, 10, 16); err != nil {
		return errors.New("listen port must be a number")
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return errors.New("listen host must be a loopback address such as 127.0.0.1")
	}
	return nil
}

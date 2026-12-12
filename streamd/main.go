// Command cam-ui-streamd serves Cam UI's camera video. See
// docs/architecture/stream-server.md for the process contract.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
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
	parentPID := fs.Int("parent-pid", 0, "exit when this process exits")
	demoDir := fs.String("clips", "", "folder of demo clips (default: found next to the binary)")
	devSignaling := fs.Bool("dev-loopback-signaling", false, "allow kvs signaling to a loopback address (the fake KVS peer)")
	if err := fs.Parse(args); err != nil {
		log.Error("args", Entry{Code: "bad_args", Msg: "invalid arguments"}) // never echo values
		return 2
	}
	kvsDevLoopback.Store(*devSignaling)

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	srv := NewServer(log, findDemoDir(*demoDir))
	if _, err := fmt.Fprintln(stdout, `{"ready":true,"protocol":2}`); err != nil {
		log.Error("ready", Entry{Code: "stdout_failed"})
		return 1
	}
	log.Info("ready", Entry{})
	pipe := newControlPipe(ctx, srv.Handler(), stdout, cancel)
	go func() {
		readStdin(stdin, srv, log, pipe)
		cancel()
	}()
	watchParent(ctx, *parentPID, func() {
		log.Info("parent_exited", Entry{})
		cancel()
	})

	<-ctx.Done()
	pipe.wait()
	srv.Close()
	log.Info("exit", Entry{})
	return 0
}

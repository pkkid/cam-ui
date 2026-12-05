package main

import (
	"context"
	"errors"
	"os"
	"runtime"
	"syscall"
	"time"
)

const parentPollInterval = 500 * time.Millisecond

// watchParent calls onExit once the process pid is gone, so a crashed app
// never leaves the stream server running. pid <= 0 disables the watch.
func watchParent(ctx context.Context, pid int, onExit func()) {
	if pid <= 0 {
		return
	}
	p, err := os.FindProcess(pid)
	if err != nil {
		onExit()
		return
	}
	if runtime.GOOS == "windows" {
		// FindProcess opens a handle, and Wait on it returns when the
		// process exits, child or not.
		go func() {
			_, _ = p.Wait()
			if ctx.Err() == nil {
				onExit()
			}
		}()
		return
	}
	startPPID := os.Getppid()
	go func() {
		t := time.NewTicker(parentPollInterval)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
			// Our parent changing means it died and we were reparented.
			if startPPID == pid && os.Getppid() != pid {
				onExit()
				return
			}
			// Signal 0 checks existence. On Linux FindProcess holds a pidfd,
			// so a reused pid cannot fool it.
			if err := p.Signal(syscall.Signal(0)); err != nil && !isPermission(err) {
				onExit()
				return
			}
		}
	}()
}

func isPermission(err error) bool {
	return errors.Is(err, syscall.EPERM)
}

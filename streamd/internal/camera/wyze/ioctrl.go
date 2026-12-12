// Adapted from go2rtc pkg/wyze/ioctrl.go at pkkid/go2rtc c47a7a0d60a0.
// Copyright (c) 2022 Alexey Khit. MIT, see internal/camera/LICENSE.

package wyze

import "errors"

// WriteIOCtrl sends one HL K-command frame over the camera's authenticated
// DTLS session without waiting for a reply. It lets callers send K-commands
// this package does not wrap (pan and tilt, for example) over the session
// that is already streaming, instead of opening a competing one.
func (c *Client) WriteIOCtrl(frame []byte) error {
	if c == nil || c.conn == nil {
		return errors.New("wyze: connection is nil")
	}
	return c.conn.WriteIOCtrl(frame)
}

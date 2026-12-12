// Adapted from go2rtc pkg/tutk/helpers.go at pkkid/go2rtc c47a7a0d60a0.
// Copyright (c) 2022 Alexey Khit. MIT, see internal/camera/LICENSE.

package tutk

import (
	"encoding/binary"
	"time"
)

func GenSessionID() []byte {
	b := make([]byte, 8)
	binary.LittleEndian.PutUint64(b, uint64(time.Now().UnixNano()))
	return b
}

func ParseHL(data []byte) (cmdID uint16, payload []byte, ok bool) {
	if len(data) < 16 || data[0] != 'H' || data[1] != 'L' {
		return 0, nil, false
	}
	cmdID = binary.LittleEndian.Uint16(data[4:])
	payloadLen := binary.LittleEndian.Uint16(data[6:])
	if len(data) >= 16+int(payloadLen) {
		payload = data[16 : 16+payloadLen]
	} else if len(data) > 16 {
		payload = data[16:]
	}
	return cmdID, payload, true
}

func FindHL(data []byte, offset int) []byte {
	for i := offset; i+16 <= len(data); i++ {
		if data[i] == 'H' && data[i+1] == 'L' {
			return data[i:]
		}
	}
	return nil
}

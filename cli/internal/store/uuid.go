package store

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"sync"
	"time"
)

var ids struct {
	sync.Mutex
	last uint64
}

// NewID returns a UUIDv7. IDs from one process always increase, because the
// timeline is ordered by ID.
func NewID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	// 48 bits of milliseconds, then a 12-bit counter that starts in its lower half.
	next := uint64(time.Now().UnixMilli())<<12 | uint64(binary.BigEndian.Uint16(b[6:8])&0x7ff)
	ids.Lock()
	if next <= ids.last {
		next = ids.last + 1
	}
	ids.last = next
	ids.Unlock()
	ms := next >> 12
	binary.BigEndian.PutUint16(b[0:2], uint16(ms>>32))
	binary.BigEndian.PutUint32(b[2:6], uint32(ms))
	binary.BigEndian.PutUint16(b[6:8], 0x7000|uint16(next&0xfff))
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

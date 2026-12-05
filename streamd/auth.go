package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"net/http"
	"strings"
	"sync"
)

// minTokenLen is the shortest token hello accepts. The engine sends 32
// random bytes, hex or base64url encoded, so this only rejects mistakes.
const minTokenLen = 32

// Auth holds the bearer token from hello. Until hello arrives every request
// is refused.
type Auth struct {
	mu     sync.RWMutex
	digest []byte
}

// Set stores the token's digest; it can be set only once.
func (a *Auth) Set(token string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.digest != nil || len(token) < minTokenLen {
		return false
	}
	d := sha256.Sum256([]byte(token))
	a.digest = d[:]
	return true
}

// Check compares in constant time. Hashing first keeps the comparison the
// same length whatever the caller sends.
func (a *Auth) Check(r *http.Request) bool {
	a.mu.RLock()
	want := a.digest
	a.mu.RUnlock()
	h := r.Header.Get("Authorization")
	token, ok := strings.CutPrefix(h, "Bearer ")
	got := sha256.Sum256([]byte(token))
	if want == nil {
		subtle.ConstantTimeCompare(got[:], got[:])
		return false
	}
	return subtle.ConstantTimeCompare(got[:], want) == 1 && ok
}

// Require wraps a handler so every request needs the token.
func (a *Auth) Require(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !a.Check(r) {
			writeError(w, http.StatusUnauthorized, "unauthorized", "missing or wrong bearer token")
			return
		}
		next.ServeHTTP(w, r)
	})
}

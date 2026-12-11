package main

import (
	"errors"
	"strings"
)

// allowedSchemes is the compiled-in source allowlist
// (docs/architecture/stream-server.md#sources). It grows only when a brand
// is added.
var allowedSchemes = map[string]bool{
	"demo": true,
	"wyze": true, // go2rtc's LAN TUTK producer (wyze.go)
	"kvs":  true, // WebRTC behind KVS-style signaling (kvs.go)
}

// deniedSchemes are go2rtc sources that run programs or reach out to the
// internet. They are never allowed; the list exists so the refusal is
// explicit and tested even if someone edits allowedSchemes carelessly.
var deniedSchemes = map[string]bool{
	"exec": true, "ffmpeg": true, "echo": true, "expr": true,
	"ngrok": true, "pinggy": true, "webtorrent": true,
}

var (
	errNoScheme      = errors.New("source has no scheme")
	errSchemeRefused = errors.New("source scheme is not allowed")
)

// sourceScheme returns the lowercase scheme of a go2rtc source URL
// ("demo:clip", "wyze://..."). Errors never include the source itself.
func sourceScheme(source string) (string, error) {
	i := strings.Index(source, ":")
	if i <= 0 || !isScheme(source[:i]) {
		return "", errNoScheme
	}
	return strings.ToLower(source[:i]), nil
}

// checkSource accepts a source only when its scheme is allowlisted.
func checkSource(source string) (string, error) {
	scheme, err := sourceScheme(source)
	if err != nil {
		return "", err
	}
	if deniedSchemes[scheme] || !allowedSchemes[scheme] {
		return scheme, errSchemeRefused
	}
	return scheme, nil
}

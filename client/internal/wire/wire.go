// Package wire holds the shapes the server and the client must agree on before
// anything else does: the endpoint grammar and the id and instance patterns the
// server issues. They live in one place so the credential file, the signature
// canonical string and the request builder cannot drift apart.
package wire

import (
	"net/url"
	"regexp"
	"strings"

	"github.com/tuuject/surowan/client/internal/clierr"
)

// ClientIDPattern is a positive signed 64-bit id in decimal text. Ids never
// travel as numbers, so a snowflake keeps every digit.
var ClientIDPattern = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)

// InstanceIDPattern is the instance a paired client is bound to.
var InstanceIDPattern = regexp.MustCompile(`^ins_[A-Za-z0-9_-]{22}$`)

// PublicKeyPattern is a raw 32-byte Ed25519 public key, base64url without padding.
var PublicKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

// ParseEndpoint validates a base URL and returns its normalized form. Plaintext
// http is only accepted on loopback: the credential travels in a header and must
// not cross the network unencrypted. URL credentials are refused so a key can
// never be smuggled through a URL.
func ParseEndpoint(raw string) (string, error) {
	text := strings.TrimSpace(raw)
	parsed, err := url.Parse(text)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "", clierr.Usage("invalid_endpoint", "endpoint must be an absolute http(s) URL")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", clierr.Usage("invalid_endpoint", "endpoint must use http or https")
	}
	if parsed.User != nil {
		return "", clierr.Usage("invalid_endpoint", "endpoint must not contain URL credentials")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", clierr.Usage("invalid_endpoint", "endpoint must not contain a query string or fragment")
	}
	if parsed.Scheme == "http" && !IsLoopbackHost(parsed.Hostname()) {
		return "", clierr.Usage("insecure_endpoint", "plaintext http is only allowed for loopback endpoints; use https")
	}
	// A base path without a trailing slash would be joined with the request path
	// by truncation, so `https://host/proxy` would lose `proxy`.
	if !strings.HasSuffix(parsed.Path, "/") {
		parsed.Path += "/"
	}
	parsed.RawPath = ""
	return parsed.String(), nil
}

// IsLoopbackHost reports a host that never leaves this machine. IPv6 literals
// arrive bracketed.
func IsLoopbackHost(host string) bool {
	host = strings.TrimPrefix(strings.TrimSuffix(host, "]"), "[")
	if host == "localhost" || host == "::1" {
		return true
	}
	parts := strings.Split(host, ".")
	if len(parts) != 4 {
		return false
	}
	for _, part := range parts {
		if part == "" || len(part) > 3 {
			return false
		}
		for _, r := range part {
			if r < '0' || r > '9' {
				return false
			}
		}
	}
	return parts[0] == "127"
}

// Resolve builds the absolute request URL. A leading slash is optional, so
// `api/catalog` and `/api/catalog` name the same request under a base path.
func Resolve(base, path string) (*url.URL, error) {
	parsed, err := url.Parse(base)
	if err != nil {
		return nil, clierr.Usage("invalid_endpoint", "endpoint must be an absolute http(s) URL")
	}
	return parsed.ResolveReference(&url.URL{Path: strings.TrimPrefix(path, "/")}), nil
}

// SigningTarget is the target the server signs: the path from `/api/…` plus the
// query string exactly as sent. A base path is dropped, because a reverse proxy
// that owns it strips it before the request reaches the server, so a signature
// naming it would never verify.
func SigningTarget(request, base *url.URL) string {
	basePath := base.Path
	path := request.Path
	if basePath != "" && basePath != "/" && strings.HasPrefix(path, basePath) {
		path = "/" + strings.TrimPrefix(path, basePath)
	}
	if request.RawQuery == "" {
		return path
	}
	return path + "?" + request.RawQuery
}

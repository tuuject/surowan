package wire

import (
	"net/url"
	"testing"
)

// A plaintext endpoint is only allowed on loopback: the credential travels in a
// header, and `127.0.0.1` is not where it should ever be sent.
func TestParseEndpoint(t *testing.T) {
	for name, testCase := range map[string]struct {
		raw  string
		want string
	}{
		"a trailing slash is added":   {"https://surowan.example", "https://surowan.example/"},
		"a base path keeps its slash": {"https://surowan.example/proxy/", "https://surowan.example/proxy/"},
		"a base path gains a slash":   {"https://surowan.example/proxy", "https://surowan.example/proxy/"},
		"loopback http is allowed":    {"http://127.0.0.1:8899", "http://127.0.0.1:8899/"},
		"localhost http is allowed":   {"http://localhost:8899", "http://localhost:8899/"},
		"ipv6 loopback is allowed":    {"http://[::1]:8899", "http://[::1]:8899/"},
		"a surrounding space is cut":  {"  https://surowan.example  ", "https://surowan.example/"},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := ParseEndpoint(testCase.raw)
			if err != nil {
				t.Fatalf("parse %q: %v", testCase.raw, err)
			}
			if got != testCase.want {
				t.Fatalf("parse %q = %q, want %q", testCase.raw, got, testCase.want)
			}
		})
	}
	for name, raw := range map[string]string{
		"plaintext off loopback": "http://surowan.example",
		"another scheme":         "ftp://surowan.example",
		"url credentials":        "https://user:pass@surowan.example",
		"a query string":         "https://surowan.example/?a=1",
		"a fragment":             "https://surowan.example/#x",
		"a relative url":         "surowan.example",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseEndpoint(raw); err == nil {
				t.Fatalf("%q was accepted", raw)
			}
		})
	}
}

func TestIsLoopbackHost(t *testing.T) {
	for host, want := range map[string]bool{
		"localhost": true, "127.0.0.1": true, "127.9.9.9": true, "[::1]": true, "::1": true,
		"192.168.1.1": false, "surowan.example": false, "127.0.0.1.evil": false, "1271.0.0.1": false,
	} {
		if got := IsLoopbackHost(host); got != want {
			t.Fatalf("IsLoopbackHost(%q) = %v, want %v", host, got, want)
		}
	}
}

// The signature names the request from `/api/…`: a reverse proxy that owns a
// base path strips it before the server sees the request, so a signature that
// included it could never verify.
func TestSigningTarget(t *testing.T) {
	for name, testCase := range map[string]struct {
		base    string
		request string
		want    string
	}{
		"a bare origin":  {"https://surowan.example/", "https://surowan.example/api/key", "/api/key"},
		"a query string": {"https://surowan.example/", "https://surowan.example/api/catalog?limit=1", "/api/catalog?limit=1"},
		"a base path":    {"https://surowan.example/proxy/", "https://surowan.example/proxy/api/key", "/api/key"},
		"a base path and query": {
			"https://surowan.example/proxy/",
			"https://surowan.example/proxy/api/catalog?limit=1",
			"/api/catalog?limit=1",
		},
	} {
		t.Run(name, func(t *testing.T) {
			base, err := url.Parse(testCase.base)
			if err != nil {
				t.Fatalf("parse the base: %v", err)
			}
			request, err := url.Parse(testCase.request)
			if err != nil {
				t.Fatalf("parse the request: %v", err)
			}
			if got := SigningTarget(request, base); got != testCase.want {
				t.Fatalf("target = %q, want %q", got, testCase.want)
			}
		})
	}
}

func TestResolveKeepsTheBasePath(t *testing.T) {
	resolved, err := Resolve("https://surowan.example/proxy/", "/api/key")
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if resolved.String() != "https://surowan.example/proxy/api/key" {
		t.Fatalf("resolved = %q", resolved.String())
	}
}

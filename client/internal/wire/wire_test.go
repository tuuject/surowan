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
		// Every spelling of one endpoint normalizes to the same text: the saved
		// credential is compared against it.
		"host and scheme case":     {"HTTPS://Panel.Example.COM", "https://panel.example.com/"},
		"a default https port":     {"https://Panel.Example.com:443", "https://panel.example.com/"},
		"a default http port":      {"http://LOCALHOST:80", "http://localhost/"},
		"the path keeps its case":  {"https://example.com/Base/Sub", "https://example.com/Base/Sub/"},
		"a non-default port stays": {"https://example.com:8443/", "https://example.com:8443/"},
		"an ipv6 default port":     {"http://[::1]:80/", "http://[::1]/"},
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
		"plaintext off loopback":    "http://surowan.example",
		"another scheme":            "ftp://surowan.example",
		"url credentials":           "https://user:{{PASSWORD_jn6vfcly}}@surowan.example",
		"a query string":            "https://surowan.example/?a=1",
		"a fragment":                "https://surowan.example/#x",
		"a relative url":            "surowan.example",
		"an unparsable loopback ip": "http://127.0.0.999",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseEndpoint(raw); err == nil {
				t.Fatalf("%q was accepted", raw)
			}
		})
	}
}

// The loopback exception is the address's own property, not a shape that looks
// like one: an out-of-range octet is not a loopback address.
func TestIsLoopbackHost(t *testing.T) {
	for host, want := range map[string]bool{
		"localhost":     true,
		"LOCALHOST":     true,
		"127.0.0.1":     true,
		"127.9.9.9":     true,
		"[::1]":         true,
		"::1":           true,
		"127.0.0.999":   false,
		"127.0.0.1.5":   false,
		"192.168.1.1":   false,
		"surowan.examp": false,
		"":              false,
	} {
		if got := IsLoopbackHost(host); got != want {
			t.Fatalf("IsLoopbackHost(%q) = %v, want %v", host, got, want)
		}
	}
}

/**
 * The path travels as it was written: an existing escape survives, and a byte a
 * URL may not carry is encoded. A model id containing a slash has to keep its
 * escape, or it names a different row.
 */
func TestEscapePath(t *testing.T) {
	for name, testCase := range map[string]struct {
		raw  string
		want string
	}{
		"a plain path":                          {"/api/overview", "/api/overview"},
		"an existing escape":                    {"/api/providers/agent/models/a%2Fb", "/api/providers/agent/models/a%2Fb"},
		"an existing escape keeps its spelling": {"/api/x/a%2fb", "/api/x/a%2fb"},
		"a space":                               {"/api/x/a b", "/api/x/a%20b"},
		"a non-ascii value":                     {"/api/x/词条", "/api/x/%E8%AF%8D%E6%9D%A1"},
		"a pipe stays":                          {"/api/x/a|b", "/api/x/a|b"},
		"a backslash is a separator":            {"/api/x/a\\b", "/api/x/a%5Cb"},
		"a fragment delimiter":                  {"/api/x/a#b", "/api/x/a%23b"},
		"a tab":                                 {"/api/x/a\tb", "/api/x/a%09b"},
		"a bare percent":                        {"/api/x/100%", "/api/x/100%25"},
		"a query delimiter":                     {"/api/x/a?b", "/api/x/a%3Fb"},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := EscapePath(testCase.raw)
			if err != nil {
				t.Fatalf("escape %q: %v", testCase.raw, err)
			}
			if got != testCase.want {
				t.Fatalf("escape %q = %q, want %q", testCase.raw, got, testCase.want)
			}
		})
	}
	if _, err := EscapePath(""); err == nil {
		t.Fatal("an empty path was accepted")
	}
}

/**
 * A dot segment would be resolved by the server's parser before routing, so the
 * request that arrives is not the request the catalog was asked about. An empty
 * segment is not a value any route names.
 */
func TestCheckSegments(t *testing.T) {
	for _, good := range []string{"/api/overview", "/api/invocations/42", "/api/x/a%2Fb", "/api/x/a..b"} {
		if err := CheckSegments(good); err != nil {
			t.Fatalf("%q was refused: %v", good, err)
		}
	}
	for name, bad := range map[string]string{
		"a dot segment":         "/api/x/./y",
		"a double dot segment":  "/api/x/../y",
		"an escaped dot":        "/api/x/%2e/y",
		"an escaped double dot": "/api/x/%2e%2e/y",
		"a mixed escaped dot":   "/api/x/.%2e/y",
		"an empty segment":      "/api/x//y",
		"a trailing separator":  "/api/x/",
	} {
		t.Run(name, func(t *testing.T) {
			if err := CheckSegments(bad); err == nil {
				t.Fatalf("%q was accepted", bad)
			}
		})
	}
}

/**
 * The signature names the request from `/api/…` exactly as it travelled: a
 * reverse proxy that owns a base path strips it before the server sees the
 * request, and the server verifies against the escaped pathname it received.
 */
func TestSigningTarget(t *testing.T) {
	for name, testCase := range map[string]struct {
		base    string
		request string
		want    string
	}{
		"a bare origin":   {"https://surowan.example/", "https://surowan.example/api/key", "/api/key"},
		"a query string":  {"https://surowan.example/", "https://surowan.example/api/catalog?limit=1", "/api/catalog?limit=1"},
		"a base path":     {"https://surowan.example/proxy/", "https://surowan.example/proxy/api/key", "/api/key"},
		"an escaped path": {"https://surowan.example/", "https://surowan.example/api/x/a%2Fb", "/api/x/a%2Fb"},
		"an escaped path with a base path": {
			"https://surowan.example/proxy/",
			"https://surowan.example/proxy/api/x/a%2Fb?q=1",
			"/api/x/a%2Fb?q=1",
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

/**
 * The escaped path goes into the request line unchanged, so the server routes on
 * the same path the catalog was asked about. Resolving it as a reference would
 * collapse a dot segment instead.
 */
func TestResolveKeepsTheEscapedPath(t *testing.T) {
	for name, testCase := range map[string]struct {
		base    string
		escaped string
		want    string
		// sent is the path on the request line, which includes the base path: a
		// reverse proxy strips it before the server sees the request.
		sent string
	}{
		"a bare origin":   {"https://surowan.example/", "/api/key", "https://surowan.example/api/key", "/api/key"},
		"a base path":     {"https://surowan.example/proxy/", "/api/key", "https://surowan.example/proxy/api/key", "/proxy/api/key"},
		"an escaped path": {"https://surowan.example/", "/api/x/a%2Fb", "https://surowan.example/api/x/a%2Fb", "/api/x/a%2Fb"},
		"a space":         {"https://surowan.example/", "/api/x/a%20b", "https://surowan.example/api/x/a%20b", "/api/x/a%20b"},
	} {
		t.Run(name, func(t *testing.T) {
			resolved, err := Resolve(testCase.base, testCase.escaped)
			if err != nil {
				t.Fatalf("resolve: %v", err)
			}
			if resolved.String() != testCase.want {
				t.Fatalf("resolved = %q, want %q", resolved.String(), testCase.want)
			}
			if got := resolved.EscapedPath(); got != testCase.sent {
				t.Fatalf("escaped path = %q, want %q", got, testCase.sent)
			}
		})
	}
}

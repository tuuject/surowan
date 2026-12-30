package cli

import (
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/catalog"
)

// `--set` nests, `--set-json` takes JSON, and a conflict between them is refused.
func TestExecSetRules(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "required"}
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing",
		"--set", "a.b=1", "--set-json", "c={\"d\":[1,2]}", "--set-json", "e=null")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	want := `{"a":{"b":"1"},"c":{"d":[1,2]},"e":null}`
	if got := fake.businessRequest().body; got != want {
		t.Fatalf("body = %q, want %q", got, want)
	}
	for _, testCase := range [][]string{
		{"--set", "noequals"},
		{"--set-json", "a=not json"},
		{"--set", "a=1", "--set", "a.b=2"},
	} {
		args := append([]string{"exec", "put", "/api/thing"}, testCase...)
		code, _, _ := runClient(t, fake.server.URL, args...)
		if code != 2 {
			t.Fatalf("%v exit = %d", testCase, code)
		}
	}
}

// A query string in the path is accepted, and `--query` overrides one key.
func TestExecQueryRules(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Method = "GET"
		detail.Body = catalog.Body{Kind: "none"}
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "get", "/api/thing?limit=5&state=ok", "--query", "limit=9")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	query := fake.businessRequest().query
	if !strings.Contains(query, "limit=9") || !strings.Contains(query, "state=ok") {
		t.Fatalf("query = %q", query)
	}
	// A malformed `--query` is refused before any request.
	fake.captured = nil
	code, _, _ = runClient(t, fake.server.URL, "exec", "get", "/api/thing", "--query", "novalue")
	if code != 2 {
		t.Fatalf("exit = %d", code)
	}
}

// The client normalizes a path without the `/api` prefix, and rejects a bad method.
func TestExecPathAndMethod(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Method = "GET"
		detail.Body = catalog.Body{Kind: "none"}
	})}
	if code, _, stderr := runClient(t, fake.server.URL, "exec", "get", "thing"); code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if got := fake.businessRequest().path; got != "/api/thing" {
		t.Fatalf("path = %q", got)
	}
	fake.captured = nil
	if code, _, _ := runClient(t, fake.server.URL, "exec", "fetch", "/api/thing"); code != 2 {
		t.Fatalf("an unknown method exit = %d", code)
	}
	if code, _, _ := runClient(t, fake.server.URL, "exec", "get"); code != 2 {
		t.Fatalf("a missing path exit = %d", code)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a request was sent for an invalid invocation")
	}
}

// A flag of another command is refused rather than silently ignored.
func TestExecRejectsAForeignFlag(t *testing.T) {
	fake := newFakeServer(t)
	code, _, stderr := runClient(t, fake.server.URL, "exec", "get", "/api/thing", "--parent", "x")
	if code != 2 || errorCode(t, stderr) != "unknown_flag" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
}

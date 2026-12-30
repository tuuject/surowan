package cli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/catalog"
)

// The body rules come from the catalog: none, required, optional and fixed.
func TestExecBodyRules(t *testing.T) {
	t.Run("a body the route does not take is refused", func(t *testing.T) {
		fake := newFakeServer(t)
		fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
			detail.Body = catalog.Body{Kind: "none"}
		})}
		code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set", "a=1")
		if code != 2 {
			t.Fatalf("exit = %d, stderr = %s", code, stderr)
		}
		if fake.businessRequests() != 0 {
			t.Fatal("a request with an unwanted body was sent")
		}
	})
	t.Run("a required body must be given", func(t *testing.T) {
		fake := newFakeServer(t)
		fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
			detail.Body = catalog.Body{Kind: "required"}
		})}
		code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing")
		if code != 2 || errorCode(t, stderr) != "missing_body" {
			t.Fatalf("exit = %d, stderr = %s", code, stderr)
		}
		if fake.businessRequests() != 0 {
			t.Fatal("a request without its required body was sent")
		}
	})
	t.Run("a fixed body is sent on its own", func(t *testing.T) {
		fake := newFakeServer(t)
		fake.commands = []catalog.Detail{command("thing clear", fixedBody(`{"token":null}`))}
		code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--yes")
		if code != 0 {
			t.Fatalf("exit = %d, stderr = %s", code, stderr)
		}
		if got := fake.businessRequest().body; got != `{"token":null}` {
			t.Fatalf("body = %q", got)
		}
	})
	t.Run("a whole-document field takes the file text", func(t *testing.T) {
		fake := newFakeServer(t)
		field := "content"
		fake.commands = []catalog.Detail{command("prompt write", func(detail *catalog.Detail) {
			detail.Body = catalog.Body{Kind: "required", FileField: &field}
		})}
		path := filepath.Join(t.TempDir(), "prompt.md")
		if err := os.WriteFile(path, []byte("line one\nline two"), 0o600); err != nil {
			t.Fatalf("write the file: %v", err)
		}
		code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--file", path)
		if code != 0 {
			t.Fatalf("exit = %d, stderr = %s", code, stderr)
		}
		if got := fake.businessRequest().body; got != `{"content":"line one\nline two"}` {
			t.Fatalf("body = %q", got)
		}
	})
}

// A route several commands share is chosen by the request body. With no body and
// one command sending its own, the answer is refused rather than guessed.
func TestExecDisambiguatesASharedRoute(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{
		command("thing write", func(detail *catalog.Detail) { detail.Body = catalog.Body{Kind: "required"} }),
		command("thing clear", fixedBody(`{"token":null}`)),
	}
	// No body: the two commands read differently, and guessing would be wrong.
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing")
	if code != 2 || errorCode(t, stderr) != "ambiguous_command" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stderr, "thing write") || !strings.Contains(stderr, "thing clear") {
		t.Fatalf("the refusal does not list the commands: %s", stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a request was sent while the route was ambiguous")
	}
	// A body selects the command that takes one.
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set", "token=abc")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	// --command selects either, by name.
	fake.captured = nil
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--command", "thing clear", "--yes")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if got := fake.businessRequest().body; got != `{"token":null}` {
		t.Fatalf("body = %q", got)
	}
	// A name that is not one of this route's commands is refused.
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--command", "nope")
	if code != 2 || errorCode(t, stderr) != "unknown_command" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
}

// A body handed to a command that sends its own is refused, not merged.
func TestExecRefusesABodyForAFixedBodyCommand(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing clear", fixedBody(`{"token":null}`))}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set", "a=1")
	if code != 2 || errorCode(t, stderr) != "fixed_body" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a request was sent")
	}
}

/**
 * A verbatim body is the file's own bytes, so the client validates it rather than
 * leaving the check to the server: the server strips a leading BOM before
 * parsing, and without this check a BOM-prefixed body could carry a destructive
 * `null` past the confirmation.
 */
func TestExecValidatesAVerbatimBody(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "required"}
	})}
	directory := t.TempDir()
	write := func(name, content string) string {
		path := filepath.Join(directory, name)
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
		return path
	}

	// A BOM in front of a valid object is accepted, and the BOM is not sent.
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--file", write("bom.json", "\ufeff{\"a\":1}"))
	if code != 0 {
		t.Fatalf("a BOM-prefixed body exit = %d, stderr = %s", code, stderr)
	}
	if got := fake.businessRequest().body; got != `{"a":1}` {
		t.Fatalf("body = %q, want the bytes without the BOM", got)
	}

	// A body that is not JSON is refused locally, with the file's own error.
	fake.captured = nil
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--file", write("bad.json", "{not json"))
	if code != 2 || errorCode(t, stderr) != "invalid_body" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("an invalid body was sent")
	}

	// An empty file is no body at all, which a route that requires one refuses.
	fake.captured = nil
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--file", write("empty.json", ""))
	if code != 2 || errorCode(t, stderr) != "missing_body" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a request was sent for an empty body file")
	}

	// `--json --dry-run` cannot encode a body that is not JSON, so it fails rather
	// than printing a placeholder and exiting zero.
	fake.captured = nil
	code, _, _ = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--file", write("bad.json", "{not json"), "--dry-run", "--json")
	if code == 0 {
		t.Fatal("a dry run of an invalid body succeeded")
	}
}

/** A route with a whole-document field needs the document, not an empty object. */
func TestExecNeedsTheWholeDocumentField(t *testing.T) {
	fake := newFakeServer(t)
	field := "prompt"
	fake.commands = []catalog.Detail{command("prompt save", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "required", FileField: &field}
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--if-match", "hash")
	if code != 2 || errorCode(t, stderr) != "missing_body" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("an empty object was sent for a required whole-document field")
	}
	// The field can also be given as an ordinary field.
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--if-match", "hash", "--set", "prompt=hello")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if got := fake.businessRequest().body; got != `{"prompt":"hello"}` {
		t.Fatalf("body = %q", got)
	}
}

/** Exactly one JSON value: trailing data is refused, not silently ignored. */
func TestDecodeValueRefusesTrailingData(t *testing.T) {
	for _, bad := range []string{`{"a":1}}`, `{"a":1}]`, `1 2`, `{"a":1}{"b":2}`} {
		if _, err := decodeValue(bad); err == nil {
			t.Fatalf("%q was accepted", bad)
		}
	}
	if value, err := decodeValue(`{"a":1}`); err != nil || value == nil {
		t.Fatalf("a single value = %v, %v", value, err)
	}
}

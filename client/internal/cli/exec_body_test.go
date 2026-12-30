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

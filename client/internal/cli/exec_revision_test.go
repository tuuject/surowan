package cli

import (
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/catalog"
)

// Where the `If-Match` of a write comes from: the catalog's `revision_detail`.

// An `automatic` revision is read by the client: the reads the catalog names are
// performed and the named field becomes `If-Match`.
func TestExecReadsAnAutomaticRevision(t *testing.T) {
	fake := newFakeServer(t)
	fake.reads["GET /api/providers"] = `{"revision":"rev-7"}`
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
		valueField := "revision"
		detail.Revision = &catalog.RevisionDetail{
			Kind:       "config",
			Automatic:  true,
			Header:     "If-Match",
			ValueField: &valueField,
			Reads:      []catalog.RevisionRead{{Method: "GET", Path: "/api/providers", Fields: []string{"revision"}}},
			Hint:       "send it in If-Match",
		}
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set", "a=1")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	request := fake.businessRequest()
	if request == nil {
		t.Fatal("no business request was sent")
	}
	if got := request.headers.Get("If-Match"); got != "rev-7" {
		t.Fatalf("If-Match = %q, want the value the read reported", got)
	}
}

// A revision the client cannot produce is refused with the catalog's own hint.
func TestExecRefusesANonAutomaticRevisionWithoutIfMatch(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
		detail.Revision = &catalog.RevisionDetail{
			Kind:      "entry",
			Automatic: false,
			Header:    "If-Match",
			Hint:      "only your last read of this row knows it",
		}
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set", "a=1")
	if code != 2 || errorCode(t, stderr) != "if_match_required" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stderr, "only your last read of this row knows it") {
		t.Fatalf("the catalog's hint was not passed on: %s", stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a write without a revision was sent")
	}
	// An explicit --if-match is used as given.
	fake.captured = nil
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set", "a=1", "--if-match", "entry-3")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if got := fake.businessRequest().headers.Get("If-Match"); got != "entry-3" {
		t.Fatalf("If-Match = %q", got)
	}
}

// A revision read whose path shares the command's placeholder is filled in.
func TestExecFillsAReadPathFromTheCommandPath(t *testing.T) {
	fake := newFakeServer(t)
	fake.path = "/api/thing/:id"
	fake.reads["GET /api/thing/42"] = `{"revision":"entry-42"}`
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
		detail.Method = "PATCH"
		detail.Path = "/api/thing/:id"
		valueField := "revision"
		detail.Revision = &catalog.RevisionDetail{
			Kind:       "entry",
			Automatic:  true,
			Header:     "If-Match",
			ValueField: &valueField,
			Reads:      []catalog.RevisionRead{{Method: "GET", Path: "/api/thing/:id", Fields: []string{"revision"}}},
		}
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "patch", "/api/thing/42", "--set", "a=1")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if got := fake.businessRequest().headers.Get("If-Match"); got != "entry-42" {
		t.Fatalf("If-Match = %q", got)
	}
	// A template path has nothing to substitute, so the read cannot be made.
	code, _, stderr = runClient(t, fake.server.URL, "exec", "patch", "/api/thing/:id", "--set", "a=1")
	if code != 2 {
		t.Fatalf("a template path exit = %d, stderr = %s", code, stderr)
	}
}

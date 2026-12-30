package cli

import (
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/catalog"
)

// The refusals that happen before a request exists: an unknown route, a route
// the credential cannot run, and the two confirmations the catalog declares.

func TestExecRefusesAnUnknownRoute(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = nil
	code, stdout, stderr := runClient(t, fake.server.URL, "exec", "get", "/api/nope")
	if code != 2 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if got := errorCode(t, stderr); got != "unknown_route" {
		t.Fatalf("error = %q (%s)", got, stderr)
	}
	if !strings.Contains(stderr, "help search") {
		t.Fatalf("the refusal does not point at `help search`: %s", stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a business request was sent")
	}
	if stdout != "" {
		t.Fatalf("stdout = %q", stdout)
	}
}

// A route this credential cannot run is refused before the request, and not retried elsewhere.
func TestExecRefusesARouteTheCredentialCannotRun(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) { detail.Allowed = false })}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing")
	if code != 2 || errorCode(t, stderr) != "forbidden" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stderr, "write") {
		t.Fatalf("the refusal does not name the missing permission: %s", stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a business request was sent")
	}
}

// A destructive command needs an explicit `--yes`, and `--dry-run` needs none.
func TestExecConfirmsADestructiveCommand(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing clear", func(detail *catalog.Detail) {
		confirm := "destructive"
		detail.Confirm = &confirm
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing")
	if code != 2 || errorCode(t, stderr) != "confirmation_required" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stderr, "destructive") {
		t.Fatalf("the refusal does not say why: %s", stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a destructive request was sent without --yes")
	}
	// A dry run shows the request and sends nothing.
	code, stdout, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--dry-run")
	if code != 0 {
		t.Fatalf("dry run exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stdout, "PUT /api/thing") {
		t.Fatalf("dry run stdout = %q", stdout)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a dry run sent a business request")
	}
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--yes")
	if code != 0 {
		t.Fatalf("confirmed exit = %d, stderr = %s", code, stderr)
	}
	if request := fake.businessRequest(); request == nil || request.method != "PUT" {
		t.Fatalf("the confirmed request was not sent: %+v", request)
	}
}

// A paid command is confirmed the same way, with its own wording.
func TestExecConfirmsAPaidCommand(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing replay", func(detail *catalog.Detail) {
		confirm := "paid"
		detail.Confirm = &confirm
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing")
	if code != 2 || errorCode(t, stderr) != "confirmation_required" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stderr, "paid") {
		t.Fatalf("the refusal does not say why: %s", stderr)
	}
}

// A `null` in a listed field clears data another command removes behind a
// confirmation, and the refusal names that command.
func TestExecRefusesADestructiveNull(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
		detail.NullClearedBy = []catalog.NullClearedBy{{
			Field:   "token",
			Command: "thing clear",
			Method:  "PUT",
			Path:    "/api/thing",
		}}
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set-json", "token=null")
	if code != 2 || errorCode(t, stderr) != "confirmation_required" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stderr, "thing clear") {
		t.Fatalf("the refusal does not name the command that carries the confirmation: %s", stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a request with a destructive null was sent")
	}
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set-json", "token=null", "--yes")
	if code != 0 {
		t.Fatalf("confirmed exit = %d, stderr = %s", code, stderr)
	}
	if request := fake.businessRequest(); request == nil || !strings.Contains(request.body, `"token":null`) {
		t.Fatalf("the confirmed body = %+v", request)
	}
	// A non-null value in the same field needs no confirmation.
	fake.captured = nil
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--set", "token=abc")
	if code != 0 {
		t.Fatalf("a plain value exit = %d, stderr = %s", code, stderr)
	}
}

/**
 * A confirmation kind added later must not become a command this client runs
 * without asking: any non-null `confirm` needs `--yes`.
 */
func TestExecConfirmsAnUnknownConfirmationKind(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing migrate", func(detail *catalog.Detail) {
		confirm := "irreversible"
		detail.Confirm = &confirm
	})}
	code, _, stderr := runClient(t, fake.server.URL, "exec", "put", "/api/thing")
	if code != 2 || errorCode(t, stderr) != "confirmation_required" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if !strings.Contains(stderr, "irreversible") {
		t.Fatalf("the refusal does not carry the catalog's own value: %s", stderr)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a command with an unknown confirmation was sent")
	}
	code, _, stderr = runClient(t, fake.server.URL, "exec", "put", "/api/thing", "--yes")
	if code != 0 {
		t.Fatalf("confirmed exit = %d, stderr = %s", code, stderr)
	}
}

package cli

import (
	"net/url"
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/catalog"
)

/**
 * `help`: the built-in commands, the catalog groups, and the one line that
 * connects the server's HTTP-shaped instructions to this binary.
 */

func TestHelpNamesTheBuiltinCommands(t *testing.T) {
	var stdout, stderr strings.Builder
	app := &App{
		Stdin:     strings.NewReader(""),
		Stdout:    &stdout,
		Stderr:    &stderr,
		LookupEnv: noEnvironment,
		Secrets:   api.NewSecrets(),
	}
	if code := app.Run([]string{"--endpoint", "http://127.0.0.1:1", "--api-key", "pwk_x", "help", "exec"}); code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "usage: surowan-client exec") {
		t.Fatalf("`help exec` did not print the command's usage: %q", stdout.String())
	}
	// Every built-in name answers the same way, and the short form is the long one.
	if code := app.Run([]string{"-h"}); code != 0 {
		t.Fatalf("exit = %d", code)
	}
	if !strings.Contains(stdout.String(), "surowan-client — a thin client") {
		t.Fatalf("`-h` did not print the usage: %q", stdout.String())
	}
}

// A flag anywhere on the line, including the short form, means `--help`.
func TestShortHelpWorksAfterTheCommand(t *testing.T) {
	for _, args := range [][]string{{"exec", "-h"}, {"exec", "--help"}, {"-h", "exec"}, {"--help", "exec"}} {
		var stdout, stderr strings.Builder
		app := &App{Stdin: strings.NewReader(""), Stdout: &stdout, Stderr: &stderr, LookupEnv: noEnvironment}
		app.Secrets = api.NewSecrets()
		if code := app.Run(args); code != 0 {
			t.Fatalf("%v exit = %d, stderr = %s", args, code, stderr.String())
		}
		if !strings.Contains(stdout.String(), "usage: surowan-client exec") {
			t.Fatalf("%v printed %q", args, stdout.String())
		}
	}
}

// `help search` pages through its results, so a page note the server prints can
// be followed with the same flags.
func TestHelpSearchForwardsItsPaging(t *testing.T) {
	fake := newFakeServer(t)
	fake.answers["/api/catalog/search"] = `{"protocol_version":1,"query":"invocation","offset":10,"limit":5,"total":12,"next_offset":null,"commands":[]}`
	var stdout, stderr strings.Builder
	app := &App{Stdin: strings.NewReader(""), Stdout: &stdout, Stderr: &stderr, LookupEnv: noEnvironment}
	app.Secrets = api.NewSecrets()
	code := app.Run([]string{
		"--endpoint", fake.server.URL, "--api-key", "pwk_x", "--json",
		"help", "search", "invocation", "--offset", "10", "--limit", "5",
	})
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	request := fake.captured[len(fake.captured)-1]
	query, err := url.ParseQuery(request.query)
	if err != nil {
		t.Fatalf("parse the query: %v", err)
	}
	if query.Get("offset") != "10" || query.Get("limit") != "5" || query.Get("query") != "invocation" {
		t.Fatalf("query = %q", request.query)
	}
	// A non-decimal page parameter is refused before a request.
	before := len(fake.captured)
	if code := app.Run([]string{
		"--endpoint", fake.server.URL, "--api-key", "pwk_x",
		"help", "search", "invocation", "--limit", "ten",
	}); code != 2 {
		t.Fatalf("a non-decimal limit exit = %d", code)
	}
	if len(fake.captured) != before {
		t.Fatal("a request was sent for an invalid page parameter")
	}
}

/**
 * The server writes its blocks for a caller that speaks HTTP, so `help` adds the
 * one line that says how this binary calls the command.
 */
func TestHelpCommandPointsAtExec(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Method = "GET"
		detail.Path = "/api/thing"
		detail.Body = catalog.Body{Kind: "none"}
		detail.HasDisplay = true
	})}
	var stdout, stderr strings.Builder
	app := &App{Stdin: strings.NewReader(""), Stdout: &stdout, Stderr: &stderr, LookupEnv: noEnvironment}
	app.Secrets = api.NewSecrets()
	code := app.Run([]string{"--endpoint", fake.server.URL, "--api-key", "pwk_x", "help", "get", "/api/thing"})
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "`surowan-client exec GET /api/thing`") {
		t.Fatalf("help did not say how to call it: %q", stdout.String())
	}
	if !strings.Contains(stdout.String(), "surowan-client exec --help") {
		t.Fatalf("help did not point at the flags: %q", stdout.String())
	}

	// A route nothing matches points at the search instead.
	stdout.Reset()
	fake.commands = nil
	code = app.Run([]string{"--endpoint", fake.server.URL, "--api-key", "pwk_x", "help", "get", "/api/nothing"})
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "surowan-client help search") {
		t.Fatalf("an empty answer did not point at the search: %q", stdout.String())
	}
}

// `help --json` stays a document, and says why no credential resolved.
func TestHelpWithoutACredentialExplainsItself(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	var stdout, stderr strings.Builder
	app := &App{Stdin: strings.NewReader(""), Stdout: &stdout, Stderr: &stderr, LookupEnv: noEnvironment}
	app.Secrets = api.NewSecrets()
	if code := app.Run([]string{"--json", "help"}); code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), `"groups":null`) || !strings.Contains(stdout.String(), `"commands"`) {
		t.Fatalf("help --json = %q", stdout.String())
	}
}

/**
 * `--json` has no footer to add, so it must not ask the catalog a second time —
 * and a failure of that extra request must not turn a successful lookup into an
 * error.
 */
func TestHelpCommandQueriesTheCatalogOnce(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Method = "GET"
		detail.Path = "/api/thing"
		detail.Body = catalog.Body{Kind: "none"}
	})}
	run := func(mode string) (int, int) {
		fake.captured = nil
		var stdout, stderr strings.Builder
		app := &App{
			Stdin:     strings.NewReader(""),
			Stdout:    &stdout,
			Stderr:    &stderr,
			LookupEnv: noEnvironment,
			Secrets:   api.NewSecrets(),
		}
		args := []string{"--endpoint", fake.server.URL, "--api-key", "pwk_x"}
		if mode == "json" {
			args = append(args, "--json")
		}
		code := app.Run(append(args, "help", "get", "/api/thing"))
		if code != 0 {
			t.Fatalf("%s: exit = %d, stderr = %s", mode, code, stderr.String())
		}
		return code, len(fake.captured)
	}
	if _, count := run("json"); count != 1 {
		t.Fatalf("--json made %d requests, want 1", count)
	}
	// The human form reads the JSON answer too, to decide the footer.
	if _, count := run("human"); count != 2 {
		t.Fatalf("human mode made %d requests, want 2", count)
	}
}

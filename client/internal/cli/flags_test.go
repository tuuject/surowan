package cli

import (
	"strings"
	"testing"
)

// Flags and positionals interleave: the calls that matter look like
// `exec get /api/overview --json`, and the standard `flag` package stops at the
// first positional.
func TestFlagsInterleaveWithPositionals(t *testing.T) {
	parsed := newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	positionals, err := parsed.parse([]string{"get", "/api/overview", "--json", "--set", "a=1", "--set", "b=2"})
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if strings.Join(positionals, " ") != "get /api/overview" {
		t.Fatalf("positionals = %v", positionals)
	}
	if !parsed.has("json") {
		t.Fatal("--json was not seen")
	}
	if got := parsed.multi("set"); len(got) != 2 || got[0] != "a=1" || got[1] != "b=2" {
		t.Fatalf("--set = %v", got)
	}
}

// `--name=value` and `--name value` mean the same thing, and a value may start with a dash.
func TestFlagValueForms(t *testing.T) {
	parsed := newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	if _, err := parsed.parse([]string{"--endpoint=https://surowan.example", "--query", "limit=-1"}); err != nil {
		t.Fatalf("parse: %v", err)
	}
	if parsed.text("endpoint") != "https://surowan.example" {
		t.Fatalf("endpoint = %q", parsed.text("endpoint"))
	}
	if parsed.text("query") != "limit=-1" {
		t.Fatalf("query = %q", parsed.text("query"))
	}
}

// A duplicate scalar flag is an error rather than a silent last-writer-wins.
func TestDuplicateScalarFlagIsRefused(t *testing.T) {
	parsed := newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	if _, err := parsed.parse([]string{"--body", "{}", "--body", "{}"}); err == nil {
		t.Fatal("a repeated --body was accepted")
	}
}

func TestUnknownAndIncompleteFlagsAreRefused(t *testing.T) {
	parsed := newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	if _, err := parsed.parse([]string{"--nope"}); err == nil {
		t.Fatal("an unknown flag was accepted")
	}
	parsed = newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	if _, err := parsed.parse([]string{"--body"}); err == nil {
		t.Fatal("a flag without its value was accepted")
	}
	// A boolean flag does not take a value.
	parsed = newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	if _, err := parsed.parse([]string{"--json=true"}); err == nil {
		t.Fatal("--json=true was accepted")
	}
}

// `--` ends flag parsing, so a path that looks like a flag still reaches the command.
func TestDoubleDashEndsFlagParsing(t *testing.T) {
	parsed := newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	positionals, err := parsed.parse([]string{"--json", "--", "--not-a-flag"})
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(positionals) != 1 || positionals[0] != "--not-a-flag" {
		t.Fatalf("positionals = %v", positionals)
	}
	if !parsed.has("json") {
		t.Fatal("--json before `--` was lost")
	}
}

// The order of repeated flags is preserved, so `--set` and `--set-json` compose predictably.
func TestFlagOrderIsPreserved(t *testing.T) {
	parsed := newFlags(mergeFlags(globalFlags(), commandFlags()["exec"]))
	if _, err := parsed.parse([]string{"--set", "a=1", "--set-json", "b=2", "--set", "c=3"}); err != nil {
		t.Fatalf("parse: %v", err)
	}
	var order []string
	for _, item := range parsed.order {
		if item.name == "set" || item.name == "set-json" {
			order = append(order, item.name+":"+item.value)
		}
	}
	if strings.Join(order, ",") != "set:a=1,set-json:b=2,set:c=3" {
		t.Fatalf("order = %v", order)
	}
}

// The command token is found while skipping flags and their values, so
// `--endpoint <url> login` and `--set a=1 exec get /api/x` both work.
func TestFindCommandSkipsFlagValues(t *testing.T) {
	for name, testCase := range map[string]struct {
		args    []string
		command string
		rest    string
	}{
		"a flag before the command":         {[]string{"--endpoint", "https://x", "login"}, "login", "--endpoint https://x"},
		"a command with flags":              {[]string{"exec", "get", "/api/x", "--json"}, "exec", "get /api/x --json"},
		"a value flag before the command":   {[]string{"--set", "a=1", "exec", "get", "/api/x"}, "exec", "--set a=1 get /api/x"},
		"a boolean flag before the command": {[]string{"--json", "version"}, "version", "--json"},
	} {
		t.Run(name, func(t *testing.T) {
			command, rest, err := findCommand(testCase.args)
			if err != nil {
				t.Fatalf("find the command: %v", err)
			}
			if command != testCase.command {
				t.Fatalf("command = %q, want %q", command, testCase.command)
			}
			if strings.Join(rest, " ") != testCase.rest {
				t.Fatalf("rest = %v, want %q", rest, testCase.rest)
			}
		})
	}
}

func TestFindCommandWithoutACommand(t *testing.T) {
	if _, _, err := findCommand([]string{"--json"}); err == nil {
		t.Fatal("a flag-only invocation named a command")
	}
}

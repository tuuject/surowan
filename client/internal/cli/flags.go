package cli

import (
	"strings"

	"github.com/tuuject/surowan/client/internal/clierr"
)

// A small strict flag parser.
//
// The standard `flag` package stops at the first positional argument, which is
// wrong for a CLI whose calls look like `exec get /api/overview --json`. Flags
// and positionals therefore interleave freely here, and an unknown flag is an
// error naming the command it does not belong to rather than being silently
// ignored.

type flagKind int

const (
	flagBool flagKind = iota
	flagString
	flagMulti
)

type flagDef struct {
	kind flagKind
}

// flags is one command's flag set plus the parsed values.
type flags struct {
	defs   map[string]flagDef
	values map[string][]string
	// order records every value-taking flag in the order it appeared, so
	// `--set a=1 --set-json b=2` and the reverse build different bodies.
	order []occurrence
}

type occurrence struct {
	name  string
	value string
}

func newFlags(defs map[string]flagDef) *flags {
	return &flags{defs: defs, values: map[string][]string{}}
}

// parse consumes args, leaving positionals in order. `--` ends flag parsing.
func (f *flags) parse(args []string) ([]string, error) {
	var positionals []string
	for index := 0; index < len(args); index++ {
		token := args[index]
		if token == "-h" {
			// The short form is the documented one; anywhere on the line it means
			// the same thing as `--help`, so `exec -h` works.
			token = "--help"
			args[index] = token
		}
		if token == "--" {
			positionals = append(positionals, args[index+1:]...)
			return positionals, nil
		}
		if !strings.HasPrefix(token, "-") || token == "-" {
			positionals = append(positionals, token)
			continue
		}
		name, value, hasValue := strings.Cut(strings.TrimLeft(token, "-"), "=")
		def, ok := f.defs[name]
		if !ok {
			return nil, clierr.Usage("unknown_flag", "unknown flag %s", token)
		}
		if def.kind == flagBool {
			if hasValue {
				return nil, clierr.Usage("invalid_flag", "flag --%s does not take a value", name)
			}
			f.values[name] = append(f.values[name], "true")
			f.order = append(f.order, occurrence{name: name, value: "true"})
			continue
		}
		if !hasValue {
			if index+1 >= len(args) {
				return nil, clierr.Usage("missing_flag_value", "flag --%s needs a value", name)
			}
			index++
			value = args[index]
		}
		if def.kind == flagString && len(f.values[name]) > 0 {
			return nil, clierr.Usage("duplicate_flag", "flag --%s may appear at most once", name)
		}
		f.values[name] = append(f.values[name], value)
		f.order = append(f.order, occurrence{name: name, value: value})
	}
	return positionals, nil
}

func (f *flags) has(name string) bool {
	_, ok := f.values[name]
	return ok
}

func (f *flags) text(name string) string {
	values := f.values[name]
	if len(values) == 0 {
		return ""
	}
	return values[len(values)-1]
}

func (f *flags) multi(name string) []string { return f.values[name] }

// orderedValues returns the values of one flag in the order they appeared.
func (f *flags) orderedValues(name string) []string {
	var out []string
	for _, item := range f.order {
		if item.name == name {
			out = append(out, item.value)
		}
	}
	return out
}

// The flags every command accepts.
func globalFlags() map[string]flagDef {
	return map[string]flagDef{
		"endpoint":   {kind: flagString},
		"api-key":    {kind: flagString},
		"timeout-ms": {kind: flagString},
		"json":       {kind: flagBool},
		"help":       {kind: flagBool},
	}
}

// The union of every flag name the CLI knows, used only to work out where the
// command token sits: a value-taking flag before the command swallows the next
// token, and that has to be decidable before the command is known.
func allFlags() map[string]flagDef {
	all := globalFlags()
	for _, defs := range commandFlags() {
		for name, def := range defs {
			all[name] = def
		}
	}
	return all
}

func commandFlags() map[string]map[string]flagDef {
	return map[string]map[string]flagDef{
		"login": {
			"api-key-stdin": {kind: flagBool},
		},
		"auth": {
			"code":  {kind: flagString},
			"force": {kind: flagBool},
		},
		"doctor": {},
		"help": {
			"offset": {kind: flagString},
			"limit":  {kind: flagString},
		},
		"version": {},
		"docs": {
			"parent":  {kind: flagString},
			"query":   {kind: flagString},
			"locale":  {kind: flagString},
			"limit":   {kind: flagString},
			"id":      {kind: flagString},
			"section": {kind: flagString},
			"offset":  {kind: flagString},
			"full":    {kind: flagBool},
		},
		"exec": {
			"query":    {kind: flagMulti},
			"set":      {kind: flagMulti},
			"set-json": {kind: flagMulti},
			"body":     {kind: flagString},
			"file":     {kind: flagString},
			"if-match": {kind: flagString},
			"yes":      {kind: flagBool},
			"dry-run":  {kind: flagBool},
			"output":   {kind: flagString},
			"command":  {kind: flagString},
		},
	}
}

func mergeFlags(groups ...map[string]flagDef) map[string]flagDef {
	merged := map[string]flagDef{}
	for _, group := range groups {
		for name, def := range group {
			merged[name] = def
		}
	}
	return merged
}

// findCommand locates the command token, skipping flags and their values.
func findCommand(args []string) (string, []string, error) {
	known := allFlags()
	for index := 0; index < len(args); index++ {
		token := args[index]
		if token == "-h" {
			// The short form is the documented one; anywhere on the line it means
			// the same thing as `--help`, so `exec -h` works.
			token = "--help"
			args[index] = token
		}
		if token == "--" {
			if index+1 < len(args) {
				rest := append(append([]string{}, args[:index]...), args[index+2:]...)
				return args[index+1], rest, nil
			}
			return "", nil, clierr.Usage("missing_command", "usage: surowan-client %s", commandList)
		}
		if strings.HasPrefix(token, "-") && token != "-" {
			name, _, hasValue := strings.Cut(strings.TrimLeft(token, "-"), "=")
			if def, ok := known[name]; ok && def.kind != flagBool && !hasValue {
				index++
			}
			continue
		}
		rest := append(append([]string{}, args[:index]...), args[index+1:]...)
		return token, rest, nil
	}
	return "", nil, clierr.Usage("missing_command", "usage: surowan-client %s", commandList)
}

// onlyFlags rejects a flag that another command of this binary owns. The parser
// has already refused a flag this command does not know at all, so this catches
// the one case it cannot: a command with several flag sets, where the flag is
// valid for the command and wrong for the action.
func (a *App) onlyFlags(allowed ...string) error {
	if a.flags == nil {
		return nil
	}
	globals := globalFlags()
	permitted := make(map[string]bool, len(allowed))
	for _, name := range allowed {
		permitted[name] = true
	}
	for name := range a.flags.values {
		if permitted[name] {
			continue
		}
		if _, ok := globals[name]; ok {
			continue
		}
		return clierr.Usage("invalid_flag", "flag --%s is not part of this command", name)
	}
	return nil
}

package cli

import (
	"bytes"
	"encoding/json"
	"net/url"
	"strings"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/catalog"
	"github.com/tuuject/surowan/client/internal/clierr"
)

// The rules that decide what `exec` may send, all of them read from the
// catalog: which command a route means, whether this credential may run it,
// whether it needs a confirmation, and how it is looked up.

func (a *App) lookupCommand(client *api.Client, method, path string) (*catalog.Detail, error) {
	response, err := client.Do(&api.Request{
		Method: "GET",
		Path:   "/api/catalog/command",
		Query: url.Values{
			"method": {method},
			"path":   {path},
		},
	})
	if err != nil {
		return nil, err
	}
	if !response.OK() {
		return nil, response.Error()
	}
	var view catalog.CommandView
	if err := json.Unmarshal(response.Body, &view); err != nil {
		return nil, clierr.Failed("invalid_response", "the catalog answer was not a command view")
	}
	selected, err := selectCommand(view.Commands, a.flagText("command"), a.bodySupplied())
	if err != nil {
		return nil, err
	}
	return selected, nil
}

func (a *App) bodySupplied() bool {
	return a.flags.has("body") || a.flags.has("file") || a.flags.has("set") || a.flags.has("set-json")
}

// A route one command serves is picked for the caller. A route several commands
// share is picked by the request body, because that is the only thing the
// catalog says distinguishes them:
//
//   - an explicit `--command` wins, and must name one of this route's commands;
//   - a caller body selects the command that takes one, since a command with a
//     fixed body cannot accept it;
//   - with no body and a command that sends its own, the answer is ambiguous and
//     the caller is told so instead of one being guessed.
func selectCommand(commands []catalog.Detail, requested string, bodySupplied bool) (*catalog.Detail, error) {
	if len(commands) == 0 {
		return nil, clierr.Usage(
			"unknown_route",
			"no API route matches this method and path. Find it with `surowan-client help search <keyword>`.",
		)
	}
	names := make([]string, 0, len(commands))
	byName := make(map[string]*catalog.Detail, len(commands))
	for index := range commands {
		names = append(names, commands[index].Command)
		byName[commands[index].Command] = &commands[index]
	}
	if requested != "" {
		selected, ok := byName[requested]
		if !ok {
			return nil, clierr.Usage(
				"unknown_command",
				"%q is not a command of this route; choose one of: %s",
				requested,
				strings.Join(names, ", "),
			)
		}
		return selected, nil
	}
	if len(commands) == 1 {
		return &commands[0], nil
	}
	if bodySupplied {
		var generic []int
		for index := range commands {
			if !commands[index].Body.HasFixed() {
				generic = append(generic, index)
			}
		}
		switch len(generic) {
		case 0:
			return nil, clierr.Usage(
				"fixed_body_route",
				"every command of this route sends its own body; choose one with --command: %s",
				strings.Join(names, ", "),
			)
		case 1:
			return &commands[generic[0]], nil
		default:
			shared := make([]string, 0, len(generic))
			for _, index := range generic {
				shared = append(shared, commands[index].Command)
			}
			return nil, clierr.Usage(
				"ambiguous_command",
				"several commands of this route accept a body; choose one with --command: %s",
				strings.Join(shared, ", "),
			)
		}
	}
	var fixed []string
	for _, command := range commands {
		if command.Body.HasFixed() {
			fixed = append(fixed, command.Command)
		}
	}
	if len(fixed) > 0 {
		return nil, clierr.Usage(
			"ambiguous_command",
			"this route has more than one command (%s). A body selects the command that takes one; pass --command <name> to run one that sends its own body.",
			strings.Join(names, ", "),
		)
	}
	runnable := make([]int, 0, len(commands))
	for index := range commands {
		if commands[index].Body.Kind != "required" {
			runnable = append(runnable, index)
		}
	}
	if len(runnable) == 1 {
		return &commands[runnable[0]], nil
	}
	return nil, clierr.Usage(
		"ambiguous_command",
		"this route has more than one command (%s); choose one with --command <name>.",
		strings.Join(names, ", "),
	)
}

// checkAllowed stops before a request the credential cannot make.
func checkAllowed(detail *catalog.Detail) error {
	if detail.Allowed {
		return nil
	}
	return clierr.Usage(
		"forbidden",
		"the credential lacks %s permission for %q (%s %s); nothing was sent. Grant %s to the credential: an API key in Admin Panel → API keys, a paired client by revoking it and pairing again with a wider --mode.",
		detail.Access,
		detail.Command,
		detail.Method,
		detail.Path,
		detail.Access,
	)
}

// checkConfirmation refuses a command the catalog marks as needing one.
//
// Any value other than null requires `--yes`: a confirmation kind added later
// must not silently become a command this client runs without asking.
func checkConfirmation(detail *catalog.Detail, confirmed bool) error {
	if detail.Confirm == nil || confirmed {
		return nil
	}
	what := ""
	switch *detail.Confirm {
	case "destructive":
		what = "destructive"
	case "paid":
		what = "a paid operation"
	default:
		what = "a " + *detail.Confirm + " operation"
	}
	return clierr.Usage(
		"confirmation_required",
		"%q (%s %s) is %s. Re-run with --yes to confirm.",
		detail.Command,
		detail.Method,
		detail.Path,
		what,
	)
}

// A `null` in a listed field clears data another command removes behind a
// confirmation. The route itself accepts the null, so this is the client's
// check, not a refusal the server makes.
func checkNullClearedBy(detail *catalog.Detail, body []byte, confirmed bool) error {
	if confirmed || len(detail.NullClearedBy) == 0 || len(body) == 0 {
		return nil
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	var decoded any
	if err := decoder.Decode(&decoded); err != nil {
		return nil
	}
	object, ok := decoded.(map[string]any)
	if !ok {
		return nil
	}
	for _, entry := range detail.NullClearedBy {
		value, present := object[entry.Field]
		if present && value == nil {
			return clierr.Usage(
				"confirmation_required",
				"setting %q to null clears data. Re-run with --yes, or run %q (%s %s), which carries the confirmation.",
				entry.Field,
				entry.Command,
				entry.Method,
				entry.Path,
			)
		}
	}
	return nil
}

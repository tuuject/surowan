package cli

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/catalog"
	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/render"
	"github.com/tuuject/surowan/client/internal/version"
)

/**
 * `help`: the progressive-disclosure entry point.
 *
 * The built-in commands are this binary's; the API is the server's, and it is
 * read from the interface catalog on demand, so an agent learns about a route
 * only when it asks. The server declares how each catalog answer should be
 * shown, and `help` renders that; `--json` hands back the catalog's own answer
 * instead.
 */
func (a *App) help(positionals []string) error {
	conn, absent, err := a.resolveOptionalConnection()
	if err != nil {
		return err
	}
	if len(positionals) == 0 {
		return a.helpOverview(conn, absent)
	}
	// `help exec` is the same question as `exec --help`, and answering it with the
	// catalog's "unknown group" would send the caller somewhere useful nowhere.
	if len(positionals) == 1 {
		if _, known := commandUsage[positionals[0]]; known {
			_, _ = a.Stdout.Write([]byte(usageFor(positionals[0])))
			return nil
		}
	}
	if conn == nil {
		return clierr.Usage("missing_credential", "%s", absenceMessage(absent, "browse the server's API"))
	}
	timeout, err := a.timeout()
	if err != nil {
		return err
	}
	client, err := a.newClient(conn, timeout)
	if err != nil {
		return err
	}
	accept := ""
	if !a.jsonOutput {
		accept = api.DisplayMediaType
	}
	first := positionals[0]
	switch {
	case strings.EqualFold(first, "search"):
		return a.helpSearch(client, positionals[1:], accept)
	case knownMethods[strings.ToUpper(first)]:
		return a.helpCommand(client, methodFor(first), positionals, accept)
	default:
		if len(positionals) > 1 {
			return clierr.Usage("invalid_arguments", "usage: surowan-client help <group>")
		}
		response, err := a.call(client, &api.Request{
			Method: "GET",
			Path:   "/api/catalog/groups",
			Query:  url.Values{"group": {first}},
			Accept: accept,
		})
		if err != nil {
			return err
		}
		return a.emitDisplayAnswer(response)
	}
}

// helpSearch pages through the catalog search, so a page note the server prints
// can be followed with the same flags.
func (a *App) helpSearch(client *api.Client, rest []string, accept string) error {
	query := strings.Join(rest, " ")
	if query == "" {
		return clierr.Usage("missing_query", "`help search` needs a keyword")
	}
	values := url.Values{"query": {query}}
	for _, key := range []string{"offset", "limit"} {
		if text := a.flagText(key); text != "" {
			if _, err := strconv.Atoi(text); err != nil {
				return clierr.Usage("invalid_page", "--%s must be a decimal integer", key)
			}
			values.Set(key, text)
		}
	}
	response, err := a.call(client, &api.Request{
		Method: "GET",
		Path:   "/api/catalog/search",
		Query:  values,
		Accept: accept,
	})
	if err != nil {
		return err
	}
	return a.emitDisplayAnswer(response)
}

/**
 * helpCommand shows one command's full usage.
 *
 * The server's blocks are written for a caller that speaks HTTP, so the client
 * adds the one line that connects them to this binary: `exec` performs the
 * automatic revision reads the server says it never performs for a raw caller,
 * and a caller reading only `help` has no other way to know that.
 */
func (a *App) helpCommand(client *api.Client, method string, positionals []string, accept string) error {
	if len(positionals) != 2 {
		return clierr.Usage("invalid_arguments", "usage: surowan-client help <METHOD> <PATH>")
	}
	pathPart, _, err := a.execTarget(positionals[1])
	if err != nil {
		return err
	}
	query := url.Values{"method": {method}, "path": {pathPart}}
	response, err := a.call(client, &api.Request{
		Method: "GET",
		Path:   "/api/catalog/command",
		Query:  query,
		Accept: accept,
	})
	if err != nil {
		return err
	}
	// `--json` has no footer to add, so the answered catalog document is all the
	// caller asked for: no second request, and a failure of one could not turn a
	// successful lookup into an error.
	if a.jsonOutput {
		return a.emitDisplayAnswer(response)
	}
	// Whether the route matched is decided from the catalog's own JSON answer,
	// not from the display document: blocks carry no command list, so reading the
	// shape the caller sees would report "no match" for every hit.
	matched, err := a.catalogMatch(client, query)
	if err != nil {
		return err
	}
	if err := a.emitDisplayAnswer(response); err != nil {
		return err
	}
	a.emitLine("")
	if !matched {
		a.emitLine("No command matched. Find one with `surowan-client help search <keyword>`.")
		return nil
	}
	a.emitLine(fmt.Sprintf(
		"Call it with `surowan-client exec %s %s`; its flags are in `surowan-client exec --help`.",
		method,
		pathPart,
	))
	return nil
}

// catalogMatch reports whether the catalog knows this method and path, asked in
// the JSON form the catalog itself answers.
func (a *App) catalogMatch(client *api.Client, query url.Values) (bool, error) {
	response, err := a.call(client, &api.Request{
		Method: "GET",
		Path:   "/api/catalog/command",
		Query:  query,
	})
	if err != nil {
		return false, err
	}
	var view catalog.CommandView
	if err := json.Unmarshal(response.Body, &view); err != nil {
		return false, clierr.Failed("invalid_response", "the catalog answer was not a command view")
	}
	return len(view.Commands) > 0, nil
}

// helpOverview lists this binary's commands, then the server's API groups when a
// credential resolves. It is the only help answer that is not the catalog's own.
func (a *App) helpOverview(conn *connection, absent absence) error {
	var groups *api.Response
	credentialKind := ""
	if conn != nil {
		timeout, err := a.timeout()
		if err != nil {
			return err
		}
		client, err := a.newClient(conn, timeout)
		if err != nil {
			return err
		}
		accept := ""
		if !a.jsonOutput {
			accept = api.DisplayMediaType
		}
		response, err := a.call(client, &api.Request{Method: "GET", Path: "/api/catalog", Accept: accept})
		if err != nil {
			return err
		}
		groups = response
		credentialKind = conn.Credential.Kind
	}
	if a.jsonOutput {
		document := struct {
			ClientVersion          string          `json:"client_version"`
			ServerProtocolVersions []int           `json:"server_protocol_versions"`
			Commands               []commandHelp   `json:"commands"`
			Credential             *string         `json:"credential"`
			Absence                string          `json:"credential_absence,omitempty"`
			Groups                 json.RawMessage `json:"groups"`
		}{
			ClientVersion:          version.Value,
			ServerProtocolVersions: api.ProtocolVersions,
			Commands:               builtinCommands,
			Groups:                 json.RawMessage("null"),
		}
		if groups != nil {
			document.Credential = &credentialKind
			document.Groups = json.RawMessage(a.Secrets.RedactJSON(groups.Body))
		} else if absent.reason != absenceNone {
			document.Absence = absent.reason
		}
		a.emitJSON(document)
		return nil
	}
	a.emitLine(fmt.Sprintf("surowan-client %s — server protocol versions %s", version.Value, api.ProtocolVersionList()))
	a.emitLine("")
	a.emitLine("Commands:")
	for _, command := range builtinCommands {
		a.emitLine("  " + render.PadRight(command.Name, 9) + " " + command.Summary)
	}
	if groups == nil {
		a.emitLine("")
		a.emitLine(absenceMessage(absent, "browse the server's API") + ".")
		return nil
	}
	a.emitLine("")
	if err := a.writeResponse(&catalog.Detail{}, groups); err != nil {
		return err
	}
	a.emitLine("`help <group>` lists a group's commands; `help <METHOD> <PATH>` shows one command; `help search <keyword>` searches.")
	return nil
}

// methodFor normalizes a method written in any case.
func methodFor(first string) string { return strings.ToUpper(first) }

// commandHelp is one built-in command, as `help --json` reports it.
type commandHelp struct {
	Name    string `json:"name"`
	Usage   string `json:"usage"`
	Summary string `json:"summary"`
}

var builtinCommands = []commandHelp{
	{"login", "login --endpoint <url> (--api-key <key> | --api-key-stdin)", "save an endpoint and an API key"},
	{"auth", "auth init | pair --code pwp_… | status | permissions | logout", "pair with a server, or manage the local credential"},
	{"doctor", "doctor", "verify connectivity, authentication and the server protocol version"},
	{"help", "help [GROUP | search <query> | <METHOD> <PATH>]", "browse the server's API and this client's usage"},
	{"docs", "docs [index] | search --query <text> | read --id <document>", "read the manual packed with the server"},
	{"exec", "exec <METHOD> <PATH> [flags]", "call one API; the catalog supplies its rules"},
	{"version", "version", "print the client version and the server protocol versions it speaks"},
}

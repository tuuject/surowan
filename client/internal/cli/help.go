package cli

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/catalog"
	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/render"
	"github.com/tuuject/surowan/client/internal/version"
)

// `help`: the progressive-disclosure entry point.
//
// The built-in commands are this binary's; the API is the server's, and it is
// read from the interface catalog on demand, so an agent learns about a route
// only when it asks. The server declares how each catalog answer should be
// shown, and `help` renders that; `--json` hands back the catalog's own answer
// instead.
func (a *App) help(positionals []string) error {
	conn, err := a.resolveConnection(false)
	if err != nil {
		return err
	}
	if len(positionals) == 0 {
		return a.helpOverview(conn)
	}
	if conn == nil {
		return clierr.Usage(
			"missing_credential",
			"browsing the server's API needs a credential: run `surowan-client login` or `surowan-client auth pair`",
		)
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
		query := strings.Join(positionals[1:], " ")
		if query == "" {
			return clierr.Usage("missing_query", "`help search` needs a keyword")
		}
		response, err := a.call(client, &api.Request{
			Method: "GET",
			Path:   "/api/catalog/search",
			Query:  url.Values{"query": {query}},
			Accept: accept,
		})
		if err != nil {
			return err
		}
		return a.emitDisplayAnswer(response)
	case knownMethods[strings.ToUpper(first)]:
		if len(positionals) != 2 {
			return clierr.Usage("invalid_arguments", "usage: surowan-client help <METHOD> <PATH>")
		}
		method := strings.ToUpper(first)
		pathPart, _, err := a.execTarget(positionals[1])
		if err != nil {
			return err
		}
		response, err := a.call(client, &api.Request{
			Method: "GET",
			Path:   "/api/catalog/command",
			Query:  url.Values{"method": {method}, "path": {pathPart}},
			Accept: accept,
		})
		if err != nil {
			return err
		}
		return a.emitDisplayAnswer(response)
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

// helpOverview lists this binary's commands, then the server's API groups when a
// credential resolves. It is the only help answer that is not the catalog's own.
func (a *App) helpOverview(conn *connection) error {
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
		a.emitLine("No credential is saved. Run `surowan-client login` or `surowan-client auth pair` to browse the server's API.")
		return nil
	}
	a.emitLine("")
	if err := a.writeResponse(&catalog.Detail{}, groups); err != nil {
		return err
	}
	a.emitLine("`help <group>` lists a group's commands; `help <METHOD> <PATH>` shows one command; `help search <keyword>` searches.")
	return nil
}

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

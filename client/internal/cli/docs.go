package cli

import (
	"net/url"
	"strconv"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/clierr"
)

// `docs`: the Help Center as plain HTTP — the same packed manual the server's
// MCP documentation tools read, so an agent can look something up in the middle
// of using the CLI without leaving it.
//
// The three actions mirror `/api/docs`, `/api/docs/search` and `/api/docs/read`
// with the tools' argument sets. `dry_run`, which the tools accept, is
// deliberately absent: these are read-only GETs with nothing to preview.
func (a *App) docs(positionals []string) error {
	action := "index"
	if len(positionals) > 0 {
		action = positionals[0]
	}
	if len(positionals) > 1 {
		return clierr.Usage("invalid_arguments", "`docs %s` takes no further arguments", action)
	}
	conn, err := a.resolveConnection(true)
	if err != nil {
		return err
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
	switch action {
	case "index", "browse":
		if err := a.onlyFlags("parent"); err != nil {
			return err
		}
		query := url.Values{}
		if parent := a.flagText("parent"); parent != "" {
			query.Set("parent", parent)
		}
		response, err := a.call(client, &api.Request{Method: "GET", Path: "/api/docs", Query: query, Accept: accept})
		if err != nil {
			return err
		}
		return a.emitDisplayAnswer(response)
	case "search":
		if err := a.onlyFlags("query", "locale", "limit"); err != nil {
			return err
		}
		text := a.flagText("query")
		if text == "" {
			return clierr.Usage("missing_query", "`docs search` needs --query <text>")
		}
		query := url.Values{"query": {text}}
		if locale := a.flagText("locale"); locale != "" {
			query.Set("locale", locale)
		}
		if limit := a.flagText("limit"); limit != "" {
			query.Set("limit", limit)
		}
		response, err := a.call(client, &api.Request{Method: "GET", Path: "/api/docs/search", Query: query, Accept: accept})
		if err != nil {
			return err
		}
		return a.emitDisplayAnswer(response)
	case "read":
		if err := a.onlyFlags("id", "section", "offset", "limit", "full"); err != nil {
			return err
		}
		id := a.flagText("id")
		if id == "" {
			return clierr.Usage("missing_id", "`docs read` needs --id <document>")
		}
		query := url.Values{"id": {id}}
		if section := a.flagText("section"); section != "" {
			query.Set("section", section)
		}
		for _, key := range []string{"offset", "limit"} {
			if value := a.flagText(key); value != "" {
				if _, err := strconv.Atoi(value); err != nil {
					return clierr.Usage("invalid_page", "--%s must be a decimal byte count", key)
				}
				query.Set(key, value)
			}
		}
		if a.flags.has("full") {
			query.Set("full", "true")
		}
		response, err := a.call(client, &api.Request{Method: "GET", Path: "/api/docs/read", Query: query, Accept: accept})
		if err != nil {
			return err
		}
		return a.emitDisplayAnswer(response)
	default:
		return clierr.Usage("unknown_action", "unknown docs action %q; usage: surowan-client docs [index|search|read]", action)
	}
}

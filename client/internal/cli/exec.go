package cli

import (
	"net/url"
	"strings"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/clierr"
)

// `exec <METHOD> <PATH>`: the one entry point to the business API.
//
// Everything here is driven by the interface catalog. The client asks
// `/api/catalog/command` what the route is before it sends anything, and the
// answer names the commands that share the route, whether this credential may
// run them, whether a confirmation is required, the body rules and where the
// `If-Match` value comes from. There is no route, field or command name of a
// business API in the client.

const (
	// maxBodyFileBytes bounds `--file` and `--body`, so a typo cannot read a
	// whole disk into a request.
	maxBodyFileBytes = 8 << 20
)

var knownMethods = map[string]bool{"GET": true, "POST": true, "PUT": true, "PATCH": true, "DELETE": true}

func (a *App) exec(positionals []string) error {
	if len(positionals) != 2 {
		return clierr.Usage("invalid_arguments", "usage: surowan-client exec <METHOD> <PATH>")
	}
	method := strings.ToUpper(positionals[0])
	if !knownMethods[method] {
		return clierr.Usage("invalid_method", "method must be one of GET, POST, PUT, PATCH, DELETE")
	}
	pathPart, query, err := a.execTarget(positionals[1])
	if err != nil {
		return err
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
	detail, err := a.lookupCommand(client, method, pathPart)
	if err != nil {
		return err
	}
	if err := checkAllowed(detail); err != nil {
		return err
	}
	body, err := a.buildBody(detail)
	if err != nil {
		return err
	}
	confirm := a.flags.has("yes")
	dryRun := a.flags.has("dry-run")
	if !dryRun {
		if err := checkConfirmation(detail, confirm); err != nil {
			return err
		}
		if err := checkNullClearedBy(detail, body, confirm); err != nil {
			return err
		}
	}
	ifMatch, err := a.resolveIfMatch(client, detail, pathPart)
	if err != nil {
		return err
	}
	request := &api.Request{
		Method:  method,
		Path:    pathPart,
		Query:   query,
		Body:    body,
		IfMatch: ifMatch,
	}
	if detail.Origin {
		request.Origin = client.Base.Scheme + "://" + client.Base.Host
	}
	if dryRun {
		return a.printRequest(request)
	}
	if detail.HasDisplay && !a.jsonOutput {
		request.Accept = api.DisplayMediaType
	}
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	if !response.OK() {
		return response.Error()
	}
	return a.writeResponse(detail, response)
}

// execTarget splits the path from its query string and normalizes the prefix.
func (a *App) execTarget(raw string) (string, url.Values, error) {
	path, rawQuery, _ := strings.Cut(raw, "?")
	if path == "" {
		return "", nil, clierr.Usage("invalid_path", "path is required, for example /api/invocations")
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	// The catalog accepts a path with or without the prefix; the client always
	// sends the full one, so a caller can write either.
	if path != "/api" && !strings.HasPrefix(path, "/api/") {
		path = "/api" + path
	}
	query := url.Values{}
	if rawQuery != "" {
		parsed, err := url.ParseQuery(rawQuery)
		if err != nil {
			return "", nil, clierr.Usage("invalid_query", "the path's query string is not valid: %s", err.Error())
		}
		query = parsed
	}
	// An explicit `--query` replaces the same key from the path, and a repeated
	// `--query` adds to it, so a caller can override without editing the path.
	seen := map[string]bool{}
	for _, pair := range a.flags.orderedValues("query") {
		key, value, ok := strings.Cut(pair, "=")
		if !ok || key == "" {
			return "", nil, clierr.Usage("invalid_query", "--query takes key=value, got %q", pair)
		}
		if seen[key] {
			query.Add(key, value)
			continue
		}
		seen[key] = true
		query.Set(key, value)
	}
	return path, query, nil
}

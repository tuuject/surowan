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

func (a *App) resolveIfMatch(client *api.Client, detail *catalog.Detail, path string) (string, error) {
	if explicit := a.flagText("if-match"); explicit != "" {
		return explicit, nil
	}
	revision := detail.Revision
	if revision == nil {
		return "", nil
	}
	if !revision.Automatic {
		return "", clierr.Usage("if_match_required", "%s", revision.Hint)
	}
	params := pathParams(detail.Path, path)
	values := map[string]string{}
	for _, read := range revision.Reads {
		filled, err := fillPath(read.Path, params)
		if err != nil {
			return "", err
		}
		query := url.Values{}
		for _, pair := range read.Query {
			query.Add(pair.Key, pair.Value)
		}
		response, err := client.Do(&api.Request{Method: read.Method, Path: filled, Query: query})
		if err != nil {
			return "", err
		}
		if !response.OK() {
			return "", response.Error()
		}
		for _, field := range read.Fields {
			value, err := readField(response.Body, field)
			if err != nil {
				return "", err
			}
			values[field] = value
		}
	}
	if revision.ValueField == nil {
		return "", clierr.Failed("invalid_response", "the catalog named no revision field for this route")
	}
	value, ok := values[*revision.ValueField]
	if !ok {
		return "", clierr.Failed(
			"invalid_response",
			"the revision read did not report %q",
			*revision.ValueField,
		)
	}
	return value, nil
}

// pathParams maps the declared path's placeholders to the caller's values.
func pathParams(declared, actual string) map[string]string {
	params := map[string]string{}
	declaredParts := strings.Split(strings.Trim(declared, "/"), "/")
	actualParts := strings.Split(strings.Trim(actual, "/"), "/")
	if len(declaredParts) != len(actualParts) {
		return params
	}
	for index, part := range declaredParts {
		if name, ok := strings.CutPrefix(part, ":"); ok {
			// A template path has nothing to fill in: the caller wrote `:id`, and a
			// read sent to a literal `:id` segment would ask about the wrong row.
			if value := actualParts[index]; value != "" && !strings.HasPrefix(value, ":") {
				params[name] = value
			}
		}
	}
	return params
}

// fillPath substitutes the placeholders a revision read shares with the write.
func fillPath(path string, params map[string]string) (string, error) {
	segments := strings.Split(path, "/")
	for index, segment := range segments {
		name, ok := strings.CutPrefix(segment, ":")
		if !ok {
			continue
		}
		value, present := params[name]
		if !present || value == "" {
			return "", clierr.Usage(
				"if_match_required",
				"this write needs a revision read from %s, which needs a concrete %s in the path",
				path,
				name,
			)
		}
		segments[index] = value
	}
	return strings.Join(segments, "/"), nil
}

// readField reads a dotted field of a JSON answer as text.
func readField(body []byte, field string) (string, error) {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return "", clierr.Failed("invalid_response", "the revision read answer was not JSON")
	}
	for _, segment := range strings.Split(field, ".") {
		object, ok := value.(map[string]any)
		if !ok {
			return "", clierr.Failed("invalid_response", "the revision read answer has no %q", field)
		}
		next, present := object[segment]
		if !present {
			return "", clierr.Failed("invalid_response", "the revision read answer has no %q", field)
		}
		value = next
	}
	switch typed := value.(type) {
	case string:
		return typed, nil
	case json.Number:
		return typed.String(), nil
	default:
		return "", clierr.Failed("invalid_response", "the revision field %q is not a string", field)
	}
}

// printRequest shows what a dry run would send. Nothing is sent.

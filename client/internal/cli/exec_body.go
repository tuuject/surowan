package cli

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/tuuject/surowan/client/internal/catalog"
	"github.com/tuuject/surowan/client/internal/clierr"
)

// Request bodies: which one the selected command requires, and how `--body`,
// `--file`, `--set` and `--set-json` compose into it.

func (a *App) buildBody(detail *catalog.Detail) ([]byte, error) {
	bodyFlag := a.flagText("body")
	fileFlag := a.flagText("file")
	fileField := detail.Body.FileFieldKey()
	setFlags := a.flags.orderedValues("set")
	setJSONFlags := a.flags.orderedValues("set-json")
	if bodyFlag != "" && fileFlag != "" && fileField == "" {
		return nil, clierr.Usage("conflicting_body", "use only one of --body and --file")
	}
	if detail.Body.HasFixed() && (bodyFlag != "" || fileFlag != "" || len(setFlags) > 0 || len(setJSONFlags) > 0) {
		return nil, clierr.Usage(
			"fixed_body",
			"%q sends its own body (%s) and takes none from the caller",
			detail.Command,
			string(detail.Body.FixedBytes()),
		)
	}
	// A route that takes no body refuses one, even a small one.
	if detail.Body.Kind == "none" && (bodyFlag != "" || fileFlag != "" || len(setFlags) > 0 || len(setJSONFlags) > 0) {
		return nil, clierr.Usage(
			"unexpected_body",
			"%q (%s %s) takes no request body",
			detail.Command,
			detail.Method,
			detail.Path,
		)
	}
	// A verbatim body keeps its bytes, so a number the caller wrote exactly as it
	// is survives. It is validated here rather than left to the server, because
	// the server strips a leading BOM before parsing and this client does not:
	// without the check a BOM-prefixed body could carry a destructive null past
	// the confirmation.
	if bodyFlag == "" && fileFlag != "" && fileField == "" {
		if len(setFlags) > 0 || len(setJSONFlags) > 0 {
			return nil, clierr.Usage("conflicting_body", "--set and --set-json need a JSON object body; drop --file or add --body")
		}
		verbatim, err := a.verbatimBody(fileFlag)
		if err != nil {
			return nil, err
		}
		if verbatim == nil {
			return a.staticBody(detail)
		}
		return verbatim, nil
	}
	var object map[string]any
	switch {
	case bodyFlag != "":
		decoded, err := decodeObject(bodyFlag)
		if err != nil {
			return nil, err
		}
		object = decoded
	case fileField != "" && fileFlag != "":
		object = map[string]any{}
	}
	if object == nil {
		if len(setFlags) == 0 && len(setJSONFlags) == 0 {
			return a.staticBody(detail)
		}
		object = map[string]any{}
	}
	for _, pair := range a.flags.order {
		switch pair.name {
		case "set":
			key, value, ok := strings.Cut(pair.value, "=")
			if !ok || key == "" {
				return nil, clierr.Usage("invalid_set", "--set takes key=value, got %q", pair.value)
			}
			if err := setPath(object, key, value); err != nil {
				return nil, err
			}
		case "set-json":
			key, raw, ok := strings.Cut(pair.value, "=")
			if !ok || key == "" {
				return nil, clierr.Usage("invalid_set_json", "--set-json takes key=<json>, got %q", pair.value)
			}
			value, err := decodeValue(raw)
			if err != nil {
				return nil, clierr.Usage("invalid_set_json", "--set-json value for %q is not valid JSON", key)
			}
			if err := setPath(object, key, value); err != nil {
				return nil, err
			}
		}
	}
	if fileField != "" && fileFlag != "" {
		text, err := a.readBodyFile(fileFlag)
		if err != nil {
			return nil, err
		}
		if err := setPath(object, fileField, string(text)); err != nil {
			return nil, err
		}
	}
	return json.Marshal(object)
}

// staticBody is the body a command sends when the caller gave none.
func (a *App) staticBody(detail *catalog.Detail) ([]byte, error) {
	if detail.Body.HasFixed() {
		return detail.Body.FixedBytes(), nil
	}
	switch detail.Body.Kind {
	case "none", "optional":
		return nil, nil
	default:
		return nil, clierr.Usage(
			"missing_body",
			"%q (%s %s) needs a request body: pass --set, --set-json, --body or --file.",
			detail.Command,
			detail.Method,
			detail.Path,
		)
	}
}

// decodeObject parses a JSON object, keeping numbers as their exact text.
func decodeObject(text string) (map[string]any, error) {
	value, err := decodeValue(text)
	if err != nil {
		return nil, clierr.Usage("invalid_body", "--body is not valid JSON: %s", err.Error())
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, clierr.Usage("invalid_body", "--body must be a JSON object")
	}
	return object, nil
}

// decodeValue parses exactly one JSON value. A second Decode must reach the end
// of the input: `decoder.More()` only reports another value inside the enclosing
// array or object, so `{"a":1}}` would otherwise be accepted.
func decodeValue(text string) (any, error) {
	decoder := json.NewDecoder(strings.NewReader(text))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("trailing data after the JSON value")
	}
	return value, nil
}

// setPath writes one value at a dotted path, nesting objects as needed.
func setPath(root map[string]any, path string, value any) error {
	segments := strings.Split(path, ".")
	current := root
	for index, segment := range segments {
		if segment == "" {
			return clierr.Usage("invalid_field", "field path %q has an empty segment", path)
		}
		if index == len(segments)-1 {
			if existing, ok := current[segment]; ok {
				if _, nested := existing.(map[string]any); nested {
					return clierr.Usage("invalid_field", "field path %q conflicts with a nested field", path)
				}
			}
			current[segment] = value
			return nil
		}
		existing, ok := current[segment]
		if !ok {
			nested := map[string]any{}
			current[segment] = nested
			current = nested
			continue
		}
		nested, ok := existing.(map[string]any)
		if !ok {
			return clierr.Usage("invalid_field", "field path %q conflicts with a value already set", path)
		}
		current = nested
	}
	return nil
}

// verbatimBody is a `--file` that is the whole request body. An empty file is no
// body at all, and a non-empty one has to parse.
func (a *App) verbatimBody(path string) ([]byte, error) {
	data, err := a.readBodyFile(path)
	if err != nil {
		return nil, err
	}
	// The server's text decoder drops a leading BOM, so the bytes it parses are
	// the bytes without it.
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, nil
	}
	if !json.Valid(data) {
		return nil, clierr.Usage("invalid_body", "--file does not contain valid JSON")
	}
	return data, nil
}

// readBodyFile reads `--file`, where `-` is stdin.
//
// The read is bounded whatever the file claims: a FIFO or a device reports a
// size of zero, so trusting `Stat` would let one stream an unbounded body.
func (a *App) readBodyFile(path string) ([]byte, error) {
	if path == "-" {
		data, err := io.ReadAll(io.LimitReader(a.Stdin, maxBodyFileBytes+1))
		if err != nil {
			return nil, clierr.Usage("invalid_file", "the body could not be read from stdin")
		}
		if len(data) > maxBodyFileBytes {
			return nil, clierr.Usage("invalid_file", "the body exceeds %d bytes", maxBodyFileBytes)
		}
		return data, nil
	}
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		return nil, clierr.Usage("invalid_file", "cannot read the body file: %s", path)
	}
	// A named pipe is a legitimate body (`--file <(cmd)`), so the file is opened
	// rather than read whole.
	file, err := os.Open(path)
	if err != nil {
		return nil, clierr.Usage("invalid_file", "cannot read the body file: %s", path)
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, maxBodyFileBytes+1))
	if err != nil {
		return nil, clierr.Usage("invalid_file", "the body file could not be read: %s", path)
	}
	if len(data) > maxBodyFileBytes {
		return nil, clierr.Usage("invalid_file", "the body file exceeds %d bytes", maxBodyFileBytes)
	}
	return data, nil
}

// resolveIfMatch finds the revision a write needs. `automatic` is the catalog's
// word for "a client can do this read itself": those reads are performed and the
// named field becomes the header. A command that is not automatic refuses and
// hands the catalog's own hint back, because only the caller's last read of the
// row knows the value. A version conflict is never retried.

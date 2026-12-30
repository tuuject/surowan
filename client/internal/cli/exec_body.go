package cli

import (
	"encoding/json"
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
	// A verbatim body keeps its bytes: re-encoding it would rewrite a number the
	// caller wrote exactly as it is.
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
	if bodyFlag == "" && fileFlag != "" && fileField == "" {
		if len(setFlags) > 0 || len(setJSONFlags) > 0 {
			return nil, clierr.Usage("conflicting_body", "--set and --set-json need a JSON object body; drop --file or add --body")
		}
		return a.readBodyFile(fileFlag)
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
		if len(setFlags) == 0 && len(setJSONFlags) == 0 && fileField == "" {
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

func decodeValue(text string) (any, error) {
	decoder := json.NewDecoder(strings.NewReader(text))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	if decoder.More() {
		return nil, fmt.Errorf("trailing data")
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

// readBodyFile reads `--file`, where `-` is stdin.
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
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return nil, clierr.Usage("invalid_file", "cannot read the body file: %s", path)
	}
	if info.Size() > maxBodyFileBytes {
		return nil, clierr.Usage("invalid_file", "the body file exceeds %d bytes", maxBodyFileBytes)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, clierr.Usage("invalid_file", "cannot read the body file: %s", path)
	}
	return data, nil
}

// resolveIfMatch finds the revision a write needs. `automatic` is the catalog's
// word for "a client can do this read itself": those reads are performed and the
// named field becomes the header. A command that is not automatic refuses and
// hands the catalog's own hint back, because only the caller's last read of the
// row knows the value. A version conflict is never retried.

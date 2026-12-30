package cli

import (
	"encoding/json"
	"os"
	"strings"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/catalog"
	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/render"
)

// What `exec` prints: the request a dry run would send, and an answer that is
// never a binary document on the terminal.

func (a *App) printRequest(request *api.Request) error {
	if a.jsonOutput {
		if len(request.Body) > 0 && !json.Valid(request.Body) {
			return clierr.Usage("invalid_body", "the request body is not valid JSON")
		}
		document := struct {
			Method  string              `json:"method"`
			Path    string              `json:"path"`
			Query   map[string][]string `json:"query"`
			IfMatch *string             `json:"if_match"`
			Body    json.RawMessage     `json:"body"`
		}{
			Method: request.Method,
			Path:   request.Path,
			Query:  map[string][]string(request.Query),
			Body:   request.Body,
		}
		if request.IfMatch != "" {
			document.IfMatch = &request.IfMatch
		}
		if document.Query == nil {
			document.Query = map[string][]string{}
		}
		a.emitJSON(document)
		return nil
	}
	var builder strings.Builder
	builder.WriteString(request.Method + " " + request.Path)
	if len(request.Query) > 0 {
		builder.WriteString("?" + request.Query.Encode())
	}
	builder.WriteString("\n")
	if request.IfMatch != "" {
		builder.WriteString("If-Match: " + request.IfMatch + "\n")
	}
	if request.Body != nil {
		builder.WriteString("body: " + string(request.Body) + "\n")
	}
	a.emitLine(builder.String())
	return nil
}

// writeResponse writes the answer, and never a binary one to the terminal.
func (a *App) writeResponse(detail *catalog.Detail, response *api.Response) error {
	output := a.flagText("output")
	if output != "" {
		if output == "-" {
			// The bytes go out untouched apart from redaction: a binary answer
			// written to stdout is the caller's explicit choice.
			a.writeOut(a.Secrets.RedactJSON(response.Body))
			return a.stdoutErr
		}
		// The file receives the response, so a credential echoed into it is
		// removed too; a body without one comes back byte for byte.
		if err := os.WriteFile(output, a.Secrets.RedactJSON(response.Body), 0o644); err != nil {
			return clierr.Failed("output_failed", "the response could not be written to %s", output)
		}
		return nil
	}
	// `exec` refuses a binary answer before it sends the request; reaching here
	// without `--output` means a caller that skipped that check.
	if detail.Response == "binary" {
		return clierr.Usage(
			"binary_response",
			"this route answers a file; pass --output <path> (or --output - for stdout) to receive it",
		)
	}
	isJSON := strings.Contains(response.ContentType(), "json")
	if a.jsonOutput || !isJSON {
		a.emitBody(response.Body, isJSON)
		return nil
	}
	if response.ContentType() == api.DisplayMediaType {
		document, err := render.ParseDocument(response.Body)
		if err == nil {
			a.emitLine(a.Secrets.Redact(render.RenderDocument(document)))
			return nil
		}
	}
	a.emitBody(prettyJSON(response.Body), true)
	return nil
}

// emitDisplayAnswer writes one answer in the current output mode.
func (a *App) emitDisplayAnswer(response *api.Response) error {
	if !response.OK() {
		return response.Error()
	}
	return a.writeResponse(&catalog.Detail{}, response)
}

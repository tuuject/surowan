package cli

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/catalog"
)

// A binary answer must go to a file, and never reaches the terminal.
func TestExecRequiresAnOutputForABinaryAnswer(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing file", func(detail *catalog.Detail) {
		detail.Response = "binary"
		detail.Body = catalog.Body{Kind: "none"}
	})}
	fake.contentType = "application/octet-stream"
	fake.body = "\x00\x01binary"
	code, stdout, stderr := runClient(t, fake.server.URL, "exec", "get", "/api/thing")
	if code != 2 || errorCode(t, stderr) != "binary_response" {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if strings.Contains(stdout, "binary") {
		t.Fatalf("the binary answer reached stdout: %q", stdout)
	}
	path := filepath.Join(t.TempDir(), "out.bin")
	code, _, stderr = runClient(t, fake.server.URL, "exec", "get", "/api/thing", "--output", path)
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	written, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read the output: %v", err)
	}
	if string(written) != "\x00\x01binary" {
		t.Fatalf("the file holds %q", written)
	}
}

// `--json` is the server's document, byte for byte: a number keeps its digits
// and a field keeps its position.
func TestExecJSONPassesTheBodyThrough(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "none"}
	})}
	fake.body = `{"b":1,"a":9007199254740993,"c":"x"}`
	code, stdout, stderr := runClient(t, fake.server.URL, "exec", "get", "/api/thing", "--json")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if stdout != fake.body+"\n" {
		t.Fatalf("stdout = %q, want the server's bytes", stdout)
	}
	// A credential echoed back is still removed.
	fake.body = `{"key":"pwk_test"}`
	code, stdout, _ = runClient(t, fake.server.URL, "exec", "get", "/api/thing", "--json")
	if code != 0 {
		t.Fatalf("exit = %d", code)
	}
	if strings.Contains(stdout, "pwk_test") || stdout != `{"key":"[redacted]"}`+"\n" {
		t.Fatalf("the credential survived: %q", stdout)
	}
}

// A route that declares a display form is asked for one, and rendered.
func TestExecRendersADisplayAnswer(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "none"}
		detail.HasDisplay = true
	})}
	fake.contentType = api.DisplayMediaType + "; charset=utf-8"
	fake.body = `{"blocks":[{"format":"table","columns":["id","名前"],"rows":[["1","日本語"]]}]}`
	code, stdout, stderr := runClient(t, fake.server.URL, "exec", "get", "/api/thing")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	want := "id  名前\n--  ------\n1   日本語\n"
	if stdout != want {
		t.Fatalf("stdout = %q, want %q", stdout, want)
	}
	request := fake.businessRequest()
	if got := request.headers.Get("Accept"); got != api.DisplayMediaType {
		t.Fatalf("Accept = %q", got)
	}
	// Without --json the header is sent; with it, the JSON is asked for instead.
	fake.captured = nil
	fake.contentType = "application/json"
	fake.body = `{"id":"1"}`
	if _, _, stderr := runClient(t, fake.server.URL, "exec", "get", "/api/thing", "--json"); stderr != "" {
		t.Fatalf("stderr = %s", stderr)
	}
	if got := fake.businessRequest().headers.Get("Accept"); got == api.DisplayMediaType {
		t.Fatal("--json still asked for the display form")
	}
}

// A body that does not declare a display form is shown as indented JSON.
func TestExecFallsBackToPrettyJSON(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "none"}
	})}
	fake.body = `{"b":1,"a":2}`
	code, stdout, _ := runClient(t, fake.server.URL, "exec", "get", "/api/thing")
	if code != 0 {
		t.Fatalf("exit = %d", code)
	}
	if stdout != "{\n  \"b\": 1,\n  \"a\": 2\n}\n" {
		t.Fatalf("stdout = %q", stdout)
	}
}

// A dry run prints the query, the revision header and the body, and sends nothing.
func TestExecDryRunPrintsTheRequest(t *testing.T) {
	fake := newFakeServer(t)
	fake.reads["GET /api/providers"] = `{"revision":"rev-1"}`
	fake.commands = []catalog.Detail{command("thing write", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "required"}
		valueField := "revision"
		detail.Revision = &catalog.RevisionDetail{
			Kind:       "config",
			Automatic:  true,
			Header:     "If-Match",
			ValueField: &valueField,
			Reads:      []catalog.RevisionRead{{Method: "GET", Path: "/api/providers", Fields: []string{"revision"}}},
		}
	})}
	code, stdout, stderr := runClient(t, fake.server.URL,
		"exec", "put", "/api/thing?limit=1", "--set", "a.b=1", "--query", "extra=2", "--dry-run")
	if code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	for _, want := range []string{"PUT /api/thing", "If-Match: rev-1", `{"a":{"b":"1"}}`} {
		if !strings.Contains(stdout, want) {
			t.Fatalf("dry run stdout %q does not contain %q", stdout, want)
		}
	}
	if strings.Contains(stdout, "pwk_test") {
		t.Fatalf("the dry run printed the credential: %q", stdout)
	}
	if fake.businessRequests() != 0 {
		t.Fatal("a dry run sent a business request")
	}
	// The JSON form is machine-readable too.
	code, stdout, _ = runClient(t, fake.server.URL,
		"exec", "put", "/api/thing", "--set", "a=1", "--dry-run", "--json")
	if code != 0 {
		t.Fatalf("exit = %d", code)
	}
	var document struct {
		Method  string         `json:"method"`
		Path    string         `json:"path"`
		Query   map[string]any `json:"query"`
		IfMatch string         `json:"if_match"`
		Body    map[string]any `json:"body"`
	}
	if err := json.Unmarshal([]byte(stdout), &document); err != nil {
		t.Fatalf("the dry run JSON is not a document: %s", stdout)
	}
	if document.Method != "PUT" || document.Path != "/api/thing" || document.IfMatch != "rev-1" {
		t.Fatalf("dry run document = %+v", document)
	}
}

// A server whose protocol version does not match stops the command with a code of its own.
func TestExecRefusesANewerServerProtocol(t *testing.T) {
	fake := newFakeServer(t)
	fake.commands = []catalog.Detail{command("thing show", func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "none"}
	})}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set(api.ProtocolVersionHeader, "2")
		writer.Header().Set("content-type", "application/json")
		_, _ = io.WriteString(writer, `{}`)
	}))
	t.Cleanup(server.Close)
	code, _, stderr := runClient(t, server.URL, "exec", "get", "/api/thing")
	if code != 1 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr)
	}
	if got := errorCode(t, stderr); got != "server_protocol_newer" {
		t.Fatalf("error = %q (%s)", got, stderr)
	}
	if !strings.Contains(stderr, api.ReleasesURL) {
		t.Fatalf("the refusal does not point at the releases page: %s", stderr)
	}
}

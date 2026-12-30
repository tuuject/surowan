package cli

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/catalog"
)

// Every rule of `exec` is driven by the catalog answer, so these tests stand up
// a fake catalog and a fake route rather than a business server. Nothing here
// names a real route, which is the point: a new API needs no change in the
// client.
type fakeServer struct {
	t *testing.T
	// commands is what the catalog answers for the one route under test.
	commands []catalog.Detail
	method   string
	path     string
	// reads answers a revision read, keyed by "METHOD /path".
	reads map[string]string
	// answers serves a canned body by path, for the discovery routes a `help`
	// test needs.
	answers map[string]string
	// answer is the business route's reply.
	status      int
	body        string
	contentType string
	// captured holds every request the fake received, in order.
	captured []capturedRequest
	server   *httptest.Server
}

type capturedRequest struct {
	method  string
	path    string
	query   string
	body    string
	headers http.Header
}

func newFakeServer(t *testing.T) *fakeServer {
	t.Helper()
	fake := &fakeServer{
		t:           t,
		method:      "PUT",
		path:        "/api/thing",
		status:      200,
		body:        `{"ok":true}`,
		contentType: "application/json",
		reads:       map[string]string{},
		answers:     map[string]string{},
	}
	fake.server = httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		payload, _ := io.ReadAll(request.Body)
		fake.captured = append(fake.captured, capturedRequest{
			method:  request.Method,
			path:    request.URL.Path,
			query:   request.URL.RawQuery,
			body:    string(payload),
			headers: request.Header.Clone(),
		})
		writer.Header().Set(api.ProtocolVersionHeader, "1")
		switch {
		case request.URL.Path == "/api/catalog/command":
			view := catalog.CommandView{
				ProtocolVersion: 1,
				Method:          fake.method,
				Path:            fake.path,
				Commands:        fake.commands,
			}
			encoded, err := json.Marshal(view)
			if err != nil {
				t.Fatalf("encode the catalog answer: %v", err)
			}
			writer.Header().Set("content-type", "application/json")
			_, _ = writer.Write(encoded)
		case fake.reads[request.Method+" "+request.URL.Path] != "":
			writer.Header().Set("content-type", "application/json")
			_, _ = io.WriteString(writer, fake.reads[request.Method+" "+request.URL.Path])
		case fake.answers[request.URL.Path] != "":
			writer.Header().Set("content-type", "application/json")
			_, _ = io.WriteString(writer, fake.answers[request.URL.Path])
		default:
			writer.Header().Set("content-type", fake.contentType)
			writer.WriteHeader(fake.status)
			_, _ = io.WriteString(writer, fake.body)
		}
	}))
	t.Cleanup(fake.server.Close)
	return fake
}

// A request the route received, not the catalog query and not a revision read.
func (f *fakeServer) isBusiness(request capturedRequest) bool {
	if request.path == "/api/catalog/command" {
		return false
	}
	return f.reads[request.method+" "+request.path] == ""
}

// The request the route itself received; a revision read happens before it.
func (f *fakeServer) businessRequest() *capturedRequest {
	for index := len(f.captured) - 1; index >= 0; index-- {
		if f.isBusiness(f.captured[index]) {
			return &f.captured[index]
		}
	}
	return nil
}

func (f *fakeServer) businessRequests() int {
	count := 0
	for index := range f.captured {
		if f.isBusiness(f.captured[index]) {
			count++
		}
	}
	return count
}

// command builds one catalog command with the shape a route can answer.
func command(name string, mutate func(*catalog.Detail)) catalog.Detail {
	detail := catalog.Detail{
		CommandSummary: catalog.CommandSummary{
			Command: name,
			Method:  "PUT",
			Path:    "/api/thing",
			Summary: "a route",
			Access:  "write",
			Allowed: true,
		},
		Body:     catalog.Body{Kind: "optional"},
		Response: "json",
	}
	if mutate != nil {
		mutate(&detail)
	}
	return detail
}

func fixedBody(text string) func(*catalog.Detail) {
	return func(detail *catalog.Detail) {
		detail.Body = catalog.Body{Kind: "required", Fixed: json.RawMessage(text)}
	}
}

func runClient(t *testing.T, endpoint string, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr strings.Builder
	app := &App{
		Stdin:   strings.NewReader(""),
		Stdout:  &stdout,
		Stderr:  &stderr,
		Env:     func(string) string { return "" },
		Secrets: api.NewSecrets(),
	}
	code := app.Run(append([]string{"--endpoint", endpoint, "--api-key", "pwk_test"}, args...))
	return code, stdout.String(), stderr.String()
}

// The error code of a failed run, so a test can name the refusal it wants.
func errorCode(t *testing.T, stderr string) string {
	t.Helper()
	var document struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal([]byte(stderr), &document); err != nil {
		t.Fatalf("stderr is not a JSON document: %q", stderr)
	}
	return document.Error
}

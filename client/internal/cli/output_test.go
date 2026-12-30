package cli

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/creds"
)

/**
 * The code of a failure is the identifier a script matches on, so it is never
 * rewritten by redaction — only the message and a code the server chose are.
 */
func TestACredentialDoesNotReachTheErrorCode(t *testing.T) {
	var stdout, stderr strings.Builder
	app := &App{
		Stdin:   strings.NewReader(""),
		Stdout:  &stdout,
		Stderr:  &stderr,
		Env:     func(string) string { return "" },
		Secrets: newSecrets("k"),
	}
	code := app.Run([]string{"--endpoint", "http://127.0.0.1:1", "--api-key", "k", "exec", "fetch", "/api/x"})
	if code != 2 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	if strings.Contains(stderr.String(), "[redacted]") {
		t.Fatalf("a client error code was rewritten: %s", stderr.String())
	}
	if errorCode(t, stderr.String()) != "invalid_method" {
		t.Fatalf("error = %s", stderr.String())
	}

	// A code the server chose is untrusted text like any other.
	stderr.Reset()
	app = &App{
		Stdin:   strings.NewReader(""),
		Stdout:  &stdout,
		Stderr:  &stderr,
		Env:     func(string) string { return "" },
		Secrets: newSecrets("pwk_x"),
	}
	if code := app.fail(&clierr.Error{
		Code:       "pwk_x_failed",
		Message:    "the server echoed pwk_x",
		Exit:       1,
		FromServer: true,
	}); code != 1 {
		t.Fatalf("exit = %d", code)
	}
	if strings.Contains(stderr.String(), "pwk_x") {
		t.Fatalf("a server-chosen code or message leaked: %s", stderr.String())
	}
	var document struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal([]byte(stderr.String()), &document); err != nil {
		t.Fatalf("stderr is not a document: %s", stderr.String())
	}
	if document.Error != "[redacted]_failed" || document.Message != "the server echoed [redacted]" {
		t.Fatalf("document = %+v", document)
	}
}

/**
 * "Nothing is saved" and "the saved credential belongs to another endpoint" are
 * fixed differently, so a command says which one it is.
 */
func TestAbsenceSaysWhichCaseItIs(t *testing.T) {
	for reason, want := range map[string]string{
		absenceNone:          "no credential is saved",
		absenceNoEndpoint:    "no endpoint is configured",
		absenceOtherEndpoint: "belongs to https://other.example/",
	} {
		if got := absenceMessage(absence{reason: reason, endpoint: "https://other.example/"}, "browse"); !strings.Contains(got, want) {
			t.Fatalf("absence %q = %q, want %q", reason, got, want)
		}
	}
}

/** `auth status --endpoint <elsewhere>` says whose credential it declined to send. */
func TestStatusDistinguishesAForeignEndpoint(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	paths, err := resolvePaths()
	if err != nil {
		t.Fatalf("resolve paths: %v", err)
	}
	if err := writeCredentialFile(paths.Credentials); err != nil {
		t.Fatalf("save a credential: %v", err)
	}
	var stdout, stderr strings.Builder
	app := &App{Stdin: strings.NewReader(""), Stdout: &stdout, Stderr: &stderr, Env: func(string) string { return "" }}
	app.Secrets = newSecrets()
	if code := app.Run([]string{"--endpoint", "https://elsewhere.example", "auth", "status"}); code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "belongs to https://saved.example/") {
		t.Fatalf("status did not name the saved endpoint: %q", stdout.String())
	}
	// And a request with that endpoint still is not given the credential.
	if code := app.Run([]string{"--endpoint", "https://elsewhere.example", "doctor"}); code != 2 {
		t.Fatalf("doctor exit = %d", code)
	}
	if !strings.Contains(stderr.String(), "belongs to https://saved.example/") {
		t.Fatalf("doctor did not explain the refusal: %s", stderr.String())
	}
}

/** `doctor --json` reports the protocol version as the number it is. */
func TestDoctorReportsANumericProtocolVersion(t *testing.T) {
	fake := newFakeServer(t)
	fake.answers["/api/key"] = `{"mode":"read_paid","permissions":{"read_all":true,"write_all":false,"execute_paid_operations":true}}`
	var stdout, stderr strings.Builder
	app := &App{Stdin: strings.NewReader(""), Stdout: &stdout, Stderr: &stderr, Env: func(string) string { return "" }}
	app.Secrets = newSecrets()
	if code := app.Run([]string{"--endpoint", fake.server.URL, "--api-key", "pwk_x", "--json", "doctor"}); code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	var document struct {
		ServerProtocolVersion any `json:"server_protocol_version"`
	}
	if err := json.Unmarshal([]byte(stdout.String()), &document); err != nil {
		t.Fatalf("doctor --json is not a document: %s", stdout.String())
	}
	if version, ok := document.ServerProtocolVersion.(float64); !ok || version != 1 {
		t.Fatalf("server_protocol_version = %#v, want the number 1", document.ServerProtocolVersion)
	}
}

func newSecrets(values ...string) *api.Secrets { return api.NewSecrets(values...) }

func resolvePaths() (creds.Paths, error) { return creds.ResolvePaths() }

// writeCredentialFile saves an API key for a fixed endpoint, so a test can
// override the endpoint without an explicit credential.
func writeCredentialFile(path string) error {
	return creds.Write(path, creds.Credential{Endpoint: "https://saved.example", APIKey: "pwk_saved"})
}

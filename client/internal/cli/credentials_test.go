package cli

import (
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/creds"
)

/**
 * An explicit empty value is an answer, not a missing one.
 *
 * A CI variable that was set but never filled in must fail loudly: falling back
 * to the saved file would silently send the request to another server, or under
 * another identity, than the caller configured.
 */
func TestExplicitEmptyValuesAreRefused(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	paths, err := resolvePaths()
	if err != nil {
		t.Fatalf("resolve paths: %v", err)
	}
	if err := creds.Write(paths.Credentials, creds.Credential{
		Endpoint: "https://saved.example",
		APIKey:   "pwk_saved",
	}); err != nil {
		t.Fatalf("save a credential: %v", err)
	}

	for name, testCase := range map[string]struct {
		args []string
		env  map[string]string
		code string
	}{
		"an empty --endpoint": {
			args: []string{"--endpoint", "", "auth", "status"},
			code: "missing_endpoint",
		},
		"an empty SUROWAN_ENDPOINT": {
			args: []string{"auth", "status"},
			env:  map[string]string{"SUROWAN_ENDPOINT": ""},
			code: "missing_endpoint",
		},
		"a whitespace --endpoint": {
			args: []string{"--endpoint", "   ", "doctor"},
			code: "missing_endpoint",
		},
		"an empty --api-key": {
			args: []string{"--api-key", "", "auth", "status"},
			code: "invalid_api_key",
		},
		"an empty SUROWAN_API_KEY": {
			args: []string{"auth", "status"},
			env:  map[string]string{"SUROWAN_API_KEY": ""},
			code: "invalid_api_key",
		},
		"an empty --endpoint for login": {
			args: []string{"--endpoint", "", "--api-key", "pwk_x", "login"},
			code: "missing_endpoint",
		},
		"an empty --api-key for login": {
			args: []string{"--endpoint", "https://panel.example.com", "--api-key", "", "login"},
			code: "invalid_api_key",
		},
		"an empty SUROWAN_API_KEY for login": {
			args: []string{"--endpoint", "https://panel.example.com", "login"},
			env:  map[string]string{"SUROWAN_API_KEY": ""},
			code: "invalid_api_key",
		},
		"an empty --endpoint for auth pair": {
			args: []string{"--endpoint", "", "auth", "pair", "--code", "pwp_" + strings.Repeat("A", 32)},
			code: "missing_endpoint",
		},
	} {
		t.Run(name, func(t *testing.T) {
			var stdout, stderr strings.Builder
			app := &App{
				Stdin:     strings.NewReader(""),
				Stdout:    &stdout,
				Stderr:    &stderr,
				LookupEnv: environmentOf(testCase.env),
				Secrets:   api.NewSecrets(),
			}
			code := app.Run(testCase.args)
			if code != 2 {
				t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
			}
			if got := errorCode(t, stderr.String()); got != testCase.code {
				t.Fatalf("error = %q, want %q (%s)", got, testCase.code, stderr.String())
			}
			if strings.Contains(stderr.String(), "saved.example") {
				t.Fatalf("the refusal mentions the saved endpoint: %s", stderr.String())
			}
		})
	}
}

/** An empty key beside --api-key-stdin is still a second key being supplied. */
func TestLoginRefusesAnEmptyKeyWithStdin(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	for name, args := range map[string][]string{
		"an empty flag": {"--endpoint", "https://panel.example.com", "--api-key", "", "login", "--api-key-stdin"},
		"an empty env":  {"--endpoint", "https://panel.example.com", "login", "--api-key-stdin"},
	} {
		t.Run(name, func(t *testing.T) {
			env := map[string]string{}
			if strings.Contains(name, "env") {
				env["SUROWAN_API_KEY"] = ""
			}
			var stdout, stderr strings.Builder
			app := &App{
				Stdin:     strings.NewReader("pwk_x\n"),
				Stdout:    &stdout,
				Stderr:    &stderr,
				LookupEnv: environmentOf(env),
				Secrets:   api.NewSecrets(),
			}
			code := app.Run(args)
			if code != 2 {
				t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
			}
			if got := errorCode(t, stderr.String()); got != "conflicting_key_input" {
				t.Fatalf("error = %q (%s)", got, stderr.String())
			}
		})
	}
}

/** Nothing explicit: the saved file still provides the endpoint and the key. */
func TestSavedCredentialIsUsedWhenNothingIsExplicit(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	fake := newFakeServer(t)
	fake.answers["/api/key"] = `{"mode":"all","permissions":{"read_all":true,"write_all":true,"execute_paid_operations":true}}`
	paths, err := resolvePaths()
	if err != nil {
		t.Fatalf("resolve paths: %v", err)
	}
	if err := creds.Write(paths.Credentials, creds.Credential{
		Endpoint: fake.server.URL,
		APIKey:   "pwk_saved",
	}); err != nil {
		t.Fatalf("save a credential: %v", err)
	}
	var stdout, stderr strings.Builder
	app := &App{
		Stdin:     strings.NewReader(""),
		Stdout:    &stdout,
		Stderr:    &stderr,
		LookupEnv: noEnvironment,
		Secrets:   api.NewSecrets(),
	}
	if code := app.Run([]string{"auth", "status", "--json"}); code != 0 {
		t.Fatalf("exit = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), `"endpoint":"`+fake.server.URL+`/"`) {
		t.Fatalf("the saved endpoint was not used: %q", stdout.String())
	}
	// It authenticated with the saved key.
	if got := fake.captured[0].headers.Get("Authorization"); got != "Bearer pwk_saved" {
		t.Fatalf("Authorization = %q", got)
	}
}

/**
 * A saved credential is compared against the normalized endpoint, so two
 * spellings of one server are the same endpoint.
 */
func TestSavedCredentialMatchesEverySpellingOfItsEndpoint(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	paths, err := resolvePaths()
	if err != nil {
		t.Fatalf("resolve paths: %v", err)
	}
	if err := creds.Write(paths.Credentials, creds.Credential{
		Endpoint: "https://Panel.Example.com:443",
		APIKey:   "pwk_saved",
	}); err != nil {
		t.Fatalf("save a credential: %v", err)
	}
	saved, err := creds.Read(paths.Credentials)
	if err != nil || saved == nil {
		t.Fatalf("read the credential: %v", err)
	}
	if saved.Endpoint != "https://panel.example.com/" {
		t.Fatalf("the stored endpoint = %q, want the normalized form", saved.Endpoint)
	}
	for _, spelling := range []string{
		"https://panel.example.com",
		"https://PANEL.EXAMPLE.COM:443/",
	} {
		app := &App{LookupEnv: noEnvironment, Secrets: api.NewSecrets()}
		app.flags = newFlags(globalFlags())
		if _, err := app.flags.parse([]string{"--endpoint", spelling}); err != nil {
			t.Fatalf("%s: parse: %v", spelling, err)
		}
		conn, absent, err := app.resolveOptionalConnection()
		if err != nil {
			t.Fatalf("%s: %v", spelling, err)
		}
		if conn == nil {
			t.Fatalf("%s: no credential resolved (%s)", spelling, absent.reason)
		}
		if conn.Endpoint != "https://panel.example.com/" || conn.Credential.APIKey != "pwk_saved" {
			t.Fatalf("%s: resolved %+v", spelling, conn)
		}
	}
}

func environmentOf(values map[string]string) func(string) (string, bool) {
	return func(name string) (string, bool) {
		value, ok := values[name]
		return value, ok
	}
}

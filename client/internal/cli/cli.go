// Package cli is the `surowan-client` command surface: a thin, stable entry
// point to the Surowan Admin API.
//
// The client has no business commands. `exec <METHOD> <PATH>` calls whatever the
// server's interface catalog describes, and the catalog also supplies the usage
// text (`help`), the packed manual (`docs`) and the way a response should be
// shown to a human. A new business API therefore needs no change here.
package cli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/creds"
	"github.com/tuuject/surowan/client/internal/version"
	"github.com/tuuject/surowan/client/internal/wire"
)

const commandList = "login|auth|doctor|help|docs|exec|version"

// App carries the process's edges, so a test can run a command without spawning
// one.
type App struct {
	Stdin   io.Reader
	Stdout  io.Writer
	Stderr  io.Writer
	Env     func(string) string
	Secrets *api.Secrets

	// jsonOutput and the parsed flags of the running command, set by `run`.
	jsonOutput bool
	flags      *flags
}

// Main runs the process command and returns its exit code.
func Main() int {
	app := &App{
		Stdin:   os.Stdin,
		Stdout:  os.Stdout,
		Stderr:  os.Stderr,
		Env:     os.Getenv,
		Secrets: api.NewSecrets(),
	}
	return app.Run(os.Args[1:])
}

// Run executes one invocation and reports its exit code. A failure is always
// printed as one JSON document on stderr, whatever the output mode.
func (a *App) Run(args []string) int {
	if err := a.run(args); err != nil {
		return a.fail(err)
	}
	return clierr.ExitOK
}

func (a *App) run(args []string) error {
	if len(args) == 0 {
		return clierr.Usage("missing_command", "%s", generalUsage)
	}
	command, rest, err := findCommand(args)
	if err != nil {
		// `--help` and `-h` are the one thing that needs no command.
		if wantsHelp(args) {
			_, _ = io.WriteString(a.Stdout, generalUsage)
			return nil
		}
		return err
	}
	defs, known := commandFlags()[command]
	if !known {
		return clierr.Usage("unknown_command", "unknown command %q; usage: surowan-client %s", command, commandList)
	}
	parsed := newFlags(mergeFlags(globalFlags(), defs))
	positionals, err := parsed.parse(rest)
	if err != nil {
		return err
	}
	a.flags = parsed
	a.jsonOutput = parsed.has("json")
	// The key is collected before anything can fail, so a message that quotes a
	// request cannot carry it.
	if key := parsed.text("api-key"); key != "" {
		a.Secrets.Add(key)
	}
	if parsed.has("help") {
		_, _ = io.WriteString(a.Stdout, usageFor(command))
		return nil
	}
	switch command {
	case "login":
		return a.login(positionals)
	case "auth":
		return a.auth(positionals)
	case "doctor":
		return a.doctor(positionals)
	case "help":
		return a.help(positionals)
	case "docs":
		return a.docs(positionals)
	case "exec":
		return a.exec(positionals)
	case "version":
		return a.printVersion(positionals)
	default:
		return clierr.Usage("unknown_command", "unknown command %q", command)
	}
}

// flagText reads one flag of the running command, empty when the command is not
// running yet.
func (a *App) flagText(name string) string {
	if a.flags == nil {
		return ""
	}
	return a.flags.text(name)
}

// fail prints one JSON document on stderr and returns the process exit code.
func (a *App) fail(err error) int {
	coded := clierr.Of(err)
	code := a.Secrets.Redact(coded.Code)
	message := a.Secrets.Redact(coded.Message)
	encodedCode, _ := json.Marshal(code)
	encodedMessage, _ := json.Marshal(message)
	_, _ = fmt.Fprintf(a.Stderr, "{\"error\":%s,\"message\":%s}\n", encodedCode, encodedMessage)
	return coded.Exit
}

func wantsHelp(args []string) bool {
	for _, token := range args {
		name, _, _ := bytes.Cut([]byte(token), []byte("="))
		if string(name) == "--help" || token == "-h" {
			return true
		}
	}
	return false
}

// emitJSON writes one document as stable JSON.
func (a *App) emitJSON(value any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		encoded = []byte(`{"error":"internal_error"}`)
	}
	_, _ = a.Stdout.Write(append(encoded, '\n'))
}

// emitLine writes human output with a trailing newline.
func (a *App) emitLine(text string) {
	_, _ = io.WriteString(a.Stdout, text)
	if len(text) == 0 || text[len(text)-1] != '\n' {
		_, _ = io.WriteString(a.Stdout, "\n")
	}
}

// emitBody writes a server body, redacted, without re-encoding it: `--json` must
// not change a number's precision or a field's order, so only the string tokens
// that carry a credential are rewritten.
func (a *App) emitBody(payload []byte, jsonDocument bool) {
	if jsonDocument {
		payload = a.Secrets.RedactJSON(payload)
	} else {
		payload = []byte(a.Secrets.Redact(string(payload)))
	}
	_, _ = a.Stdout.Write(payload)
	if len(payload) == 0 || payload[len(payload)-1] != '\n' {
		_, _ = io.WriteString(a.Stdout, "\n")
	}
}

// prettyJSON indents a body without re-encoding it, so a human-readable answer
// keeps the server's field order and number formatting.
func prettyJSON(payload []byte) []byte {
	var buffer bytes.Buffer
	if err := json.Indent(&buffer, payload, "", "  "); err != nil {
		return payload
	}
	return buffer.Bytes()
}

// connection is a resolved endpoint plus the credential that goes with it.
type connection struct {
	Endpoint         string
	Credential       *api.Credential
	EndpointSource   string
	CredentialSource string
}

// resolveConnection applies the precedence the old CLI documented: an explicit
// endpoint and an explicit credential together bypass the saved file entirely,
// so a damaged file or a foreign server never blocks an explicit invocation.
// `requireCredential` false is the `help` case, which still has something to
// say without one.
func (a *App) resolveConnection(requireCredential bool) (*connection, error) {
	explicitEndpoint := a.flagText("endpoint")
	if explicitEndpoint == "" {
		explicitEndpoint = a.Env("SUROWAN_ENDPOINT")
	}
	endpointSource := "argument"
	if a.flagText("endpoint") == "" {
		endpointSource = "environment"
	}
	explicitKey := a.flagText("api-key")
	if explicitKey == "" {
		explicitKey = a.Env("SUROWAN_API_KEY")
	}
	var saved *creds.Credential
	if explicitEndpoint == "" || explicitKey == "" {
		loaded, err := a.loadSaved()
		if err != nil {
			return nil, err
		}
		saved = loaded
	}
	raw := explicitEndpoint
	if raw == "" && saved != nil {
		raw = saved.Endpoint
		endpointSource = "file"
	}
	if raw == "" {
		if !requireCredential {
			return nil, nil
		}
		return nil, clierr.Usage(
			"missing_endpoint",
			"run `surowan-client login` or `surowan-client auth pair`, or pass --endpoint / SUROWAN_ENDPOINT",
		)
	}
	endpoint, err := wire.ParseEndpoint(raw)
	if err != nil {
		return nil, err
	}
	// A saved credential belongs to its saved endpoint: an endpoint override
	// alone must never send it to another service.
	savedMatches := saved != nil && explicitKey == "" && saved.Endpoint == endpoint
	switch {
	case explicitKey != "":
		key, err := creds.ValidateAPIKey(explicitKey)
		if err != nil {
			return nil, err
		}
		a.Secrets.Add(key)
		source := "argument"
		if a.flagText("api-key") == "" {
			source = "environment"
		}
		return &connection{
			Endpoint:         endpoint,
			Credential:       &api.Credential{Kind: "api_key", APIKey: key},
			EndpointSource:   endpointSource,
			CredentialSource: source,
		}, nil
	case savedMatches:
		credential := &api.Credential{Kind: "api_key", APIKey: saved.APIKey}
		source := "file"
		if saved.IsClient() {
			credential = &api.Credential{Kind: "client_signature", ClientID: saved.ClientID, InstanceID: saved.InstanceID}
			source = "file"
		}
		if credential.APIKey != "" {
			a.Secrets.Add(credential.APIKey)
		}
		return &connection{
			Endpoint:         endpoint,
			Credential:       credential,
			EndpointSource:   endpointSource,
			CredentialSource: source,
		}, nil
	default:
		if !requireCredential {
			return nil, nil
		}
		return nil, clierr.Usage(
			"missing_credential",
			"run `surowan-client login` or `surowan-client auth pair` to store a credential, or pass --api-key / SUROWAN_API_KEY",
		)
	}
}

func (a *App) loadSaved() (*creds.Credential, error) {
	paths, err := creds.ResolvePaths()
	if err != nil {
		return nil, err
	}
	return creds.Read(paths.Credentials)
}

// newClient builds the transport for a resolved connection.
func (a *App) newClient(conn *connection, timeout time.Duration) (*api.Client, error) {
	credential := conn.Credential
	if credential.Kind == "client_signature" {
		paths, err := creds.ResolvePaths()
		if err != nil {
			return nil, err
		}
		identity, err := creds.ReadIdentity(paths.ClientKey)
		if err != nil {
			return nil, err
		}
		if identity == nil {
			return nil, clierr.Usage(
				"missing_client_key",
				"saved client credentials need the paired key file: %s; run `surowan-client auth init`",
				paths.ClientKey,
			)
		}
		// The PEM is remembered so an error that quotes it cannot print it.
		a.Secrets.Add(identity.SecretText())
		credential.Identity = identity
	}
	return api.NewClient(conn.Endpoint, credential, timeout, api.ProtocolVersions)
}

// timeout is the one bound every request shares, catalog queries included.
func (a *App) timeout() (time.Duration, error) { return api.ParseTimeout(a.flagText("timeout-ms")) }

// printVersion reports the client and the server protocol version it speaks.
func (a *App) printVersion(positionals []string) error {
	if len(positionals) > 0 {
		return clierr.Usage("invalid_arguments", "`version` takes no arguments")
	}
	if a.jsonOutput {
		a.emitJSON(struct {
			Name                   string `json:"name"`
			Version                string `json:"version"`
			ServerProtocolVersions []int  `json:"server_protocol_versions"`
			Releases               string `json:"releases"`
		}{"surowan-client", version.Value, api.ProtocolVersions, api.ReleasesURL})
		return nil
	}
	a.emitLine(fmt.Sprintf(
		"surowan-client %s (server protocol versions %s)",
		version.Value,
		api.ProtocolVersionList(),
	))
	return nil
}

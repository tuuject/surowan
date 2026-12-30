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
	"strings"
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
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
	// LookupEnv separates "unset" from "set to an empty value": an empty
	// environment variable is an explicit answer, not a missing one.
	LookupEnv func(string) (string, bool)
	Secrets   *api.Secrets

	// jsonOutput and the parsed flags of the running command, set by `run`.
	jsonOutput bool
	flags      *flags

	// stdoutErr is the first failure while writing the answer, so a full disk or
	// a closed pipe exits non-zero instead of reporting success.
	stdoutErr error
}

// Main runs the process command and returns its exit code.
func Main() int {
	app := &App{
		Stdin:     os.Stdin,
		Stdout:    os.Stdout,
		Stderr:    os.Stderr,
		LookupEnv: os.LookupEnv,
		Secrets:   api.NewSecrets(),
	}
	return app.Run(os.Args[1:])
}

// Run executes one invocation and reports its exit code. A failure is always
// printed as one JSON document on stderr, whatever the output mode.
func (a *App) Run(args []string) int {
	err := a.run(args)
	if err == nil {
		err = a.stdoutErr
	}
	if err != nil {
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

// writeOut sends bytes to stdout, recording the first failure so the command can
// report it once at the end instead of checking at every call site.
func (a *App) writeOut(payload []byte) {
	if a.stdoutErr != nil {
		return
	}
	if _, err := a.Stdout.Write(payload); err != nil {
		a.stdoutErr = clierr.Failed("output_failed", "writing the answer failed: %s", err.Error())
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
//
// The code is part of the interface a script matches on, so only a code the
// server chose can carry a credential and need redaction; the message always
// does.
func (a *App) fail(err error) int {
	coded := clierr.Of(err)
	code := coded.Code
	if coded.FromServer {
		code = a.Secrets.Redact(code)
	}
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
//
// Redaction happens here rather than at the call sites: a server field, a
// permission document or a preview can all carry a credential, and none of them
// should have to remember to scrub itself. A document that cannot be encoded is
// a failure, never a silent placeholder.
func (a *App) emitJSON(value any) error {
	encoded, err := json.Marshal(value)
	if err != nil {
		return clierr.Failed("internal_error", "the answer could not be encoded: %s", err.Error())
	}
	a.writeOut(append(a.Secrets.RedactJSON(encoded), '\n'))
	return a.stdoutErr
}

// emitLine writes redacted human output with a trailing newline.
func (a *App) emitLine(text string) {
	a.writeOut([]byte(a.Secrets.Redact(text)))
	if len(text) == 0 || text[len(text)-1] != '\n' {
		a.writeOut([]byte("\n"))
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
	a.writeOut(payload)
	if len(payload) == 0 || payload[len(payload)-1] != '\n' {
		a.writeOut([]byte("\n"))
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

// absence says why no credential resolved. A command that still has something
// to say without one distinguishes "nothing is saved" from "the saved credential
// belongs to another endpoint", because the two are fixed differently.
type absence struct {
	// reason is "none", "other-endpoint" or "no-endpoint".
	reason string
	// endpoint is the endpoint the saved credential belongs to, when there is one.
	endpoint string
}

const (
	absenceNone          = "none"
	absenceOtherEndpoint = "other-endpoint"
	absenceNoEndpoint    = "no-endpoint"
)

// absenceMessage is what a command says when it has no credential to work with.
func absenceMessage(absent absence, purpose string) string {
	switch absent.reason {
	case absenceOtherEndpoint:
		return fmt.Sprintf(
			"the saved credential belongs to %s, not to this endpoint. Pass --api-key, or run `surowan-client login` for this endpoint, to %s",
			absent.endpoint,
			purpose,
		)
	case absenceNoEndpoint:
		return "no endpoint is configured: run `surowan-client login` or `surowan-client auth pair`, or pass --endpoint"
	default:
		return fmt.Sprintf(
			"no credential is saved: run `surowan-client login` or `surowan-client auth pair` to %s, or pass --api-key",
			purpose,
		)
	}
}

// resolveConnection applies the precedence the old CLI documented: an explicit
// endpoint and an explicit credential together bypass the saved file entirely,
// so a damaged file or a foreign server never blocks an explicit invocation.
func (a *App) resolveConnection(requireCredential bool) (*connection, error) {
	conn, absent, err := a.resolveOptionalConnection()
	if err != nil {
		return nil, err
	}
	if conn == nil && requireCredential {
		if absent.reason == absenceNoEndpoint {
			return nil, clierr.Usage("missing_endpoint", "%s", absenceMessage(absent, "store a credential"))
		}
		return nil, clierr.Usage("missing_credential", "%s", absenceMessage(absent, "make this request"))
	}
	return conn, nil
}

// resolveOptionalConnection resolves a connection for a command that still has
// something to say without a credential (`help`, `auth status`), and reports why
// none resolved.
// explicit is one of --flag / ENV. `source` is empty only when neither was
// given at all: a flag that is present with an empty value, and an environment
// variable that is set to an empty value, are both explicit answers that must
// not fall back to the saved file.
type explicit struct {
	value  string
	source string
}

// explicit resolves a flag over its environment variable.
func (a *App) explicit(flag, env string) explicit {
	if a.flags != nil && a.flags.has(flag) {
		return explicit{value: a.flagText(flag), source: "argument"}
	}
	if a.LookupEnv != nil {
		if value, ok := a.LookupEnv(env); ok {
			return explicit{value: value, source: "environment"}
		}
	}
	return explicit{}
}

// endpointValue refuses an explicit empty endpoint, which would otherwise fall
// back to the saved one and quietly send the request to another server.
func (a *App) endpointValue() (explicit, error) {
	given := a.explicit("endpoint", "SUROWAN_ENDPOINT")
	if given.source != "" && strings.TrimSpace(given.value) == "" {
		return explicit{}, clierr.Usage(
			"missing_endpoint",
			"--endpoint / SUROWAN_ENDPOINT was given an empty value; set it or omit it",
		)
	}
	return given, nil
}

// keyValue refuses an explicit empty API key for the same reason: a CI variable
// that was set but not filled in must fail, not silently use another identity.
func (a *App) keyValue() (explicit, error) {
	given := a.explicit("api-key", "SUROWAN_API_KEY")
	if given.source != "" {
		key, err := creds.ValidateAPIKey(given.value)
		if err != nil {
			return explicit{}, clierr.Usage(
				"invalid_api_key",
				"--api-key / SUROWAN_API_KEY was given an empty or unusable value",
			)
		}
		given.value = key
	}
	return given, nil
}

func (a *App) resolveOptionalConnection() (*connection, absence, error) {
	explicitEndpoint, err := a.endpointValue()
	if err != nil {
		return nil, absence{}, err
	}
	explicitKey, err := a.keyValue()
	if err != nil {
		return nil, absence{}, err
	}
	var saved *creds.Credential
	if explicitEndpoint.source == "" || explicitKey.source == "" {
		loaded, err := a.loadSaved()
		if err != nil {
			return nil, absence{}, err
		}
		saved = loaded
	}
	raw := explicitEndpoint.value
	endpointSource := explicitEndpoint.source
	if endpointSource == "" {
		if saved == nil {
			return nil, absence{reason: absenceNoEndpoint}, nil
		}
		raw = saved.Endpoint
		endpointSource = "file"
	}
	endpoint, err := wire.ParseEndpoint(raw)
	if err != nil {
		return nil, absence{}, err
	}
	// A saved credential belongs to its saved endpoint: an endpoint override
	// alone must never send it to another service.
	savedMatches := saved != nil && explicitKey.source == "" && saved.Endpoint == endpoint
	switch {
	case explicitKey.source != "":
		key := explicitKey.value
		a.Secrets.Add(key)
		return &connection{
			Endpoint:         endpoint,
			Credential:       &api.Credential{Kind: "api_key", APIKey: key},
			EndpointSource:   endpointSource,
			CredentialSource: explicitKey.source,
		}, absence{}, nil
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
		}, absence{}, nil
	case saved != nil:
		// The saved credential is for a different endpoint, so it is not used and
		// not silently described as absent.
		return nil, absence{reason: absenceOtherEndpoint, endpoint: saved.Endpoint}, nil
	default:
		return nil, absence{reason: absenceNone}, nil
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

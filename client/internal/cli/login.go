package cli

import (
	"io"
	"os"
	"strings"

	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/creds"
	"github.com/tuuject/surowan/client/internal/wire"
)

// login saves an endpoint and an API key. The key is never echoed: the stdin
// form is the one that cannot land in a shell history or a process list.
func (a *App) login(positionals []string) error {
	if len(positionals) > 0 {
		return clierr.Usage("invalid_arguments", "`login` takes no positional arguments")
	}
	given, err := a.endpointValue()
	if err != nil {
		return err
	}
	if given.source == "" {
		return clierr.Usage("missing_endpoint", "`login` needs --endpoint <url> or SUROWAN_ENDPOINT")
	}
	endpoint, err := wire.ParseEndpoint(given.value)
	if err != nil {
		return err
	}
	var validated string
	if a.flags.has("api-key-stdin") {
		// Any key given another way conflicts with reading one from stdin, even an
		// empty one: the caller meant to supply a key twice.
		if a.explicit("api-key", "SUROWAN_API_KEY").source != "" {
			return clierr.Usage(
				"conflicting_key_input",
				"--api-key-stdin cannot be combined with --api-key or SUROWAN_API_KEY",
			)
		}
		key, err := a.readKeyFromStdin()
		if err != nil {
			return err
		}
		validated, err = creds.ValidateAPIKey(key)
		if err != nil {
			return err
		}
	} else {
		givenKey, err := a.keyValue()
		if err != nil {
			return err
		}
		if givenKey.source == "" {
			return clierr.Usage("missing_argument", "`login` needs --api-key, --api-key-stdin or SUROWAN_API_KEY")
		}
		validated = givenKey.value
	}
	a.Secrets.Add(validated)
	paths, err := creds.ResolvePaths()
	if err != nil {
		return err
	}
	if err := creds.Write(paths.Credentials, creds.Credential{Endpoint: endpoint, APIKey: validated}); err != nil {
		return err
	}
	if a.jsonOutput {
		a.emitJSON(struct {
			Status          string `json:"status"`
			Endpoint        string `json:"endpoint"`
			Credential      string `json:"credential"`
			CredentialsFile string `json:"credentials_file"`
		}{"saved", endpoint, "api_key", paths.Credentials})
		return nil
	}
	a.emitLine("API key saved. Run `surowan-client doctor` to verify connection and authentication.")
	return nil
}

// readKeyFromStdin reads one piped key. A terminal is refused: a key typed into
// a terminal is echoed, which is exactly what this flag exists to avoid.
func (a *App) readKeyFromStdin() (string, error) {
	if file, ok := a.Stdin.(*os.File); ok {
		if info, err := file.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
			return "", clierr.Usage("stdin_required", "--api-key-stdin needs a piped key, not a terminal")
		}
	}
	// The usual trailing newline is allowed without growing the key's own cap.
	data, err := io.ReadAll(io.LimitReader(a.Stdin, creds.MaxAPIKeyLength+3))
	if err != nil {
		return "", clierr.Usage("invalid_api_key", "the API key could not be read from stdin")
	}
	if len(data) > creds.MaxAPIKeyLength+2 {
		return "", clierr.Usage("invalid_api_key", "API key input exceeds %d bytes", creds.MaxAPIKeyLength)
	}
	return strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r"), nil
}

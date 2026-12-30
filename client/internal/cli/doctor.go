package cli

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/clierr"
)

// `doctor`: one read-only request that answers three questions at once —
// does the endpoint reach the Admin API, does the credential authenticate, and
// does the server speak the protocol version this client was built for.
//
// `GET /api/key` is the request: it is answered by the credential gate itself,
// so it succeeds whatever the credential's grants are, and it reports the mode
// and permissions the caller needs to know.
func (a *App) doctor(positionals []string) error {
	if len(positionals) > 0 {
		return clierr.Usage("invalid_arguments", "`doctor` takes no arguments")
	}
	conn, err := a.resolveConnection(true)
	if err != nil {
		return err
	}
	timeout, err := a.timeout()
	if err != nil {
		return err
	}
	client, err := a.newClient(conn, timeout)
	if err != nil {
		return err
	}
	response, err := client.Do(&api.Request{Method: "GET", Path: "/api/key"})
	if err != nil {
		return err
	}
	if !response.OK() {
		return response.Error()
	}
	identity, err := parseIdentityDocument(response.Body)
	if err != nil {
		return err
	}
	// The transport already refused a server whose version does not match, so
	// reaching this line means the versions agree. It is reported as the number it
	// is, the same way the catalog reports it.
	protocol, err := strconv.Atoi(strings.TrimSpace(response.Header.Get(api.ProtocolVersionHeader)))
	if err != nil {
		return clierr.Failed("invalid_response", "the server reported an unusable protocol version")
	}
	sources := struct {
		Endpoint   string `json:"endpoint"`
		Credential string `json:"credential"`
		ClientKey  string `json:"client_key,omitempty"`
	}{Endpoint: conn.EndpointSource, Credential: conn.CredentialSource}
	if conn.Credential.Kind == "client_signature" {
		sources.ClientKey = "file"
	}
	if a.jsonOutput {
		document := struct {
			Status                string                     `json:"status"`
			Endpoint              string                     `json:"endpoint"`
			Credential            string                     `json:"credential"`
			Mode                  string                     `json:"mode"`
			Permissions           map[string]json.RawMessage `json:"permissions"`
			CredentialSources     any                        `json:"credential_sources"`
			ServerProtocolVersion int                        `json:"server_protocol_version"`
		}{
			Status:                "ok",
			Endpoint:              conn.Endpoint,
			Credential:            conn.Credential.Kind,
			Mode:                  identity.Mode,
			Permissions:           identity.Permissions,
			CredentialSources:     sources,
			ServerProtocolVersion: protocol,
		}
		a.emitJSON(document)
		return nil
	}
	a.emitLine(fmt.Sprintf(
		"Login is valid; Admin API connection, authentication and server protocol version %d succeeded (%s).",
		protocol,
		conn.Endpoint,
	))
	a.emitLine("Credential: " + conn.Credential.Kind + ", mode " + identity.Mode + ".")
	return nil
}

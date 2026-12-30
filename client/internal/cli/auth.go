package cli

import (
	"encoding/json"
	"fmt"
	"regexp"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/creds"
	"github.com/tuuject/surowan/client/internal/wire"
)

// `auth …`: the local half of paired-client authentication.
//
// Nothing here prints, exports or accepts the private key. `auth init` and
// `auth pair` are safe for an agent to run because a pairing code is short-lived
// and single-use; `auth logout` only deletes local files and does not revoke the
// server-side client.

// pairingCodePattern is the shape `surowan pairing create` prints.
var pairingCodePattern = regexp.MustCompile(`^pwp_[A-Za-z0-9_-]{32}$`)

func (a *App) auth(positionals []string) error {
	if len(positionals) == 0 {
		return clierr.Usage("missing_action", "usage: surowan-client auth <init|pair|status|permissions|logout>")
	}
	if len(positionals) > 1 {
		return clierr.Usage("invalid_arguments", "`auth %s` takes no further arguments", positionals[0])
	}
	switch positionals[0] {
	case "init":
		return a.authInit()
	case "pair":
		return a.authPair()
	case "status":
		return a.authStatus()
	case "permissions":
		return a.authPermissions()
	case "logout":
		return a.authLogout()
	default:
		return clierr.Usage(
			"unknown_action",
			"unknown auth action %q; usage: surowan-client auth <init|pair|status|permissions|logout>",
			positionals[0],
		)
	}
}

func (a *App) authInit() error {
	paths, err := creds.ResolvePaths()
	if err != nil {
		return err
	}
	identity, created, err := creds.EnsureIdentity(paths.ClientKey)
	if err != nil {
		return err
	}
	if a.jsonOutput {
		a.emitJSON(struct {
			Status      string `json:"status"`
			Created     bool   `json:"created"`
			PublicKey   string `json:"public_key"`
			Fingerprint string `json:"fingerprint"`
			KeyFile     string `json:"key_file"`
		}{"ok", created, identity.PublicKey, identity.Fingerprint, paths.ClientKey})
		return nil
	}
	state := "already present"
	if created {
		state = "created"
	}
	a.emitLine(fmt.Sprintf("Client key %s: %s", state, identity.Fingerprint))
	return nil
}

// authPair claims a one-time code and stores the paired client's ids. The
// private key is generated before the claim, and the proof is signed with it, so
// holding a code is not enough to bind someone else's key to this instance.
func (a *App) authPair() error {
	raw := a.flagText("endpoint")
	if raw == "" {
		raw = a.Env("SUROWAN_ENDPOINT")
	}
	if raw == "" {
		return clierr.Usage("missing_endpoint", "`auth pair` needs --endpoint <url> or SUROWAN_ENDPOINT")
	}
	endpoint, err := wire.ParseEndpoint(raw)
	if err != nil {
		return err
	}
	timeout, err := a.timeout()
	if err != nil {
		return err
	}
	code := a.flagText("code")
	if !pairingCodePattern.MatchString(code) {
		return clierr.Usage(
			"invalid_pairing_code",
			"--code must be a pwp_ pairing code created by `surowan pairing create`",
		)
	}
	paths, err := creds.ResolvePaths()
	if err != nil {
		return err
	}
	if !a.flags.has("force") && creds.Exists(paths.Credentials) {
		return clierr.Usage(
			"already_configured",
			"a credential is already saved; pass --force to replace it or run `surowan-client auth logout` first",
		)
	}
	// The claim is the one write that spends something the caller cannot get back:
	// a one-time code, and a client row on the server. Both the protocol version
	// and the destination file are checked first, so an incompatible server or an
	// unusable file cannot leave an orphan client behind.
	probe, err := api.NewClient(endpoint, nil, timeout, api.ProtocolVersions)
	if err != nil {
		return err
	}
	// `GET /api/key` without a credential is answered 401 by the credential gate,
	// which still carries the version header: no state changes, and the version is
	// known before the claim.
	if _, err := probe.Do(&api.Request{Method: "GET", Path: "/api/key"}); err != nil {
		return err
	}
	if err := creds.ValidateTarget(paths.Credentials); err != nil {
		return err
	}
	identity, _, err := creds.EnsureIdentity(paths.ClientKey)
	if err != nil {
		return err
	}
	proof := identity.Sign(api.PairingProofString(creds.SHA256Base64URL(code), identity.PublicKey))
	body, err := json.Marshal(map[string]string{
		"code":       code,
		"public_key": identity.PublicKey,
		"proof":      proof,
	})
	if err != nil {
		return clierr.Of(err)
	}
	client, err := api.NewClient(endpoint, nil, timeout, api.ProtocolVersions)
	if err != nil {
		return err
	}
	response, err := client.Do(&api.Request{Method: "POST", Path: "/api/pairing/claim", Body: body})
	if err != nil {
		return err
	}
	if !response.OK() {
		return response.Error()
	}
	claimed, err := parseClaimResponse(response.Body)
	if err != nil {
		return err
	}
	if err := creds.Write(paths.Credentials, creds.Credential{
		Endpoint:   endpoint,
		ClientID:   claimed.ID,
		InstanceID: claimed.InstanceID,
	}); err != nil {
		return err
	}
	if a.jsonOutput {
		a.emitJSON(struct {
			Status      string `json:"status"`
			Endpoint    string `json:"endpoint"`
			ClientID    string `json:"client_id"`
			InstanceID  string `json:"instance_id"`
			Name        string `json:"name"`
			Mode        string `json:"mode"`
			Fingerprint string `json:"fingerprint"`
		}{"paired", endpoint, claimed.ID, claimed.InstanceID, claimed.Name, claimed.Mode, identity.Fingerprint})
		return nil
	}
	a.emitLine(fmt.Sprintf("Paired as %s (%s).", claimed.Name, claimed.Mode))
	return nil
}

// authStatus resolves the credential, then proves it with one read.
func (a *App) authStatus() error {
	conn, absent, err := a.resolveOptionalConnection()
	if err != nil {
		return err
	}
	if conn == nil {
		paths, err := creds.ResolvePaths()
		if err != nil {
			return err
		}
		present := creds.IdentityExists(paths.ClientKey)
		fingerprint := ""
		if present {
			if identity, err := creds.ReadIdentity(paths.ClientKey); err == nil && identity != nil {
				fingerprint = identity.Fingerprint
			}
		}
		if a.jsonOutput {
			document := struct {
				Status         string  `json:"status"`
				Reason         string  `json:"reason"`
				Endpoint       string  `json:"endpoint,omitempty"`
				KeyFilePresent bool    `json:"key_file_present"`
				Fingerprint    *string `json:"fingerprint"`
			}{Status: "not_configured", Reason: absent.reason, Endpoint: absent.endpoint, KeyFilePresent: present}
			if fingerprint != "" {
				document.Fingerprint = &fingerprint
			}
			a.emitJSON(document)
			return nil
		}
		a.emitLine(absenceMessage(absent, "check a credential") + ".")
		return nil
	}
	timeout, err := a.timeout()
	if err != nil {
		return err
	}
	client, err := a.newClient(conn, timeout)
	if err != nil {
		return err
	}
	identity, err := a.readIdentityDocument(client)
	if err != nil {
		return err
	}
	if a.jsonOutput {
		document := struct {
			Status      string                     `json:"status"`
			Credential  string                     `json:"credential"`
			Endpoint    string                     `json:"endpoint"`
			ClientID    string                     `json:"client_id,omitempty"`
			InstanceID  string                     `json:"instance_id,omitempty"`
			Fingerprint string                     `json:"fingerprint,omitempty"`
			Mode        string                     `json:"mode"`
			Permissions map[string]json.RawMessage `json:"permissions"`
		}{
			Status:      "ok",
			Credential:  conn.Credential.Kind,
			Endpoint:    conn.Endpoint,
			Mode:        identity.Mode,
			Permissions: identity.Permissions,
		}
		if conn.Credential.Kind == "client_signature" {
			document.ClientID = conn.Credential.ClientID
			document.InstanceID = conn.Credential.InstanceID
			if conn.Credential.Identity != nil {
				document.Fingerprint = conn.Credential.Identity.Fingerprint
			}
		}
		a.emitJSON(document)
		return nil
	}
	a.emitLine(fmt.Sprintf("Credential is valid (%s, %s).", conn.Credential.Kind, identity.Mode))
	return nil
}

// authPermissions prints only the mode, for a script that branches on it.
func (a *App) authPermissions() error {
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
	identity, err := a.readIdentityDocument(client)
	if err != nil {
		return err
	}
	if a.jsonOutput {
		a.emitJSON(struct {
			Credential  string                     `json:"credential"`
			Mode        string                     `json:"mode"`
			Permissions map[string]json.RawMessage `json:"permissions"`
		}{conn.Credential.Kind, identity.Mode, identity.Permissions})
		return nil
	}
	a.emitLine(identity.Mode)
	return nil
}

// authLogout deletes local files only. Revoking the server-side client is an
// operator's decision, so it is named rather than performed.
func (a *App) authLogout() error {
	paths, err := creds.ResolvePaths()
	if err != nil {
		return err
	}
	saved, _ := creds.Read(paths.Credentials)
	removedCredentials, err := creds.Remove(paths.Credentials)
	if err != nil {
		return err
	}
	removedKey, err := creds.RemoveIdentity(paths.ClientKey)
	if err != nil {
		return err
	}
	if a.jsonOutput {
		a.emitJSON(struct {
			Status             string `json:"status"`
			RemovedCredentials bool   `json:"removed_credentials"`
			RemovedKey         bool   `json:"removed_key"`
		}{"logged_out", removedCredentials, removedKey})
		return nil
	}
	message := "Local credentials removed."
	if saved != nil && saved.IsClient() {
		message += fmt.Sprintf(
			" The server-side client still exists; revoke it with `surowan clients revoke %s`.",
			saved.ClientID,
		)
	}
	a.emitLine(message)
	return nil
}

// identityDocument is what `GET /api/key` answers.
type identityDocument struct {
	Mode        string
	Permissions map[string]json.RawMessage
}

func (a *App) readIdentityDocument(client *api.Client) (*identityDocument, error) {
	response, err := a.call(client, &api.Request{Method: "GET", Path: "/api/key"})
	if err != nil {
		return nil, err
	}
	return parseIdentityDocument(response.Body)
}

func parseIdentityDocument(body []byte) (*identityDocument, error) {
	var decoded struct {
		Mode        string                     `json:"mode"`
		Permissions map[string]json.RawMessage `json:"permissions"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil || decoded.Mode == "" || decoded.Permissions == nil {
		return nil, clierr.Failed(
			"invalid_response",
			"the Admin API did not return a credential permission document",
		)
	}
	return &identityDocument{Mode: decoded.Mode, Permissions: decoded.Permissions}, nil
}

// claimedClient is the claim answer's client half, already checked.
type claimedClient struct {
	ID         string
	InstanceID string
	Name       string
	Mode       string
}

func parseClaimResponse(body []byte) (*claimedClient, error) {
	var decoded struct {
		Client struct {
			ID   string `json:"id"`
			Name string `json:"name"`
			Mode string `json:"mode"`
		} `json:"client"`
		InstanceID string `json:"instance_id"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, clierr.Failed("invalid_response", "the pairing claim did not return a client document")
	}
	if !wire.ClientIDPattern.MatchString(decoded.Client.ID) ||
		!wire.InstanceIDPattern.MatchString(decoded.InstanceID) ||
		decoded.Client.Name == "" ||
		decoded.Client.Mode == "" {
		return nil, clierr.Failed("invalid_response", "the pairing claim returned an unexpected document")
	}
	return &claimedClient{
		ID:         decoded.Client.ID,
		InstanceID: decoded.InstanceID,
		Name:       decoded.Client.Name,
		Mode:       decoded.Client.Mode,
	}, nil
}

// call performs one authenticated request and returns the answer, or the
// server's own failure.
func (a *App) call(client *api.Client, request *api.Request) (*api.Response, error) {
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	if !response.OK() {
		return nil, response.Error()
	}
	return response, nil
}

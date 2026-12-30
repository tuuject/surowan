// Package api is the client's transport: one place that builds a request,
// authenticates it, checks the server protocol version and reads the answer.
//
// Requests never follow a redirect and are never retried. A redirect could take
// the credential to a host the operator did not configure, and a retried write
// could be applied twice.
package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/creds"
	"github.com/tuuject/surowan/client/internal/version"
	"github.com/tuuject/surowan/client/internal/wire"
)

const (
	// ProtocolVersionHeader carries the server protocol version on every `/api`
	// answer, including the refusals.
	ProtocolVersionHeader = "x-surowan-protocol-version"
	// DisplayMediaType anywhere in `Accept` selects the server's blocks.
	DisplayMediaType = "application/vnd.surowan.display+json"
	// ReleasesURL is the one address the client prints, and only when the server
	// speaks a protocol version this client does not know.
	ReleasesURL = "https://github.com/tuuject/surowan/releases"
	// DefaultTimeoutMS bounds one request, body read included.
	DefaultTimeoutMS = 30_000
	// MaxTimeoutMS is the largest `--timeout-ms` accepted.
	MaxTimeoutMS = 3_600_000
	// MaxBodyBytes bounds an answer. A route that streams more than this is not
	// one this client should be asked to read.
	MaxBodyBytes = 64 << 20
)

// Credential is the one credential a client carries.
type Credential struct {
	// Kind is `api_key` or `client_signature`; `doctor` reports it verbatim.
	Kind string
	// APIKey is set for an API key.
	APIKey string
	// ClientID and InstanceID are set for a paired client.
	ClientID   string
	InstanceID string
	// Identity is the paired client's key; its private half never leaves the host.
	Identity *creds.Identity
}

// Request is one call. Every field is optional except Method and Path.
type Request struct {
	Method  string
	Path    string
	Query   url.Values
	Body    []byte
	IfMatch string
	// Accept defaults to `application/json`. Set it to DisplayMediaType to ask
	// for blocks.
	Accept string
	// Origin is sent only by the passkey and password routes, which require it to
	// equal `admin.public_url` exactly; a mismatched Origin would be rejected on
	// every other write, while a missing one is accepted.
	Origin string
}

// Response is a complete answer.
type Response struct {
	Status int
	Header http.Header
	Body   []byte
}

// OK reports a 2xx answer.
func (r *Response) OK() bool { return r.Status >= 200 && r.Status < 300 }

// ContentType is the media type without parameters, lower-cased.
func (r *Response) ContentType() string {
	raw := r.Header.Get("content-type")
	mediaType, _, _ := strings.Cut(raw, ";")
	return strings.ToLower(strings.TrimSpace(mediaType))
}

// Error turns a non-2xx answer into the failure the CLI reports. A JSON error
// body survives as the code and the message; anything else is `http_error`.
func (r *Response) Error() error {
	var document struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(r.Body, &document); err == nil && document.Error != "" {
		message := document.Message
		if message == "" {
			message = document.Error
		}
		// A server may echo the credential back in either field, so both are
		// treated as untrusted text.
		return &clierr.Error{Code: document.Error, Message: message, Exit: clierr.ExitFailed, FromServer: true}
	}
	return clierr.Failed("http_error", "server responded with HTTP %d", r.Status)
}

// Client is one endpoint plus one credential.
type Client struct {
	// Base is the normalized endpoint.
	Base *url.URL
	// Credential is what every request authenticates with.
	Credential *Credential
	// Timeout bounds one request.
	Timeout time.Duration
	// Supported lists the server protocol versions this client understands.
	Supported []int

	http *http.Client
}

// NewClient builds a client over a normalized endpoint.
func NewClient(base string, credential *Credential, timeout time.Duration, supported []int) (*Client, error) {
	parsed, err := url.Parse(base)
	if err != nil {
		return nil, clierr.Usage("invalid_endpoint", "endpoint must be an absolute http(s) URL")
	}
	if len(supported) == 0 {
		return nil, clierr.Failed("internal_error", "the client was built without a supported protocol version")
	}
	client := &Client{Base: parsed, Credential: credential, Timeout: timeout, Supported: supported}
	httpClient := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return errRedirect },
	}
	client.http = httpClient
	return client, nil
}

// Do performs one request. A transport failure and a protocol-version mismatch
// are the only errors it returns; an HTTP status of any value is an answer.
func (c *Client) Do(request *Request) (*Response, error) {
	target, err := wire.Resolve(c.Base.String(), request.Path)
	if err != nil {
		return nil, err
	}
	if len(request.Query) > 0 {
		query := target.Query()
		for key, values := range request.Query {
			for _, value := range values {
				query.Add(key, value)
			}
		}
		target.RawQuery = query.Encode()
	}
	var body io.Reader
	if request.Body != nil {
		body = bytes.NewReader(request.Body)
	}
	httpRequest, err := http.NewRequest(request.Method, target.String(), body)
	if err != nil {
		return nil, clierr.Usage("invalid_request", "the request could not be built: %s", err.Error())
	}
	headers := httpRequest.Header
	// A versioned User-Agent is the one thing the server can log to tell this
	// client apart from anything else that speaks HTTP to it.
	headers.Set("user-agent", "surowan-client/"+version.Value)
	if request.Accept == "" {
		headers.Set("accept", "application/json")
	} else {
		headers.Set("accept", request.Accept)
	}
	if request.Body != nil {
		headers.Set("content-type", "application/json")
	}
	if request.IfMatch != "" {
		headers.Set("if-match", request.IfMatch)
	}
	if request.Origin != "" {
		headers.Set("origin", request.Origin)
	}
	if err := c.sign(httpRequest, target, request.Body); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), c.Timeout)
	defer cancel()
	response, err := c.http.Do(httpRequest.WithContext(ctx))
	if err != nil {
		return nil, translateTransportError(err, c.Timeout)
	}
	defer func() { _ = response.Body.Close() }()
	// The version is checked before the body is read and before the status is
	// interpreted: a client that is too new for this server learns it from a 401
	// as well, and an incompatible server cannot fail as an oversized or a stalled
	// body first.
	if err := c.CheckProtocol(response.Header, response.StatusCode); err != nil {
		return &Response{Status: response.StatusCode, Header: response.Header}, err
	}
	payload, err := io.ReadAll(io.LimitReader(response.Body, MaxBodyBytes+1))
	if err != nil {
		return nil, translateTransportError(err, c.Timeout)
	}
	if len(payload) > MaxBodyBytes {
		return nil, clierr.Failed(
			"response_too_large",
			"the response exceeded %d bytes",
			MaxBodyBytes,
		)
	}
	return &Response{Status: response.StatusCode, Header: response.Header, Body: payload}, nil
}

// CheckProtocol refuses a server whose protocol version this client does not
// know. A newer server is the only case that tells the user to upgrade the
// client; a missing or older one means the endpoint is not a Surowan Admin API,
// or the server is older than the version mechanism. Nothing here contacts a
// second address: the version travels with the answer.
func (c *Client) CheckProtocol(header http.Header, status int) error {
	raw := strings.TrimSpace(header.Get(ProtocolVersionHeader))
	if raw == "" {
		return clierr.Failed(
			"server_protocol_missing",
			"the endpoint did not report a Surowan protocol version (HTTP %d). Either it is not a Surowan Admin API, or the server is older than protocol versions: check --endpoint, then upgrade Surowan.",
			status,
		)
	}
	version, err := strconv.Atoi(raw)
	if err != nil {
		return clierr.Failed(
			"server_protocol_invalid",
			"the server reported an unusable protocol version %q",
			raw,
		)
	}
	for _, supported := range c.Supported {
		if supported == version {
			return nil
		}
	}
	newest := c.Supported[0]
	for _, supported := range c.Supported {
		if supported > newest {
			newest = supported
		}
	}
	if version > newest {
		return clierr.Failed(
			"server_protocol_newer",
			"the server speaks protocol version %d, but this client supports up to %d. Upgrade surowan-client: releases are tagged surowan-client-v* at %s",
			version,
			newest,
			ReleasesURL,
		)
	}
	return clierr.Failed(
		"server_protocol_older",
		"the server speaks protocol version %d, which this client no longer supports (it needs %s). Upgrade Surowan.",
		version,
		supportedList(c.Supported),
	)
}

func supportedList(supported []int) string {
	parts := make([]string, 0, len(supported))
	for _, version := range supported {
		parts = append(parts, strconv.Itoa(version))
	}
	return strings.Join(parts, ", ")
}

// sign authenticates the request. A signer covers the exact bytes that will be
// sent, so a JSON body and an empty GET body both sign what the server digests.
func (c *Client) sign(request *http.Request, target *url.URL, body []byte) error {
	credential := c.Credential
	if credential == nil {
		return nil
	}
	switch credential.Kind {
	case "api_key":
		request.Header.Set("authorization", "Bearer "+credential.APIKey)
		return nil
	case "client_signature":
		if credential.Identity == nil {
			return clierr.Usage(
				"missing_client_key",
				"a saved client credential needs its paired key file; run surowan-client auth init",
			)
		}
		digest := sha256.Sum256(body)
		material := SignatureMaterial{
			InstanceID: credential.InstanceID,
			ClientID:   credential.ClientID,
			Method:     request.Method,
			Target:     wire.SigningTarget(target, c.Base),
			Timestamp:  strconv.FormatInt(time.Now().Unix(), 10),
			Nonce:      nonce(),
			BodyDigest: base64.RawURLEncoding.EncodeToString(digest[:]),
		}
		signature := credential.Identity.Sign(CanonicalSignatureString(material))
		request.Header.Set(
			"authorization",
			FormatSignatureAuthorization(credential.ClientID, material.Timestamp, material.Nonce, signature),
		)
		return nil
	default:
		return clierr.Usage("invalid_credential", "unknown credential kind %q", credential.Kind)
	}
}

func nonce() string {
	buffer := make([]byte, 16)
	if _, err := rand.Read(buffer); err != nil {
		// A repeated nonce would be refused as a replay, so a failure here is
		// louder than a silently predictable value would be.
		panic("surowan-client: the system random source failed")
	}
	return base64.RawURLEncoding.EncodeToString(buffer)
}

// errRedirect marks the one redirect the client will not follow.
var errRedirect = errors.New("redirect not followed")

func translateTransportError(err error, timeout time.Duration) error {
	if errors.Is(err, errRedirect) {
		return clierr.Failed("redirect_not_allowed", "the server attempted a redirect; redirects are not followed")
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return clierr.Failed(
			"timeout",
			"request timed out after %dms; it was not retried",
			timeout.Milliseconds(),
		)
	}
	var netError interface{ Timeout() bool }
	if errors.As(err, &netError) && netError.Timeout() {
		return clierr.Failed(
			"timeout",
			"request timed out after %dms; it was not retried",
			timeout.Milliseconds(),
		)
	}
	return clierr.Failed(
		"network_error",
		"the request failed before a response arrived; it was not retried: %s",
		redactTransportMessage(err),
	)
}

// redactTransportMessage keeps a URL with embedded credentials out of a message
// the operator may paste into a bug report.
func redactTransportMessage(err error) string {
	message := err.Error()
	if at := strings.LastIndex(message, "@"); at >= 0 {
		if scheme := strings.Index(message, "://"); scheme >= 0 && scheme < at {
			return message[:scheme+3] + "[redacted]@" + message[at+1:]
		}
	}
	return message
}

// ParseTimeout turns `--timeout-ms` into a duration, or nil when the caller
// omitted it.
func ParseTimeout(raw string) (time.Duration, error) {
	if raw == "" {
		return DefaultTimeoutMS * time.Millisecond, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 || value > MaxTimeoutMS {
		return 0, clierr.Usage(
			"invalid_timeout",
			"timeout must be an integer between 1 and %d ms",
			MaxTimeoutMS,
		)
	}
	return time.Duration(value) * time.Millisecond, nil
}

// ProtocolVersions is the list this build supports.
var ProtocolVersions = []int{1}

// ProtocolVersionList renders that list as text, for the help footer.
func ProtocolVersionList() string { return supportedList(ProtocolVersions) }

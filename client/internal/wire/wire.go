// Package wire holds the shapes the server and the client must agree on before
// anything else does: the endpoint grammar, the request path, and the id and
// instance patterns the server issues. They live in one place so the credential
// file, the signature canonical string and the request builder cannot drift
// apart.
package wire

import (
	"net/netip"
	"net/url"
	"regexp"
	"strings"

	"github.com/tuuject/surowan/client/internal/clierr"
)

// ClientIDPattern is a positive signed 64-bit id in decimal text. Ids never
// travel as numbers, so a snowflake keeps every digit.
var ClientIDPattern = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)

// InstanceIDPattern is the instance a paired client is bound to.
var InstanceIDPattern = regexp.MustCompile(`^ins_[A-Za-z0-9_-]{22}$`)

// PublicKeyPattern is a raw 32-byte Ed25519 public key, base64url without padding.
var PublicKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

// ParseEndpoint validates a base URL and returns its normalized form. Plaintext
// http is only accepted on loopback: the credential travels in a header and must
// not cross the network unencrypted. URL credentials are refused so a key can
// never be smuggled through a URL.
func ParseEndpoint(raw string) (string, error) {
	text := strings.TrimSpace(raw)
	parsed, err := url.Parse(text)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "", clierr.Usage("invalid_endpoint", "endpoint must be an absolute http(s) URL")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", clierr.Usage("invalid_endpoint", "endpoint must use http or https")
	}
	if parsed.User != nil {
		return "", clierr.Usage("invalid_endpoint", "endpoint must not contain URL credentials")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", clierr.Usage("invalid_endpoint", "endpoint must not contain a query string or fragment")
	}
	if parsed.Scheme == "http" && !IsLoopbackHost(parsed.Hostname()) {
		return "", clierr.Usage("insecure_endpoint", "plaintext http is only allowed for loopback endpoints; use https")
	}
	// The saved credential is compared against this string, so every spelling of
	// one endpoint has to normalize to the same text: scheme and host are
	// case-insensitive, and the default port is implied.
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Hostname())
	port := parsed.Port()
	if (parsed.Scheme == "https" && port == "443") || (parsed.Scheme == "http" && port == "80") {
		port = ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	parsed.Host = host
	if port != "" {
		parsed.Host += ":" + port
	}
	// A base path without a trailing slash would be joined with the request path
	// by truncation, so `https://host/proxy` would lose `proxy`.
	if !strings.HasSuffix(parsed.Path, "/") {
		parsed.Path += "/"
	}
	parsed.RawPath = ""
	return parsed.String(), nil
}

// IsLoopbackHost reports a host that never leaves this machine. The check is
// the address's own, not a shape: `127.0.0.999` is not a loopback address and
// must not be granted the plaintext exception.
func IsLoopbackHost(host string) bool {
	host = strings.TrimPrefix(strings.TrimSuffix(host, "]"), "[")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	address, err := netip.ParseAddr(host)
	return err == nil && address.IsLoopback()
}

// EscapePath returns the path exactly as it travels on the request line.
//
// A percent escape the caller wrote survives verbatim, so a model id such as
// `openai%2Fgpt-4o` keeps addressing the same row. Everything a URL may not carry
// — a space, a non-ASCII byte, a control character, a fragment delimiter, a
// backslash the server would read as a separator — is percent-encoded here, so
// the request line, the catalog query and the signed target all name one path.
func EscapePath(raw string) (string, error) {
	if raw == "" {
		return "", clierr.Usage("invalid_path", "path is required, for example /api/invocations")
	}
	var builder strings.Builder
	builder.Grow(len(raw))
	for index := 0; index < len(raw); index++ {
		character := raw[index]
		if character == '%' {
			if index+2 < len(raw) && isHexDigit(raw[index+1]) && isHexDigit(raw[index+2]) {
				builder.WriteString(raw[index : index+3])
				index += 2
				continue
			}
			// A percent that is not an escape would be read as one by the server;
			// the literal character has to travel encoded.
			builder.WriteString("%25")
			continue
		}
		if pathLiteral(character) {
			builder.WriteByte(character)
			continue
		}
		builder.WriteString(percentEncode(character))
	}
	return builder.String(), nil
}

// pathLiteral reports whether a byte may travel unescaped in a request path.
//
// It is the set the server's own URL parser keeps as it arrived: no control
// character, no space, no non-ASCII byte, and none of the delimiters a URL reads
// as structure. A backslash is escaped because the parser treats it as a path
// separator, which would change which segment a value belongs to.
func pathLiteral(character byte) bool {
	if character <= 0x20 || character >= 0x7f {
		return false
	}
	switch character {
	case '"', '#', '<', '>', '?', '`', '{', '}', '\\':
		return false
	}
	return true
}

func isHexDigit(character byte) bool {
	return '0' <= character && character <= '9' || 'a' <= character && character <= 'f' || 'A' <= character && character <= 'F'
}

func percentEncode(character byte) string {
	const digits = "0123456789ABCDEF"
	return string([]byte{'%', digits[character>>4], digits[character&0x0f]})
}

// CheckSegments refuses a path whose segments the client must not send.
//
// A `.` or `..` segment is resolved by the server's URL parser before routing, so
// the request that arrives would not be the request the catalog was asked about.
// An empty segment is not a value any route names. Both are refused here rather
// than normalized, because the caller asked for a path and silently changing it
// is worse than failing.
func CheckSegments(escaped string) error {
	segments := strings.Split(escaped, "/")
	for index, segment := range segments {
		if index == 0 {
			// The path starts with a separator, so the first element is empty by
			// construction.
			continue
		}
		if segment == "" {
			return clierr.Usage("invalid_path", "path must not contain an empty segment: %s", escaped)
		}
		decoded, err := url.PathUnescape(segment)
		if err != nil {
			return clierr.Usage("invalid_path", "path segment %q is not a valid escape", segment)
		}
		if decoded == "." || decoded == ".." {
			return clierr.Usage("invalid_path", "path must not contain a %q segment: %s", decoded, escaped)
		}
	}
	return nil
}

// Resolve builds the absolute request URL. `escaped` is what `EscapePath`
// produced and goes into the request line unchanged.
//
// The path is joined as text rather than resolved as a reference: resolving would
// collapse dot segments, and the server routes on the request line it receives.
func Resolve(base, escaped string) (*url.URL, error) {
	parsed, err := url.Parse(base)
	if err != nil {
		return nil, clierr.Usage("invalid_endpoint", "endpoint must be an absolute http(s) URL")
	}
	if !strings.HasPrefix(escaped, "/") {
		escaped = "/" + escaped
	}
	target, err := url.Parse(strings.TrimSuffix(parsed.String(), "/") + escaped)
	if err != nil {
		return nil, clierr.Usage("invalid_path", "path is not a valid request path: %s", err.Error())
	}
	return target, nil
}

// SigningTarget is the target the server signs: the path from `/api/…` exactly
// as it travelled, plus the query string as sent.
//
// It is the escaped form, because the server verifies against the pathname of the
// request line it received, not the decoded text. A base path is dropped, because
// a reverse proxy that owns it strips it before the request reaches the server,
// so a signature naming it would never verify.
func SigningTarget(request, base *url.URL) string {
	escaped := request.EscapedPath()
	baseEscaped := base.EscapedPath()
	if baseEscaped != "" && baseEscaped != "/" && strings.HasPrefix(escaped, baseEscaped) {
		escaped = "/" + strings.TrimPrefix(escaped, baseEscaped)
	}
	if request.RawQuery == "" {
		return escaped
	}
	return escaped + "?" + request.RawQuery
}

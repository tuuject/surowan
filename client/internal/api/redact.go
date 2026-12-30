package api

import (
	"encoding/json"
	"strings"
)

// The credential must never appear in output, even if a server echoes it back.
// Two forms matter: a whole-text replacement for plain output, and a rewrite of
// the JSON string tokens for output that has to stay byte-for-byte the server's
// document.

// Secrets is the set of strings that must never be printed: the API key, the
// private key PEM, and anything the caller passed as a key.
type Secrets struct {
	values []string
}

// NewSecrets collects the non-empty values it is given.
func NewSecrets(values ...string) *Secrets {
	secrets := &Secrets{}
	for _, value := range values {
		secrets.Add(value)
	}
	return secrets
}

// Add remembers one more secret. Empty strings are ignored, so a caller without
// an API key does not redact every empty string in the output.
func (s *Secrets) Add(value string) {
	if value == "" {
		return
	}
	for _, existing := range s.values {
		if existing == value {
			return
		}
	}
	s.values = append(s.values, value)
}

// Redact replaces every occurrence, escaped form first: inside a JSON document
// that is the form actually written, and an escaped match cannot cut through a
// structural quote.
func (s *Secrets) Redact(text string) string {
	if s == nil {
		return text
	}
	for _, secret := range s.values {
		escaped, err := json.Marshal(secret)
		if err == nil {
			// Trim the surrounding quotes the marshaller adds.
			if inner := string(escaped[1 : len(escaped)-1]); inner != secret {
				text = strings.ReplaceAll(text, inner, "[redacted]")
			}
		}
		text = strings.ReplaceAll(text, secret, "[redacted]")
	}
	return text
}

// RedactJSON rewrites only the string tokens that carry a secret, so a document
// with no credential in it comes back byte for byte: field order, number
// formatting and whitespace are never re-encoded.
//
// Every token is decoded rather than matched as text, because a valid JSON
// document may spell a secret with escapes (`\u0070` for `p`) that a substring
// search cannot see. A token that does not change is copied verbatim.
func (s *Secrets) RedactJSON(text []byte) []byte {
	if s == nil || len(s.values) == 0 {
		return text
	}
	// A body that is not JSON has no string tokens to rewrite, so the only safe
	// thing is a whole-text replacement; leaving it alone would print the secret.
	if !json.Valid(text) {
		return []byte(s.Redact(string(text)))
	}
	out := make([]byte, 0, len(text))
	for index := 0; index < len(text); {
		if text[index] != '"' {
			out = append(out, text[index])
			index++
			continue
		}
		end := tokenEnd(text, index)
		token := text[index:end]
		var decoded string
		if err := json.Unmarshal(token, &decoded); err != nil {
			out = append(out, token...)
			index = end
			continue
		}
		redacted := s.Redact(decoded)
		if redacted == decoded {
			out = append(out, token...)
		} else {
			encoded, err := json.Marshal(redacted)
			if err != nil {
				out = append(out, token...)
			} else {
				out = append(out, encoded...)
			}
		}
		index = end
	}
	return out
}

// presentIn reports whether any secret, raw or JSON-escaped, appears in text.
func (s *Secrets) presentIn(text []byte) bool {
	for _, secret := range s.values {
		if strings.Contains(string(text), secret) {
			return true
		}
		escaped, err := json.Marshal(secret)
		if err == nil && len(escaped) > 2 && strings.Contains(string(text), string(escaped[1:len(escaped)-1])) {
			return true
		}
	}
	return false
}

// tokenEnd is the index just past the string token that starts at `start`.
func tokenEnd(text []byte, start int) int {
	for index := start + 1; index < len(text); index++ {
		switch text[index] {
		case '\\':
			index++
		case '"':
			return index + 1
		}
	}
	return len(text)
}

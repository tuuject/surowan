package api

import (
	"bytes"
	"testing"
)

// The escaped form inside a JSON document is replaced too, and it comes first.
func TestRedact(t *testing.T) {
	secrets := NewSecrets("pwk_plain", `key"with quote`)
	if got := secrets.Redact("the key is pwk_plain, done"); got != "the key is [redacted], done" {
		t.Fatalf("redact = %q", got)
	}
	if got := secrets.Redact(`{"key":"pwk_plain"}`); got != `{"key":"[redacted]"}` {
		t.Fatalf("redact json = %q", got)
	}
	// Inside a JSON document the secret with a quote appears escaped.
	if got := secrets.Redact(`{"key":"key\"with quote"}`); got != `{"key":"[redacted]"}` {
		t.Fatalf("redact escaped = %q", got)
	}
	if got := NewSecrets("").Redact("nothing to hide"); got != "nothing to hide" {
		t.Fatalf("an empty secret changed the text: %q", got)
	}
}

// `--json` output must be the server's bytes. Only a token that carries a
// credential is rewritten, so a body without one comes back identical: no
// re-encoding, so no number loses precision and no field changes order.
func TestRedactJSONLeavesACleanBodyAlone(t *testing.T) {
	secrets := NewSecrets("pwk_secret")
	body := []byte(`{"id":"9007199254740993","big":12345678901234567890,"b":1,"a":2,"s":"xé"}`)
	if got := secrets.RedactJSON(body); !bytes.Equal(got, body) {
		t.Fatalf("a clean body was rewritten:\n got %s\nwant %s", got, body)
	}
}

func TestRedactJSONRewritesOnlyTheTokenCarryingTheSecret(t *testing.T) {
	secrets := NewSecrets("pwk_secret")
	body := []byte(`{"a":1,"key":"pwk_secret","b":[1,2,{"deep":"pwk_secret"}]}`)
	want := []byte(`{"a":1,"key":"[redacted]","b":[1,2,{"deep":"[redacted]"}]}`)
	if got := secrets.RedactJSON(body); !bytes.Equal(got, want) {
		t.Fatalf("redact json = %s, want %s", got, want)
	}
}

// A secret that appears escaped must still be found inside a token.
func TestRedactJSONFindsAnEscapedSecret(t *testing.T) {
	secrets := NewSecrets("quote\"inside")
	body := []byte(`{"key":"quote\"inside"}`)
	if got := secrets.RedactJSON(body); !bytes.Equal(got, []byte(`{"key":"[redacted]"}`)) {
		t.Fatalf("redact json = %s", got)
	}
}

func TestRedactJSONSurvivesAStringThatIsNotJSON(t *testing.T) {
	secrets := NewSecrets("pwk_secret")
	body := []byte(`not json at all pwk_secret`)
	if got := secrets.RedactJSON(body); !bytes.Equal(got, []byte(`not json at all [redacted]`)) {
		t.Fatalf("redact json = %s", got)
	}
}

// A secret appearing as a structural quote must not cut the document apart.
func TestRedactJSONWithAQuoteOnlySecret(t *testing.T) {
	secrets := NewSecrets(`"`)
	body := []byte(`{"a":"x"}`)
	got := secrets.RedactJSON(body)
	if !bytes.Equal(got, []byte(`{"a":"x"}`)) {
		// A lone quote is not redacted inside a document: rewriting structural
		// quotes would be worse than leaving the text alone.
		t.Fatalf("a quote-only secret broke the document: %s", got)
	}
}

/**
 * A valid JSON document may spell a secret with escapes, which a substring search
 * cannot see: `\u0070` is `p`.
 */
func TestRedactJSONFindsAUicodeEscapedSecret(t *testing.T) {
	secrets := NewSecrets("pwk_secret")
	body := []byte(`{"key":"\u0070wk_secret","other":"pwk_secret"}`)
	want := []byte(`{"key":"[redacted]","other":"[redacted]"}`)
	if got := secrets.RedactJSON(body); !bytes.Equal(got, want) {
		t.Fatalf("redact json = %s, want %s", got, want)
	}
}

/** Every token is decoded, so a document with no secret is still byte-identical. */
func TestRedactJSONKeepsAnEscapedButCleanToken(t *testing.T) {
	secrets := NewSecrets("pwk_secret")
	body := []byte(`{"a":"\u0070lain","b":"tab\there","c":1}`)
	if got := secrets.RedactJSON(body); !bytes.Equal(got, body) {
		t.Fatalf("a clean body was rewritten: %s", got)
	}
}

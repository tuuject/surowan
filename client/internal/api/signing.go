package api

import "strings"

// The wire format a paired client and the Admin API share, rebuilt here from
// the TypeScript implementation in `packages/admin-surface/src/signing.ts`. The
// layout is pinned by the shared test vectors in `client/testdata/`, which both
// implementations read, so a change on either side fails a test instead of
// producing a signature the server rejects.

const (
	// SignatureScheme is the `Authorization` scheme name.
	SignatureScheme = "Surowan-Signature"
	// SignatureVersion is the parameter version the header carries.
	SignatureVersion = "1"
	// SignatureCanonicalPrefix is the first line of the canonical request string.
	SignatureCanonicalPrefix = "SUROWAN-SIGNATURE-V1"
	// PairingProofPrefix is the first line of the pairing claim proof.
	PairingProofPrefix = "SUROWAN-PAIRING-CLAIM-V1"
)

// SignatureMaterial is everything the canonical string binds. Every field is
// the exact text that travels, so neither side has to guess an encoding.
type SignatureMaterial struct {
	InstanceID string
	ClientID   string
	Method     string
	// Target is the path from `/api/…` plus the query string as sent.
	Target string
	// Timestamp is Unix seconds as decimal text.
	Timestamp string
	Nonce     string
	// BodyDigest is base64url(sha256(raw body bytes)); an empty body has a digest too.
	BodyDigest string
}

// CanonicalSignatureString joins the material with newlines, in the only order
// the server accepts.
func CanonicalSignatureString(m SignatureMaterial) string {
	return strings.Join([]string{
		SignatureCanonicalPrefix,
		m.InstanceID,
		m.ClientID,
		strings.ToUpper(m.Method),
		m.Target,
		m.Timestamp,
		m.Nonce,
		m.BodyDigest,
	}, "\n")
}

// PairingProofString is what the claiming client signs with the very key it
// wants registered, so a stolen pairing code alone cannot bind an attacker's key.
func PairingProofString(codeDigest, publicKey string) string {
	return strings.Join([]string{PairingProofPrefix, codeDigest, publicKey}, "\n")
}

// FormatSignatureAuthorization is the header value. Fixed parameter order and
// separators: the server's parser accepts nothing else.
func FormatSignatureAuthorization(clientID, timestamp, nonce, signature string) string {
	return SignatureScheme + " v=" + SignatureVersion + ",client=" + clientID + ",ts=" + timestamp + ",nonce=" + nonce + ",sig=" + signature
}

package creds

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"os"

	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/wire"
)

// The client half of the pairing identity: an Ed25519 private key that never
// leaves this machine, plus the public key and fingerprint derived from it on
// demand.
//
// The private key is stored as a PKCS#8 PEM with the same file posture as the
// credential file, is never printed, never accepted from argv or the
// environment, and there is deliberately no export command. Only signatures
// (and the public key) travel to the server.

// The client half of the pairing identity: an Ed25519 private key that never
// leaves this machine, plus the public key and fingerprint derived from it on
// demand.
//
// The private key is stored as a PKCS#8 PEM with the same file posture as the
// credential file, is never printed, never accepted from argv or the
// environment, and there is deliberately no export command. Only signatures
// (and the public key) travel to the server.

var (
	// ErrInvalidClientKey is the one fixed failure for a stored key that cannot
	// be used. Every cause collapses into it: the PEM text must never reach a
	// message, and a parser error can quote it.
	ErrInvalidClientKey = "invalid_client_key"

	keyFileKind = fileKind{invalidCode: ErrInvalidClientKey, writeErrorCode: "client_key_write_failed", label: "client key file"}
)

// Identity is a paired client's key pair. The private half is never serialized
// anywhere but the PEM file.
type Identity struct {
	privateKey ed25519.PrivateKey
	// PublicKey is the raw 32-byte key, base64url without padding, which is what
	// the claim request and the fingerprint use.
	PublicKey string
	// Fingerprint is `SHA256:` plus base64url(sha256(raw public key)).
	Fingerprint string
}

// EnsureIdentity creates the key when it is missing and leaves an existing one
// untouched, so a re-run cannot silently orphan a paired client. `created` says
// which happened.
func EnsureIdentity(path string) (*Identity, bool, error) {
	existing, err := ReadIdentity(path)
	if err != nil || existing != nil {
		return existing, false, err
	}
	_, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, false, clierr.Failed("client_key_generation_failed", "the client key could not be generated")
	}
	der, err := x509.MarshalPKCS8PrivateKey(privateKey)
	if err != nil {
		return nil, false, clierr.Failed("client_key_generation_failed", "the client key could not be encoded")
	}
	text := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	if len(text) > MaxKeyFileBytes {
		return nil, false, clierr.Failed(
			"client_key_too_large",
			"client key file must not exceed %d bytes",
			MaxKeyFileBytes,
		)
	}
	created, err := createPrivateFile(path, text, keyFileKind)
	if err != nil {
		return nil, false, err
	}
	if created {
		identity, err := deriveIdentity(text, path)
		return identity, true, err
	}
	// A concurrent `auth pair` published its own key first. The loser adopts the
	// winner's key rather than pairing a key that is no longer on disk.
	winner, err := ReadIdentity(path)
	if err != nil {
		return nil, false, err
	}
	if winner == nil {
		return nil, false, clierr.Usage(
			ErrInvalidClientKey,
			"client key file appeared and vanished while pairing: %s",
			path,
		)
	}
	return winner, false, nil
}

// ReadIdentity returns the stored identity, or nil when there is none yet.
func ReadIdentity(path string) (*Identity, error) {
	text, err := readPrivateFile(path, keyFileKind, MaxKeyFileBytes)
	if err != nil || text == nil {
		return nil, err
	}
	return deriveIdentity(*text, path)
}

// IdentityExists reports whether a key file is stored, damaged or not.
func IdentityExists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// RemoveIdentity deletes the private key. The server-side client is unaffected.
func RemoveIdentity(path string) (bool, error) {
	return removePrivateFile(path)
}

// SecretText returns the stored PEM. It exists for one purpose: the caller adds
// it to the redaction set, so an error that quotes the key cannot print it. It
// is never written anywhere and never shown.
func (i *Identity) SecretText() string {
	der, err := x509.MarshalPKCS8PrivateKey(i.privateKey)
	if err != nil {
		return ""
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

// Sign signs a canonical string with the stored key; the only place the key
// signs anything. Ed25519 signs the message as given, which is what the server
// verifies.
func (i *Identity) Sign(message string) string {
	return base64.RawURLEncoding.EncodeToString(ed25519.Sign(i.privateKey, []byte(message)))
}

// SHA256Base64URL is the digest form the pairing proof binds.
func SHA256Base64URL(text string) string {
	sum := sha256.Sum256([]byte(text))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// PublicKeyFingerprint is `SHA256:` plus base64url(sha256(raw public key)), the
// form the server reports and a user can compare out loud.
func PublicKeyFingerprint(publicKey string) (string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(publicKey)
	if err != nil {
		return "", clierr.Usage("invalid_public_key", "public key is not base64url")
	}
	sum := sha256.Sum256(raw)
	return "SHA256:" + base64.RawURLEncoding.EncodeToString(sum[:]), nil
}

// deriveIdentity parses the stored PEM. Any failure — unparsable PEM, a
// non-Ed25519 key, a public half that is not the raw 32 bytes — collapses into
// the fixed error.
func deriveIdentity(text, path string) (*Identity, error) {
	fail := func() (*Identity, error) {
		return nil, clierr.Usage(
			ErrInvalidClientKey,
			"client key file is not an Ed25519 PKCS#8 private key and could not be used: %s",
			path,
		)
	}
	block, _ := pem.Decode([]byte(text))
	if block == nil {
		return fail()
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return fail()
	}
	privateKey, ok := parsed.(ed25519.PrivateKey)
	if !ok || len(privateKey) != ed25519.PrivateKeySize {
		return fail()
	}
	publicKey := privateKey.Public().(ed25519.PublicKey)
	if len(publicKey) != ed25519.PublicKeySize {
		return fail()
	}
	encoded := base64.RawURLEncoding.EncodeToString(publicKey)
	if !wire.PublicKeyPattern.MatchString(encoded) {
		return fail()
	}
	fingerprint, err := PublicKeyFingerprint(encoded)
	if err != nil {
		return fail()
	}
	return &Identity{privateKey: privateKey, PublicKey: encoded, Fingerprint: fingerprint}, nil
}

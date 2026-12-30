package creds

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/tuuject/surowan/client/internal/clierr"
)

// The paired-client identity must reproduce the TypeScript implementation's
// signatures byte for byte: Ed25519 is deterministic, so the shared vectors
// pin the key parsing, the fingerprint and the signature itself.
func TestIdentityReproducesTheSharedVectors(t *testing.T) {
	vectors := readVectorFile(t)
	path := filepath.Join(privateDir(t), "client-key.pem")
	if err := os.WriteFile(path, []byte(vectors.Signing.PrivateKeyPEM), 0o600); err != nil {
		t.Fatalf("write the test key: %v", err)
	}
	identity, err := ReadIdentity(path)
	if err != nil {
		t.Fatalf("read the test key: %v", err)
	}
	if identity == nil {
		t.Fatal("the test key was not read")
	}
	if identity.PublicKey != vectors.Signing.PublicKey {
		t.Fatalf("public key = %q, the vectors say %q", identity.PublicKey, vectors.Signing.PublicKey)
	}
	if identity.Fingerprint != vectors.Signing.Fingerprint {
		t.Fatalf("fingerprint = %q, the vectors say %q", identity.Fingerprint, vectors.Signing.Fingerprint)
	}
	for _, message := range vectors.Signing.Messages {
		if got := identity.Sign(message.Message); got != message.Signature {
			t.Fatalf("signature of %q = %q, the vectors say %q", message.Message, got, message.Signature)
		}
	}
}

// The same signature the authorization header carries, over the vectors' own canonical strings.
func TestIdentitySignsTheVectorCanonicalStrings(t *testing.T) {
	vectors := readVectorFile(t)
	path := filepath.Join(privateDir(t), "client-key.pem")
	if err := os.WriteFile(path, []byte(vectors.Signing.PrivateKeyPEM), 0o600); err != nil {
		t.Fatalf("write the test key: %v", err)
	}
	identity, err := ReadIdentity(path)
	if err != nil || identity == nil {
		t.Fatalf("read the test key: %v", err)
	}
	for _, testCase := range vectors.CanonicalSignature {
		if identity.Sign(testCase.Canonical) != testCase.Signature {
			t.Fatalf("%s: signature does not match the vectors", testCase.Name)
		}
	}
}

// EnsureIdentity creates a private key once and adopts the existing one after.
func TestEnsureIdentityCreatesOnce(t *testing.T) {
	path := filepath.Join(privateDir(t), "client-key.pem")
	identity, created, err := EnsureIdentity(path)
	if err != nil {
		t.Fatalf("ensure identity: %v", err)
	}
	if !created {
		t.Fatal("the first call should have created the key")
	}
	if identity.Fingerprint == "" {
		t.Fatal("a created identity has no fingerprint")
	}
	again, created, err := EnsureIdentity(path)
	if err != nil {
		t.Fatalf("ensure identity again: %v", err)
	}
	if created {
		t.Fatal("the second call must not replace the key")
	}
	if again.Fingerprint != identity.Fingerprint {
		t.Fatalf("the key changed: %q then %q", identity.Fingerprint, again.Fingerprint)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Lstat(path)
		if err != nil {
			t.Fatalf("stat the key: %v", err)
		}
		if info.Mode().Perm()&0o077 != 0 {
			t.Fatalf("the key file permissions are %o; group and other must not reach it", info.Mode().Perm())
		}
	}
	// The private half must never be part of the identity's printable form.
	if text := identity.SecretText(); text == "" {
		t.Fatal("the redaction text is empty")
	}
}

// A key file that is not an Ed25519 PKCS#8 private key is refused with one code.
func TestReadIdentityRefusesAnUnusableKey(t *testing.T) {
	for name, content := range map[string]string{
		"not a pem":      "definitely not a key",
		"wrong key type": "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n",
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(privateDir(t), "client-key.pem")
			if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
				t.Fatalf("write the file: %v", err)
			}
			_, err := ReadIdentity(path)
			if err == nil {
				t.Fatal("an unusable key file was accepted")
			}
			var coded *clierr.Error
			if !errors.As(err, &coded) || coded.Code != ErrInvalidClientKey {
				t.Fatalf("error = %v, want the %s code", err, ErrInvalidClientKey)
			}
			if strings.Contains(err.Error(), "-----BEGIN") {
				t.Fatalf("the error quotes the key material: %v", err)
			}
		})
	}
}

// A key file the group can read is refused rather than used.
func TestReadIdentityRefusesAPermissiveKeyFile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows access control is not expressed by mode bits")
	}
	path := filepath.Join(privateDir(t), "client-key.pem")
	if err := os.WriteFile(path, []byte("anything"), 0o644); err != nil {
		t.Fatalf("write the file: %v", err)
	}
	if _, err := ReadIdentity(path); err == nil {
		t.Fatal("a group-readable key file was accepted")
	}
}

func TestRemoveIdentity(t *testing.T) {
	path := filepath.Join(privateDir(t), "client-key.pem")
	removed, err := RemoveIdentity(path)
	if err != nil || removed {
		t.Fatalf("removing a missing key = %v, %v", removed, err)
	}
	if _, _, err := EnsureIdentity(path); err != nil {
		t.Fatalf("ensure identity: %v", err)
	}
	removed, err = RemoveIdentity(path)
	if err != nil || !removed {
		t.Fatalf("removing the key = %v, %v", removed, err)
	}
	if IdentityExists(path) {
		t.Fatal("the key is still there")
	}
}

// vectorFile mirrors the JSON the TypeScript generator writes.
type vectorFile struct {
	CanonicalSignature []struct {
		Name     string `json:"name"`
		Material struct {
			ClientID  string `json:"clientId"`
			Timestamp string `json:"timestamp"`
			Nonce     string `json:"nonce"`
		} `json:"material"`
		Canonical string `json:"canonical"`
		Signature string `json:"signature"`
	} `json:"canonicalSignature"`
	Signing struct {
		PrivateKeyPEM string `json:"privateKeyPem"`
		PublicKey     string `json:"publicKey"`
		Fingerprint   string `json:"fingerprint"`
		Messages      []struct {
			Message   string `json:"message"`
			Signature string `json:"signature"`
		} `json:"messages"`
	} `json:"signing"`
}

func readVectorFile(t *testing.T) vectorFile {
	t.Helper()
	payload, err := os.ReadFile(filepath.Join("..", "..", "testdata", "signature-vectors.json"))
	if err != nil {
		t.Fatalf("read the shared vectors: %v", err)
	}
	var vectors vectorFile
	if err := json.Unmarshal(payload, &vectors); err != nil {
		t.Fatalf("parse the shared vectors: %v", err)
	}
	return vectors
}

// privateDir is a directory whose permissions the private-file rules accept.
// `t.TempDir` follows the umask, and these tests are about a directory that group
// and other cannot reach.
func privateDir(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "conf")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatalf("make a private directory: %v", err)
	}
	return dir
}

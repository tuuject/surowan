package api_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/tuuject/surowan/client/internal/api"
	"github.com/tuuject/surowan/client/internal/creds"
)

// The authorization header, end to end, against the shared vectors: the header
// the server parses has to be exactly the one the TypeScript implementation
// builds, parameter order and separators included.
func TestAuthorizationHeaderMatchesTheSharedVectors(t *testing.T) {
	payload, err := os.ReadFile(filepath.Join("..", "..", "testdata", "signature-vectors.json"))
	if err != nil {
		t.Fatalf("read the shared vectors: %v", err)
	}
	var vectors struct {
		CanonicalSignature []struct {
			Name          string `json:"name"`
			Canonical     string `json:"canonical"`
			Signature     string `json:"signature"`
			Authorization string `json:"authorization"`
			Material      struct {
				ClientID  string `json:"clientId"`
				Timestamp string `json:"timestamp"`
				Nonce     string `json:"nonce"`
			} `json:"material"`
		} `json:"canonicalSignature"`
		Signing struct {
			PrivateKeyPEM string `json:"privateKeyPem"`
		} `json:"signing"`
	}
	if err := json.Unmarshal(payload, &vectors); err != nil {
		t.Fatalf("parse the shared vectors: %v", err)
	}
	dir := filepath.Join(t.TempDir(), "conf")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatalf("make a private directory: %v", err)
	}
	path := filepath.Join(dir, "client-key.pem")
	if err := os.WriteFile(path, []byte(vectors.Signing.PrivateKeyPEM), 0o600); err != nil {
		t.Fatalf("write the test key: %v", err)
	}
	identity, err := creds.ReadIdentity(path)
	if err != nil || identity == nil {
		t.Fatalf("read the test key: %v", err)
	}
	for _, testCase := range vectors.CanonicalSignature {
		t.Run(testCase.Name, func(t *testing.T) {
			if signature := identity.Sign(testCase.Canonical); signature != testCase.Signature {
				t.Fatalf("signature = %q, the vectors say %q", signature, testCase.Signature)
			}
			header := api.FormatSignatureAuthorization(
				testCase.Material.ClientID,
				testCase.Material.Timestamp,
				testCase.Material.Nonce,
				testCase.Signature,
			)
			if header != testCase.Authorization {
				t.Fatalf("header = %q, the vectors say %q", header, testCase.Authorization)
			}
		})
	}
}

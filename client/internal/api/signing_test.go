package api

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// The shared vectors in `client/testdata/signature-vectors.json` are produced by
// the TypeScript implementation the server verifies with. Reading them here is
// what keeps a Go refactor from producing a signature the server rejects while
// every Go test still passes.

type vectorMaterial struct {
	InstanceID string `json:"instanceId"`
	ClientID   string `json:"clientId"`
	Method     string `json:"method"`
	Target     string `json:"target"`
	Timestamp  string `json:"timestamp"`
	Nonce      string `json:"nonce"`
	BodyDigest string `json:"bodyDigest"`
	Body       string `json:"body"`
}

type vectorFile struct {
	CanonicalSignature []struct {
		Name          string         `json:"name"`
		Material      vectorMaterial `json:"material"`
		Canonical     string         `json:"canonical"`
		Authorization string         `json:"authorization"`
	} `json:"canonicalSignature"`
	PairingProof []struct {
		Name       string `json:"name"`
		Code       string `json:"code"`
		CodeDigest string `json:"codeDigest"`
		PublicKey  string `json:"publicKey"`
		Canonical  string `json:"canonical"`
	} `json:"pairingProof"`
}

func readVectors(t *testing.T) vectorFile {
	t.Helper()
	path := filepath.Join("..", "..", "testdata", "signature-vectors.json")
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read the shared vectors: %v", err)
	}
	var vectors vectorFile
	if err := json.Unmarshal(payload, &vectors); err != nil {
		t.Fatalf("parse the shared vectors: %v", err)
	}
	return vectors
}

// digestOf is what the client signs: the digest of the exact body bytes.
func digestOf(body string) string {
	sum := sha256.Sum256([]byte(body))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func TestCanonicalSignatureStringMatchesTheSharedVectors(t *testing.T) {
	vectors := readVectors(t)
	if len(vectors.CanonicalSignature) == 0 {
		t.Fatal("the shared vectors hold no canonical-signature cases")
	}
	for _, testCase := range vectors.CanonicalSignature {
		t.Run(testCase.Name, func(t *testing.T) {
			material := testCase.Material
			if got := digestOf(material.Body); got != material.BodyDigest {
				t.Fatalf("body digest = %q, the vectors say %q", got, material.BodyDigest)
			}
			canonical := CanonicalSignatureString(SignatureMaterial{
				InstanceID: material.InstanceID,
				ClientID:   material.ClientID,
				Method:     material.Method,
				Target:     material.Target,
				Timestamp:  material.Timestamp,
				Nonce:      material.Nonce,
				BodyDigest: material.BodyDigest,
			})
			if canonical != testCase.Canonical {
				t.Fatalf("canonical string mismatch\n got: %q\nwant: %q", canonical, testCase.Canonical)
			}
		})
	}
}

func TestPairingProofStringMatchesTheSharedVectors(t *testing.T) {
	vectors := readVectors(t)
	if len(vectors.PairingProof) == 0 {
		t.Fatal("the shared vectors hold no pairing-proof cases")
	}
	for _, testCase := range vectors.PairingProof {
		t.Run(testCase.Name, func(t *testing.T) {
			digest := sha256.Sum256([]byte(testCase.Code))
			encoded := base64.RawURLEncoding.EncodeToString(digest[:])
			if encoded != testCase.CodeDigest {
				t.Fatalf("code digest = %q, the vectors say %q", encoded, testCase.CodeDigest)
			}
			if got := PairingProofString(encoded, testCase.PublicKey); got != testCase.Canonical {
				t.Fatalf("proof string mismatch\n got: %q\nwant: %q", got, testCase.Canonical)
			}
		})
	}
}

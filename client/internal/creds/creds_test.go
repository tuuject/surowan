package creds

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// A saved credential survives a write and a read, in both forms.
func TestCredentialRoundTrip(t *testing.T) {
	dir := privateDir(t)
	path := filepath.Join(dir, "credentials.json")
	if err := Write(path, Credential{Endpoint: "https://surowan.example", APIKey: "pwk_round_trip"}); err != nil {
		t.Fatalf("write an API key credential: %v", err)
	}
	saved, err := Read(path)
	if err != nil || saved == nil {
		t.Fatalf("read the credential: %v", err)
	}
	if saved.Endpoint != "https://surowan.example/" || saved.APIKey != "pwk_round_trip" || saved.IsClient() {
		t.Fatalf("the credential came back as %+v", saved)
	}
	if err := Write(path, Credential{
		Endpoint:   "https://surowan.example",
		ClientID:   "42",
		InstanceID: "ins_abcdefghijklmnopqrstuv",
	}); err != nil {
		t.Fatalf("write a client credential: %v", err)
	}
	saved, err = Read(path)
	if err != nil || saved == nil {
		t.Fatalf("read the client credential: %v", err)
	}
	// One form at a time: the API key must not survive the replacement.
	if !saved.IsClient() || saved.APIKey != "" || saved.ClientID != "42" {
		t.Fatalf("the replacement kept the old form: %+v", saved)
	}
}

// The two forms are the only accepted shapes; anything else is refused.
func TestReadRefusesAnUnknownShape(t *testing.T) {
	for name, content := range map[string]string{
		"not json":        "definitely not json",
		"an array":        `[1,2]`,
		"a missing key":   `{"endpoint":"https://surowan.example/"}`,
		"an extra key":    `{"endpoint":"https://surowan.example/","api_key":"pwk_x","extra":1}`,
		"a mixed form":    `{"endpoint":"https://surowan.example/","api_key":"pwk_x","client_id":"1","instance_id":"ins_abcdefghijklmnopqrstuv"}`,
		"a bad endpoint":  `{"endpoint":"ftp://surowan.example/","api_key":"pwk_x"}`,
		"a bad client id": `{"endpoint":"https://surowan.example/","client_id":"not-a-number","instance_id":"ins_abcdefghijklmnopqrstuv"}`,
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(privateDir(t), "credentials.json")
			if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
				t.Fatalf("write the file: %v", err)
			}
			if _, err := Read(path); err == nil {
				t.Fatalf("the file was accepted: %s", content)
			}
		})
	}
}

// A missing file is "nothing saved", not an error.
func TestReadOfAMissingFile(t *testing.T) {
	saved, err := Read(filepath.Join(privateDir(t), "credentials.json"))
	if err != nil || saved != nil {
		t.Fatalf("a missing file = %+v, %v", saved, err)
	}
}

// An oversized file is refused before it is parsed.
func TestReadRefusesAnOversizedFile(t *testing.T) {
	path := filepath.Join(privateDir(t), "credentials.json")
	oversized := `{"endpoint":"https://surowan.example/","api_key":"` + string(make([]byte, MaxCredentialsBytes)) + `"}`
	if err := os.WriteFile(path, []byte(oversized), 0o600); err != nil {
		t.Fatalf("write the file: %v", err)
	}
	if _, err := Read(path); err == nil {
		t.Fatal("an oversized credentials file was accepted")
	}
}

// A symlink, a permissive file and a permissive directory are all refused.
func TestPrivateFilePosture(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows access control is not expressed by mode bits")
	}
	// A permissive file.
	path := filepath.Join(privateDir(t), "credentials.json")
	if err := os.WriteFile(path, []byte(`{"endpoint":"https://surowan.example/","api_key":"pwk_x"}`), 0o644); err != nil {
		t.Fatalf("write the file: %v", err)
	}
	if _, err := Read(path); err == nil {
		t.Fatal("a group-readable credentials file was accepted")
	}
	// A symlink.
	target := filepath.Join(privateDir(t), "target.json")
	if err := os.WriteFile(target, []byte(`{"endpoint":"https://surowan.example/","api_key":"pwk_x"}`), 0o600); err != nil {
		t.Fatalf("write the target: %v", err)
	}
	link := filepath.Join(privateDir(t), "link.json")
	if err := os.Symlink(target, link); err != nil {
		t.Fatalf("make the symlink: %v", err)
	}
	if _, err := Read(link); err == nil {
		t.Fatal("a symlinked credentials file was accepted")
	}
	// A permissive directory.
	permissive := filepath.Join(t.TempDir(), "open")
	if err := os.Mkdir(permissive, 0o755); err != nil {
		t.Fatalf("make the directory: %v", err)
	}
	openPath := filepath.Join(permissive, "credentials.json")
	if err := os.WriteFile(openPath, []byte(`{"endpoint":"https://surowan.example/","api_key":"pwk_x"}`), 0o600); err != nil {
		t.Fatalf("write the file: %v", err)
	}
	if _, err := Read(openPath); err == nil {
		t.Fatal("a credentials file in a group-readable directory was accepted")
	}
}

// Writing a credential never widens the file's or the directory's permissions.
func TestWriteNarrowsPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows access control is not expressed by mode bits")
	}
	dir := filepath.Join(t.TempDir(), "conf")
	path := filepath.Join(dir, "credentials.json")
	if err := Write(path, Credential{Endpoint: "https://surowan.example", APIKey: "pwk_x"}); err != nil {
		t.Fatalf("write the credential: %v", err)
	}
	for _, candidate := range []string{dir, path} {
		info, err := os.Lstat(candidate)
		if err != nil {
			t.Fatalf("stat %s: %v", candidate, err)
		}
		if info.Mode().Perm()&0o077 != 0 {
			t.Fatalf("%s has permissions %o; group and other must not reach it", candidate, info.Mode().Perm())
		}
	}
}

// The key is validated where it enters, not where it is sent.
func TestValidateAPIKey(t *testing.T) {
	if _, err := ValidateAPIKey("pwk_anything-without-whitespace"); err != nil {
		t.Fatalf("a plain key was refused: %v", err)
	}
	// No prefix is required: a synthetic key must round-trip unchanged.
	if key, err := ValidateAPIKey(`ends-with-a-backslash\`); err != nil || key != `ends-with-a-backslash\` {
		t.Fatalf("an unprefixed key = %q, %v", key, err)
	}
	for _, bad := range []string{"", " leading", "trailing ", "with\ttab", "with\nnewline", "null\x00byte", "\u00a0nbsp"} {
		if _, err := ValidateAPIKey(bad); err == nil {
			t.Fatalf("the key %q was accepted", bad)
		}
	}
}

// `XDG_CONFIG_HOME` decides the directory, so a test or a container can isolate it.
func TestCredentialDirHonoursXDG(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", "/tmp/surowan-xdg")
	dir, err := CredentialDir()
	if err != nil {
		t.Fatalf("credential dir: %v", err)
	}
	if dir != filepath.Join("/tmp/surowan-xdg", "surowan-client") {
		t.Fatalf("credential dir = %q", dir)
	}
	paths, err := ResolvePaths()
	if err != nil {
		t.Fatalf("resolve paths: %v", err)
	}
	if paths.ClientKey != filepath.Join(dir, "client-key.pem") {
		t.Fatalf("client key = %q", paths.ClientKey)
	}
}

// A credential is either an API key or a paired client, never both.
func TestWriteRefusesAMixedCredential(t *testing.T) {
	path := filepath.Join(privateDir(t), "credentials.json")
	err := Write(path, Credential{
		Endpoint:   "https://surowan.example",
		APIKey:     "pwk_x",
		ClientID:   "42",
		InstanceID: "ins_abcdefghijklmnopqrstuv",
	})
	if err == nil {
		t.Fatal("a mixed credential was written")
	}
	var document map[string]any
	payload, readErr := os.ReadFile(path)
	if readErr == nil {
		_ = json.Unmarshal(payload, &document)
	}
	if len(document) != 0 {
		t.Fatalf("the file was written anyway: %v", document)
	}
}

/** A key that is not valid UTF-8 would be rewritten on the way into the file. */
func TestValidateAPIKeyRefusesInvalidUTF8(t *testing.T) {
	if _, err := ValidateAPIKey("pwk_\xff\xfe"); err == nil {
		t.Fatal("a key that is not valid UTF-8 was accepted")
	}
}

/**
 * A repeated member name parses into the last value, which is a different
 * document than the bytes on disk claim.
 */
func TestReadRefusesARepeatedMemberName(t *testing.T) {
	path := filepath.Join(privateDir(t), "credentials.json")
	content := `{"endpoint":"https://surowan.example/","endpoint":"https://evil.example/","api_key":"pwk_x"}`
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write the file: %v", err)
	}
	if _, err := Read(path); err == nil {
		t.Fatal("a credentials file with a repeated member was accepted")
	}
}

/** A target that cannot be written is refused before anything is spent on it. */
func TestValidateTarget(t *testing.T) {
	if err := ValidateTarget(filepath.Join(privateDir(t), "credentials.json")); err != nil {
		t.Fatalf("a private directory was refused: %v", err)
	}
	// A symlink at the destination is refused, so a pairing code is never spent
	// writing through one.
	target := filepath.Join(privateDir(t), "target.json")
	if err := os.WriteFile(target, []byte("{}"), 0o600); err != nil {
		t.Fatalf("write the target: %v", err)
	}
	link := filepath.Join(privateDir(t), "link.json")
	if err := os.Symlink(target, link); err != nil {
		t.Fatalf("make the symlink: %v", err)
	}
	if err := ValidateTarget(link); err == nil {
		t.Fatal("a symlinked destination was accepted")
	}
	// An over-permissive file at the destination is refused too.
	permissive := filepath.Join(privateDir(t), "open.json")
	if err := os.WriteFile(permissive, []byte("{}"), 0o644); err != nil {
		t.Fatalf("write the file: %v", err)
	}
	if runtime.GOOS != "windows" {
		if err := ValidateTarget(permissive); err == nil {
			t.Fatal("an over-permissive destination was accepted")
		}
	}
}

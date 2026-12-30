// Package creds owns everything the client keeps on disk: the credential file
// and the paired client's private key.
//
// Both live under one directory of their own, which this tool never shares with
// the retired `surowan-utils` CLI: a credential saved by another tool belongs to
// another program, and reading it here would send it somewhere its owner did not
// choose.
package creds

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/tuuject/surowan/client/internal/clierr"
	"github.com/tuuject/surowan/client/internal/wire"
)

// Bounds shared by every file this package reads, so a file that is not one
// this tool wrote fails fast instead of being parsed as one.
const (
	// MaxCredentialsBytes is the size of a credentials file, plus slack.
	MaxCredentialsBytes = 16 * 1024
	// MaxKeyFileBytes is the size of the PKCS#8 PEM a key occupies, plus slack.
	MaxKeyFileBytes = 4 * 1024
	// MaxAPIKeyLength is the longest key accepted from a flag, a file or stdin.
	MaxAPIKeyLength = 4096
)

// CredentialDir is where the client keeps its files: `surowan-client` under the
// platform's configuration directory. `XDG_CONFIG_HOME` is honoured on every
// platform, because a container or an isolated test sets exactly that to keep
// the client's files out of the operator's home; Windows otherwise uses the
// per-user application data directory.
func CredentialDir() (string, error) {
	if xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); xdg != "" {
		return filepath.Join(xdg, "surowan-client"), nil
	}
	if runtime.GOOS == "windows" {
		if appData := strings.TrimSpace(os.Getenv("APPDATA")); appData != "" {
			return filepath.Join(appData, "surowan-client"), nil
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", clierr.Usage("missing_home", "cannot locate the home directory; set XDG_CONFIG_HOME")
	}
	return filepath.Join(home, ".config", "surowan-client"), nil
}

// Paths are the two files this tool owns.
type Paths struct {
	Credentials string
	ClientKey   string
}

// ResolvePaths resolves both file locations. `Credentials` is a JSON document;
// `ClientKey` is the private half of a paired client and never leaves the host.
func ResolvePaths() (Paths, error) {
	dir, err := CredentialDir()
	if err != nil {
		return Paths{}, err
	}
	return Paths{
		Credentials: filepath.Join(dir, "credentials.json"),
		ClientKey:   filepath.Join(dir, "client-key.pem"),
	}, nil
}

// Credential is one saved credential. Exactly one of the two forms is set, and
// the JSON tags are the file's format: a file with any other key set is refused
// rather than partly read.
type Credential struct {
	// Endpoint is the normalized base URL the credential belongs to.
	Endpoint string `json:"endpoint"`
	// APIKey is a programmatic `pwk_…` key, saved by `login`.
	APIKey string `json:"api_key,omitempty"`
	// ClientID is `admin_clients.id` as decimal text; ids never travel as numbers.
	ClientID string `json:"client_id,omitempty"`
	// InstanceID is the instance the client paired with; a signature is bound to it.
	InstanceID string `json:"instance_id,omitempty"`
}

// IsClient reports a paired-client credential, whose private key lives in its own file.
func (c Credential) IsClient() bool { return c.ClientID != "" }

// ValidateAPIKey accepts any opaque token that cannot corrupt a header or a log
// line. No `pwk_` prefix is required: a key is whatever the server issued, and
// a synthetic key must round-trip unchanged.
func ValidateAPIKey(value string) (string, error) {
	if value == "" || len(value) > MaxAPIKeyLength || containsForbiddenKeyByte(value) {
		return "", clierr.Usage(
			"invalid_api_key",
			"API key must be 1 to %d characters with no whitespace or control characters",
			MaxAPIKeyLength,
		)
	}
	return value, nil
}

// containsForbiddenKeyByte reports whitespace or a control character, using
// Unicode's own White_Space and Cc sets so a copy-pasted key with a stray space
// fails here instead of inside a header the server rejects.
func containsForbiddenKeyByte(value string) bool {
	if !utf8.ValidString(value) {
		return true
	}
	for _, r := range value {
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == 0xfeff {
			return true
		}
	}
	return false
}

// Read returns the saved credential, or nil when nothing is saved.
func Read(path string) (*Credential, error) {
	text, err := readPrivateFile(path, fileKind{
		invalidCode:    "invalid_credentials",
		writeErrorCode: "credentials_write_failed",
		label:          "credentials file",
	}, MaxCredentialsBytes)
	if err != nil || text == nil {
		return nil, err
	}
	return parseStored(*text, path)
}

// Write replaces the saved credential. The whole file is rewritten, so the two
// forms never coexist.
func Write(path string, credential Credential) error {
	kind := fileKind{invalidCode: "invalid_credentials", writeErrorCode: "credentials_write_failed", label: "credentials file"}
	document := credential
	if document.IsClient() {
		if document.APIKey != "" {
			return clierr.Usage("invalid_credentials", "a credential is either an API key or a paired client")
		}
		if document.ClientID == "" || document.InstanceID == "" {
			return clierr.Usage(
				"invalid_credentials",
				"a paired-client credential needs both client_id and instance_id",
			)
		}
	} else {
		key, err := ValidateAPIKey(document.APIKey)
		if err != nil {
			return err
		}
		document.APIKey = key
	}
	if _, err := wire.ParseEndpoint(document.Endpoint); err != nil {
		return err
	}
	encoded, err := json.Marshal(document)
	if err != nil {
		return clierr.Of(err)
	}
	text := string(encoded) + "\n"
	if len(text) > MaxCredentialsBytes {
		return clierr.Usage(
			"credentials_too_large",
			"credentials must not exceed %d bytes",
			MaxCredentialsBytes,
		)
	}
	return writePrivateFile(path, text, kind)
}

// ValidateTarget checks that a credential file could be written where it lives,
// without writing it. A caller that is about to spend something on the server —
// a pairing code, say — runs this first, so an unusable destination fails before
// the server has anything to show for it.
func ValidateTarget(path string) error {
	kind := fileKind{invalidCode: "invalid_credentials", writeErrorCode: "credentials_write_failed", label: "credentials file"}
	directory := filepath.Dir(path)
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := assertPrivateDirectory(directory, path, kind); err != nil {
		return err
	}
	_, err := inspectPrivateFile(path, kind)
	return err
}

// Exists reports whether a credential file is stored, treating a damaged one as
// present: overwriting it silently would be the same surprise as replacing a
// valid one.
func Exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// Remove deletes the credential file and reports whether it was there.
func Remove(path string) (bool, error) {
	return removePrivateFile(path)
}

func parseStored(text, path string) (*Credential, error) {
	invalid := func(reason string) (*Credential, error) {
		return nil, clierr.Usage("invalid_credentials", "%s: %s", reason, path)
	}
	trimmed := strings.TrimSpace(text)
	if !strings.HasPrefix(trimmed, "{") {
		return invalid("credentials file must be a JSON object")
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(trimmed), &raw); err != nil {
		return invalid("credentials file is not valid JSON")
	}
	// A repeated member name parses into the last one, which is a different
	// document than the bytes on disk claim.
	if repeated, err := repeatedMember(trimmed); err != nil || repeated {
		return invalid("credentials file must not repeat a member name")
	}
	if len(raw) != 2 && len(raw) != 3 {
		return invalid(`credentials file must contain exactly "endpoint" and "api_key", or "endpoint", "client_id" and "instance_id"`)
	}
	endpoint, ok := stringField(raw, "endpoint")
	if !ok {
		return invalid(`credentials file must contain exactly "endpoint" and "api_key", or "endpoint", "client_id" and "instance_id"`)
	}
	normalized, err := wire.ParseEndpoint(endpoint)
	if err != nil {
		return invalid("credentials file endpoint is invalid")
	}
	if len(raw) == 2 {
		key, ok := stringField(raw, "api_key")
		if !ok {
			return invalid(`credentials file must contain exactly "endpoint" and "api_key"`)
		}
		validated, err := ValidateAPIKey(key)
		if err != nil {
			return invalid("credentials file API key is invalid")
		}
		return &Credential{Endpoint: normalized, APIKey: validated}, nil
	}
	clientID, clientOK := stringField(raw, "client_id")
	instanceID, instanceOK := stringField(raw, "instance_id")
	if !clientOK || !instanceOK {
		return invalid(`credentials file must contain exactly "endpoint", "client_id" and "instance_id"`)
	}
	if !wire.ClientIDPattern.MatchString(clientID) {
		return invalid("credentials file client_id is invalid")
	}
	if !wire.InstanceIDPattern.MatchString(instanceID) {
		return invalid("credentials file instance_id is invalid")
	}
	return &Credential{Endpoint: normalized, ClientID: clientID, InstanceID: instanceID}, nil
}

// repeatedMember reports whether a JSON document repeats a member name in any
// object. `encoding/json` resolves that silently to the last value.
func repeatedMember(text string) (bool, error) {
	decoder := json.NewDecoder(strings.NewReader(text))
	var walk func() (bool, error)
	walk = func() (bool, error) {
		token, err := decoder.Token()
		if err != nil {
			return false, err
		}
		delim, ok := token.(json.Delim)
		if !ok {
			return false, nil
		}
		switch delim {
		case json.Delim('{'):
			seen := map[string]bool{}
			for decoder.More() {
				keyToken, err := decoder.Token()
				if err != nil {
					return false, err
				}
				key, _ := keyToken.(string)
				if seen[key] {
					return true, nil
				}
				seen[key] = true
				if found, err := walk(); err != nil || found {
					return found, err
				}
			}
			_, err := decoder.Token()
			return false, err
		case json.Delim('['):
			for decoder.More() {
				if found, err := walk(); err != nil || found {
					return found, err
				}
			}
			_, err := decoder.Token()
			return false, err
		}
		return false, nil
	}
	return walk()
}

func stringField(raw map[string]json.RawMessage, key string) (string, bool) {
	value, ok := raw[key]
	if !ok {
		return "", false
	}
	var text string
	if err := json.Unmarshal(value, &text); err != nil {
		return "", false
	}
	return text, true
}

// fileKind names a file in the messages its rejections carry. The bytes of the
// file never appear in one.
type fileKind struct {
	invalidCode    string
	writeErrorCode string
	label          string
}

func invalid(kind fileKind, path, reason string) error {
	return clierr.Usage(kind.invalidCode, "%s: %s", reason, path)
}

// readPrivateFile returns the text of the file, or nil when it does not exist.
func readPrivateFile(path string, kind fileKind, maxBytes int) (*string, error) {
	info, err := inspectPrivateFile(path, kind)
	if err != nil || info == nil {
		return nil, err
	}
	if info.Size() > int64(maxBytes) {
		return nil, invalid(kind, path, fmt.Sprintf("%s must not exceed %d bytes", kind.label, maxBytes))
	}
	if err := assertPrivateDirectory(filepath.Dir(path), path, kind); err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, invalid(kind, path, kind.label+" could not be read")
	}
	text := string(data)
	return &text, nil
}

// writePrivateFile replaces the file atomically: a freshly created private file
// renamed into place, so a failed write leaves the previous bytes intact. A
// symlink or an over-permissive file is refused rather than replaced.
func writePrivateFile(path, text string, kind fileKind) error {
	directory := filepath.Dir(path)
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := assertPrivateDirectory(directory, path, kind); err != nil {
		return err
	}
	if _, err := inspectPrivateFile(path, kind); err != nil {
		return err
	}
	temporary := filepath.Join(directory, "."+filepath.Base(path)+"."+randomSuffix()+".tmp")
	cleanup := func() { _ = os.Remove(temporary) }
	handle, err := os.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if _, err := handle.WriteString(text); err != nil {
		_ = handle.Close()
		cleanup()
		return clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := handle.Sync(); err != nil {
		_ = handle.Close()
		cleanup()
		return clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := handle.Close(); err != nil {
		cleanup()
		return clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := os.Rename(temporary, path); err != nil {
		cleanup()
		return clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	return nil
}

// createPrivateFile publishes the file only when nothing is there yet, and
// reports whether this call created it. The complete content appears under the
// final name through a hard link, which never replaces a winner: a concurrent
// creator gets an error, drops its temporary file and adopts the file that won.
// That is what keeps two simultaneous `auth pair` runs from generating
// different keys and leaving one of them paired with a key that is not on disk.
func createPrivateFile(path, text string, kind fileKind) (bool, error) {
	directory := filepath.Dir(path)
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return false, clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := assertPrivateDirectory(directory, path, kind); err != nil {
		return false, err
	}
	// Inspect first: an existing symlink or over-permissive file is refused,
	// never mistaken for "already created".
	if _, err := inspectPrivateFile(path, kind); err != nil {
		return false, err
	}
	temporary := filepath.Join(directory, "."+filepath.Base(path)+"."+randomSuffix()+".tmp")
	handle, err := os.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return false, clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	cleanup := func() { _ = os.Remove(temporary) }
	if _, err := handle.WriteString(text); err != nil {
		_ = handle.Close()
		cleanup()
		return false, clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := handle.Sync(); err != nil {
		_ = handle.Close()
		cleanup()
		return false, clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	if err := handle.Close(); err != nil {
		cleanup()
		return false, clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	err = os.Link(temporary, path)
	if err != nil && !os.IsExist(err) {
		cleanup()
		return false, clierr.Usage(kind.writeErrorCode, "%s could not be written: %s", kind.label, path)
	}
	cleanup()
	return err == nil, nil
}

// removePrivateFile deletes the file without following a symlink.
func removePrivateFile(path string) (bool, error) {
	if err := os.Remove(path); err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, clierr.Usage("private_file_delete_failed", "file could not be deleted: %s", path)
	}
	return true, nil
}

// inspectPrivateFile returns nil when nothing is stored. Anything that is
// present must be a regular file that group and other cannot read or write; on
// Windows the mode bits are not the access control, so only the shape is
// checked there.
func inspectPrivateFile(path string, kind fileKind) (os.FileInfo, error) {
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, invalid(kind, path, kind.label+" could not be inspected")
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, invalid(kind, path, kind.label+" must not be a symbolic link")
	}
	if !info.Mode().IsRegular() {
		return nil, invalid(kind, path, kind.label+" must be a regular file")
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, invalid(kind, path, kind.label+" permissions must be 0600 or narrower")
	}
	return info, nil
}

// assertPrivateDirectory requires the containing directory to be real and not
// group- or other-accessible, so a permissive home cannot leak a key.
func assertPrivateDirectory(directory, path string, kind fileKind) error {
	info, err := os.Lstat(directory)
	if err != nil {
		return invalid(kind, path, "the containing directory must be a real directory")
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return invalid(kind, path, "the containing directory must be a real directory")
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return invalid(kind, path, "the containing directory permissions must be 0700 or narrower")
	}
	return nil
}

func randomSuffix() string {
	buffer := make([]byte, 8)
	if _, err := rand.Read(buffer); err != nil {
		// A predictable temporary name is only a local race with this process;
		// the O_EXCL create still refuses to reuse an existing one.
		return fmt.Sprintf("%d", os.Getpid())
	}
	return hex.EncodeToString(buffer)
}

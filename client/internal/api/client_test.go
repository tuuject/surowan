package api

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/tuuject/surowan/client/internal/clierr"
)

// The version check is the one place a client refuses a server it cannot talk
// to. A newer server tells the user to upgrade the client; a missing or older
// one tells them to upgrade the server, and the client never contacts anything
// but the server to find out.
func TestCheckProtocol(t *testing.T) {
	client := &Client{Supported: []int{1}}
	for name, testCase := range map[string]struct {
		value string
		code  string
	}{
		"a matching version":  {"1", ""},
		"a newer version":     {"2", "server_protocol_newer"},
		"an older version":    {"0", "server_protocol_older"},
		"a missing header":    {"", "server_protocol_missing"},
		"a non-numeric value": {"one", "server_protocol_invalid"},
	} {
		t.Run(name, func(t *testing.T) {
			header := http.Header{}
			if testCase.value != "" {
				header.Set(ProtocolVersionHeader, testCase.value)
			}
			err := client.CheckProtocol(header, 200)
			if testCase.code == "" {
				if err != nil {
					t.Fatalf("a matching version was refused: %v", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("the version %q was accepted", testCase.value)
			}
			if code := errCode(err); code != testCase.code {
				t.Fatalf("code = %q, want %q (%v)", code, testCase.code, err)
			}
		})
	}
}

// A newer server is the only case that names the release page.
func TestCheckProtocolNamesTheReleasesPageOnlyForANewerServer(t *testing.T) {
	client := &Client{Supported: []int{1}}
	newer := http.Header{}
	newer.Set(ProtocolVersionHeader, "9")
	if err := client.CheckProtocol(newer, 200); err == nil || !containsText(err.Error(), ReleasesURL) {
		t.Fatalf("a newer server did not point at the releases page: %v", err)
	}
	if err := client.CheckProtocol(newer, 200); err == nil || !containsText(err.Error(), "surowan-client-v") {
		t.Fatalf("the refusal does not name the client release tag prefix: %v", err)
	}
	older := http.Header{}
	older.Set(ProtocolVersionHeader, "-3")
	if err := client.CheckProtocol(older, 200); err == nil || containsText(err.Error(), ReleasesURL) {
		t.Fatalf("an older server should not offer to upgrade the client: %v", err)
	}
	// An endpoint that is not a Surowan Admin API answers without the header, and
	// the refusal says which of the two it could be.
	missing := http.Header{}
	err := client.CheckProtocol(missing, 502)
	if err == nil || !containsText(err.Error(), "HTTP 502") {
		t.Fatalf("a missing version does not report the status: %v", err)
	}
	if err == nil || !containsText(err.Error(), "not a Surowan Admin API") {
		t.Fatalf("a missing version does not name the endpoint possibility: %v", err)
	}
}

func TestParseTimeout(t *testing.T) {
	if value, err := ParseTimeout(""); err != nil || value != DefaultTimeoutMS*time.Millisecond {
		t.Fatalf("the default = %v, %v", value, err)
	}
	if value, err := ParseTimeout("250"); err != nil || value != 250*time.Millisecond {
		t.Fatalf("250ms = %v, %v", value, err)
	}
	for _, bad := range []string{"0", "-1", "abc", "1.5", "99999999"} {
		if _, err := ParseTimeout(bad); err == nil {
			t.Fatalf("the timeout %q was accepted", bad)
		}
	}
}

func TestResponseError(t *testing.T) {
	var response = &Response{Status: 403, Body: []byte(`{"error":"forbidden","message":"nope"}`)}
	if code := errCode(response.Error()); code != "forbidden" {
		t.Fatalf("code = %q", code)
	}
	var empty = &Response{Status: 502, Body: []byte("bad gateway")}
	if code := errCode(empty.Error()); code != "http_error" {
		t.Fatalf("code = %q", code)
	}
}

func TestContentTypeDropsParameters(t *testing.T) {
	response := &Response{Header: http.Header{"Content-Type": {"application/vnd.surowan.display+json; charset=utf-8"}}}
	if got := response.ContentType(); got != DisplayMediaType {
		t.Fatalf("content type = %q", got)
	}
}

func errCode(err error) string {
	var coded *clierr.Error
	if errors.As(err, &coded) {
		return coded.Code
	}
	return ""
}

func containsText(haystack, needle string) bool { return strings.Contains(haystack, needle) }

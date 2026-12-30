// Package version holds the one string the release build replaces.
package version

// Value is the client version. A release build sets it from the tag:
//
//	go build -ldflags "-X github.com/tuuject/surowan/client/internal/version.Value=$VERSION"
//
// A plain `go build` keeps "dev", which the release workflow never ships.
var Value = "dev"

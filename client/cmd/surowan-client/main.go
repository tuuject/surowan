// Command surowan-client is a thin client for the Surowan Admin API: it has no
// business commands of its own, and discovers what it may call from the server.
package main

import (
	"os"

	"github.com/tuuject/surowan/client/internal/cli"
)

func main() {
	os.Exit(cli.Main())
}

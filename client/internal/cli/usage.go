package cli

import "fmt"

// The help texts are written for an agent that has never seen the server: short
// enough to read in one screen, and pointing at `help` for the API itself, which
// is the part that changes.

const generalUsage = `surowan-client — a thin client for the Surowan Admin API.

  login      save an endpoint and an API key
  auth       init | pair --code pwp_… | status | permissions | logout
  doctor     verify connectivity, authentication and the server protocol version
  help       list these commands, and browse the server's API
  docs       read the manual packed with the server: index, search, read
  exec       call one API: exec <METHOD> <PATH>
  version    print the client version and the server protocol versions it speaks

Global flags: --json, --endpoint <url>, --api-key <key>, --timeout-ms <n>, -h/--help
Environment:  SUROWAN_ENDPOINT, SUROWAN_API_KEY

The client has no business commands. ` + "`help`" + ` lists the API the server offers,
` + "`help <group>`" + ` lists one group, and ` + "`help <METHOD> <PATH>`" + ` shows how to call
one command. Server protocol version supported here: 1.
`

var commandUsage = map[string]string{
	"login": `usage: surowan-client login --endpoint <url> (--api-key <key> | --api-key-stdin)

Saves the endpoint and the API key. ` + "`--api-key-stdin`" + ` reads the key from stdin,
so it never lands in a shell history or a process list. Verify with
` + "`surowan-client doctor`" + `.
`,
	"auth": `usage: surowan-client auth <action> [flags]

  init                     create the paired-client key if it is missing
  pair --code pwp_…        claim a one-time code printed by ` + "`surowan pairing create`" + `
  status                   show the saved credential and what it may do
  permissions              print the credential's mode
  logout                   delete the local credential and the key

` + "`pair`" + ` also takes --endpoint <url> and --force (replace an existing credential).
The private key stays in a local file, is never printed, and cannot be exported.
`,
	"doctor": `usage: surowan-client doctor

Makes one read-only request and reports whether the endpoint, the credential and
the server protocol version all work, with the credential's kind, mode and
permissions. Exit code 0 means all of them do.
`,
	"help": `usage: surowan-client help [GROUP | search <query> | <METHOD> <PATH>]

  help                     list these commands, then the server's API groups
  help <command>           show a built-in command's usage (same as <command> --help)
  help <group>             list one group's commands
  help search <query>      search the API catalog; --offset and --limit page it
  help <METHOD> <PATH>     show one command's full usage, body rules and manuals

Without a saved credential the API part is skipped; ` + "`login`" + ` or ` + "`auth pair`" + `
comes first.
`,
	"docs": `usage: surowan-client docs [index] [--parent <category>]
       surowan-client docs search --query <text> [--locale zh|en|all] [--limit <n>]
       surowan-client docs read --id <document> [--section <heading>]
                                [--offset <bytes>] [--limit <bytes>] [--full]

Reads the manual packed with the server. ` + "`docs`" + ` with no flags lists the
categories; ` + "`--parent`" + ` opens one. ` + "`read --offset`" + ` continues a long page.
`,
	"exec": `usage: surowan-client exec <METHOD> <PATH> [flags]

PATH is the path the request line carries: a percent escape already in it is kept
as written, and a character a URL may not carry (a space, non-ASCII) is encoded.

  --query k=v          query parameter; repeatable, and a query string in PATH works too
  --set k=v            body string field; ` + "`a.b`" + ` nests, repeatable
  --set-json k=<json>  body field from JSON; repeatable
  --body <json>        the whole request body
  --file <path|->      read the body, or the route's whole-document field, from a file
  --command <name>     pick one command when a route has several
  --if-match <value>   revision for a write that needs one
  --yes                confirm a destructive or paid command
  --dry-run            print the request without sending it
  --output <path|->    write the response body to a file
  --timeout-ms <n>     per-request timeout in ms, default 30000

Before sending anything the client reads ` + "`/api/catalog/command`" + ` for the route, so
it knows the body rules, the confirmation, and where the revision comes from. A
binary response must go to a file: pass ` + "`--output`" + `.
`,
	"version": `usage: surowan-client version
`,
}

func usageFor(command string) string {
	if text, ok := commandUsage[command]; ok {
		return text
	}
	return fmt.Sprintf("no usage for %s\n", command)
}

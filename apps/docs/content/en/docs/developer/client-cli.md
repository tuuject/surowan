---
title: Client CLI (surowan-client)
description: Install the native surowan-client from GitHub Releases, reach the Admin API with an API key or a paired client, and learn the shared rules for help, docs and exec.
---

# Client CLI (surowan-client)

`surowan-client` is Surowan's native client: written in Go, shipped as one executable, and it reaches a running panel over the Admin API. It needs no Node.js.

It has **no business commands**. Every API is `surowan-client exec <METHOD> <PATH>`; the routes, their usage, their body rules, their human-readable form and the Help Center all come from the **server** at runtime. Before sending anything the client reads `/api/catalog/command` to learn whether the route exists, whether this credential may run it, whether it needs a confirmation and where its revision comes from, so a new API needs no client update.

The server commands are in [Server CLI](service-cli.md); for scripts that want to hold the request and the response, see the [HTTP conventions](http/index.md).

## Install

Download from [GitHub Releases](https://github.com/tuuject/surowan/releases). The client is released on its own schedule, not with the server; the tag prefix is `surowan-client-v` (for example `surowan-client-v0.1.0`) and an archive is named `surowan-client_<version>_<os>_<arch>`:

| OS | Archive |
| --- | --- |
| Windows | `surowan-client_<version>_windows_amd64.zip`, `surowan-client_<version>_windows_arm64.zip` |
| macOS | `surowan-client_<version>_darwin_arm64.tar.gz` |
| Linux amd64 / arm64 / arm | `surowan-client_<version>_linux_amd64.tar.gz`, `surowan-client_<version>_linux_arm64.tar.gz`, `surowan-client_<version>_linux_arm.tar.gz` |
| Linux mips64 (big / little endian) | `surowan-client_<version>_linux_mips64be.tar.gz`, `surowan-client_<version>_linux_mips64le.tar.gz` |

- Those eight are the whole set. The architecture segment of an archive name is `amd64`, `arm64`, `arm`, `mips64be` or `mips64le` — mips64 distinguishes byte order as `be` / `le`, and there is **no** bare `mips64`.
- Linux `arm` is `GOARM=7`; both mips64 archives are built for a soft-float ABI, so they run on an mips64 device without an FPU.
- An archive holds `surowan-client` (`surowan-client.exe` on Windows) and `LICENSE`; unpack and run.
- Every release carries a `SHA256SUMS` file. Check it before installing:

```bash
# 0.1.0 on linux-amd64; swap the archive name for another target
curl -fLO https://github.com/tuuject/surowan/releases/download/surowan-client-v0.1.0/surowan-client_0.1.0_linux_amd64.tar.gz
curl -fLO https://github.com/tuuject/surowan/releases/download/surowan-client-v0.1.0/SHA256SUMS
sha256sum --ignore-missing --check SHA256SUMS      # shasum -a 256 on macOS
tar -xzf surowan-client_0.1.0_linux_amd64.tar.gz
install -m 0755 surowan-client "$HOME/.local/bin/surowan-client"
surowan-client version
```

Upgrading means downloading the new release over the same file; the client never checks for updates by itself.

## The server protocol version

The server declares a **protocol version** (currently `1`) in the `x-surowan-protocol-version` header of **every** `/api` answer, including `401`, `403`, `405` and `400`, so the client finds out on any request that the version is wrong. A successful catalog answer repeats it in its body as `protocol_version`.

It covers every primitive the client depends on: the catalog's answer shape, the Help Center routes, the display document and its negotiation, the programmatic credential auth (an API key and the paired-client signature format), the shape of an error answer, and the execution conventions such as `If-Match` and confirmation. Adding a route, an optional field, a display declaration or a group does **not** raise it.

The client is built for one version and checks every answer:

- The server is newer than the client → stop and ask for a `surowan-client` upgrade, with the releases address;
- the server reports no version, or an older one → stop and ask for a Surowan upgrade.

As long as the protocol versions match, the client works in full. There is **no** "a newer version is available" notice, no self-update, and the client contacts no address but the server you configured.

## Two credential forms

The credential file is `$XDG_CONFIG_HOME/surowan-client/credentials.json`, or `~/.config/surowan-client/credentials.json` without `XDG_CONFIG_HOME`, or `%APPDATA%\surowan-client\credentials.json` on Windows. That directory belongs to this client alone: it neither reads nor writes the retired `surowan-utils` directory. The file is not encrypted and holds exactly one form at a time:

| Form | Created by | Contents | Notes |
| --- | --- | --- | --- |
| API key | `surowan-client login` | `{ endpoint, api_key }` | Its grants are the key's mode |
| Paired client | `surowan-client auth pair` | `{ endpoint, client_id, instance_id }` | Each request is signed with the local private key |

File rules: `0700` for the directory and `0600` for the files on POSIX (narrower is accepted); Windows relies on the user directory's ACL. An existing file that is a symlink, not a regular file, or reachable by group or other is refused rather than repaired. A credential file over 16 KiB, or a key file over 4 KiB, is refused. A write lands through a temporary file renamed into place, so a failed write leaves the previous file intact.

### How a credential resolves

`--endpoint` / `SUROWAN_ENDPOINT` and `--api-key` / `SUROWAN_API_KEY` resolve as **argument > environment > credential file**:

- A flag or environment variable that **is given an empty value** is an error, not a missing value, and does **not** fall back to the credential file: an empty `--endpoint` / `SUROWAN_ENDPOINT` answers `missing_endpoint`, an empty `--api-key` / `SUROWAN_API_KEY` answers `invalid_api_key`, both with exit code 2. The same holds for `login` and `auth pair`. Only omitting both options entirely counts as "not given", which is when the file is read; and only having no usable credential at all answers `missing_credential`.
- When both the endpoint and the key come from an argument or the environment, the credential file is never read, so a damaged or foreign file cannot block the invocation. Only one of them needs the file.
- A saved credential belongs to the normalized endpoint it was saved with, and a value read back from an older file is normalized before it is compared, so two spellings of one server still match. A different endpoint does not get the credential, and it is never sent to another service.
- Normalizing trims surrounding whitespace, adds a trailing slash, lowercases the scheme and host name, and drops `https`'s `:443` and `http`'s `:80`: `HTTPS://Panel.Example.com:443` and `https://panel.example.com` are the same endpoint.
- Plaintext `http` is loopback-only (`127.0.0.0/8`, `::1`, `localhost`); a remote endpoint must be `https`, and a URL may not carry credentials, a query or a fragment. TLS is verified and redirects are not followed.

## Save an API key

```bash
# The operator runs this in a terminal; the key only travels through stdin
printf '%s' "$SECRET_KEY" | surowan-client login --endpoint https://panel.example.com/ --api-key-stdin --json
surowan-client login --endpoint https://panel.example.com/ --api-key "$SECRET_KEY" --json
surowan-client login --endpoint "$SUROWAN_ENDPOINT" --json    # the key comes from SUROWAN_API_KEY
```

`login` writes a local file and never contacts the server, so "saved" does not mean "authenticated". `--api-key-stdin` reads to EOF (not one line), allows a trailing LF/CRLF, refuses any other whitespace or control character, and is capped at 4096 bytes; it is refused on a terminal, and cannot be combined with `--api-key` or `SUROWAN_API_KEY`.

## A paired client

A pairing code is printed by `surowan pairing create` on the server (see [Server CLI](service-cli.md)) and is **short-lived and single-use**:

```bash
surowan-client auth init --json                                   # create or reuse client-key.pem, print the key and fingerprint
surowan-client auth pair --endpoint https://panel.example.com/ --code pwp_…
surowan-client auth status --json
surowan-client auth permissions --json
surowan-client auth logout --json
```

The client generates an Ed25519 key pair of its own. The private half is a PKCS#8 PEM at `client-key.pem` in the same directory, under the same file rules as the credential file (regular file, no symlink, `0600`, directory `0700`, atomic write). It is **never printed, never accepted from an argument or the environment, and there is no export command**; the server keeps only the public half.

Every request afterwards carries a signature binding the `instance_id`, the HTTP method, the path and query, the body digest, a Unix-seconds timestamp and a one-time nonce. A timestamp outside ±300 seconds answers `signature_clock_skew`; a reused nonce answers `signature_replayed`. The full contract is in the [HTTP conventions](http/index.md).

`auth pair` answers `already_configured` when a credential is already saved; `--force` replaces it. Before spending the code it confirms the protocol version and the destination file (no symlink, no over-permissive file or directory), so an incompatible pairing cannot leave an orphan client on the server. `auth logout` deletes only the two local files and does **not** revoke the server-side client; that is `surowan clients revoke <client-id>` on the server.

`auth status` exits `0` with `{"status":"not_configured",…}` when nothing is configured; when the saved credential belongs to another endpoint, `reason` is `other-endpoint` and the endpoint is named.

## doctor

```bash
surowan-client doctor
surowan-client doctor --json
```

One read-only request (`GET /api/key`) answers three questions at once: does the endpoint reach the Admin API, does the credential authenticate, and does the server speak the protocol version this client was built for. On success it reports the credential kind (`api_key` / `client_signature`), its mode, its grants, where each came from, and the protocol version:

```json
{"status":"ok","endpoint":"https://panel.example.com/","credential":"api_key","mode":"all","permissions":{"read_all":true,"write_all":true,"execute_paid_operations":true},"credential_sources":{"endpoint":"file","credential":"file"},"server_protocol_version":1}
```

Only exit code `0` means both connectivity and authentication succeeded. This is the first step of every task, and the first step of troubleshooting.

## help: read the API progressively

```bash
surowan-client help                     # the built-in commands, then the server's API groups
surowan-client help invocations         # the commands of one group
surowan-client help search replay       # keyword search over the whole catalog
surowan-client help get /api/overview   # the full usage of one command
```

- Without arguments `help` lists the built-in commands, and the `/api/catalog` groups when a credential resolves; without one it says to `login` or `auth pair` first.
- `help <group>` lists that group's commands with method, path, grant, `allowed`, confirmation and a one-line summary.
- `help search <keyword>` ranks the catalog by keyword; `--limit` (1–50) and `--offset` page it, and the `continue with offset=…` note in the footer can be copied verbatim.
- `help <METHOD> <PATH>` prints the command's full usage: the body kind, path parameters, query parameters, `confirm`, `revision_detail` and manual pointers. On a hit it ends with a line saying to call it with `surowan-client exec <METHOD> <PATH>` and to read the flags in `surowan-client exec --help`.
- `help <built-in command>` is the same as `<built-in command> --help`.

## docs: the packed manual

```bash
surowan-client docs                              # manual categories
surowan-client docs --parent manual/en/developer/http
surowan-client docs search --query replay --locale en --limit 8
surowan-client docs read --id manual/en/developer/http/audit.md
surowan-client docs read --id manual/en/developer/http/audit.md --section "Media and exports" --offset 0 --limit 4096
```

These read the **same** packed manual as the MCP tools `surowan_docs_index`, `surowan_docs_search` and `surowan_docs_read`, with the same arguments and limits: `locale` is `zh`, `en` or `all` (the default), `search` accepts a `limit` of 1–20, and `read`'s `offset` / `limit` are **UTF-8 byte counts** (4–262144), with `next_offset` continuing a page and `complete` saying there is nothing left. `dry_run` exists only on the MCP tools; the HTTP routes and the CLI do not accept it.

## exec: call one API

```bash
surowan-client exec <METHOD> <PATH> [flags]
```

| Flag | Effect |
| --- | --- |
| `--query k=v` | Query parameter, repeatable; a query string inside `PATH` is accepted too, and `--query` wins for the same key |
| `--set k=v` | A string body field, repeatable; `a.b` nests into `{"a":{"b":"v"}}` |
| `--set-json k=<json>` | A body field from arbitrary JSON (`null`, arrays, objects, numbers, booleans) |
| `--body <json>` | The whole request body; must be a JSON object |
| `--file <path\|->` | Read the whole body from a file; on a route with a whole-document text field, the file's raw text fills that field |
| `--command <name>` | Pick one command when a route has several; the name comes from that route's catalog answer |
| `--if-match <value>` | The revision; without it, the catalog's `revision_detail` decides |
| `--yes` | Confirm a destructive or paid command |
| `--dry-run` | Print the request that would be sent, and send no business request |
| `--output <path\|->` | Write the response body to a file; this is how a binary answer is received |
| `--timeout-ms <n>` | Per-request timeout, default 30000 |

A few shapes:

```bash
surowan-client exec get /api/overview                        # human-readable (this route declares a display form)
surowan-client exec get /api/invocations --query limit=5 --json
surowan-client exec patch /api/telegram --set-json process_bot_messages=true --dry-run
```

### How to write PATH

`PATH` is the path as it travels on the request line:

- An existing percent escape is kept **verbatim**, so a model id containing a slash is written `openai%2Fgpt-4o` and the server still sees that value;
- Characters a URL may not carry (a space, non-ASCII, `#`, a backslash) are encoded by the client;
- `.`, `..` (including `%2e` spellings) and empty segments are refused (`invalid_path`, exit code 2), because the server resolves them before routing and the catalog would then have been asked about a different path;
- A path without the `/api` prefix is completed, so `exec get invocations` and `exec get /api/invocations` are the same call.

### Before sending

The client asks `/api/catalog/command` about the route first. If nothing matches it refuses with `unknown_route` and points at `help search`, and **no request is sent**. With `allowed: false` it stops with `forbidden` and names the missing grant; it does not retry and does not look for another route.

### A route with several commands

One route can serve several commands (for example `PUT /api/telegram` has both `telegram token` and `telegram token clear`). The request body is the only thing that tells them apart:

- A body given → the command that **accepts** one is chosen;
- No body while some command sends its own → `ambiguous_command`, listing both. Nothing is guessed: either supply a body or choose with `--command <name>`;
- A single command on the route is used directly.

`--command` must name one of that route's commands, or it answers `unknown_command`.

### Confirmation

- When `confirm` is `destructive`, `paid` (or any future non-null value), a missing `--yes` refuses before the request with `confirmation_required` (exit code 2).
- A field listed in `null_cleared_by` that is `null` in the body is treated the same way: refused without `--yes`, and the message names the command that carries the confirmation.
- `--dry-run` needs no `--yes`.
- `--yes` is the mechanical gate, **not the authorization itself**.

### Concurrency revision

A supplied `--if-match` is used as given. Without one, the catalog's `revision_detail` decides:

- `automatic: true` → the client performs the read the catalog names and puts `value_field` into `If-Match` (for configuration writes that is the `revision` of `GET /api/providers`);
- `automatic: false` → refuse with `if_match_required` (exit code 2) and hand back the catalog's `hint` verbatim. Entry-scoped writes (dictionary entries, Memo, group memory, `recurring alarm update`) and prompt writes are this kind: only the caller's own last read of the row knows the value.

When something else changed the file in between, the server answers `config_conflict` / `prompt_conflict` and does not overwrite. Read again and confirm again; do not force over someone else's edit with `--if-match`. A version conflict is **never** retried automatically.

### Output

- By default the output is **human-readable**. When the route declares a display form the client asks for it, and decides from the response's `Content-Type` whether it got a display document or plain JSON: a display document is laid out by the four formatters (Text, Table, Key-Value, Markdown), tables aligned by terminal cell width (a CJK glyph takes two cells); without one the JSON is indented. Markdown is written as it arrived.
- `--json` sends no display header and writes the server's JSON **verbatim** to stdout: no re-encoding, so number precision and field order are unchanged, and a decimal id stays a string. `help`, `docs`, `doctor` and `version` also emit stable JSON under `--json`.
- A binary answer (an image, an export) must go to a file: pass `--output <path>`, or `--output -` to ask for stdout explicitly. Without `--output` the client refuses with `binary_response` **before** sending, so bytes never reach the terminal.
- `--output` writes the **response itself**, not a display document.
- Terminal control characters (ESC, CSI, OSC, BEL, CR) are replaced with visible escapes (`\x1b`, `\u0085`) in human-readable output, because chat titles and memo summaries are written by chat members. The bytes of `--json` and `--output` are untouched.
- A credential (an API key, the client private key) is replaced with `[redacted]` before it can appear in any output.

### Exit codes and errors

Errors are always one JSON document on stderr:

```json
{"error":"confirmation_required","message":"\"session cancel\" (POST /api/cancel-ongoing-sessions) is destructive. Re-run with --yes to confirm."}
```

| Exit code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | The request failed: network, timeout, a server refusal, a protocol-version mismatch |
| `2` | Bad arguments, input or credential: an unknown flag, a route that does not exist, a missing `--yes`, a missing `--if-match`, a binary answer without `--output` |

`error` is a stable identifier (the client's own codes are never rewritten by redaction) and `message` is for a human. Requests are **not retried** and redirects are **not followed**; `--timeout-ms` only bounds how long the client waits.

## Grant levels

The `mode` from `doctor --json` decides what the credential may do; the meaning matches the [MCP Server](mcp-server.md):

| Mode | `read` | `write` | `paid` |
| --- | --- | --- | --- |
| `read` | ✓ | | |
| `read_write` | ✓ | ✓ | |
| `read_paid` | ✓ | | ✓ |
| `all` | ✓ | ✓ | ✓ |

A missing grant is refused with `forbidden`. Change the key's mode in the panel's **API keys** page; a paired client has to be revoked and paired again.

Run a write with `--dry-run` first, confirm each item, and only then add `--yes`. A paid operation (a replay, a health check, image generation) must state its target, its count and its likely cost, and runs only with explicit approval — never retried automatically.

## Migrating from surowan-utils

The old `surowan-utils` CLI has been removed from the repository; deprecating and unpublishing it on npm is the maintainers' job.

- **Credentials are not shared**: the directory moved from `~/.config/surowan-utils/` to `surowan-client`'s own, so run `login` again or pair again. The old `client-key.pem` cannot be reused.
- **No command maps one-to-one**: the old first-class commands (`invocation list`, `config show`, `prompt get`, `models list`) are gone. Call the route with `exec <METHOD> <PATH>`; to find the path use `surowan-client help search <keyword>`, for example `help search invocation`.
- **A signed credential has to be paired again**: the server-side client still exists, but the old local key file is no longer read.
- **`--json` is stricter**: it used to re-serialize, and now writes the server's bytes.

## Boundaries

- Account, password, passkey and API-key management are not in the client; they are the browser panel's or the server CLI's.
- A secret field only accepts a new plaintext (the server names the Keychain entry itself); an existing entry cannot be selected, and changing a connection address requires resubmitting the secret in the same request. Viewing, rotating and cleaning Keychain entries is the panel's **Keychain** page.
- Query results may carry private messages and prompts; do not publish the whole output.
- The Agent skill is `skills/surowan` in the repository: one skill covers both this client and the [MCP Server](mcp-server.md), preferring MCP when both are available. It only explains which entry to use, the shared rules and how to start this client — it lists no business commands.

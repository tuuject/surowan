# Product knowledge source ledger (English)

This ledger supports local maintenance of `src/platform/prompts/2-product-knowledge.en.md`; it is not injected into the bot prompt. Product facts come only from the English user manuals and their public examples. The Chinese partition is baked from the Chinese tree by `skills/surowan-dev-bake-product-knowledge-zh`.

## Coverage

The manual is packed in both languages under `src/manual/en/` and `src/manual/zh/` with identical relative paths. This bake read the complete English manual tree (`apps/docs/content/en/docs/`), its `_meta.json` files, the public examples and the generated field reference used by the pack.

| Source read | How it was read | Facts selected / routing role |
| --- | --- | --- |
| `index.md` (site landing) | in full | Task entry points and the three documentation parts; not linked from the baked index (the pack replaces it with the generated root index). |
| `guides/index.md` | in full | Product identity (persona-agnostic Harness server), Telegram and Discord as optional platforms, Admin Panel + Playground without either, first-run order. |
| `guides/installation.md` | in full | Docker or host install, one-time-code sign-in, credentials step, first Agent model, `admin.public_url`/passkey note, offline `admin-account`, `manual:prepare`. |
| `guides/first-bot.md` | in full | Token → Keychain entry, connection states, Telegram privacy mode, allowlist (`/allowlist` as the only outside-allowlist command), `/help`, first exchange, silence triage. |
| `guides/first-persona.md` | in full | Two prompt layers, template variables, version history, Playground rehearsal, "a persona grants nothing". |
| `guides/models.md` | in full | Providers vs Models split, metadata lookup and models.dev fallback, nickname, three roles, model-switch stop dialog, health check, `/status` and `/effort` display. |
| `guides/playground.md` | in full | Rooms, Hold/Release, run states, retry vs Resume, room image switch, room exclusions (no gate, no participation, no MCP). |
| `guides/admin.md` | in full | Navigation groups, remote access and `public_url`, no web sign-up, one-time codes, lockout, passkeys, MCP OAuth after `public_url`, `admin-account`, Keychain page, API-key modes, authorized OAuth apps, Tool sessions refresh, panel languages. |
| `guides/agent-assisted.md` | in full | Three credential paths, pairing/signature rules, API-key modes, MCP entry with API keys or OAuth, installing client skills, docs reading methods. |
| `guides/chats.md` | in full | Allowlist scope, Topics, per-Chat model/effort, **`language` setting and its effects**, instructions file, timezone, ignore list, self-service commands and the admin pair `/ignorethem` / `/unignorethem`, active hours, attention window, `ask_only`, proactive replies, per-Chat gate override, MCP binding, removal vs deletion. |
| `guides/tuning.md` | in full | Evidence surfaces, entry gate (modes, bypass list, fail-open, budget), batch timing fields and cross-field rules, harness groups, proactive formula, Reviews export, Resume conditions. |
| `guides/knowledge.md` | in full | Context vs Memo Pad vs group memory vs dictionary, memo lifetimes and injection, consolidation lanes and progress, 30-hour clock, raw-message recall tools and their image refs, dictionary scope/matching/injection/import/merge. |
| `guides/tools.md` | not present in this tree (reorganized) | — |
| `guides/recurring-alarms.md`, `guides/web-search.md`, `guides/mcp.md`, `guides/image-generation.md`, `guides/vision.md`, `guides/stickers.md` | in full | Alarms vs recurring alarms, search/fetch boundaries and image fetch, MCP setup/stdio/progressive/skills/rebinding, image generation workbench/assets/budgets, direct vs Vision understanding, sticker sets and indexing. |
| `guides/maintenance.md` | in full | Image tags, upgrade steps, automatic migrations, deprecated fields, retention sweep contents, backup contents (`VACUUM INTO` + `.images/`), restore checklist. |
| `guides/troubleshooting.md` | in full | `check-config` error shapes, permissions, secret failures per section, panel/pairing codes, model/image faults, Discord connection states, gate and MCP diagnosis, group-memory failure reasons, drift, Resume errors. |
| `configuration/index.md` | in full | Required vs optional sections, strict JSONC, minimal file, examples are not defaults. |
| `configuration/agent.md` | in full | Identity triple, global token budget, send guards, Context retention fields, concurrency/rate limits, deprecated `agent.*` fields. |
| `configuration/lifecycle.md` | in full | Three layers, absent vs null, defaults sources, inheritance table, explicit apply, partial apply, hot vs restart matrix (including `language`), Keychain rotation, deprecated fields. |
| `configuration/providers.md` | in full | Built-in vs custom providers, four API kinds, model entry fields, nickname, compat, tool-schema reduction, references and hot application. |
| `configuration/discord.md` | in full | Optional `discord` section, Developer Portal setup, string IDs, batch timing, channel scope, per-channel `language`, `discord.admins`, `at_only`, 2000-character limit, first-version omissions, two-instances-on-one-token caveat. |
| `configuration/telegram.md` | in full | Optional section and connection states, batch timing, chat/Topic ranges including per-chat `language`, admins, participation, proactive replies, entry gate, group memory, MCP bindings, sticker sets, restart fields. |
| `configuration/mcp.md` | in full | Background connect and degraded state, presentation-only fields, progressive gateway, skill limits, `required` deprecation, stdio-only connection fields. |
| `configuration/storage.md` | in full | `data_dir`/paths, retention fields and sweeps, backup `.images` snapshot, what is never purged. |
| `configuration/vision.md` | in full | Model pair, `thinking_level`, concurrency/cache/budget, degraded behavior without a pair. |
| `configuration/image.md`, `configuration/dictionary.md`, `configuration/tool-model.md`, `configuration/models-dev.md`, `configuration/web-search.md`, `configuration/web-fetch.md`, `configuration/secrets.md`, `configuration/admin.md`, `configuration/developer.md` | in full | Image model capability fields and soft validation, dictionary injection modes and Chat overrides, tool-model inheritance, metadata catalog URL, search providers and URL filters, fetch safety switches, SecretRefs and Keychain, admin restart fields, developer payload/thinking switches and Agentation. |
| `developer/index.md`, `developer/telegram-commands.md`, `developer/discord-commands.md` | in full | Platform/command boundaries, command recognition, tiers, `/help`, error replies, **language behavior and Telegram chat-scoped menus**. |
| `developer/http/index.md`, `developer/http/configuration.md`, `developer/http/audit.md`, `developer/http/data.md`, `developer/http/playground-images.md` | in full | Credentials and permission modes, panel write routes including Chat language, audit/Resume/export surfaces, data and Playground/image routes. |
| `developer/mcp-server.md`, `developer/service-cli.md`, `developer/client-cli.md`, `developer/replay.md`, `developer/extensions.md` | in full | Inbound MCP tools and permissions, API-key and OAuth authentication, service CLI commands, client CLI commands, replay fidelity, System Skills and plugin/execute boundaries (including the localized `manual` space). |

Navigation read: `_nav.json`, `docs/_meta.json`, `guides/_meta.json`, `configuration/_meta.json`, `developer/_meta.json`, `developer/http/_meta.json`.

Public example sources are routed, not copied: `apps/docs/examples/config.example.jsonc` → `examples/config.example.jsonc.md`, `apps/docs/examples/config.minimal.example.jsonc` → `examples/config.minimal.example.jsonc.md`, `apps/docs/examples/system-prompt.example.md` → `examples/system-prompt.example.md`, `docker-compose.yml` → `examples/docker-compose.yml.md`.

Packaging reads only: `scripts/manual-prepare.ts`, `scripts/docs/prepare.ts`, `scripts/docs/generated-pages.ts`, `scripts/docs/config-fields/`, `scripts/docs/interface-catalog/`. None is evidence for product behaviour.

## Selection and omissions

The language refresh adds the per-Chat `language` field (default `zh-CN`, the 11 accepted codes), its effect on command replies/errors, `/help`, the Telegram per-chat menu, the bundled manual and product knowledge, and that it applies hot with the Context kept. It also updates the hot-change list with `language` and `developer` and points to `guides/chats.md`. Discord slash-command descriptions remain default-language because Discord registers one global command list. The manual's `guides/tools.md` was split into topic pages during the public-release reorganization; the links follow the current tree.

The member-pause refresh adds the per-Chat `pause_by_members` field (off by default, hot, groups and Discord channels only), that it opens `/pause` to identifiable members, and that `/resume` stays admin only.

Command discovery and role/scope boundaries outrank numeric ranges. Detailed numeric defaults, API flags, error-code tables, the panel's full page list, installation commands, model ids/prices, Reviews draft format, backup/restore steps, MCP skill sizes and the signature string stay in the linked pages. Natural-language ignore/restore phrases are author-selected intent synonyms, not executable aliases.

## Source gaps and conflicts

- No conflicts were found between the English pages read for this bake.
- `/status` privilege is documented as "anyone"; the index says so.
- `/effort` and `/rebuild_context` argument syntax is documented only by example in the linked command page, not fully enumerated; the index keeps names, scope and tiers.
- The bundled Chinese manual is served for `zh-*` Chats even though it is Simplified Chinese; this is documented in `guides/chats.md` and `developer/extensions.md` and recorded here as a known limitation, not hidden.
- Generated field reference pages are produced from the schema at build time and are routed rather than copied into the index.

## Handoff evidence

Refreshed with `pnpm run manual:prepare` output present so every route can be checked against the packed tree (the manual-pack test verifies both partitions). The last refresh re-read only the passages on who may run `/pause` (`guides/chats.md`, `configuration/telegram.md`, `configuration/discord.md`, `configuration/lifecycle.md`, `developer/telegram-commands.md`, `developer/discord-commands.md`), not whole pages. Measured index after it: 12758 characters, 12834 UTF-8 bytes, GC-style estimate 3218 tokens (`estimateTextTokens`, ASCII/4 plus one per non-ASCII code point; not a model tokenizer). The skill's 2000-token aim is not met, as before; the partition remains above it until content is removed rather than reworded. `/model`, `/effort`, `/cut_topic`, `/rebuild_context`, `/allowlist`, `/pause`, `/resume`, `/ignoreme`, `/unignoreme`, `/ignorethem`, `/unignorethem`, `/whoami`, `/ask`, `/help` and `/status` are covered, including Discord's lack of `/ask` and `/allowlist`.

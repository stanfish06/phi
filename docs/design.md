# Design decisions

Each record states the context, the decision, the alternatives considered and the consequences. `docs/architecture.md` shows how the pieces fit together. To change a decision, edit its record and say what replaced what. `agentdoc index` rebuilds the table below from the records.

| ID | Decision | Instead of |
| --- | --- | --- |
| D1 | Use TypeScript on Bun across the monorepo | A polyglot Go/Rust proxy CLI with Node services |
| D2 | One phi CLI manages service and proxy daemons | Separate per-service CLIs or externally managed processes |
| D3 | SQLite with FTS5 as the message store, structured CLI queries and config view | Postgres reached only through the REST API |
| D4 | Proxy engines stay external binaries behind adapters | Implementing proxy protocols in-process |
| D5 | Local-first declarative deployment with remote requirements documented | Container orchestration and cloud IaC from day one |
| D6 | Phone messages arrive through token-authenticated per-line webhooks | Per-provider polling daemons and built-in GSM hardware control |
| D7 | Email mirrors mu's CLI on SQLite FTS5 instead of Xapian | Reimplementing only a minimal mail fetcher or embedding mu4e |
| D8 | Grouped colorized CLI with structured queries, no raw SQL passthrough | A flat help screen and `phi db query <sql>` |
| D9 | Built-in IMAP sync service storing messages in SQLite | Depending on isync/mbsync or an IMAP library |
| D10 | Raw email stored only in SQLite; no Maildir files | Keeping Maildir files and SQLite metadata as two sources of truth |
| D11 | CLI export to common formats with batch file/directory output | Printing only to stdout or requiring separate tools |
| D12 | Online SQLite snapshots with local/SSH/S3 backup targets and one-off overrides | Manual file copies, WAL-unsafe copies or cloud-only backup tooling |
| D13 | Versioned migration runner with explicit `phi migrate` status/apply and pre-migration snapshots | Ad-hoc schema checks inside open paths with no rollback path |
| D14 | Shared proxy model with per-engine validation, explicit adapter limits and fake-engine tests | Duplicated engine-specific configs or silently dropping unsupported fields |

## D1. Use TypeScript on Bun across the monorepo

Context: The repo contains a message ingestion and indexing service, proxy engine adapters, and one CLI that supervises processes and opens the database. Configuration schemas and REST types are shared across all of them.

Decision: All packages use TypeScript and run on Bun. The repo is a Bun workspace with `apps/cli`, `apps/mail`, `apps/proxy`, `packages/shared` and `deploy`.

Alternatives:

- A polyglot Go/Rust proxy CLI with Node services: two toolchains, duplicated contract types, and two build and deployment paths for a local-first tool.
- Node.js with pnpm workspaces: workable, but adds a separate runtime and test runner next to the package manager.

Consequences: One lockfile, one runtime, and shared types imported directly between packages. Bun is the runtime for development and production services. Proxy protocols are not implemented in TypeScript (see D4), so process supervision and external engine configuration are the core of the proxy side.

## D2. One phi CLI manages service and proxy daemons

Context: The mail daemon and up to four proxy engines run as separate processes. Starting, stopping and checking them through separate tools or shell scripts would duplicate pid and status handling.

Decision: `apps/cli` is the only user-facing control entrypoint. It provides `phi up [all|mail|messages|email|proxy|ENGINE]`, `phi down` with the same targets, `phi status [--watch]` (mail and proxy statuses), `phi proxy start|stop|check`, and mail/backup commands. `apps/proxy` exposes adapter and supervision logic as a library used by the CLI. Daemon process state lives under the phi state directory.

Alternatives:

- Separate per-service CLIs: each binary repeats config loading, status reporting and process supervision.
- Externally managed processes (systemd or Docker Compose locally): requires the user to install and learn an extra process manager before the first run.

Consequences: One place records pids, logs and status. The CLI must handle stale pid files, idempotent starts and stops, and graceful stop timeouts. Remote deployments can wrap the same service processes in systemd units while keeping the same config and commands.

## D3. SQLite with FTS5 as the message store, structured CLI queries and config view

Context: phi is local-first for a single user with a personal message volume. The CLI must query the message database directly, and the mail service must expose a REST API over the same data.

Decision: Use a single SQLite database in WAL mode with phone and email tables and external-content FTS5 tables using the trigram tokenizer for substring and CJK search. `apps/mail` owns schema migrations and writes; the CLI calls its typed operations. `phi messages` and `phi email find` expose structured query commands and print table, JSON or CSV; raw SQL is left to `sqlite3` against the database path shown by `phi config`.

Alternatives:

- Postgres reached only through the REST API: adds a server process and credentials to local setup, and makes direct CLI query depend on a running service.
- Separate search engine for full text: another daemon and sync path for a single-user local store.

Consequences: Backup is a file copy plus WAL checkpoint. The mail daemon and email CLI commands serialize writes through SQLite WAL and a 5 second busy timeout; concurrent remote multi-user access is out of scope. `phi messages` opens read-only and hits `SQLITE_BUSY` only during brief write transactions or checkpoints.

## D4. Proxy engines stay external binaries behind adapters

Context: sing-box, clash, xray and dae each have their own config format, validation command and control surface. They change on their own release cadence.

Decision: Engines are external binaries found in `PATH` or configured in `phi.toml`. `apps/proxy` has one adapter per engine behind the shared `ProxyEngine` interface in `packages/shared/src/proxy.ts`: render config from the shared model, validate with the engine binary before staging/spawning, start, stop and check. `check` combines process liveness with the configured API probe (sing-box/clash) or process liveness alone (xray/dae).

Alternatives:

- Implement proxy protocols in-process: large scope and duplicates mature engines.
- Only emit config files and leave supervision to the user: conflicts with D2, which makes `phi` responsible for daemon lifecycle.

Consequences: Engine installation stays the user's or deploy script's responsibility. Adapter tests need real engine binaries for end-to-end coverage and fake engine scripts for unit tests. Adding an engine touches `apps/proxy` and `packages/shared` but not `apps/cli`.

## D5. Local-first declarative deployment with remote requirements documented

Context: Setup must be quick and declarative both locally and remotely. Remote hosts vary in available tooling, and no remote target is fixed yet.

Decision: One `phi.toml` per host declares enabled services, mail sources and proxy engines. `phi up` applies it locally. Remote deployment requirements are written as a contract in `docs/deploy-remote.md` and automated only after local flows are stable.

Alternatives:

- Docker Compose, Terraform or Ansible from day one: extra tooling and network assumptions before the local single-host flow works.
- Imperative shell scripts without a config file: no single source for status and lifecycle commands.

Consequences: Local setup needs only Bun and the chosen engine binaries. `deploy/` holds idempotent local setup scripts and config templates. Remote work reuses the same `phi.toml` and commands behind systemd units; the config schema stays open to change until remote setup is implemented.

## D6. Phone messages arrive through token-authenticated per-line webhooks

Context: An SMS is delivered to a phone number; the SIM can live in an Android phone, an iPhone, a serial modem, or a virtual/CPaaS number. Each of those gateways can post received messages to an HTTP endpoint, while phi should not tie a line to one device class or carrier integration.

Decision: Each phone line is a `[mail.sources.<name>]` entry with optional `type = "webhook"` (the only built-in type), `country`, E.164 `phone_number`, and a token from `*_env` or `*_file`. `apps/mail` exposes `POST /api/hooks/sms/<source>`, verifies the source token from `Authorization: Bearer`, `X-Phi-Token` or `?token=`, parses JSON or form-encoded payloads with case-insensitive field aliases, normalizes the sender, and inserts a deduplicated message row referencing the line. Any gateway that can POST to the URL feeds the line.

Alternatives:

- Per-provider source types (`iphone`, `virtual-phone`): couples line config to one device or provider payload shape and duplicates the same webhook parser.
- Per-provider polling daemons: require provider credentials and provider-specific history models, and a physical SIM's messages are not exposed through an API.
- Built-in GSM hardware control: requires serial modem ownership and AT-command drivers inside phi, while Android/iPhone/virtual providers already terminate the carrier link.

Consequences: Every phone line needs an inbound HTTP path; local usage targets loopback, and remote gateways need a TLS reverse proxy or tunnel. Gateways with custom headers can send the token as a header; URL-only senders use the query parameter. Provider-specific HMAC/signature verification and history backfill are added as adapters while the line and message schema stays fixed.


## D7. Email mirrors mu's CLI on SQLite FTS5 instead of Xapian

Context: Email needs the local workflow of GNU mu: search with `from:`/`subject:`/flag/date/size fields, view and extract MIME parts, move messages and flags, labels, contacts, threads and PGP/MIME verification. mu uses Xapian and a Maildir store with mu4e/Guile integrations.

Decision: Port mu's query language, command structure, output formats, bookmarks, contacts formats and operations to `apps/mail/src/email/` on SQLite FTS5. Store labels in `email_labels`/`email_message_labels`. Maildir files from the original version are replaced by SQLite raw blobs in D10. Do not replicate `mu server`, `scm` or `script`.

Alternatives:

- A minimal email fetcher with only list and search: misses mu's extract/labels/cfind/threading workflows.
- Keep mu's Xapian store and shell out to the mu binary: adds a C++ dependency and two databases; SQLite FTS5 handles substring and CJK matching.
- Keep the original Maildir source of truth: caused the two-place consistency failures resolved by D10.

Consequences: One SQLite file holds phone and email data; backup stays a file copy and the CLI works without a daemon. Xapian tuning and mu4e server integrations are not available; PDF attachment text requires `pdftotext` and verification requires `gpg`. Maildir-only commands (`mkdir`, `links`, file-based move) are dropped. Mapping details are in `docs/mail-email.md`.

## D8. Grouped colorized CLI with structured queries, no raw SQL passthrough

Context: A flat help screen mixed lifecycle, phone and email commands, and `phi db query` only forwarded raw SQL, duplicating `sqlite3` while hiding the structured message filters and output formats.

Decision: `apps/cli/src/help.ts` groups commands (Services, Messages, Email, Config), wraps descriptions to the terminal width, and applies ANSI styling only when the stream is a TTY, `NO_COLOR` is unset and `TERM` is not `dumb`; `format.ts` holds shared colors and table/CSV/JSON formatting. `phi messages` exposes typed phone filters (`--source`, `--country`, `--from`, `--since`, `--until`, `--limit`, `--offset`, `--format`) and full-text query terms. `phi config` pretty-prints the effective config with secrets redacted and the database path (`--json` for machine output), replacing the removed `phi db path` and raw SQL subcommand. Email has its own grouped `phi email` command tree.

Alternatives:

- Keep `phi db query <sql>` next to new commands: two query surfaces, raw SQL in user muscle memory, and no shared validation or structured output schema.
- Adopt a CLI framework or color library: extra dependencies for a small command table; `node:util.parseArgs`-style parsing and hand-written option specs keep startup fast.

Consequences: Help is longer but scanned by group; command-specific usage is available with `phi <command> --help`; scripts get stable table/CSV/JSON output from structured queries. The command parser is local to `apps/cli` and must stay in sync with the help table.


## D9. Built-in IMAP sync service storing messages in SQLite

Context: Gmail and other IMAP servers need to pull messages and flags into phi without relying on an external sync binary. The project goal is to stay independent of external tools where a focused implementation is practical; proxy engines stay external because protocol/OS-surface maintenance is much larger.

Decision: Implement an IMAP4rev1 client/sync loop in `apps/mail/src/imap/`: implicit TLS via `node:tls`, `LOGIN` with an app password from `password_env`/`password_file`, `SELECT`, `UID FETCH` for `UID FLAGS` metadata and batched `BODY.PEEK[]`, and `LOGOUT`. Configure `[mail.accounts.<name>]` with logical `folder_prefix`. Store state in `email_imap_folders` and messages directly in `email_messages` with IMAP identity columns. Each batch commits raw blobs and parsed rows in one transaction; missing UIDs are detected from the flags pass so interrupted syncs resume without refetching stored messages. `phi email sync` runs one pass; the daemon polls enabled accounts using `poll_interval_seconds`.

Alternatives:

- Require `isync`/`mbsync` or `offlineimap`: adds an external binary and second config/state path for a sync job phi can own.
- Use a third-party IMAP library: another dependency; `node:tls` plus a literal parser covers `LOGIN`/`SELECT`/`UID FETCH`.
- Fetch into Maildir first: replaced by D10; direct SQLite writes give atomic checkpoints and no filesystem sync step.
- Full two-way sync, IDLE and OAuth2 up front: larger scope; app passwords and polling cover the first Gmail test.

Consequences: Gmail sync needs only Bun and an app password; schema version 4 uses SQLite for raw messages and sync state. Current limits: one-way server-to-local sync, remote expunges not removed locally, local moves/flags not pushed, polling instead of `IDLE`, no OAuth2/XOAUTH2 or QRESYNC. Covered by fake IMAP tests; one live Gmail pass validates login.

## D10. Raw email stored only in SQLite; no Maildir files

Context: The first email implementation followed mu's Maildir storage and wrote files while storing parsed rows and UID mappings in SQLite. Deleting the Maildir folder left orphaned DB rows and broken paths; interrupted syncs had files without indexed rows; flag changes required file renames and dual updates. Two writable sources of truth made failure states inevitable for no benefit to a single-user tool whose UI is phi itself.

Decision: Store the complete raw RFC 822 message as `email_messages.raw BLOB` in `phi.db` alongside parsed metadata, parts metadata, flags, logical folder and IMAP identity columns. Use `db://email/<id>` as a stable reference (`path`); labels, contacts, threads and FTS stay in the same database. IMAP sync writes rows directly in batch transactions; flags and folder moves are `UPDATE` statements; deleting a row removes the content. Keep logical folder paths (`/gmail/INBOX`, `/imported`) in the existing `maildir` column for query compatibility, and accept legacy `maildir` in account config as an alias for `folder_prefix`; neither refers to filesystem storage. Version 4 migration imports existing `path` files into `raw`, drops rows whose files are missing, copies IMAP identity from the old mapping table, rewrites paths to `db://email/<id>` and drops `email_imap_messages`.

Alternatives:

- Keep Maildir as the source of truth and synchronize DB metadata: produces the dual-write failures above and makes deletion/interruption unsafe.
- Store raw messages in a separate content database: more files to back up and cross-database transactions for no benefit at personal mailbox scale.
- Keep Maildir-compatible export as a storage target: instead, `email export --format eml|mbox` writes files on demand.

Consequences: One database is the single source of truth and single backup unit; interrupted sync and deletion are consistent. Database size grows with raw mail (about the size of the mailbox). Schema version moves to 4; migration preserves readable legacy files and drops orphan rows. Maildir-only commands and flags (`email mkdir`, `links`, filesystem move) are removed; `email add` imports `.eml` files and `email export` writes eml/mbox/text formats on demand. `email index` becomes a reparse of stored blobs.

## D11. CLI export to common formats with batch file/directory output

Context: Stored phone messages and emails need to leave phi as ordinary files for sharing, archiving and scripts, not only stdout tables. A single message export should write one file; a query export should handle a batch without shell loops.

Decision: Add `phi email export [ID|QUERY]...` with formats `txt`, `md`, `html`, `json`, `jsonl`, `eml`, `mbox` and `-o/--output`/`--split`; a file path writes a combined result, a directory (existing or ending `/`) or `--split` writes one `<id>-<slug>.<ext>` file per message, and stdout is the default. Add `--output FILE` plus `md`/`txt` formats to `phi messages`, `--output` to `email find`/`view`/`cfind`/`config`, and infer format from file extension when not explicitly specified. Keep secrets redacted in config export and never include raw mail in JSON (raw bytes are only for `eml`/`mbox`).

Alternatives:

- Shell redirection only: cannot batch into per-message files or infer common formats; binary `eml` output is awkward in a TTY.
- Always zip/tar batches: requires archive support and hides per-message files from normal tools.

Consequences: One consistent `--output`/format convention across data commands; output writes create parent directories and report `wrote <path>` unless `--quiet`; phone/message and email exports are covered by CLI integration tests.


## D12. Online SQLite snapshots with local/SSH/S3 backup targets and one-off overrides

Context: `phi.db` holds phone messages, email raw blobs, labels, contacts and sync state. Copying the file while the daemon runs misses WAL state or copies a torn page; copying WAL sidecars by hand is error-prone. The host also needs remote copies for disk-loss recovery and ad-hoc backups without editing config.

Decision: `phi backup` snapshots the database online with SQLite `VACUUM INTO` into `backup.dir` (default `${XDG_DATA_HOME}/phi/backups`), verifies `PRAGMA integrity_check`, sets mode `0600`, and prunes to `backup.keep` (default 14). `phi backup create` (or bare `phi backup`) pushes to all configured `[backup.targets.<name>]`: `local` directory, `ssh` via OpenSSH `BatchMode=yes` (mkdir/cat/ls over ssh), or S3-compatible via SigV4 over `fetch` with credentials from `*_env`/`*_file`/`.env`. One-off overrides for a single run: `--output FILE` (exact path, no prune), `--dir DIR`, `--target NAME`/`--targets`, `--no-targets`, `--keep N`, `--no-prune`, `--quiet`. `list`/`push`/`pull`/`prune` cover local and remote snapshots; `restore` requires services stopped, checks integrity, replaces the DB atomically and removes stale WAL/SHM sidecars.

Alternatives:

- Shell scripts around `cp`/`rsync`: unsafe while SQLite WAL is active and no integrity check or retention.
- Only `litestream`/cloud backup: external daemon/storage coupling and no local/SSH target parity.
- Always requiring explicit CLI flags: tedious for the common daily trigger, so defaults from config apply and flags override only for one-off runs.

Consequences: Daily backup is one command; one-off backups stay local/exact when requested; remote targets are optional and independent. Snapshots are full copies (not incremental) and S3 encryption is transport-only today; remote retention/pruning is manual (`list`/`pull`; local prune only). Backup secrets resolve through `.env` fallback and stay redacted in `phi config`.

## D13. Versioned migration runner with explicit `phi migrate` status/apply and pre-migration snapshots

Context: Schema evolution started as inline version checks inside `openDatabase`. Automatic migration on open is convenient but leaves no explicit inspection point, no backup-before-upgrade path, and mixes schema definitions with store queries. Email v4 migration also reads legacy Maildir files, so users need clear instructions before and after upgrading.

Decision: Move schema definitions and versioned `Migration` objects into `apps/mail/src/migrations.ts` with `MIGRATIONS`, `migrationStatus`, `getSchemaVersion` and `runMigrations`. `runMigrations` applies all pending versions in one transaction and advances `PRAGMA user_version` per step; `openDatabase` still runs it automatically. Add `phi migrate`: `--status` and `--dry-run` show current/latest/pending without changes; applying refuses while mail services run unless `--force`; `--backup` creates a local snapshot into `backup.dir` before applying; `--quiet` suppresses output. Document the explicit workflow and rollback in `docs/migrations.md`.

Alternatives:

- Keep inline version checks: works but no listing, no dry-run/status, no safe service check or backup hook.
- Require manual migration before every open: breaks daily CLI usage and risks running queries against an older schema.
- Use an external migration framework: another dependency for a handful of ordered SQL migrations; the runner is ~100 lines.

Consequences: Upgrades remain automatic for convenience, while operators can inspect, back up, apply and roll back deliberately. Migration 4 imports readable legacy files into `email_messages.raw`, drops rows whose files disappeared, copies IMAP identity and drops `email_imap_messages`; later migrations append to the ordered array and bump `PRAGMA user_version`. Tests cover ordering, idempotency, newer-schema rejection, `phi migrate --status/--dry-run/--backup`, and rollback via `backup restore`.


## D14. Shared proxy model with per-engine validation, explicit adapter limits and fake-engine tests

Context: sing-box, clash/mihomo, xray and dae have different config formats and command lines, but users configure one host through one `phi.toml`. Copying full engine configs into phi would not be unified; silently dropping fields an engine cannot represent produces configs that lie about routing or groups.

Decision: Define one shared proxy model in `packages/shared/src/proxy.ts` and load it from `[proxy]`: `inbound` (`listen`, `mixed_port`, `socks_port`, `http_port`, `allow_lan`, `tun`), `nodes` (`socks`, `http`, `shadowsocks`, `vmess`, `vless`, `trojan`, `anytls`, `hysteria2`, `tuic`, `wireguard` with server/port/credentials, structured `transport` and `tls` objects covering ws/grpc, WS Host/headers, ALPN, uTLS fingerprint, VLESS Reality, shadowsocks plugins, Hysteria2 obfs/bandwidth and TUIC congestion/relay modes, optional `dialer` chaining to another node/group, or WireGuard keys/addresses/mtu/reserved and `*_env`/`*_file` credentials), `groups` (`select`, `url-test`, `fallback` with ordered proxies, URL, interval, tolerance), `rules` (`domain`, `domain_suffix`, `domain_keyword`, `domain_regex`, `ip_cidr`, `geosite`, `geoip`, `asn`, `rule_set`, `process_name`, `process_path` to a node/group/`direct`/`reject`), `[proxy.rule_sets.<name>]` (url/path, format, behavior, interval, detour), `[proxy.dns]` (servers, strategy, detour, leak_protection, fake_ip), `final`, and `[proxy.engines.<name>]` (`enabled`, `binary`, optional `api_port` and `api_secret_env/file`; openvpn requires `config_file` and runs a provider `.ovpn` profile system-wide). Config validation resolves secrets in `"proxy"` mode, rejects unknown node fields, missing required credentials, duplicate/reserved names, unknown outbounds, group cycles and unsupported API probes. Adapters render and validate their engine's native config; validation runs against a temporary file before the final config is staged atomically with mode `0600`. `apps/proxy` supervises detached processes with pid/log files under `${XDG_STATE_HOME}/phi/<engine>/`, idempotent start/stop, stale pid cleanup, and `phi proxy start|stop|check`; `phi up/down/status` include selected engines and `proxy`. `phi proxy test` resolves node/group selectors, calls Clash API `/proxies/<name>/delay` against a running sing-box/clash `api_port` when available, or falls back to TCP connect latency with concurrency and timeout limits; per-node failures return non-zero. `phi proxy pac` generates a browser PAC file from rule matchers it can express (failing on unsupported matchers rather than dropping them), `phi proxy lan` reports LAN addresses/ports and gateway hints, and `phi proxy export` renders a native engine config to stdout or a mode `0600` file for distribution to other clients. `phi server render <shadowsocks|vless-reality|vless-ws-cdn|vmess-ws-cdn>` generates a local server bundle (sing-box/xray config, systemd unit, Nginx CDN reverse proxy, BBR sysctl, client node/env snippet) without remote SSH actions; generated secrets are written mode `0600` and existing files are not overwritten without `--force`. `[proxy.subscriptions.<name>]` entries fetch Clash YAML (proxies/groups/supported rules) or base64/plain URI lists (`ss`, `vmess`, `vless`, `trojan`, `anytls`, `hysteria2`, `tuic`, `socks`, `http`, `wireguard`) via `phi proxy subscription add|list|update|remove`; parsed snapshots and raw bodies live under `${XDG_STATE_HOME}/phi/subscriptions/` with mode `0600`, enabled snapshots merge into the model before outbound/cycle validation, user rules precede imported rules, and failed refreshes retain the previous snapshot with `lastError`.

Adapter limits are explicit (validation errors, no silent drops): sing-box rejects `fallback` groups; xray rejects groups, `mixed_port`, TUN, shadowsocks plugins, `rule_sets`, `asn` and `process_path`; dae rejects local inbound ports, grpc, WireGuard reserved bytes, Reality, TLS alpn/fingerprint, ws host/headers, shadowsocks plugins, chains, `rule_sets`, `asn` and `process_path`, maps `reject` to built-in `block` and renders context-specific dae domain/dip/pname matchers; sing-box renders `geosite`/`geoip` via remote rule_sets plus AnyTLS/Hysteria2/TUIC and rejects `asn`, non-salamander Hysteria2 obfs and DNS fake-ip filters; clash renders AnyTLS/Hysteria2/TUIC, GEOSITE/GEOIP/ASN/process/rule-provider rules plus DNS fake-ip/respect-rules and rejects non-clash rule_set formats and DNS strategy/detour; xray rejects AnyTLS/Hysteria2/TUIC, DNS fake_ip/detour and renders DNS servers/queryStrategy; dae rejects AnyTLS/Hysteria2/TUIC and [proxy.dns]; openvpn rejects nodes/groups/rules/inbound because it runs a profile system-wide (no group routing). `api_port` is supported for sing-box/clash Clash-API `/version` probes with optional bearer secret; xray/dae use process liveness. Tests render all four adapters from the shared model and drive lifecycle/validation/up/status with fake engine executables; real engine binaries are not required in CI.

Alternatives:

- Separate per-engine config formats in `phi.toml`: duplicates node/group/rule definitions and breaks one-host switching.
- Let adapters silently ignore unsupported fields: wrong routing/group behavior with no warning.
- Require real binary installations in CI: unavailable across environments and slows tests; fake binaries verify validation/start/stop/pid/probe paths while render tests verify native config shapes.

Consequences: Common setups (socks/http/ss/vmess/vless/trojan nodes, select/url-test/fallback where supported, domain/suffix/CIDR rules) work from one model across engines, with clear errors for engine-specific gaps. As engines evolve, adapter validation and render functions plus the skill reference stay the source of truth.

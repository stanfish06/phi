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
| D7 | Email mirrors mu's Maildir CLI on SQLite FTS5 instead of Xapian | Reimplementing only a minimal mail fetcher or embedding mu4e |
| D8 | Grouped colorized CLI with structured queries, no raw SQL passthrough | A flat help screen and `phi db query <sql>` |
| D9 | Built-in IMAP sync service on Maildir and SQLite | Depending on isync/mbsync or an IMAP library |

## D1. Use TypeScript on Bun across the monorepo

Context: The repo contains a message ingestion and indexing service, proxy engine adapters, and one CLI that supervises processes and opens the database. Configuration schemas and REST types are shared across all of them.

Decision: All packages use TypeScript and run on Bun. The repo is a Bun workspace with `apps/cli`, `apps/mail`, `apps/proxy`, `packages/shared` and `deploy`.

Alternatives:

- A polyglot Go/Rust proxy CLI with Node services: two toolchains, duplicated contract types, and two build and deployment paths for a local-first tool.
- Node.js with pnpm workspaces: workable, but adds a separate runtime and test runner next to the package manager.

Consequences: One lockfile, one runtime, and shared types imported directly between packages. Bun is the runtime for development and production services. Proxy protocols are not implemented in TypeScript (see D4), so process supervision and external engine configuration are the core of the proxy side.

## D2. One phi CLI manages service and proxy daemons

Context: The mail daemon and up to four proxy engines run as separate processes. Starting, stopping and checking them through separate tools or shell scripts would duplicate pid and status handling.

Decision: `apps/cli` is the only user-facing control entrypoint. It provides `phi up`, `phi down`, `phi status`, `phi proxy start|stop|check`, and mail query commands. `apps/proxy` exposes adapter and supervision logic as a library used by the CLI. Daemon process state lives under the phi state directory.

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

Decision: Engines are external binaries found in `PATH` or configured in `phi.toml`. `apps/proxy` has one adapter per engine behind the shared `ProxyEngine` interface: render config from the shared model, validate, start, stop and check. `check` combines process liveness with an engine-specific probe.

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


## D7. Email mirrors mu's Maildir CLI on SQLite FTS5 instead of Xapian

Context: Email needs the same local workflow as GNU mu: index Maildirs, query with `from:`/`subject:`/flag/date/size fields, view and extract MIME parts, move messages and their flags, labels, contacts, threads and PGP/MIME verification. mu's index backend is Xapian and its ecosystem includes mu4e and a Guile server.

Decision: Port mu's CLI behavior and storage semantics to `apps/mail/src/email/` on top of the shared SQLite database and FTS5 trigram tokenizer. Keep Maildir files as the source of truth, store labels in `email_labels`/`email_message_labels` instead of filenames, and keep the mu query language, output formats (`plain`, `links`, `xml`, `sexp`, `json`, `json2`), bookmarks, contacts formats and command flags. Do not replicate `mu server`, `scm` or `script`, which serve mu4e/Guile integrations.

Alternatives:

- A minimal email fetcher with only list and search: misses mu's move/flag, extract, labels, cfind and threading workflows.
- Keep mu's Xapian store and shell out to the mu binary: adds a C++ dependency and two databases; SQLite FTS5 already handles substring and CJK matching.
- Build an IMAP client instead of reading Maildir: requires credentials and a network sync layer, while existing Maildir consumers already write files.

Consequences: One SQLite file holds phone and email data, backup stays a file copy, and the CLI works without a daemon. Xapian-only tuning and mu4e server integrations are not available; PDF attachment text requires `pdftotext` and verification requires `gpg`, both optional. Mapping details and intentional deviations are in `docs/mail-email.md`.

## D8. Grouped colorized CLI with structured queries, no raw SQL passthrough

Context: A flat help screen mixed lifecycle, phone and email commands, and `phi db query` only forwarded raw SQL, duplicating `sqlite3` while hiding the structured message filters and output formats.

Decision: `apps/cli/src/help.ts` groups commands (Services, Messages, Email, Config), wraps descriptions to the terminal width, and applies ANSI styling only when the stream is a TTY, `NO_COLOR` is unset and `TERM` is not `dumb`; `format.ts` holds shared colors and table/CSV/JSON formatting. `phi messages` exposes typed phone filters (`--source`, `--country`, `--from`, `--since`, `--until`, `--limit`, `--offset`, `--format`) and full-text query terms. `phi config` pretty-prints the effective config with secrets redacted and the database path (`--json` for machine output), replacing the removed `phi db path` and raw SQL subcommand. Email has its own grouped `phi email` command tree.

Alternatives:

- Keep `phi db query <sql>` next to new commands: two query surfaces, raw SQL in user muscle memory, and no shared validation or structured output schema.
- Adopt a CLI framework or color library: extra dependencies for a small command table; `node:util.parseArgs`-style parsing and hand-written option specs keep startup fast.

Consequences: Help is longer but scanned by group; command-specific usage is available with `phi <command> --help`; scripts get stable table/CSV/JSON output from structured queries. The command parser is local to `apps/cli` and must stay in sync with the help table.


## D9. Built-in IMAP sync service on Maildir and SQLite

Context: Email reaches phi through Maildir files today. Gmail and other IMAP servers need to pull messages and flags into that Maildir without relying on an external sync binary, while keeping the existing mu-style commands and one SQLite file. The project goal is to stay independent of external tools where a focused implementation is practical; proxy engines remain external because protocol and OS-surface maintenance is much larger.

Decision: Implement a small IMAP4rev1 client and sync loop inside `apps/mail/src/imap/`: implicit TLS by default via `node:tls`, `LOGIN` with an app password from `password_env`/`password_file`, `SELECT`, `UID FETCH` with `BODY.PEEK[]` and `UID FLAGS`, and `LOGOUT`. Configure accounts in `[mail.accounts.<name>]`. Store folder sync state in `email_imap_folders` and UID-to-file mappings in `email_imap_messages`. Write fetched messages atomically as Maildir files with `imap-<uid>:2,<flags>` names, then reuse the existing indexer. Reconcile server flags by renaming files and updating `email_messages.path` in place so row ids and labels survive. `phi email sync` runs one pass; the mail daemon polls enabled accounts using `poll_interval_seconds`.

Alternatives:

- Require `isync`/`mbsync` or `offlineimap`: quick to wire for a test, but adds an external binary and a second configuration/state path for a sync job phi can own.
- Pull through a third-party IMAP library: another dependency and less control over the small command subset; `node:tls` plus a response/literal parser is enough for `LOGIN`/`SELECT`/`UID FETCH`.
- Fetch directly into SQLite without Maildir files: diverges from mu's file-backed model and breaks `view`, `extract`, `move` and file-source indexing.
- Implement full two-way sync, IDLE and OAuth2 up front: much larger scope; app passwords and periodic polling cover the first real Gmail test.

Consequences: Gmail sync needs only Bun plus an app password; no `isync` binary or Xapian dependency. Schema increments to version 3 with two IMAP state tables. Current limits are explicit: one-way server-to-local sync, remote expunges not removed locally, local moves/flags not pushed, polling instead of `IDLE`, and no OAuth2/XOAUTH2 or QRESYNC yet. The literal parser and command subset are covered by in-process fake IMAP tests plus one live Gmail pass.

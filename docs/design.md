# Design decisions

Each record states the context, the decision, the alternatives considered and the consequences. `docs/architecture.md` shows how the pieces fit together. To change a decision, edit its record and say what replaced what. `agentdoc index` rebuilds the table below from the records.

| ID | Decision | Instead of |
| --- | --- | --- |
| D1 | Use TypeScript on Bun across the monorepo | A polyglot Go/Rust proxy CLI with Node services |
| D2 | One phi CLI manages service and proxy daemons | Separate per-service CLIs or externally managed processes |
| D3 | SQLite with FTS5 as the message store with direct CLI access | Postgres reached only through the REST API |
| D4 | Proxy engines stay external binaries behind adapters | Implementing proxy protocols in-process |
| D5 | Local-first declarative deployment with remote requirements documented | Container orchestration and cloud IaC from day one |
| D6 | Phone messages arrive through token-authenticated per-line webhooks | Per-provider polling daemons and built-in GSM hardware control |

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

## D3. SQLite with FTS5 as the message store with direct CLI access

Context: phi is local-first for a single user with a personal message volume. The CLI must query the message database directly, and the mail service must expose a REST API over the same data.

Decision: Use a single SQLite database in WAL mode with a normal messages table and an external-content FTS5 table using the trigram tokenizer for substring and CJK search. `apps/mail` is the only writer and owns schema migrations. `phi db query` opens the database read-only and runs SELECT queries, printing a table, JSON or CSV.

Alternatives:

- Postgres reached only through the REST API: adds a server process and credentials to local setup, and makes direct CLI query depend on a running service.
- Separate search engine for full text: another daemon and sync path for a single-user local store.

Consequences: Backup is a file copy plus WAL checkpoint. Only one writer exists, and concurrent remote multi-user access is out of scope. Read-only CLI queries hit `SQLITE_BUSY` only during brief write transactions or checkpoints and respect a busy timeout.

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

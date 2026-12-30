# Architecture

How the parts of phi fit together. The reasons behind each choice are records in `docs/design.md`; this file says what exists and how it connects.

## Scope

phi is a local-first toolkit for one host, delivered as a TypeScript monorepo on Bun.

- `apps/mail` receives email and phone (SMS) messages, indexes them in SQLite, and serves a REST API.
- `apps/proxy` renders configs for and supervises the proxy engines sing-box, clash, xray and dae.
- `apps/cli` is the single `phi` entrypoint: it loads one declarative `phi.toml`, starts, stops and checks services and proxy engines, and queries the message database directly.

phi does not include a web UI, multi-tenant hosting, in-process proxy protocol implementations, or remote deployment automation. Remote requirements are documented in `docs/deploy-remote.md`.

## Deployment

Local deployment is one host, one user, one config file. `phi up` reads `phi.toml`, validates it, starts the mail daemon and the declared proxy engines, and records process state under the user's state directory. `phi down` stops what `phi up` started.

```mermaid
flowchart TB
    config["phi.toml"] --> cli["phi CLI (apps/cli)"]
    cli --> supervisor["process supervisor"]
    supervisor --> mail["apps/mail daemon"]
    supervisor --> adapters["apps/proxy adapters"]
    adapters --> singbox["sing-box process"]
    adapters --> clash["clash process"]
    adapters --> xray["xray process"]
    adapters --> dae["dae process"]
    mail --> db[("SQLite phi.db with FTS5")]
    api["REST API (loopback)"] --- mail
    cli -->|"read-only query"| db
```

The mail daemon is a long-running process. Proxy engines are external binaries found in `PATH` or at a path declared in `phi.toml`; each engine runs as its own child process. `phi` does not install engine binaries.

## Modules

| Module | Stack | Owns |
| --- | --- | --- |
| `apps/cli/` | Bun TypeScript | `phi` entrypoint, config resolution, `up`/`down`/`status`, proxy lifecycle commands, direct database query command, process supervisor |
| `apps/mail/` | Bun TypeScript | message ingestion workers, source adapters, REST API, all writes to the message database |
| `apps/proxy/` | Bun TypeScript | one adapter per proxy engine: config rendering, start, stop, check; engine-specific config validation |
| `packages/shared/` | TypeScript | `phi.toml` schema, REST contracts, proxy adapter interface, shared status and error types |
| `deploy/` | Bun TypeScript | local setup scripts and config templates, remote deployment requirements |

## Contracts

Every value crossing a process or package boundary is typed once in `packages/shared` and imported by both sides.

| Contract | Defined in | Consumed by |
| --- | --- | --- |
| `phi.toml` schema (services, mail sources, proxy engines) | packages/shared/src/config.ts | `apps/cli`, `apps/mail`, `apps/proxy` |
| REST routes and JSON payloads for messages, search and health | packages/shared/src/mail-api.ts | `apps/mail` server, `apps/cli` remote query command |
| `ProxyEngine` interface: `renderConfig`, `start`, `stop`, `check` | packages/shared/src/proxy.ts | `apps/proxy`, `apps/cli` supervisor |
| `ServiceStatus`: `running`, `stopped`, `unhealthy` with detail | packages/shared/src/status.ts | `apps/cli`, `apps/mail` health route |

## Storage

| Store | Location | Writer | Retention |
| --- | --- | --- | --- |
| Message database | `${XDG_DATA_HOME:-~/.local/share}/phi/phi.db` | `apps/mail` only | kept until the user deletes messages or the file |
| Proxy runtime state: generated engine configs, pid files, logs | `${XDG_STATE_HOME:-~/.local/state}/phi/` | `apps/cli` supervisor and `apps/proxy` | latest config; logs rotated by size |
| Declarative config | `${XDG_CONFIG_HOME:-~/.config}/phi/phi.toml` | user | not managed by phi |

The message database uses SQLite in WAL mode. Messages live in a normal table; a contentless FTS5 table indexes sender, recipients, subject and body for full-text search. The CLI opens the database in read-only mode for `phi db query`; all writes go through `apps/mail` so deduplication and migrations stay in one place.

## Flows

### Message ingestion

Source adapters poll or accept messages, normalize them into a single message record, deduplicate by source and source message id, and write batches in a transaction. The FTS index updates in the same transaction.

```mermaid
sequenceDiagram
    participant S as source adapter (IMAP or SMS webhook)
    participant M as apps/mail
    participant D as SQLite phi.db
    S->>M: normalized message batch
    M->>D: BEGIN; insert messages; insert FTS rows; COMMIT
    D-->>M: committed
    M-->>S: acknowledge source cursor or webhook
```

### Message query

The REST API and the CLI read the same database. The API is the path for remote callers and full payloads; `phi db query` is the local read-only shortcut.

```mermaid
sequenceDiagram
    participant C as client or phi CLI
    participant A as apps/mail REST API
    participant D as SQLite phi.db
    alt REST request
        C->>A: GET /messages?q=...
        A->>D: FTS5 MATCH and filters
        D-->>A: rows
        A-->>C: JSON page
    else direct query
        C->>D: read-only SELECT
        D-->>C: rows (table, JSON or CSV)
    end
```

### Proxy engine lifecycle

`phi proxy start <engine>` renders the engine config from `phi.toml`, validates it with the engine binary where the engine supports a validate command, writes it to the state directory, spawns the engine, and records its pid and log path. `check` reports process state plus an engine-specific probe. `stop` sends the engine's stop signal and waits for exit.

```mermaid
sequenceDiagram
    participant U as user
    participant C as phi CLI
    participant P as apps/proxy adapter
    participant E as engine binary
    participant S as state directory
    U->>C: phi proxy start sing-box
    C->>P: renderConfig(phi.toml)
    P-->>C: config text
    C->>P: validate config
    P->>E: sing-box check -c config
    E-->>P: exit 0
    P->>S: write config and pid file
    P->>E: spawn
    U->>C: phi proxy check sing-box
    C->>P: check()
    P->>E: probe
    P-->>C: running or unhealthy with detail
```

### Declarative bring-up

`phi up` applies `phi.toml` as a whole: validate every section first, then start the mail daemon and each enabled proxy engine. `phi down` stops only processes whose pid files match the current state directory.

```mermaid
sequenceDiagram
    participant U as user
    participant C as phi CLI
    participant V as packages/shared schema
    participant P as proxy engines
    participant M as mail daemon
    U->>C: phi up
    C->>V: parse and validate phi.toml
    alt invalid config
        V-->>C: validation errors
        C-->>U: error, nothing started
    else valid config
        C->>M: start if services.mail.enabled
        C->>P: start each enabled engine
        C-->>U: status table
    end
```

## Security and permissions

phi runs as a single local user. Data and state directories are created with mode `0700`; the database and generated engine configs use `0600`.

- The REST API binds `127.0.0.1` by default. Binding to any other address requires an auth token in config; remote access should use a TLS reverse proxy or an SSH tunnel, as described in `docs/deploy-remote.md`.
- Mail and SMS provider credentials come from environment variables or files outside the repository. `phi.toml` names the variable or file path, never the secret value.
- Engine processes that need TUN or privileged ports (dae, sing-box TUN) need root or `CAP_NET_ADMIN`. phi reports the missing capability and does not elevate privileges on its own.
- Config validation runs in `apps/cli` before any process starts; request validation runs in the `apps/mail` API; engine config validation runs in `apps/proxy` before spawning.

## Observability

Operators ask: is the mail daemon up and indexing, did a source fail, and which proxy engine is running and healthy?

- `phi status` prints one row per configured service and engine with state, pid, uptime and last error, without making network calls.
- `apps/mail` exposes `GET /health` with database reachability and per-source cursor state, and writes structured JSON logs to the state directory.
- `apps/proxy` check results include the engine-specific probe outcome, not only pid liveness.
- Engine stdout and stderr go to per-engine log files under the state directory.

## Failure handling

- Invalid `phi.toml` stops `phi up` before anything starts and reports all validation errors.
- A source adapter failure is retried with backoff and does not block other sources; the failed source is marked unhealthy until its next success.
- A crashed proxy engine is reported as `unhealthy` by `phi proxy check`; the supervisor does not restart it unless `phi up` is run again.
- A crashed mail daemon leaves the SQLite database intact because writes are transactional; `phi status` shows the exited process and its last exit code.
- A busy database yields `SQLITE_BUSY` to read-only CLI queries after the configured busy timeout; the CLI reports the busy state and exits non-zero instead of waiting indefinitely.
- `phi down` ignores processes that already exited and removes stale pid files.

## Performance

- `phi db query` returns the first page for a typical FTS5 query on 100,000 messages within 100 ms on a laptop SSD, measured in an integration benchmark.
- Ingestion writes in batches of up to 500 messages per transaction; measured by ingestion throughput logs.
- `phi status` returns within 500 ms because it reads local pid and state files only.
- REST message endpoints are paginated with a default page size of 50 and a maximum of 500.

## Open questions

1. Which phone-message adapter ships first: SMS Gateway for Android webhooks, Textbee webhooks, or serial modem AT Gateway? Research and provider coverage are in `docs/mail-phone-messages.md`; email starts with IMAP.
2. Which proxy engine is implemented first, and how much of each engine's config surface should the shared model expose in the first version?
3. Which remote transport should be built once local flows work: SSH plus systemd units, or a container image?
4. What auth model should a non-loopback REST API use beyond a static bearer token?

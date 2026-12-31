# Architecture

How the parts of phi fit together. The reasons behind each choice are records in `docs/design.md`; this file says what exists and how it connects.

## Scope

phi is a local-first toolkit for one host, delivered as a TypeScript monorepo on Bun.

- `apps/mail` receives phone (SMS) messages through token-authenticated webhooks, stores email raw blobs and parsed metadata directly in SQLite with a mu-compatible command set, pulls configured IMAP accounts through its built-in sync client, and serves a REST API for phone messages. Detailed email commands, IMAP config, export formats and tables are in `docs/mail-email.md`.
- `apps/cli` is the single `phi` entrypoint: grouped, colorized help, one declarative `phi.toml`, mail daemon lifecycle and logs, structured `phi messages` queries, and `phi email` commands.
- `apps/proxy` renders configs for, validates and supervises the external proxy engines sing-box, clash/mihomo, xray and dae from one shared proxy model.

phi does not include a web UI, multi-tenant hosting, in-process proxy protocol implementations, or remote deployment automation. Remote requirements are documented in `docs/deploy-remote.md`.

## Deployment

Local deployment is one host, one user, one config file. `phi up [all|messages|email]` reads `phi.toml`, validates it, spawns the mail daemon in the background with the selected service components, waits for `GET /health`, and records pid plus active components under the user's state directory. With no argument or `all`, both `messages` (HTTP/webhooks) and `email` (IMAP sync) are selected; selecting a component on a running daemon restarts it with the union. `phi down [all|messages|email]` stops selected components; stopping one leaves the rest running by restarting the daemon without it. `phi status` reports each service (pid, listen URL/source count, IMAP accounts and sync state) from local state and SQLite; `--watch`/`--monitor` refreshes continuously.

```mermaid
flowchart TB
    config["phi.toml"] --> cli["phi CLI (apps/cli)"]
    cli --> supervisor["process supervisor (pid + logs)"]
    supervisor --> mail["apps/mail daemon"]
    gateway["SMS gateway: Android app, iPhone automation, modem, virtual number or CPaaS"] -->|"POST /api/hooks/sms/<source>?token=..."| mail
    imap["IMAP accounts (Gmail, etc.)"] -->|"phi email sync / daemon poll"| mail
    files["eml import files"] -->|"phi email add"| mail
    mail -->|"phi email export / messages --output"| exports["txt, md, json, eml, mbox files"]
    mail --> db[("SQLite phi.db with FTS5")]
    api["REST API (loopback)"] --- mail
    cli -->|"structured query / email commands"| db
    cli -->|"up/down/status [services]"| supervisor
```

A line is a phone number plus a country and token. Any gateway that terminates that number (Android SMS app, iPhone automation, serial modem, virtual number provider or CPaaS) feeds the line by posting a webhook to the mail daemon. For remote gateways, the webhook path goes through a TLS reverse proxy or tunnel; see `docs/deploy-remote.md`.

## Modules

| Module | Stack | Owns |
| --- | --- | --- |
| `apps/cli/` | Bun TypeScript | `phi` entrypoint, grouped colored help, config resolution and `config` view, `up`/`down`/`status`/`logs`, `messages` query, `email` command dispatch, process supervisor |
| `apps/mail/` | Bun TypeScript | webhook ingress, phone payload adapters, REST API, SQLite schema, SQLite email storage/query/operations, IMAP client/sync loop, database writes |
| `apps/proxy/` | Bun TypeScript | one adapter per proxy engine: config rendering, validation with the engine binary, detached process supervision, pid/log handling and API/process checks |
| `packages/shared/` | TypeScript | `phi.toml` schema and loader, E.164 normalization, REST payload types, service status types |
| `deploy/` | Bun TypeScript | local setup scripts and config templates, remote deployment requirements |

## Contracts

Every value crossing a process or package boundary is typed once in `packages/shared` and imported by both sides.

| Contract | Defined in | Consumed by |
| --- | --- | --- |
| `phi.toml` schema (service listen address, auth token reference, phone line sources, IMAP accounts) | `packages/shared/src/config.ts` | `apps/cli`, `apps/mail` |
| REST routes and JSON payloads for health, messages and ingest responses | `packages/shared/src/mail-api.ts` | `apps/mail` server, API clients |
| Email query/field definitions and mu-style query parser | `apps/mail/src/email/{fields,query}.ts` | `apps/cli/src/email-cli.ts` |
| `ProxyEngine` interface and shared proxy model (`renderConfig`, `start`, `stop`, `check`) | `packages/shared/src/proxy.ts` | `apps/proxy`, `apps/cli` |
| `[proxy]` config schema: inbound, nodes, groups, rules, engines | `packages/shared/src/config.ts` | `apps/proxy`, `apps/cli` |
| `ServiceStatus`: `running`, `stopped`, `unhealthy` with optional `pid` and `detail` | `packages/shared/src/status.ts` | `apps/cli` |

## Storage

| Store | Location | Writer | Retention |
| --- | --- | --- | --- |
| Message database | `${XDG_DATA_HOME:-~/.local/share}/phi/phi.db` | `apps/mail` only | kept until the user deletes messages or the file |
| Runtime state: mail pid and log | `${XDG_STATE_HOME:-~/.local/state}/phi/` | `apps/cli` supervisor and `apps/mail` | pid file removed on stop; log appended |
| Local config | `${XDG_CONFIG_HOME:-~/.config}/phi/phi.toml` | user | not managed by phi |
| Local backups | `${XDG_DATA_HOME:-~/.local/share}/phi/backups/` (or `backup.dir`) | `phi backup` | newest `backup.keep` snapshots (default 14) |
| Remote backups | configured `[backup.targets.<name>]` (`local`, `ssh`, `s3`) | `phi backup create`/`push` | uploaded snapshots; local prune only |
| Local env secrets | `${XDG_CONFIG_HOME:-~/.config}/phi/.env` (`0600`) | user | read as fallback for unset process env vars |

The message database uses SQLite in WAL mode with a 5 second busy timeout. Tables:

- `lines`: one row per enabled `[mail.sources.<name>]` entry with `id`, `kind` (`webhook`), `country` (ISO 3166-1 alpha-2), `phone_e164`, optional `device_id`, `sim_slot`, `carrier`, `enabled`, `updated_at`.
- `messages`: `id`, `channel` (`sms`), `line_id` referencing `lines`, `provider_message_id`, `direction` (`inbound`), `from_e164`, `from_raw`, `to_e164`, `body`, `received_at` (epoch milliseconds UTC), `raw_payload` JSON text, `created_at`; unique index on `(line_id, provider_message_id)`.
- `messages_fts`: external-content FTS5 table over `messages` indexing `body`, `from_e164`, `to_e164` with the `trigram` tokenizer and triggers keep it synchronized on insert, update and delete. Trigram matching supports substring and CJK search; terms shorter than three characters fall back to `LIKE`.

Email and IMAP tables (`PRAGMA user_version = 4`): `email_messages` (raw RFC 822 BLOB, parsed fields, logical folder, flags, `db://email/<id>` path and IMAP identity columns), `email_settings`, `email_parts`, `email_contacts`, `email_labels`, `email_message_labels`, `email_fts` (trigram FTS5 over subject, address, body and embed text) and `email_imap_folders` (per-account/folder UIDVALIDITY/UIDNEXT/last UID/sync status). Schema v4 drops the old `email_imap_messages` file mapping table and imports legacy Maildir files into `raw`; there are no Maildir files in the new design. Columns and command behavior are in `docs/mail-email.md`.

`apps/mail` owns migrations and all writes. `phi email` subcommands call the library operations directly, so email indexing works with the daemon stopped; the daemon and CLI share SQLite WAL with a 5 second busy timeout. `phi messages` opens SQLite read-only through the shared `listMessages` query; `phi config` prints the database path for tools such as `sqlite3`. Line state is upserted from `phi.toml` when the mail daemon starts; messages reference the line row rather than copying the country.

## Flows

### Message ingestion

A webhook arrives at `POST /api/hooks/sms/<source>`. The server resolves the source from enabled config, checks the per-source token from `Authorization: Bearer`, `X-Phi-Token` or the `token` query parameter, then parses the payload according to the source type:

- `webhook`: JSON or `application/x-www-form-urlencoded` posted by any SMS gateway. Body keys: `body`/`text`/`message`/`content`/`textMessage`. Sender keys: `from`/`sender`/`phoneNumber`/`msisdn`. Recipient keys: `to`/`recipient`/`destination`. Id keys: `id`/`messageId`/`message_id`/`MessageSid`/`SmsSid`/`smsId`/`sid`; the `Idempotency-Key` header takes precedence. Timestamp keys: `receivedAt`/`timestamp`/`date`/`DateSent`/`sentTime`/`time`. Missing id falls back to the SHA-256 of the raw body; missing recipient defaults to the line's `phone_number`. Lookup is case-insensitive.

Sender numbers are normalized to E.164 with the line's country as the default region; non-number senders (short codes, alphanumeric IDs) stay in `from_raw` with `from_e164` null. Inserts use `ON CONFLICT (line_id, provider_message_id) DO NOTHING`, so retries and replays return the existing row with `deduped: true`.

```mermaid
sequenceDiagram
    participant G as SMS gateway (Android, iPhone, modem, virtual number or CPaaS)
    participant M as apps/mail
    participant D as SQLite phi.db
    G->>M: POST /api/hooks/sms/<source> + token
    M->>M: verify token, parse adapter payload, normalize phone
    M->>D: INSERT messages ... ON CONFLICT DO NOTHING RETURNING id
    D-->>M: new row or existing row (dedupe)
    M-->>G: 201 {id, deduped:false} or 200 {id, deduped:true}
```

### Message query

The REST API and the CLI read the same database. The API is the path for network callers and JSON pages; `phi messages` is the local command tree: `find` (search/list; bare `phi messages [QUERY]` aliases it), `view ID...` (print message headers/body, `--raw` for stored webhook payload), `export [ID|QUERY]` (txt/md/json/jsonl/csv, `--output FILE`, directory/`--split` per-message files), `info [store|sources|lines]`, and `remove ID...` (delete stored messages; FTS triggers update). Raw SQL is not wrapped by the CLI: `phi config` prints the file path for `sqlite3`.

```mermaid
sequenceDiagram
    participant C as client or phi CLI
    participant A as apps/mail REST API
    participant D as SQLite phi.db
    alt REST request
        C->>A: GET /messages?q=...&source=...&country=...&from=...&since=...&until=...&limit=...&offset=...
        A->>D: FTS5 trigram MATCH (or LIKE fallback) + filters
        D-->>A: rows
        A-->>C: JSON {items, limit, offset, hasMore}
    else CLI messages query
        C->>D: listMessages(options) read-only
        D-->>C: rows + pagination
        C-->>C: table, JSON or CSV
    end
```

### Email indexing and query

`phi email init` stores address/parser settings, `phi email add` imports `.eml` files as raw blobs, `phi email index` reparses stored blobs and rebuilds fields/parts/threads/contacts, and `phi email find` parses the mu query language into parameterized SQL against the same tables. `view`, `export`, `extract`, `verify`, `move`, `labels`, `remove`, `sync` and `cfind` operate on database rows as described in `docs/mail-email.md`.

### IMAP sync

`[mail.accounts.<name>]` configures an IMAP server, secret reference and optional logical `folder_prefix`. The built-in client authenticates over TLS with `LOGIN`, selects each configured folder, fetches `UID FETCH 1:* (UID FLAGS)` metadata, compares it with existing IMAP rows in `email_messages`, and fetches only missing UIDs with batched `BODY.PEEK[]`. Each batch commits raw blobs, parsed rows and `email_imap_folders` state in SQLite; flag changes are database updates. `phi email sync` runs one pass; the mail daemon runs one polling loop per enabled account. A UIDVALIDITY change or `--full` deletes stored rows for the folder before refetching. Sync is one-way server-to-local; remote expunges, local move/flag push, OAuth2, IDLE and QRESYNC are deferred (D9, D10).

### Backup and migrations

`phi backup` snapshots `phi.db` with `VACUUM INTO`, prunes to `backup.keep`, and pushes to configured local/SSH/S3 targets; one-off flags override config (D12). `restore` needs services stopped. Migrations live in `apps/mail/src/migrations.ts`; `openDatabase` runs them automatically, while `phi migrate --status/--dry-run/--backup` supports explicit upgrades (D13, `docs/migrations.md`).

### Declarative bring-up

`phi up` applies `phi.toml`: load and validate the file, resolve secret references, reject non-loopback listen addresses without an API token, then spawn the mail daemon with its stdout and stderr appended to `${XDG_STATE_HOME}/phi/mail.log`, write the pid file, and poll `/health` until the daemon responds. Startup failure kills the child, removes the pid file, and prints the tail of the log. `phi down` sends SIGTERM and waits up to 5 seconds before SIGKILL; stale pid files are cleaned.

```mermaid
sequenceDiagram
    participant U as user
    participant C as phi CLI
    participant V as packages/shared config loader
    participant M as mail daemon
    U->>C: phi up [services...]
    C->>V: read phi.toml, decode schema, resolve tokens
    alt invalid config
        V-->>C: validation error
        C-->>U: exit 1, nothing started
    else valid config
        C->>M: spawn bun apps/mail/src/index.ts --config <path> --services <list>
        C->>C: write pid and service state files
        C->>M: GET /health (retry until timeout)
        M-->>C: 200 ok
        C-->>U: mail running pid=... + listen URL
    end
```

### Proxy engine lifecycle

`phi proxy start [ENGINE...]` loads `phi.toml` in `resolveSecrets:"proxy"` mode, renders the shared proxy model to the engine's native config, runs the engine's own validation command against a temporary file, stages the config atomically with mode `0600` under `${XDG_STATE_HOME}/phi/<engine>/`, spawns the engine detached with its log beside the pid file, and records the pid. Node types include `socks`, `http`, `shadowsocks`, `vmess`, `vless`, `trojan`, `anytls`, `hysteria2`, `tuic` and `wireguard` (keys/addresses via env/file; anytls/hysteria2/tuic render in sing-box/clash and are rejected by xray/dae). Transport/TLS are structured objects: ws/grpc with WS Host headers, ALPN, uTLS fingerprint, VLESS Reality and shadowsocks plugins; flat legacy keys remain accepted. Nodes can chain through `dialer` to a parent node/group (sing-box `detour`, clash `dialer-proxy`, xray `proxySettings.tag`; dae rejects chains; cycles across nodes/groups are rejected). Engines reject expressions they cannot render (xray/dae reject plugins; dae rejects Reality, ALPN/fingerprint and ws host/headers). An `openvpn` engine runs a provider-exported `.ovpn` profile via the external `openvpn` binary system-wide (no node/group/rule support; profile validated with `--test-crypto` before staging). Subscriptions (`[proxy.subscriptions.<name>]`) fetch Clash YAML or base64 URI lists into cached snapshots under `${XDG_STATE_HOME}/phi/subscriptions/`, merge imported nodes/groups and optional rules before validation, and keep the last good snapshot when a refresh fails. Routing supports global mode (`final = "proxy"`), split mode (`final = "direct"` with `[[proxy.rules]]` for domain/suffix/keyword/regex, CIDR, geosite/geoip, ASN, rule_set and process matchers to a node/group/`direct`/`reject`), named `[proxy.rule_sets.<name>]` rule providers, `[proxy.dns]` servers/strategy/fake-IP/leak protection (rendered by sing-box/clash; xray DNS subset; dae rejects), groups (`select`, `url-test`, `fallback`), local mixed/socks/http inbounds, and system-wide TUN (`[proxy.inbound] tun = true` rendered by sing-box/clash; requires root or `CAP_NET_ADMIN`; dae is system-wide eBPF by design; xray rejects TUN). `phi proxy test` measures node latency through a running sing-box/clash Clash-API delay endpoint or falls back to TCP connect timing for xray/dae/offline engines. `phi proxy pac` emits a browser PAC file from supported rules, `phi proxy lan` reports LAN addresses/ports and client URLs, and `phi proxy export [ENGINE]` renders a native profile (mode `0600`) for other clients without starting an engine. `phi server render <shadowsocks|vless-reality|vless-ws-cdn|vmess-ws-cdn>` writes a local self-hosted bundle (server config, systemd unit, optional Nginx WS+TLS CDN proxy, BBR sysctl, client node snippet and env file) without SSH or remote provisioning. Already running engines are idempotent. `check` combines pid liveness with the Clash API `/version` probe when `api_port` is configured (sing-box/clash, bearer `api_secret` when set); xray/dae check process liveness. `stop` sends SIGTERM then SIGKILL after 5s and removes the pid file. `phi up proxy`/`phi up ENGINE` start enabled engines (mail first when selected, stopping at the first failed engine and reporting what started); `phi up all` includes enabled engines; `phi down proxy`/`ENGINE` stop them; `phi status` lists each engine alongside messages/email. See D4/D14 and `.agents/skills/phi-proxy-engines/SKILL.md`.

## Security and permissions

phi runs as a single local user. Data and state directories are created with mode `0700`; the database, pid file and log file use `0600`.

- The REST API and webhook routes bind `127.0.0.1` by default. Any non-loopback `services.mail.listen` requires `services.mail.auth_token_env` or `auth_token_file`, which protects `/health` and `/messages` with a bearer token; remote lines should reach the webhook path through a TLS reverse proxy or SSH tunnel as described in `docs/deploy-remote.md`.
- Each phone source requires its own token from `token_env` or `token_file`; comparisons hash both values and use a timing-safe compare. The token may be sent as `Authorization: Bearer`, `X-Phi-Token`, or `?token=` because iOS forwarding apps such as Fwrd only let the user configure the URL.
- `phi.toml` names environment variables or file paths, never secret values. Config loading runs in both CLI and daemon; both reject missing or empty secrets before starting. A `.env` next to the selected config file (`~/.config/phi/.env` by default) supplies variables not already set in the process environment; process env always wins and `.env` should be mode `0600`.
- Webhook bodies are capped at 1 MiB and must be valid JSON or form encoding; invalid payloads return 400 and are not stored. Structured logs record source, message id and dedupe status without message bodies.
- Engine processes that need TUN or privileged ports (dae, sing-box TUN) need root or `CAP_NET_ADMIN`; phi never elevates privileges. Engine binaries stay external (resolved from `binary` or `PATH`), generated configs/logs/pids live under the state directory with mode `0600`/`0700`, and proxy node/API credentials address via `*_env`/`*_file`/`.env` and are redacted in `phi config`.

## Observability

Operators ask: is the mail daemon up, what lines are configured, and which phone messages arrived?

- `phi status` prints one row per service (`messages`, `email`) with state, pid and detail: listen URL/source count for messages; account names and last sync/error from `email_imap_folders` for email. `--json` returns a `ServiceStatus[]` array; `--watch`/`--monitor` loops until interrupted (`--interval N`, default 2). It makes no network calls.
- `phi logs --lines N` prints the tail of `${XDG_STATE_HOME}/phi/mail.log`.
- `apps/mail` exposes `GET /health` returning `{status:"ok", database:"ok", sources:<enabled source count>}` and writes one JSON log line per startup, ingest and error event.
- `GET /messages` and `phi messages find`, `messages view`, `messages info` expose stored phone rows and line counts; `messages export` writes txt/md/json/jsonl/csv files (single or per-message with directory/`--split`); `messages remove` deletes by id. `phi email find --format json2` exposes email rows. Raw inspection uses `sqlite3` with the path from `phi config` when debugging an adapter.

## Failure handling

- Invalid `phi.toml`, missing secret env vars or files, invalid E.164 line numbers, unsupported country codes, and non-loopback listen addresses without an API token make both `phi up` and the mail daemon exit with a clear error before binding.
- `phi up` polls `/health` for up to 5 seconds; if the child exits or the timeout expires, it kills the child, removes the pid/state files and prints the log tail. Daemons without `messages` still expose `/health` and API routes; webhook ingestion returns 404 when `messages` is not selected.
- Retried webhooks are idempotent: a duplicate `(line_id, provider_message_id)` returns 200 with `deduped: true` instead of inserting a row.
- Malformed payloads return 400; wrong tokens return 401; unknown sources return 404; payloads over 1 MiB return 413.
- A crashed mail daemon leaves SQLite intact because each insert is atomic and WAL is enabled; `phi status` reports `stopped` when the pid is gone or belongs to a non-phi process.
- `phi down` refuses to signal a pid whose `/proc/<pid>/cmdline` does not look like a phi mail process, cleans stale pid files, and escalates to SIGKILL after the stop timeout.
- A busy database waits up to the 5 second busy timeout and reports the error to the caller.

## Performance

- `phi messages` runs one read-only `listMessages` query; FTS5 trigram search uses the index for terms of three or more characters and LIKE for shorter terms.
- `phi backup create` copies the database with `VACUUM INTO` and verifies `PRAGMA integrity_check`; remote upload reads the snapshot once and uses built-in SigV4 for S3 path-style requests (no AWS SDK dependency). `phi email find` compiles to indexed SQL predicates and uses `email_fts` for substring/CJK body matches.
- `GET /messages` returns a default page of 50 rows, maximum 500, with `limit + 1` fetched to compute `hasMore`; ordering uses `received_at DESC, id DESC` and the `idx_messages_received_at` index.
- `phi status` reads only the local pid file and `/proc` entry, with no network calls.
- Message inserts are one SQLite statement per webhook; the FTS index updates through triggers in the same transaction.

## Open questions

1. Which specialized phone adapters follow the generic `webhook` source: SMS Gateway for Android, Textbee, Twilio/Telnyx/Plivo inbound webhooks, or serial modem AT Gateway? Provider coverage is in `docs/mail-phone-messages.md`.
2. When do MMS attachments, RCS bridges and iMessage bridges enter the schema, and should attachments live in SQLite blobs or files under the data directory?
3. Which further proxy node types (SSR, NaiveProxy, ShadowTLS, Snell, SSH) or provider asset caching/checksums should the shared model expose beyond socks/http/ss/vmess/vless/trojan/anytls/hysteria2/tuic/wireguard and the current geo/process/rule-set matchers?
4. Which remote transport should be built once local flows work: SSH plus systemd units, or a container image?
5. What auth model should a non-loopback REST API use beyond a static bearer token?
6. When should IMAP sync push local move/flag changes and delete remotely expunged messages, and when is OAuth2/XOAUTH2 added for accounts without app passwords?
7. What compaction strategy is needed when the SQLite database grows with large mailboxes, and which additional binary export formats (zip/tar) are needed beyond per-file and mbox output?

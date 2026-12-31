# Testing

The testing standard for every module. Commands are `Makefile` targets run from the repo root.

## Workflow

```mermaid
flowchart LR
    change["code change"] --> check["make check: docs, format, lint, typecheck, tests"]
    check --> flow{"touches a core flow?"}
    flow -->|"yes"| e2e["make e2e"]
    flow -->|"no"| done["share the change"]
    e2e --> done
```

A core flow is any flow in the end-to-end table below.

## Layers

| Layer | Tool | Covers | Command |
| --- | --- | --- | --- |
| Docs | agentdoc | doc structure, routing, decision references, TODO markers | `make docs` |
| Format and lint | oxfmt, oxlint | formatting of `apps/` and `packages/`, unused code, unsafe patterns | `make format-check`, `make lint` |
| Types | tsc | strict TypeScript across workspace packages | `make typecheck` |
| Unit | bun test | config loading (mail, backup, proxy), E.164 normalization, webhook payload parsing, token comparison, SQLite store and FTS5 query behavior, email raw-blob storage/query/labels/contacts/operations/migration, IMAP client/parser/sync/flags/UIDVALIDITY reset/recovery/daemon polling against a fake IMAP server, proxy render/validation for all four engines including AnyTLS/Hysteria2/TUIC nodes, subscription parsing for Clash YAML and URI lists, CLI formatting, argument parsing and help output | `make unit` |
| End-to-end | bun test spawning the real CLI and mail daemon | `phi up [all|messages|email]`, `phi down [all|messages|email]`, per-service `phi status --json/--watch`, webhook ingestion for both source types, REST query, `phi messages` find/view/export/info/remove with txt/md/json/csv/jsonl export, `phi email` init/add/index/sync/find/view/export/extract/labels/cfind/move/remove/verify, `phi backup`, `phi migrate`, `phi proxy start/check/stop`, `phi proxy subscription add/list/update/remove`, `phi proxy test` API/TCP modes, `phi proxy pac/lan/export`, `phi server render`, `phi up/down/status` with fake proxy engine, `phi config`, grouped help | `make e2e` |

`make test` runs all bun test files (unit and end-to-end). `make check` runs docs, format check, lint, typecheck and tests.

## End-to-end flows

| Flow | Passes when |
| --- | --- |
| Message ingest to query | A fixture JSON webhook payload and a fixture form-encoded provider payload are accepted only with valid source tokens; a duplicate idempotency key inserts no new row; REST query returns both rows; `phi messages find`/bare `phi messages` filtered and full-text queries return the same rows with table/JSON/CSV output; `messages view` plain/json/`--raw`, `messages export` single/batch/jsonl/split files, `messages info store/sources`, and `messages remove` work against stored rows |
| Email storage to operations | `phi email init/add` stores `.eml` files as raw SQLite blobs with no Maildir directory; `index` reparses stored blobs; `find` supports mu query fields, JSON2, plain output, `--analyze` and `--output`; labels update/list/export/clear/import round-trip; `cfind --format json --output` resolves contacts; `view`, `export` (txt/md/json/eml/mbox batch and single), `extract -a`, `move` folder/flags, `remove` and `verify` operate on stored rows; empty refs fail clearly |
| IMAP sync to storage | Fake IMAP server responses with literals drive `ImapClient` and `syncImapAccounts`; `phi email sync gmail` stores two raw messages in SQLite with no files created, prints fetch counts, is idempotent on second run; flag changes update rows and preserve labels; UIDVALIDITY change deletes old rows and refetches; missing state/missing UID recovery fetches only absent rows; daemon polling stores a message without CLI sync; login errors are reported without crashing |
| Legacy migration | Opening a schema v3 database imports existing `path` files into `raw` blobs, rewrites paths to `db://email/<id>`, copies IMAP identity, drops rows whose files are missing and drops `email_imap_messages`; `phi migrate --status/--dry-run` report pending migrations without changes; `phi migrate --backup` snapshots then applies; rollback via `phi backup restore` |
| Backup and restore | `phi backup` creates an online snapshot, prunes and pushes to a local target; one-off `--output FILE --no-targets`, `--dir`, `--keep`, `--no-prune` override config; daemon remains healthy during online backup; `restore` refuses while services run and after `phi down` restores the older row set; fake S3 server verifies Sign V4 `PUT`/list/`GET`, push/list/pull; `phi backup prune` removes old local snapshots |
| CLI help and formatting | `phi --help` prints grouped Services/Messages/Email/Config sections with ANSI codes only on a TTY; `phi email find --help` prints command usage, flags and examples; `NO_COLOR` removes ANSI styling |
| Declarative bring-up | `phi up messages` starts only the messages component, `phi status` reports `messages running`/`email stopped`, `status --watch` refreshes until SIGINT, `phi up all` adds email, `phi down messages` restarts with remaining services, `phi down all` stops the daemon, `phi status --json` returns a ServiceStatus array, `phi logs` contains startup |
| Invalid config rejection | Config unit tests reject missing secrets, invalid countries, invalid E.164 numbers, malformed `.env` lines and non-loopback listen addresses without an auth token; config tests verify `.env` fallback with process-env precedence; server tests reject bad payloads, unknown sources and wrong tokens |
| Proxy engine lifecycle | Fake executable engines (validate/run commands and optional `/version` API server) cover all four adapters: `phi proxy start` renders config mode `0600`, validates, spawns detached, writes pid/log and is idempotent; `check` passes via Clash API `/version` with bearer secret when `api_port`/`api_secret_env` set, reports `unhealthy` on probe failure and `stopped` on dead pid; validation failure leaves no config/pid/process; `phi proxy stop` leaves no process; `phi up proxy/all`/`down proxy/all`/`status` include engine rows; render tests assert native JSON/YAML/dae output and explicit validation errors for unsupported fields |
| Proxy health test | `phi proxy test` uses fake engine Clash API `/proxies/<name>/delay` with auth, custom URL/timeout query params and JSON output; failed delay returns HTTP 408 and non-zero; stopped engine with `--engine` errors; without API engine or with `--tcp` it times a local TCP listener, expands group selectors and rejects unknown nodes |
| Self-hosted server bundles | `phi server render` generates shadowsocks/vless-reality/vless-ws-cdn/vmess-ws-cdn bundles: server JSON parses, Reality X25519 keys/shortId and WS+Nginx WebSocket headers/path are present, generated client TOML + client.env load as a valid phi proxy node, secrets files are mode 0600, existing bundle files need `--force`, and missing domain/server-address/unknown templates fail |
| Proxy sharing helpers | `phi proxy pac` emits domain/suffix/keyword/regex/CIDR rules and fails on unsupported/geosite/IPv6 rules; `phi proxy lan --json` reports ports/listen/allow_lan and hints; `phi proxy export singbox` writes a mode 0600 profile with the shared nodes and fails for unknown engines |
| Proxy subscriptions | `phi proxy subscription add` stores the URL in a 0600 file next to `phi.toml`; `update` parses a fake HTTP Clash YAML source and caches nodes/groups/rules, engine start renders the imported node/group/rule, `list` stays redacted, an HTTP 500 preserves the previous snapshot and records `lastError`, `remove` drops config/snapshot/URL file; unit tests cover URI-list/base64/Clash parsing, warnings for unsupported nodes/rules/fields, and snapshot collision validation; config tests validate rule_sets, DNS detour and reject outbound |
| Proxy adapter renderers | Shared model (inbound with mixed/socks/http/TUN, socks/http/ss/vmess/vless/trojan/anytls/hysteria2/tuic/wireguard nodes with structured transport/TLS/Reality/plugin fields, select/url-test/fallback groups, chained `dialer` nodes, domain/suffix/keyword/regex/CIDR/geosite/geoip/ASN/rule_set/process rules, reject outbound, rule_sets, DNS fake-ip/strategy/detour, final) renders sing-box JSON, clash YAML, xray JSON and dae text; openvpn stages/validates/restarts a `.ovpn` profile; xray rejects groups/mixed_port/tun and shadowsocks plugins, dae rejects local inbounds/reserved/Reality/ALPN/ws headers/plugins, sing-box rejects fallback |

## Environment

Tests need Bun 1.5 and nothing else. SQLite comes from `bun:sqlite`; S3 backup tests run against an in-process fake HTTP S3 server (no live cloud credentials). SSH backup targets use system `ssh` and are not exercised in CI. `phi migrate` integration builds a temporary v3 database and legacy `.eml` file. Proxy tests use temporary executable fake engine scripts and a loopback fake API server; no sing-box/mihomo/xray/dae binaries are installed or required. Real engine binaries are needed only for live adapter checks. Tests use temporary directories for config, database, pid and log files and set temporary `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME`, so they never touch a developer's real state. The CLI end-to-end test binds a free loopback port selected at runtime and cleans up its background mail daemon in a `finally` block. Email integration tests use temporary `.eml` fixtures, config and XDG directories and pass `NO_COLOR=1` so assertions match plain text; they assert no Maildir directory is created. IMAP tests run an in-process plaintext fake IMAP server on a loopback ephemeral port and use `tls = false`; no real Gmail credentials or network access are required in CI. `pdftotext` and `gpg` are optional; tests cover missing-tool behavior without requiring either binary.

## Rules

- A bug fix comes with a test that fails before the fix.
- Assertions state what a requirement, contract or domain rule requires, with inputs from fixtures. A test that copies the implementation's current output proves nothing.
- Tests that change state run against throwaway databases and services.
- A flaky test gets fixed or removed in the change that finds it; retries stay at 0.
- Generated code is tested through the code that uses it.

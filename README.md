# phi

phi indexes phone messages from a physical iPhone and virtual phone numbers into a local SQLite database with full-text search, exposes them through a REST API, and queries them from a CLI. One declarative `phi.toml` defines the service and phone lines.

## Installation

Requires Bun 1.5 or newer.

```bash
bun install
mkdir -p ~/.config/phi
cp deploy/templates/phi.toml ~/.config/phi/phi.toml
```

Edit `~/.config/phi/phi.toml` for your phone numbers and token environment variables, then export the tokens:

```bash
export PHI_IPHONE_TOKEN="$(openssl rand -hex 24)"
export PHI_VIRTUAL_TOKEN="$(openssl rand -hex 24)"
```

## Quick start

Run CLI commands from the repo root; `bun run phi -- <command>` is the CLI entrypoint.

```bash
bun run phi -- up
bun run phi -- status
```

Ingest an iPhone message forwarded by Fwrd or an iOS Shortcuts automation:

```bash
curl -X POST "http://127.0.0.1:8787/api/hooks/sms/iphone?token=$PHI_IPHONE_TOKEN" \
  -H 'content-type: application/json' \
  -H 'Idempotency-Key: demo-1' \
  -d '{"content":"Your verification code is 123456","sender":"(202) 555-0100","date":"2026-01-02T03:04:05Z"}'
```

Ingest a virtual phone message with JSON or `application/x-www-form-urlencoded`:

```bash
curl -X POST "http://127.0.0.1:8787/api/hooks/sms/virtual-line?token=$PHI_VIRTUAL_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"id":"msg-1","from":"(202) 555-0101","to":"+12025550124","text":"Dinner at 7?","timestamp":"2026-01-03T04:05:06Z"}'
```

Query stored messages:

```bash
bun run phi -- db query "SELECT m.id, l.id AS line, l.country, m.from_raw, m.body, m.received_at FROM messages m JOIN lines l ON l.id = m.line_id ORDER BY m.received_at DESC LIMIT 20"
bun run phi -- db query "SELECT body FROM messages WHERE id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH '123456')" --format json
curl "http://127.0.0.1:8787/messages?q=123456&limit=20"
bun run phi -- down
```

## Phone lines

Each `[mail.sources.<name>]` entry is one phone line:

| Field | Meaning |
| --- | --- |
| `type` | `iphone` or `virtual-phone` |
| `country` | ISO 3166-1 alpha-2 code used to parse national-format sender numbers |
| `phone_number` | E.164 line number, for example `+12025550123` |
| `token_env` or `token_file` | Where the per-line webhook token comes from; exactly one is required |
| `device_id`, `sim_slot`, `carrier` | Optional line metadata stored in the `lines` table |

- `iphone` accepts JSON from iOS forwarding apps: `content`, `text`, `message` or `body` for text; optional `sender` or `from`; optional `date`, `timestamp` or `receivedAt`. Message id comes from the `Idempotency-Key` header or payload `id`/`messageId`; otherwise it is the SHA-256 of the raw body.
- `virtual-phone` accepts JSON or form encoding with common field names (`from`/`sender`, `to`/`recipient`, `body`/`text`/`message`, `id`/`MessageSid`/`SmsSid`, `timestamp`/`DateSent`). Missing recipient defaults to the line number.
- Webhook token is accepted as `Authorization: Bearer <token>`, `X-Phi-Token: <token>`, or `?token=<token>`. Fwrd cannot set headers, so put the token in the URL it posts to.
- A physical iPhone on the same LAN posts to the host's LAN IP, so set `services.mail.listen = "0.0.0.0:8787"` and an `auth_token_env`/`auth_token_file`; the per-line token stays in the webhook URL. Fwrd requires an HTTPS endpoint; expose only `/api/hooks/sms/<source>` through a TLS reverse proxy or tunnel for remote and HTTPS access; see [Remote deployment requirements](./docs/deploy-remote.md).

## HTTP API

| Route | Purpose |
| --- | --- |
| `GET /health` | `{status, database, sources}` |
| `GET /messages` | Query parameters: `q`, `source`, `country`, `from`, `since`, `until`, `limit` (default 50, max 500), `offset` |
| `GET /messages/:id` | One message record |
| `POST /api/hooks/sms/:source` | Phone line webhook, authenticated by the source token |

The server binds `127.0.0.1:8787` by default. A non-loopback `services.mail.listen` requires `auth_token_env` or `auth_token_file`; the token then protects `/health` and `/messages`.

## Database

The SQLite database lives at `${XDG_DATA_HOME:-~/.local/share}/phi/phi.db` in WAL mode.

- `lines`: configured phone lines (`id`, `kind`, `country`, `phone_e164`, optional `device_id`, `sim_slot`, `carrier`).
- `messages`: `id`, `channel`, `line_id`, `provider_message_id`, `direction`, `from_e164`, `from_raw`, `to_e164`, `body`, `received_at` (Unix ms UTC), `raw_payload`, `created_at`; unique on `(line_id, provider_message_id)` for idempotent webhook retries.
- `messages_fts`: FTS5 trigram index over `body`, `from_e164`, `to_e164` kept in sync by triggers. FTS matches substrings of three or more characters, including Chinese; shorter terms use `LIKE`.

`phi db query` opens the database read-only and supports `SELECT`, `WITH`, `PRAGMA` and `EXPLAIN` with `--format table|json|csv`.

## CLI

| Command | Action |
| --- | --- |
| `phi up` | Validate config, start the mail daemon in the background, wait for health |
| `phi down` | Stop the mail daemon, escalate SIGKILL after 5 seconds |
| `phi status [--json]` | Report running state from the pid file and process |
| `phi logs [--lines N]` | Print recent daemon logs from `${XDG_STATE_HOME}/phi/mail.log` |
| `phi db query <sql>` | Run a read-only SQL query and print table, JSON or CSV |

All commands accept `--config PATH` or read `PHI_CONFIG`, defaulting to `~/.config/phi/phi.toml`.

## Modules

| Module | Status | Owns |
| --- | --- | --- |
| `apps/cli` | implemented | CLI entrypoint, daemon supervisor, read-only query |
| `apps/mail` | implemented | webhook ingress, payload adapters, REST API, SQLite store |
| `apps/proxy` | planned | adapters for sing-box, clash, xray and dae |
| `packages/shared` | implemented | config schema and loader, phone normalization, API types, status types |
| `deploy` | templates | config template, deployment requirements |

## Development

- [Architecture](./docs/architecture.md)
- [Design decisions](./docs/design.md)
- [Testing standard](./docs/testing.md)
- [Phone message research and providers](./docs/mail-phone-messages.md)
- [Cheap phone numbers by country](./docs/phone.md)
- [Remote deployment requirements](./docs/deploy-remote.md)
- [phi.toml template](./deploy/templates/phi.toml)

Run `make check` for docs, format, lint, typecheck and tests; `make e2e` runs the CLI lifecycle test; `make format` formats sources.

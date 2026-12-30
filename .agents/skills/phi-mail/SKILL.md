---
name: phi-mail
description: Configure email and phone message sources for apps/mail, query the message database directly with the CLI, and use the REST API. Use when configuring mail or SMS ingestion, editing apps/mail, or adding a source adapter.
---

# Mail and message indexing

`apps/mail` ingests email and phone (SMS) messages, indexes them in SQLite with FTS5, and serves a REST API over the same database. Config sections and secret conventions are in `.agents/skills/phi-config/SKILL.md`.

## Sources

Sources are configured as `[mail.sources.<name>]` with a `type` that selects an adapter in `apps/mail/src/sources/<type>.ts`. Phone sources are line-centric and support different countries; see `.agents/skills/phi-phone-messages/SKILL.md` and `docs/mail-phone-messages.md`.

| Type | Input | Required fields | Notes |
| --- | --- | --- | --- |
| `imap` | Polls a mailbox over IMAP | `host`, `port`, `tls`, `mailbox`, `username`, `password_env` or `password_file` | Port 993 with `tls = true` is the standard IMAP over TLS setup; use an app password when the provider requires one |
| `sms-gateway-android` | Webhook from SMS Gateway for Android or AT Gateway (one line per source) | `country`, `phone_number`, `signing_key_env` or `signing_key_file` | HMAC-SHA256 over raw body plus timestamp; see `.agents/skills/phi-phone-messages/SKILL.md` |
| `textbee` | Webhook from Textbee Android gateway | `country`, `phone_number`, `device_id`, `webhook_secret_env` or `webhook_secret_file` | Signed `X-Textbee-Signature`; see phone skill |
| `sms-webhook` | Generic HTTP POST from SmsForwarder or a custom forwarder | `country`, `phone_number`, `token_env` or `token_file` | Bearer token plus optional HMAC; no provider payload assumptions |

New source types:

1. Add a schema variant in `packages/shared/src/config.ts`.
2. Implement the adapter in `apps/mail/src/sources/<type>.ts`: normalize to the shared message record and provide a stable source message id.
3. Document the required fields in the table above and add the TOML example to the source directory README or this skill.
4. Test normalization plus duplicate import against a temp database.

Rules for every adapter:

- Dedupe key is source name plus source message id; re-importing the same message inserts no row.
- One adapter failing retries with backoff and does not block other sources.
- Incoming payloads are untrusted data: validate fields, cap body size and never evaluate content.
- Credentials come from `*_env` or `*_file` entries only and are never logged.

## REST API

The server listens on `127.0.0.1:8787` by default (configurable under `[services.mail]`). Route and payload types live in `packages/shared/src/mail-api.ts`.

- `GET /health`: database reachability and per-source cursor state.
- `GET /messages?q=<fts>&limit=<n>&offset=<n>`: paginated message list; `q` runs an FTS5 search over sender, recipients, subject and body. Default page size 50, maximum 500.
- Authentication: loopback requests need no token. A non-loopback bind requires `auth_token_env` or `auth_token_file` and requests send `Authorization: Bearer <token>`.

Remote access uses an SSH tunnel or a TLS reverse proxy, never an unauthenticated public bind. Requirements are in `docs/deploy-remote.md`.

## Direct query

`phi db query` opens the database read-only; it never creates, migrates or writes it. Writes go through `apps/mail` only.

```bash
phi db query "SELECT count(*) FROM messages"
phi db query --format json "SELECT id, source, sender, received_at FROM messages ORDER BY received_at DESC LIMIT 20"
phi db query --format csv "SELECT id, subject FROM messages WHERE id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'invoice') ORDER BY received_at DESC LIMIT 20"
```

- Formats: `table` (default), `json`, `csv`.
- Read-only mode still needs the database to exist; if `phi.db` is missing the command reports that the mail daemon has not run yet.
- A busy database is retried up to the busy timeout, then reported with a non-zero exit.
- Table and column names come from migrations in `apps/mail/src/store/`; keep queries in docs and skills aligned with the latest migration.

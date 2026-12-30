---
name: phi-mail
description: Configure and query phi phone message ingestion: generic webhook line sources, REST API, SQLite schema and direct db queries. Use when configuring phone sources, editing apps/mail, or querying stored messages.
---

# Mail and message indexing

`apps/mail` ingests phone messages from webhook sources, indexes them in SQLite with FTS5, and serves a REST API over the same database. Config sections and secret conventions are in `.agents/skills/phi-config/SKILL.md`. Phone source payload formats are in `.agents/skills/phi-phone-messages/SKILL.md`.

## Sources

Sources are configured as `[mail.sources.<name>]`; each table is one phone number fed by a webhook gateway. The built-in `type` is `webhook` (optional in config) and accepts JSON or `application/x-www-form-urlencoded` from any gateway: Android SMS apps, iPhone Shortcuts/Fwrd, serial modems, virtual number providers, CPaaS callbacks.

Field names are case-insensitive aliases:

| Kind | Accepted keys |
| --- | --- |
| Body | `body`, `text`, `message`, `content`, `textMessage`, `text_message` (required) |
| Sender | `from`, `sender`, `from_e164`, `phoneNumber`, `msisdn`, `source` |
| Recipient | `to`, `recipient`, `to_e164`, `destination` (missing defaults to line `phone_number`) |
| Id | `Idempotency-Key` header, then `id`, `messageId`, `message_id`, `MessageSid`, `SmsSid`, `smsId`, `sid`; missing falls back to SHA-256 of raw body |
| Timestamp | `receivedAt`, `received_at`, `timestamp`, `date`, `DateSent`, `sentTime`, `time` (missing defaults to now) |

Rules:

- Each source needs its own token via `token_env` or `token_file`; the webhook accepts `Authorization: Bearer`, `X-Phi-Token`, or `?token=`.
- Parsed sender numbers are normalized to E.164 with the line `country` as default region through libphonenumber-js; non-number senders (short codes, names) store in `from_raw` with `from_e164` null.
- Dedupe key is `(line_id, provider_message_id)`. A webhook retry returns the existing id with `deduped: true`.

## REST API

The server listens on `127.0.0.1:8787` by default (`[services.mail] listen`). Payload types live in `packages/shared/src/mail-api.ts`.

- `POST /api/hooks/sms/<source>?token=...`: parse, normalize and insert one inbound message; returns 201 `{ok, id, deduped:false}` for a new row, 200 with `deduped:true` for a duplicate, 400 for bad payload, 401 for bad token, 404 for unknown source, 413 for bodies over 1 MiB.
- `GET /health`: `{status:"ok", database:"ok", sources:<count>}`. Requires API auth when configured.
- `GET /messages`: query params `q`, `source`, `country`, `from`, `since`, `until`, `limit` (default 50, max 500), `offset`; returns `{items, limit, offset, hasMore}`. Requires API auth when configured.
- `GET /messages/:id`: one message record. Requires API auth when configured.

`services.mail.auth_token_env`/`auth_token_file` requires a bearer/custom/query token on `/health`, `/messages` and `/messages/:id`. Non-loopback listen without it fails config validation.

## Database

SQLite at `${XDG_DATA_HOME:-~/.local/share}/phi/phi.db` in WAL mode, 5 second busy timeout. Tables:

- `lines`: `id`, `kind`, `country`, `phone_e164`, `device_id`, `sim_slot`, `carrier`, `enabled`, `updated_at` (upserted from config on daemon start).
- `messages`: `id`, `channel` (`sms`), `line_id` references `lines(id)`, `provider_message_id`, `direction`, `from_e164`, `from_raw`, `to_e164`, `body`, `received_at` (epoch ms UTC), `raw_payload` (JSON text), `created_at`; unique on `(line_id, provider_message_id)`.
- `messages_fts`: external-content FTS5 table (`body`, `from_e164`, `to_e164`) with trigram tokenizer and sync triggers. MATCH terms of three or more characters index substrings such as CJK words; shorter terms fall back to `LIKE`.

Only `apps/mail` writes the database. `phi db query` opens it read-only and accepts SELECT/WITH/PRAGMA/EXPLAIN, printing table, JSON or CSV.

## Direct query examples

```bash
bun run phi -- db query "SELECT l.id AS line, l.country, m.from_raw, m.body, m.received_at FROM messages m JOIN lines l ON l.id = m.line_id ORDER BY m.received_at DESC LIMIT 20"
bun run phi -- db query "SELECT m.id, m.body FROM messages m WHERE m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH '验证码')" --format json
bun run phi -- db query "SELECT line_id, count(*) AS n FROM messages GROUP BY line_id" --format csv
```

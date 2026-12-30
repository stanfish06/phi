---
name: phi-mail
description: Configure and query phi phone message ingestion: generic webhook line sources, REST API, SQLite schema and `phi messages` queries. Use when configuring phone sources, editing apps/mail phone code, or querying stored phone messages.
---

# Phone messages and mail database

`apps/mail` ingests phone messages from webhook sources, indexes them in SQLite with FTS5, and serves a REST API. Config/secrets: `.agents/skills/phi-config/SKILL.md`. Phone provider setup: `.agents/skills/phi-phone-messages/SKILL.md`. Email/IMAP: `.agents/skills/phi-email/SKILL.md`.

## Sources

Sources are `[mail.sources.<name>]` tables: one phone number per entry, fed by any gateway posting JSON or form data. `type` is optional `webhook`.

Field names are case-insensitive aliases:

| Kind | Accepted keys |
| --- | --- |
| Body | `body`, `text`, `message`, `content`, `textMessage`, `text_message` (required) |
| Sender | `from`, `sender`, `from_e164`, `phoneNumber`, `msisdn`, `source` |
| Recipient | `to`, `recipient`, `to_e164`, `destination` (missing defaults to line `phone_number`) |
| Id | `Idempotency-Key` header, then `id`, `messageId`, `message_id`, `MessageSid`, `SmsSid`, `smsId`, `sid`; missing falls back to SHA-256 of raw body |
| Timestamp | `receivedAt`, `received_at`, `timestamp`, `date`, `DateSent`, `sentTime`, `time` (missing defaults to now) |

Rules: each source needs `token_env`/`token_file`; webhook auth accepts `Authorization: Bearer`, `X-Phi-Token`, or `?token=`. Sender numbers normalize to E.164 using the line `country`; non-numbers stay in `from_raw` with `from_e164` null. Dedupe key is `(line_id, provider_message_id)`; retries return `deduped: true`.

## REST API

Server listens on `127.0.0.1:8787` by default; payload types in `packages/shared/src/mail-api.ts`.

- `POST /api/hooks/sms/<source>?token=...`: parse, normalize and insert one inbound message; returns 201 `{ok, id, deduped:false}` for a new row, 200 with `deduped:true` for a duplicate, 400 for bad payload, 401 for bad token, 404 for unknown source, 413 for bodies over 1 MiB.
- `GET /health`: `{status:"ok", database:"ok", sources:<count>}`.
- `GET /messages`: params `q`, `source`, `country`, `from`, `since`, `until`, `limit` (default 50, max 500), `offset`; returns `{items, limit, offset, hasMore}`.
- `GET /messages/:id`: one message record. All REST routes require API auth when configured.

`services.mail.auth_token_env`/`auth_token_file` protects `/health`, `/messages` and `/messages/:id`. Non-loopback listen requires it.

## Database

SQLite at `${XDG_DATA_HOME:-~/.local/share}/phi/phi.db` in WAL mode, 5 second busy timeout. Tables:

- `lines`: `id`, `kind`, `country`, `phone_e164`, `device_id`, `sim_slot`, `carrier`, `enabled`, `updated_at` (upserted from config on daemon start).
- `messages`: `id`, `channel` (`sms`), `line_id` references `lines(id)`, `provider_message_id`, `direction`, `from_e164`, `from_raw`, `to_e164`, `body`, `received_at` (epoch ms UTC), `raw_payload` (JSON text), `created_at`; unique on `(line_id, provider_message_id)`.
- `messages_fts`: external-content FTS5 table (`body`, `from_e164`, `to_e164`) with trigram tokenizer and sync triggers. MATCH terms of three or more characters index substrings such as CJK words; shorter terms fall back to `LIKE`.
- Email tables (`email_*`) share the database; see `.agents/skills/phi-email/SKILL.md`.

Only `apps/mail` library code writes `phi.db`; `phi messages` opens it read-only, `phi email` calls `@phi/mail` operations. No raw SQL subcommand: `phi config` prints the database path for `sqlite3`.

## Phone message commands

`phi messages <find|view|export|info|remove>`; bare `phi messages [QUERY]` aliases `find`.

```bash
bun run phi -- messages find "verification code" --source us-line --limit 20
bun run phi -- messages view 42 --format plain          # or --format json / --raw (webhook payload)
bun run phi -- messages export 42 --format json --output message.json
bun run phi -- messages export --source us-line --format txt --output messages-out/
bun run phi -- messages info store                       # or info sources/lines
bun run phi -- messages remove 42
```

`find` flags: `-s/--source NAME`, `--country CC`, `--from NUMBER`, `--since TIME`, `--until TIME`, `-n/--limit N` (default 50, max 500), `--offset N`, `-o/--format table|json|csv|md|txt`, `--output FILE`. Positional words join into `q`. JSON output is the REST `{items, limit, offset, hasMore}` shape.

`export` accepts IDs or query/filter terms (`txt|md|json|jsonl|csv`; `-o` combines, `--output DIR/`/`--split` writes per-message files for txt/md/json; default exports all pages). `view` accepts IDs; `remove` deletes rows; `info` shows counts/lines.

Ad-hoc SQL: use `sqlite3` with the database path from `phi config`.

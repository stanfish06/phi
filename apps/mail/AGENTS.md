# apps/mail

Owns phone message webhook ingress, payload adapters, the REST API, SQLite email storage/query/operations and every write to the phi database.

Read `docs/architecture.md` (Storage), records D3, D6, D7, D9, D10 in `docs/design.md`, and `docs/mail-email.md` (IMAP sync, Storage, Export) before email. Phone/email conventions: `.agents/skills/phi-mail/SKILL.md`, `.agents/skills/phi-email/SKILL.md`, `.agents/skills/phi-phone-messages/SKILL.md`.

## Layout

- src/index.ts: daemon entrypoint and `--config` handling.
- src/server.ts: `Bun.serve` REST routes, webhook route and token checks.
- src/adapters.ts: generic `webhook` payload parsing (JSON/form field aliases), phone normalization and token helpers.
- src/store.ts: SQLite schema migration, line upsert, deduplicated inserts, FTS5/external-content phone search and message reads.
- src/email/: MIME parser, SQLite raw-blob/settings store and reparse, mu query parser/executor, labels, contacts and view/extract/move/verify operations. No Maildir files.
- src/imap/: built-in IMAP4rev1 client (TLS, command tags, literal parser, FETCH parsing), account sync loop, batched SQLite writes and UID/flag state.
- src/types.ts: internal ingest types.

## Rules

- Only this module's library code writes `phi.db`; `apps/cli` calls `@phi/mail` operations for email and opens read-only for `phi messages` (D3).
- Messages have a stable dedupe key of line id plus provider message id; duplicates return `deduped: true`. Webhook tokens are verified before parsing, bodies are capped at 1 MiB, and logs omit message bodies.
- REST shapes come from `packages/shared`; SQLite row mapping stays here. The API binds `127.0.0.1` by default; non-loopback requires API auth token config.
- The source type is device-agnostic `webhook`; provider-specific adapters change `packages/shared/src/config.ts`, add a parser in `src/adapters.ts`, and update `.agents/skills/phi-phone-messages/SKILL.md`.

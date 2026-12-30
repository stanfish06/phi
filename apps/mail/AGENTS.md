# apps/mail

Owns message ingestion, source adapters, the REST API and every write to the SQLite message database.

Read `docs/architecture.md` (Storage, Flows, Contracts, Security and permissions) and records D1 and D3 in `docs/design.md`. Read `docs/mail-phone-messages.md` (Recommendation, Multi-country model, Provider matrix) before phone-message work. Read `.agents/skills/phi-mail/SKILL.md` for source and query conventions and `.agents/skills/phi-phone-messages/SKILL.md` for phone source configuration.

## Layout

Planned layout, created with the first package:

- src/index.ts: daemon entrypoint, starts the API server and enabled source adapters.
- src/api/: REST handlers for health, messages and search.
- src/sources/: one adapter per source type (`imap`, `sms-webhook` first) that normalizes incoming messages.
- src/store/: SQLite schema migrations, batched writes, FTS5 indexing and deduplication.
- src/ingest/: scheduler, retry and cursor handling around source adapters.

## Rules

- Only this module writes `phi.db`; the REST API, CLI direct query and tests never bypass the store for writes (D3).
- Every message has a stable dedupe key of source plus source message id; re-importing the same message inserts no row.
- A source adapter failure is retried with backoff and does not block other sources.
- REST request and response shapes come from the mail API contract in `packages/shared`; SQLite-specific row mapping stays here.
- Credentials come from environment variables or `0600` files named in `phi.toml`; never log or return them.
- The API binds `127.0.0.1` by default and refuses a non-loopback bind without an auth token.

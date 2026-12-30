# apps/mail

Owns phone message webhook ingress, payload adapters, the REST API and every write to the SQLite message database.

Read `docs/architecture.md` (Storage, Flows, Security and permissions) and records D3 and D6 in `docs/design.md`. Read `docs/mail-phone-messages.md` (Recommendation, Multi-country model) before phone-message work. Read `docs/phone.md` (Country options) for cheap per-country number routes. Read `.agents/skills/phi-mail/SKILL.md` for source and query conventions and `.agents/skills/phi-phone-messages/SKILL.md` for phone source configuration.

## Layout

- src/index.ts: daemon entrypoint and `--config` handling.
- src/server.ts: `Bun.serve` REST routes, webhook route and token checks.
- src/adapters.ts: generic `webhook` payload parsing (JSON/form field aliases), phone normalization and token helpers.
- src/store.ts: SQLite schema migration, line upsert, deduplicated inserts, FTS5/external-content search and message reads.
- src/types.ts: internal ingest types.

## Rules

- Only this module writes `phi.db`; `apps/cli` queries it read-only (D3).
- Every message has a stable dedupe key of line id plus provider message id; duplicate inserts return the existing row with `deduped: true`.
- Webhook tokens are verified before payload parsing; request bodies are capped at 1 MiB; logs never include message bodies.
- REST request and response shapes come from `packages/shared`; SQLite row mapping stays here.
- The API binds `127.0.0.1` by default; a non-loopback listen requires API auth token config.
- The built-in source type is device-agnostic `webhook`; provider-specific adapters change `packages/shared/src/config.ts`, add a parser in `src/adapters.ts`, and update `.agents/skills/phi-phone-messages/SKILL.md`.

# packages/shared

Owns the `phi.toml` schema, REST contracts, proxy adapter interface and shared status and error types.

Read `docs/architecture.md` (Contracts, Storage) and records D1, D3 and D4 in `docs/design.md`. Read `.agents/skills/phi-config/SKILL.md` before changing the config schema.

## Layout

- src/config.ts: `phi.toml` schema, secret references (`*_env`, `*_file`), listen parsing and config loading.
- src/phone.ts: E.164 line validation and sender normalization with libphonenumber-js.
- src/mail-api.ts: message, query and health payload types for the mail REST API.
- src/status.ts: `ServiceStatus` used by CLI lifecycle commands.
- src/proxy.ts: shared proxy model and `ProxyEngine` interface consumed by `apps/proxy` and `apps/cli`.

## Rules

- No database access or process spawning; config loading reads config and secret files only (D1).
- Every value crossing a package or process boundary is defined here first and imported by both sides.
- Secret fields accept only an environment variable name or file path, never an inline value.
- A contract change updates the Contracts table in `docs/architecture.md` and the config example in `.agents/skills/phi-config/SKILL.md`.

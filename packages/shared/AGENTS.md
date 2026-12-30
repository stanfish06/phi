# packages/shared

Owns the `phi.toml` schema, REST contracts, proxy adapter interface and shared status and error types.

Read `docs/architecture.md` (Contracts, Storage) and records D1, D3 and D4 in `docs/design.md`. Read `.agents/skills/phi-config/SKILL.md` before changing the config schema.

## Layout

Planned layout, created with the first package:

- src/config.ts: schema and parser for `phi.toml`, including secret references (`*_env`, `*_file`).
- src/mail-api.ts: route paths, query parameters and JSON payloads for the mail REST API.
- src/proxy.ts: `ProxyEngine` adapter interface.
- src/status.ts: `ServiceStatus` and shared error types.

## Rules

- This package has no IO, process spawning or database access; it only defines types, schemas and pure helpers (D1).
- Every value crossing a package or process boundary is defined here first and imported by both sides.
- Secret fields accept only an environment variable name or file path, never an inline value.
- A contract change updates the Contracts table in `docs/architecture.md` and the config example in `.agents/skills/phi-config/SKILL.md`.

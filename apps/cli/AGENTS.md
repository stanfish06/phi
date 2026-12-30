# apps/cli

Owns the `phi` entrypoint: config resolution, process supervision, `up`/`down`/`status`, proxy lifecycle commands and direct database query.

Read `docs/architecture.md` (Deployment, Modules, Flows, Failure handling) and records D2, D3 and D5 in `docs/design.md`. Read `.agents/skills/phi-config/SKILL.md` before changing config handling and `.agents/skills/phi-deploy/SKILL.md` before changing lifecycle commands.

## Layout

Planned layout, created with the first package:

- src/index.ts: binary entrypoint and command registration.
- src/commands/: one file per subcommand group (up, down, status, proxy, db).
- src/supervisor/: start, stop, pid, log and health checks for child processes.
- src/config/: locate `phi.toml` and validate it through `packages/shared`.

## Rules

- Commands stay thin: schema and contracts live in `packages/shared`, engine logic in `apps/proxy`, database writes in `apps/mail` (D2, D3).
- `up` validates the whole config before starting anything and reports every validation error at once (D5).
- `start` and `stop` are idempotent and clean stale pid files; stop sends SIGTERM and waits before forcing exit (D2).
- `phi db query` opens SQLite read-only and never creates, migrates or writes the database (D3).
- `phi status` reads local state only and makes no network calls.

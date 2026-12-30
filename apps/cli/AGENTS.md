# apps/cli

Owns the `phi` entrypoint: config resolution, background mail daemon supervision, status/log commands and direct read-only database queries.

Read `docs/architecture.md` (Deployment, Modules, Flows, Failure handling) and records D2, D3 and D5 in `docs/design.md`. Read `.agents/skills/phi-config/SKILL.md` before changing config handling and `.agents/skills/phi-deploy/SKILL.md` before changing lifecycle commands.

## Layout

- src/index.ts: argument parsing and `up`, `down`, `status`, `logs`, `db query` commands.
- src/supervisor.ts: spawn detached mail daemon, health polling, pid/log handling and stop logic.
- src/db-query.ts: read-only SQLite query runner and table/JSON/CSV formatters.

## Rules

- Commands stay thin: schema and config loading live in `packages/shared`, daemon logic in `apps/mail`; this module owns lifecycle and read access only (D2, D3).
- `up` loads and validates the whole config and waits for `/health` before reporting success; startup failure kills the child, removes the pid file and prints the log tail (D5).
- `start` and `stop` are idempotent, clean stale pid files, and refuse to signal a pid whose `/proc/<pid>/cmdline` is not a phi mail process (D2).
- `phi db query` opens SQLite read-only and accepts only SELECT, WITH, PRAGMA or EXPLAIN; it never creates or migrates the database (D3).
- `phi status` reads local state only and makes no network calls.

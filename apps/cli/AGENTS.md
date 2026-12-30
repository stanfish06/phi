# apps/cli

Owns the `phi` entrypoint: grouped colorized help, config resolution, mail/proxy lifecycle, structured queries, `phi email`, backup/migrate commands and `config`.

Read `docs/architecture.md` (Deployment, Modules, Flows, Failure handling), design D2/D3/D5/D8, `docs/mail-email.md` (Commands, Query language), `phi-config` and `phi-deploy` skills.

## Layout

- src/index.ts: dispatch (`up`, `down`, `status`, `logs`, `messages`, `email`, `proxy`, `backup`, `migrate`, `config`).
- src/help.ts, format.ts, config-view.ts: help/ANSI, output formats, redacted config view.
- src/export.ts, email-export.ts: `--output` writer and email export formats.
- src/messages.ts, email-cli.ts: `phi messages <find|view|export|info|remove>` and `phi email` over `@phi/mail`.
- `make build` compiles standalone `build/phi`; `make install` installs to `BINDIR` (default `~/.local/bin`). Compiled binaries spawn the embedded mail daemon with the internal `__mail-daemon` command instead of `bun apps/mail/src/index.ts`; keep `isMailProcess` aware of that marker.
- src/supervisor.ts, targets.ts, proxy-cli.ts: mail lifecycle/targets/proxy dispatch.
- src/backup.ts, src/migrate.ts: snapshots/restore/migration runner.

## Rules

- Commands stay thin: schema/config in `packages/shared`, mail in `apps/mail`, engines in `apps/proxy`; this module owns lifecycle, formatting and parsing (D2, D3).
- `up/down [all|mail|messages|email|proxy|ENGINE...]`: start/stop mail components and proxy engines; mail component additions restart the union; proxy failure stops the run and reports started statuses; idempotent with stale pid cleanup (D2, D5).
- `phi status [--json] [--watch [--interval N]]` prints `messages`, `email` and engine statuses; watch loops until SIGINT.
- `phi messages find/view/export/info` read SQLite read-only; `messages remove` deletes rows; bare `messages [QUERY]` aliases `find`; `phi config` prints redacted config; no raw SQL command (D3, D8).
- `phi email` uses SQLite-only storage (raw blobs, no Maildir) without daemon; data commands accept `--output FILE`/common formats; batch export supports directory/`--split`.
- `phi backup [create]` snapshots via `VACUUM INTO`, prunes/pushes local/SSH/S3; one-off flags override config; restore needs services stopped; `phi migrate` has `--status/--dry-run/--backup/--force`.
- Help groups: Services, Proxy, Messages, Email, Backup, Config; ANSI colors on TTY unless `NO_COLOR`; keep help/parsers synced.

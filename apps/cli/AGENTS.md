# apps/cli

Owns the `phi` entrypoint: grouped colorized help, config resolution, background mail daemon supervision, structured phone message queries, the `phi email` command tree and the `config` view.

Read `docs/architecture.md` (Deployment, Modules, Flows, Failure handling), design D2/D3/D5/D8 and `docs/mail-email.md` (Commands, Query language) before email changes. Read `.agents/skills/phi-config/SKILL.md` for config and `.agents/skills/phi-deploy/SKILL.md` for lifecycle.

## Layout

- src/index.ts: global argument handling and command dispatch (`up`, `down`, `status`, `logs`, `messages`, `email`, `backup`, `migrate`, `config`).
- src/help.ts: grouped help text, per-command usage/flags/examples and TTY-aware ANSI styling.
- src/format.ts: shared ANSI color helpers and table/CSV/JSON formatters.
- src/config-view.ts: `phi config` pretty-printer/JSON view (database path included, secrets redacted).
- src/export.ts, src/email-export.ts: `--output` writer/format inference/email export formats.
- src/messages.ts: `phi messages` options/read-only phone output.
- src/email-cli.ts: `phi email` commands over `@phi/mail`; `sync` uses `resolveSecrets:"accounts"`.
- src/backup.ts / src/migrate.ts: online snapshots, local/SSH/S3 pushes/pulls/prune/restore, and versioned migration runner.
- src/supervisor.ts: service state/pid/log handling, health polling, start/stop components.

## Rules

- Commands stay thin: schema/config loading in `packages/shared`, daemon/email logic in `apps/mail`; this module owns lifecycle, formatting, parsing and read access (D2, D3).
- `up [all|messages|email]` loads/validates config, starts selected components (union with running), waits for `/health`; failure removes pid/state and prints log tail (D5). `down [all|messages|email]` stops selected components, restarting with remaining ones; idempotent, cleans stale pid/state files, refuses non-phi pids (D2).
- `phi messages` opens SQLite read-only and prints table, JSON or CSV from typed filters; there is no raw SQL subcommand. `phi config` prints the effective config including database path with secrets redacted; `--json` is for scripts (D3, D8).
- `phi email` commands call `@phi/mail` operations on the single SQLite email store (raw blobs + metadata; no Maildir), load config with `resolveSecrets: false`, and work with the mail daemon stopped.
- Data commands accept `--output FILE` and common formats (messages table/json/csv/md/txt; email export txt/md/html/json/jsonl/eml/mbox; directory/`--split` per-message files).
- `phi status [--json] [--watch [--interval N]]` prints `messages`/`email` statuses; loops until SIGINT; no network.
- `phi backup [create]` runs `VACUUM INTO`, prunes/pushes local/SSH/S3; one-off flags override config; `restore` needs services stopped. `phi migrate` supports `--status/--dry-run/--backup/--force`.
- Help groups: Services, Messages, Email, Backup, Config; ANSI colors on TTY without `NO_COLOR`; keep help/parsers synced.

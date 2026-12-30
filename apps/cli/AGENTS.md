# apps/cli

Owns the `phi` entrypoint: grouped colorized help, config resolution, background mail daemon supervision, structured phone message queries, the `phi email` command tree and the `config` view.

Read `docs/architecture.md` (Deployment, Modules, Flows, Failure handling), records D2, D3, D5 and D8 in `docs/design.md`, and `docs/mail-email.md` (Commands, Query language) before changing email commands. Read `.agents/skills/phi-config/SKILL.md` before changing config handling and `.agents/skills/phi-deploy/SKILL.md` before changing lifecycle commands.

## Layout

- src/index.ts: global argument handling and `up`, `down`, `status`, `logs`, `messages`, `config` dispatch.
- src/help.ts: grouped help text, per-command usage/flags/examples and TTY-aware ANSI styling.
- src/format.ts: shared ANSI color helpers and table/CSV/JSON formatters.
- src/config-view.ts: `phi config` pretty-printer/JSON view (database path included, secrets redacted).
- src/export.ts and src/email-export.ts: shared `--output` writer, format inference, markdown tables, email txt/md/html/json/jsonl/eml/mbox single and batch export.
- src/messages.ts: `phi messages` option parsing and read-only phone query output.
- src/email-cli.ts: `phi email <init|index|sync|find|view|export|extract|add|remove|move|labels|cfind|info|verify>` argument parsing over `@phi/mail`; `sync` loads config with `resolveSecrets: "accounts"`.
- src/supervisor.ts: spawn detached mail daemon, health polling, pid/log handling and stop logic.

## Rules

- Commands stay thin: schema and config loading live in `packages/shared`, daemon logic and email operations in `apps/mail`; this module owns lifecycle, formatting, argument parsing and read access only (D2, D3).
- `up [all|messages|email]` loads/validates config, starts selected components (union with running), waits for `/health`; failure removes pid/state and prints log tail (D5). `down [all|messages|email]` stops selected components, restarting with remaining ones; idempotent, cleans stale pid/state files, refuses non-phi pids (D2).
- `phi messages` opens SQLite read-only and prints table, JSON or CSV from typed filters; there is no raw SQL subcommand. `phi config` prints the effective config including database path with secrets redacted; `--json` is for scripts (D3, D8).
- `phi email` commands call `@phi/mail` operations on the single SQLite email store (raw blobs + metadata; no Maildir), load config with `resolveSecrets: false`, and work with the mail daemon stopped.
- Data commands support `--output FILE` and common formats (`messages`: table/json/csv/md/txt; `email export`: txt/md/html/json/jsonl/eml/mbox; `find`/`view`/`cfind`/`config`: `--output`); batch email export writes one file per message for directory/`--split` output.
- `phi status [--json] [--watch|--monitor [--interval N]]` prints separate `messages`/`email` statuses from pid/state/DB; watch loops until SIGINT; no network calls.
- Help groups commands (Services, Messages, Email, Config); ANSI colors appear only when the destination stream is a TTY and `NO_COLOR` is unset. Keep help text and option parsers in sync.

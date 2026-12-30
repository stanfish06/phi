---
name: phi-config
description: Write and validate phi.toml for a phi host: mail service, webhook phone lines, IMAP accounts, tokens and XDG paths. Use when configuring phi, changing the config schema in packages/shared/src/config.ts, or adding a config option.
---

# phi configuration

One `phi.toml` per host declares the mail service and phone line sources. The schema lives in `packages/shared/src/config.ts`; CLI and daemon both load it through `loadConfig`.

## Where things live

| Item | Path |
| --- | --- |
| Config | `${XDG_CONFIG_HOME:-~/.config}/phi/phi.toml` |
| Local env file | `${XDG_CONFIG_HOME:-~/.config}/phi/.env` (next to the selected config) |
| Message + email database | `${XDG_DATA_HOME:-~/.local/share}/phi/phi.db` |
| Runtime state (pid and log) | `${XDG_STATE_HOME:-~/.local/state}/phi/` |
| Mail log | `${XDG_STATE_HOME:-~/.local/state}/phi/mail.log` |

Directories are created with mode `0700`, data and state files with `0600`. Tests override `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME`.

## Rules

- TOML only. Secrets never appear inline: use `<field>_env` to name an environment variable or `<field>_file` to name a `0600` file. Setting both is an error.
- `loadConfig` fills unset env vars from `.env` next to the config (process env wins); `KEY=VALUE`/optional `export`/`#` comments/quotes, mode `0600`; malformed lines fail loading.
- `phi up` loads and validates the entire file before spawning the mail daemon; the daemon repeats validation on start.
- `services.mail.listen` defaults to `127.0.0.1:8787`. Any non-loopback host requires `services.mail.auth_token_env` or `services.mail.auth_token_file`.
- Phone line `country` must be a libphonenumber-js supported ISO code; `phone_number` must be a valid E.164 number.
- `loadConfig({resolveSecrets})` accepts `true`, `false`, `"accounts"` (used by `phi email sync`), `"remote"` or `"backup"`. `.env` merges into the effective env before resolution. CLI `email`/`messages`/`config` commands use `false` so local inspection works without secret env vars, while `phi up` and the daemon resolve every secret; non-loopback auth enforcement runs only when all secrets are resolved.
- Email settings/data live in SQLite via `phi email init` (no Maildir, D10). `[backup]` targets are documented in `phi-backup`; `phi migrate` upgrades schema (`docs/migrations.md`).
- Adding an option means changing the schema in `packages/shared/src/config.ts`, consuming it in the owning module, updating this example and the Contracts table in `docs/architecture.md`.

## Example

```toml
[services.mail]
enabled = true
listen = "127.0.0.1:8787"
# auth_token_env = "PHI_API_TOKEN"

[mail.sources.us-line]
# type = "webhook" # optional; webhook is the built-in source type
country = "US"
phone_number = "+12025550123"
token_env = "PHI_US_TOKEN"
# device_id = "gateway-1"

[mail.sources.cn-line]
type = "webhook"
country = "CN"
phone_number = "+8613800138000"
token_env = "PHI_CN_TOKEN"

[mail.accounts.gmail]
host = "imap.gmail.com"
# port = 993
# tls = true
username = "you@gmail.com"
password_env = "PHI_GMAIL_APP_PASSWORD" # or password_file = "gmail.pass"
folder_prefix = "gmail"                # logical folder prefix; default account name
folders = ["INBOX"]                    # default ["INBOX"]
poll_interval_seconds = 60             # 5..86400
# enabled = true
```

## Sections

- `[services.mail]`: `enabled` (default true), `listen`, optional `auth_token_env`/`auth_token_file`.
- `[mail.sources.<name>]`: one phone line per table; `type` is optional and defaults to `webhook`, with `country`, `phone_number`, `token_env`/`token_file`, optional `device_id`, `sim_slot`, `carrier`, `enabled` (default true). Disabled sources are skipped at load and do not require a token. Device/provider is chosen by whatever gateway posts to `/api/hooks/sms/<name>`.
- `[mail.accounts.<name>]`: one IMAP account per table; `host`, `username`, `password_env`/`password_file` (one required), optional `type = "imap"`, `port` (default 993), `tls` (default true), `folder_prefix` (logical folder label prefix, default account name; legacy `maildir` accepted as alias), `folders` (default `["INBOX"]`), `poll_interval_seconds` (default 60, 5..86400), `enabled` (default true). `folder_prefix` must be a relative segment without `..`. Disabled accounts are skipped.

## CLI commands

Run from the repo root as `bun run phi -- <command>`:

```bash
bun run phi -- up [all|messages|email]
bun run phi -- status [--json] [--watch [--interval 2]]
bun run phi -- logs [--lines 50]
bun run phi -- down [all|messages|email]
bun run phi -- messages find "verification code" [--source NAME] [--country CC] [--limit 50] [--format table|json|csv]
bun run phi -- messages view ID [--format plain|md|json] [--raw]
bun run phi -- messages export [ID|QUERY] [--format txt|md|json|jsonl|csv] [--output FILE|DIR/]
bun run phi -- messages info [store|sources|lines]
bun run phi -- config [--json]
bun run phi -- email init --personal-address me@example.com
bun run phi -- email index
bun run phi -- email sync [ACCOUNT] [--full] [--quiet]
bun run phi -- email find "from:alice" [--format plain|md|json|json2|...]
bun run phi -- email export "from:alice" [--format txt|md|json|eml|mbox] [--output PATH]
bun run phi -- --help              # grouped help; phi email find --help for one command
```

`phi messages` and `phi email` never accept raw SQL. `phi config` pretty-prints the effective config (database path included, secrets redacted); `--json` gives the same view for scripts. For ad-hoc SQL use `sqlite3` with the database path shown by `phi config`.

All commands accept `--config PATH`; `PHI_CONFIG` overrides the default config path. IMAP account passwords use the same env/file secret rule as webhook tokens; Gmail app passwords must be created with 2-Step Verification enabled and IMAP turned on.

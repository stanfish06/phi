# phi

Monorepo for message indexing and proxy management services with a unified CLI. Read `docs/architecture.md` for system architecture, `docs/design.md` for design decisions, `docs/testing.md` for the testing standard and `docs/AGENTS.md` for the documentation standard.

## Modules

Read a module's `AGENTS.md` before editing in it.

- `apps/cli/`: Bun TypeScript
- `apps/mail/`: Bun TypeScript
- `apps/proxy/`: Bun TypeScript
- `packages/shared/`: TypeScript
- `deploy/`: Bun TypeScript

## Project skills

Project skills live in `.agents/skills/` (mirrored into `.claude/skills/`); prefer them over global skills.

- `agentdoc`: doc layout, decision records and `agentdoc` commands.
- `phi-config`: `phi.toml` sections, secret references, XDG paths and lifecycle commands.
- `phi-mail`: phone/SMS source configuration, REST API and `phi messages` database queries.
- `phi-email`: SQLite email storage, built-in IMAP sync, mu-style query/operations, export and `phi email` commands.
- `phi-backup`: SQLite backup snapshots, local/SSH/S3 targets, one-off overrides, restore and migrations.
- `phi-phone-messages`: multi-country phone/SMS source adapters, webhook verification and provider selection.
- `phi-proxy-engines`: sing-box, clash/mihomo, xray and dae adapter commands, probes and permissions.
- `phi-deploy`: local setup and remote deployment requirements.

## Tasks

Run tasks through the `Makefile` from the repo root: `make help` lists the targets. Run `make check` before each commit.

## Commits and pull requests

Commits use Git's configured author and committer identities, with no `Co-authored-by:` trailers for AI agents or models. Pull request descriptions do not end with a `Generated with ...` line for AI agents or models.

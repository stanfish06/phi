# deploy

Owns local setup scripts and config templates, and keeps the remote deployment requirements contract current.

Read `docs/architecture.md` (Deployment, Security and permissions), record D5 in `docs/design.md`, and `docs/deploy-remote.md`. Read `.agents/skills/phi-deploy/SKILL.md` before changing local setup or remote requirements.

## Layout

Planned layout:

- local/: idempotent scripts that prepare a local host and install or locate the `phi` binary.
- templates/: example `phi.toml`, environment file and systemd unit templates shared by local and remote use.
- remote/: remote install scripts once the remote transport decision is made; empty while remote is documented only.

## Rules

- Local scripts are idempotent and never overwrite an existing `phi.toml`.
- No secret values live in this directory; templates reference `*_env` or `*_file` entries only.
- Remote requirements stay in `docs/deploy-remote.md`; systemd unit names, paths and commands there match `templates/` and the CLI lifecycle commands (D2, D5).
- Remote automation is not added until the local `up`/`down`/`status` and proxy lifecycle flows work end to end (D5).

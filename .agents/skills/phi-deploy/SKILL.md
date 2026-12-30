---
name: phi-deploy
description: Set up and run phi locally with the declarative config, and prepare hosts for remote deployment requirements. Use when editing deploy/, docs/deploy-remote.md, lifecycle scripts, or systemd unit templates.
---

# Deploying phi

Local setup is the current target; remote deployment is a documented requirements contract only (D5). The full contract is `docs/deploy-remote.md`; architecture context is `docs/architecture.md` (Deployment, Security and permissions).

## Local setup

Prerequisites: Bun (version pinned by the repo once packages exist) and the proxy engine binaries enabled in `phi.toml`.

1. Put `phi.toml` at `${XDG_CONFIG_HOME:-~/.config}/phi/phi.toml`. Start from `deploy/templates/phi.toml`.
2. `make install` compiles the standalone `phi` binary into `~/.local/bin/phi` (`BINDIR` override supported); it embeds the Bun runtime and the mail daemon so no Bun installation is needed at runtime.
3. Provide secrets through process environment variables, a `0600` `.env` next to `phi.toml` (fallback for unset vars), or `0600` files named in the config.
3. Run `phi up`; it validates the whole config before starting the mail daemon and enabled engines.
4. Verify with `phi status` and `phi proxy check <engine>`.
5. Stop with `phi down`; state and logs stay under `${XDG_STATE_HOME:-~/.local/state}/phi/`.

Local scripts in `deploy/local/` are idempotent and never overwrite an existing `phi.toml`.

## Remote requirements

See `docs/deploy-remote.md` for the host table and setup contract. Short version:

- Linux with systemd, Bun pinned by the repo, enabled engine binaries in `PATH`.
- Dedicated unprivileged service user owning config, data and state directories (`0700` dirs, `0600` files).
- systemd units wrap the same processes: `systemctl start|stop|is-active` maps to `phi up`, `phi proxy stop`, `phi proxy check`.
- Secrets via a `0600` environment file, never unit file literals or `phi.toml`.
- REST API loopback by default; remote access through a TLS reverse proxy or SSH tunnel, non-loopback binds require an auth token.
- TUN engines (`dae`, `sing-box` TUN) need `CAP_NET_ADMIN` or a dedicated root-owned unit; `phi` itself stays unprivileged.
- Firewall opens only the REST reach point and declared proxy inbound ports.

Remote checks after any deployment: `phi status` all running, `GET /health` returns ok, `systemctl status` clean, `phi proxy check` passes for each enabled engine.

## Changing deployment docs or templates

- Update `docs/deploy-remote.md` and `deploy/templates/` together; unit names, paths and commands stay identical in both.
- Do not implement remote transport (SSH or container) until local flows pass end-to-end; the choice is an open question in `docs/architecture.md`.
- Keep `deploy/AGENTS.md` as the module route for this skill.

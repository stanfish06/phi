---
name: phi-config
description: Write and validate phi.toml for a phi host: services, mail sources, proxy engines, secrets and XDG paths. Use when configuring phi, changing the config schema in packages/shared/src/config.ts, or adding a config option.
---

# phi configuration

One `phi.toml` per host declares enabled services, mail sources and proxy engines. The schema lives in `packages/shared/src/config.ts`; every module reads that schema, nothing else parses the file.

## Where things live

| Item | Path |
| --- | --- |
| Config | `${XDG_CONFIG_HOME:-~/.config}/phi/phi.toml` |
| Message database | `${XDG_DATA_HOME:-~/.local/share}/phi/phi.db` |
| Runtime state (generated engine configs, pid files, logs) | `${XDG_STATE_HOME:-~/.local/state}/phi/` |

Directories are created with mode `0700`, data and state files with `0600`. Tests override the three XDG variables to point at temp directories.

## Rules

- TOML only. Comments explain non-obvious values, not restate them.
- Secret values never appear in `phi.toml`. Use `<field>_env` to name an environment variable or `<field>_file` to name a `0600` file.
- `phi up` validates the entire file before starting any process and reports every error together.
- Adding an option means changing the schema in `packages/shared/src/config.ts`, consuming it in the owning module, updating this example and the Contracts table in `docs/architecture.md`.
- Config changes that break existing files get a design record in `docs/design.md`.

## Example

```toml
[services.mail]
enabled = true
listen = "127.0.0.1:8787"
# Required when listen is not a loopback address.
# auth_token_env = "PHI_API_TOKEN"

[mail.sources.personal-imap]
type = "imap"
host = "imap.example.com"
port = 993
tls = true
mailbox = "INBOX"
username = "me@example.com"
password_env = "PHI_IMAP_PASSWORD"

[mail.sources.phone-cn]
type = "textbee"
country = "CN"
phone_number = "+8613800000000"
device_id = "textbee-device-id"
webhook_secret_env = "PHI_TEXTBEE_CN_SECRET"

[proxy]
default_engine = "sing-box"

[proxy.engines.sing-box]
enabled = true
binary = "sing-box"

[proxy.engines.clash]
enabled = false
# The clash adapter targets mihomo; point binary at clash only for legacy Clash.
binary = "mihomo"

[proxy.engines.xray]
enabled = false
binary = "xray"

[proxy.engines.dae]
enabled = false
binary = "dae"
```

## Sections

- `[services.mail]`: enable the mail daemon, REST listen address, optional auth token reference. API details are in `.agents/skills/phi-mail/SKILL.md`.
- `[mail.sources.<name>]`: one table per source; `type` selects the adapter in `apps/mail/src/sources/`. Source details are in `.agents/skills/phi-mail/SKILL.md`.
- `[proxy]` and `[proxy.engines.<engine>]`: default engine and per-engine enable flag and binary path. Engine commands and permissions are in `.agents/skills/phi-proxy-engines/SKILL.md`.

## Lifecycle commands

These are the CLI contract from `docs/architecture.md`:

```bash
phi up                     # validate phi.toml, start mail daemon and enabled engines
phi status                 # local pid and state check, no network calls
phi down                   # stop what phi up started
phi proxy start <engine>   # render, validate, start one engine
phi proxy check <engine>   # process liveness plus engine probe
phi proxy stop <engine>    # SIGTERM, wait, then force
```

Config errors exit non-zero before spawning anything. `phi.toml` is never rewritten by phi.

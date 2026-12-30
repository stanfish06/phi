---
name: phi-proxy-engines
description: Configure and manage proxy engines sing-box, clash (mihomo), xray and dae from phi: config rendering, validate/run/check commands, probes and permissions. Use when editing apps/proxy, configuring [proxy.engines.*] in phi.toml, or adding an engine adapter.
---

# Proxy engines

Engine binaries stay external (D4). `apps/proxy` has one adapter per engine implementing the `ProxyEngine` interface in `packages/shared/src/proxy.ts`: `renderConfig`, `start`, `stop`, `check`. Config sections and secret conventions are in `.agents/skills/phi-config/SKILL.md`.

## Engine reference

Commands and config formats verified against engine sources and docs; re-check when bumping engine versions.

### sing-box

- Config: JSON. Docs: https://sing-box.sagernet.org/en/docs/configuration/
- Validate: `sing-box check -c <config.json>`
- Run: `sing-box run -c <config.json>`
- API probe: Clash API when `experimental.clash_api.external_controller` is set. `GET /version` returns the version JSON; with `secret` set, send `Authorization: Bearer <secret>`.
- Notes: config files can be merged with repeated `-c` or `-C <dir>`; keep one generated file per engine under the state directory.

### clash (mihomo)

- Config: YAML. Docs: https://wiki.metacubex.one/en/ (API: https://wiki.metacubex.one/en/api/)
- Validate: `mihomo -t -d <home-dir> -f <config.yaml>`
- Run: `mihomo -d <home-dir> -f <config.yaml>`
- API probe: `external-controller` (for example `127.0.0.1:9093`) with optional `secret`; `GET /version` or `GET /configs` with `Authorization: Bearer <secret>`.
- Reload: `PUT /configs?force=true` with `{"path": "<absolute-config-path>"}` on the external controller.
- Notes: the engine id is `clash`; the adapter targets the maintained mihomo binary by default and accepts legacy `clash` via `binary`.

### xray

- Config: JSON (docs also list TOML and YAML). Docs: https://xtls.github.io/en/config/ and https://xtls.github.io/en/document/command.html
- Validate: `xray run -test -config <config.json>`
- Run: `xray run -config <config.json>`
- API probe: gRPC API configured under `api` (`HandlerService`, `StatsService`) and called with `xray api`; probe only when an API service is configured, otherwise process liveness plus a clean config test.
- Notes: multiple `-config` flags merge; keep generated configs single-file.

### dae

- Config: `.dae` text format, default path `/etc/dae/config.dae`. Docs: https://github.com/daeuniverse/dae/blob/main/docs/en/README.md and https://github.com/daeuniverse/dae/blob/main/docs/en/user-guide/run-as-daemon.md
- Validate: `dae validate -c <config.dae>` (runs rule lowering, touches no BPF and does no network I/O)
- Run: `dae run --disable-timestamp -c <config.dae>`
- Reload: `dae reload <pid>`; suspend: `dae suspend`.
- API probe: process liveness and config validation; dae uses eBPF and root in its systemd unit (see the unit for `ExecStartPre` and `ExecReload`).
- Permissions: Linux only, eBPF and kernel parameters required, unit runs as root. phi reports missing privileges instead of elevating.

## Engine config model

- `[proxy.engines.<engine>]` declares `enabled` and `binary`; engine-specific options stay minimal and render into the engine native config.
- Shared proxy model (nodes, groups, routing rules, inbounds) is rendered per engine; an option an engine cannot express fails validation instead of being dropped.
- Generated configs go under `${XDG_STATE_HOME:-~/.local/state}/phi/<engine>/config.*` with mode `0600`; logs and pid files live beside them.
- Never write secrets inline in generated configs when the engine supports env or file indirection; otherwise the file stays `0600` under the state directory.

## Lifecycle rules

- `start`: render, validate with the engine command, stage the config atomically, spawn, write pid. Idempotent when already running.
- `stop`: SIGTERM, wait for the adapter timeout, then force kill; clean pid file; idempotent when not running.
- `check`: never mutates state. Returns `ServiceStatus` (`running`, `stopped`, `unhealthy`) with detail naming the failed probe.
- `phi up` starts mail first, then each enabled engine, and stops on the first failed start with status for what did start.

## Adding or changing an adapter

1. Add engine fields to the schema in `packages/shared/src/config.ts` if needed.
2. Implement `src/engines/<engine>/` and register it in the adapter registry.
3. Add fake-engine integration tests covering render, validation failure, start, idempotent start, check, stop and stale pid cleanup.
4. Add an end-to-end flow entry in `docs/testing.md` when the engine runs in CI.
5. Update this skill's engine reference with the verified commands and doc links.

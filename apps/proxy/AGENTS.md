# apps/proxy

Owns one adapter per proxy engine (sing-box, clash, xray, dae): config rendering, validation, process start and stop, and health checks.

Read `docs/architecture.md` (Modules, Flows, Failure handling, Security and permissions) and records D2 and D4 in `docs/design.md`. Read `.agents/skills/phi-proxy-engines/SKILL.md` before changing an adapter or engine configuration.

## Layout

Planned layout, created with the first package:

- src/engines/singbox/, src/engines/clash/, src/engines/xray/, src/engines/dae/: one adapter each, implementing the `ProxyEngine` interface from `packages/shared`.
- src/render/: shared helpers for turning `phi.toml` engine settings and the shared proxy model into engine config files.
- src/supervisor/: spawn, pid file, stop timeout and log redirection used by the CLI.

## Rules

- Engines stay external binaries resolved from `binary` in `phi.toml` or `PATH`; never vendor binaries or implement proxy protocols here (D4).
- Validate rendered config with the engine's own validate command before spawning; a failed validation leaves no process and no partial config file.
- `check` combines process liveness with the engine-specific probe and returns `ServiceStatus` with detail; it never starts or restarts a process.
- Unsupported fields in the shared proxy model fail validation instead of being dropped silently.
- Engine command facts and permissions per engine are listed in `.agents/skills/phi-proxy-engines/SKILL.md`; update that skill when an adapter's commands change.

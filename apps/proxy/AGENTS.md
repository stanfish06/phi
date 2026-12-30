# apps/proxy

Owns one adapter per proxy engine (sing-box, clash, xray, dae): config rendering, validation, process start and stop, and health checks.

Read `docs/architecture.md` (Modules, Flows, Failure handling, Security and permissions), D2/D4/D14 and `.agents/skills/phi-proxy-engines/SKILL.md` before adapter changes. Public provider pricing/compatibility: `docs/proxy-providers.md`.

## Layout

- src/engine.ts: shared render/validate/stage/spawn/pid/log/probe supervisor used by every adapter.
- src/engines/singbox/, clash/, xray/, dae/, openvpn/: one adapter each implementing `ProxyEngine` from `packages/shared/src/proxy.ts`, with render + validate/run args + probe.
- src/render.ts: shared TLS/transport/source helpers.
- src/registry.ts: engine registry, runtime context paths and start/stop/check/status helpers used by the CLI.
- src/proxy.test.ts: adapter render/validation tests; CLI lifecycle tests live in apps/cli/src/proxy.integration.test.ts with fake engines.

## Rules

- Engines stay external binaries resolved from `binary` in `phi.toml` or `PATH`; never vendor binaries or implement proxy protocols here (D4).
- Validate rendered config with the engine's own validate command before spawning; a failed validation leaves no process and no partial config file.
- `check` combines process liveness with the engine-specific probe and returns `ServiceStatus` with detail; it never starts or restarts a process.
- Unsupported fields in the shared proxy model fail validation instead of being dropped silently.
- Engine command facts and permissions per engine are listed in `.agents/skills/phi-proxy-engines/SKILL.md`; update that skill when an adapter's commands change.

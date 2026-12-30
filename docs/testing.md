# Testing

The testing standard for every module. Commands are `Makefile` targets run from the repo root.

## Workflow

```mermaid
flowchart LR
    commit["git commit"] -->|"pre-commit hook"| staged["format and lint staged files"]
    staged --> check["make check: docs, format, lint, types, tests, build"]
    check --> flow{"touches a core flow?"}
    flow -->|"yes"| e2e["end-to-end tests"]
    flow -->|"no"| done["share the change"]
    e2e --> done
```

A core flow is any flow in the end-to-end table below.

## Layers

| Layer | Tool | Covers | Command |
| --- | --- | --- | --- |
| Docs | agentdoc | doc structure, routing, decision references, TODO markers | `make docs` |
| Unit | bun test | `phi.toml` parsing and validation, engine config rendering, source message normalization, FTS query building | `make test` |
| Integration | bun test with temp SQLite, local HTTP, fake engine scripts | ingest to store to REST query, CLI read-only query, adapter start/stop/check against fake engines, supervisor pid handling | `make test` |
| End-to-end | bun test with fixture config and real engine binaries | CLI lifecycle flows in the end-to-end table | `make e2e` |

`make docs` checks docs now. `make test` and `make e2e` fail with "No packages implemented yet" until the first package implementation replaces them.

## End-to-end flows

| Flow | Passes when |
| --- | --- |
| Message ingest to query | A fixture email and a fixture SMS are imported into a throwaway database, a duplicate import adds no rows, REST search returns both, and `phi db query` returns the same rows |
| Proxy engine lifecycle | For each installed engine binary, `phi proxy start` yields a running process, `phi proxy check` passes, and `phi proxy stop` leaves no process |
| Declarative bring-up | `phi up` with a fixture `phi.toml` starts the mail daemon and enabled engines, `phi status` reports each, and `phi down` stops all of them |
| Invalid config rejection | `phi up` with an invalid `phi.toml` exits non-zero and starts no process |

## Environment

Tests need the pinned Bun version and nothing else for docs, unit and integration layers. SQLite is reached through `bun:sqlite`; tests use throwaway files in a temp directory, never the user's real data or state directories. Integration tests use fake engine scripts that emulate start, check and stop behavior.

End-to-end tests need the actual engine binaries (`sing-box`, `clash`, `xray`, `dae`) in `PATH`. CI runs docs, unit and integration tests on every change; engine end-to-end tests run on the release runner image where those binaries are installed. Test runs use temporary `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` so they never touch a developer's phi state.

## Rules

- A bug fix comes with a test that fails before the fix.
- Assertions state what a requirement, contract or domain rule requires, with inputs from fixtures. A test that copies the implementation's current output proves nothing.
- Tests that change state run against throwaway databases and services.
- A flaky test gets fixed or removed in the change that finds it; retries stay at 0.
- Generated code is tested through the code that uses it.
- A UI change is handed over with screenshots of each affected screen.

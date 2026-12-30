# phi

phi is a TypeScript monorepo for indexing email and phone messages behind a REST API and queryable SQLite database, plus a unified CLI that manages local proxy daemons for sing-box, clash, xray and dae. One declarative `phi.toml` drives local setup and service lifecycle.

## Project status

The repository currently contains the project documentation, configuration conventions and design decisions. Packages are not implemented yet.

## Modules

| Module | Owns |
| --- | --- |
| `apps/cli` | `phi` entrypoint, `up`/`down`/`status`, proxy lifecycle commands, direct database query |
| `apps/mail` | message ingestion, source adapters, REST API, SQLite store with FTS5 |
| `apps/proxy` | adapters for sing-box, clash, xray and dae |
| `packages/shared` | `phi.toml` schema, REST contracts, proxy adapter interface |
| `deploy` | local setup scripts, config templates, remote requirements |

## Development

- [Architecture](./docs/architecture.md)
- [Design decisions](./docs/design.md)
- [Testing standard](./docs/testing.md)
- [Phone message research and providers](./docs/mail-phone-messages.md)
- [Remote deployment requirements](./docs/deploy-remote.md)
- [phi.toml template](./deploy/templates/phi.toml)

Run `make check` from the repo root to check the project docs and decision references. `make test` and `make e2e` report that no packages exist yet until the first package implementation.

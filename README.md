# phi

phi ingests phone messages from a physical iPhone and virtual phone numbers into a local SQLite database with full-text search, exposes them through a REST API, and provides a CLI for daemon lifecycle and direct queries. One declarative `phi.toml` defines the service and phone lines.

## Installation

Requires Bun 1.5 or newer.

```bash
bun install
```

## Development

- [Architecture](./docs/architecture.md)
- [Design decisions](./docs/design.md)
- [Testing standard](./docs/testing.md)
- [Phone message research and providers](./docs/mail-phone-messages.md)
- [Cheap phone numbers by country and payment methods](./docs/phone.md)
- [Remote deployment requirements](./docs/deploy-remote.md)
- [phi.toml template](./deploy/templates/phi.toml)

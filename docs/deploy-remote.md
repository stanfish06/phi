# Remote deployment requirements

Requirements a remote Linux host must meet for phi to run there, and the contract remote setup will follow. Local deployment is the current target; remote automation is not implemented yet (D5).

## Model

A remote host runs the same artifacts and the same `phi.toml` as a local host. The only difference is the process manager: locally `phi up` supervises processes directly, remotely each long-running process runs under systemd with the same config and storage layout.

## Host requirements

| Requirement | Detail |
| --- | --- |
| OS | Linux with systemd, x86_64 or aarch64 |
| Runtime | Bun version pinned by the repo for running `phi` and `apps/mail` |
| Artifacts | Built `phi` CLI and mail service, plus the host's `phi.toml` |
| Engine binaries | `sing-box`, `clash`, `xray` and `dae` installed in `PATH` or at paths in `phi.toml`; only engines enabled in the config are required |
| Service user | Dedicated unprivileged user (for example `phi`) owning config, data and state directories |
| Directories | Config `${XDG_CONFIG_HOME:-~/.config}/phi`, data `${XDG_DATA_HOME:-~/.local/share}/phi`, state `${XDG_STATE_HOME:-~/.local/state}/phi`; directories `0700`, files `0600` |
| Network | REST API bound to loopback by default; remote access through a TLS reverse proxy or SSH tunnel, or a non-loopback bind with an auth token. Phone gateways in other countries push SMS webhooks to `/api/hooks/sms/<source>` through that TLS proxy/tunnel or a private SMSGate server |
| Secrets | Mail and SMS credentials delivered through a root- or service-owned environment file with mode `0600`, never in `phi.toml` in git |
| Elevated engines | TUN or privileged-port engines (`dae`, `sing-box` TUN) run under a systemd unit with the needed capabilities (`CAP_NET_ADMIN`) or as a dedicated root-owned unit; `phi` itself stays unprivileged |
| Ports | Only the REST API port (default `8787`, loopback) and the inbound proxy ports declared by enabled engines opened in the firewall |

## Local versus remote

| Concern | Local | Remote |
| --- | --- | --- |
| Process supervision | `phi up` child processes with pid files | systemd units wrapping the same processes |
| Configuration | `phi.toml` under the user config directory | same file layout under the service user |
| Database | SQLite file under the user data directory | same path under the service user; included in host backups with WAL checkpoint |
| Logs | JSON log files under the state directory | journald plus the same log files |
| Access | loopback REST API, direct CLI query | loopback REST API plus SSH tunnel or TLS reverse proxy; CLI query over SSH |
| Secrets | user environment or a `0600` file | systemd `EnvironmentFile` mode `0600` |

## Remote setup contract

When remote automation is built, a deploy must do the following on the target host:

1. Create the service user and the config, data and state directories with the permissions above when missing.
2. Place the `phi.toml` and artifacts; refuse to overwrite an existing config without an explicit flag.
3. Install systemd units for the mail daemon and each enabled proxy engine. Unit names, arguments and stop signals match the native lifecycle: `systemctl start`, `stop` and `is-active` map to `phi up`, `phi proxy stop` and `phi proxy check`.
4. Provide secrets through a `0600` environment file, not unit file literals.
5. Verify the deployment with: `phi status` all services running, `GET /health` returning `ok`, `systemctl status` clean, and proxy check passing for each enabled engine.

The transport for this contract is an open question in `docs/architecture.md`: SSH plus systemd unit installation, or a container image that runs the same processes. Either choice keeps `phi.toml` and the storage layout identical to local.

## Phone gateway ingress

A phone gateway (Android app or modem gateway) in another country needs an HTTPS endpoint it can reach. Keep the mail REST API on loopback and expose only the webhook path through a TLS reverse proxy or tunnel (Tailscale, Cloudflare Tunnel, or equivalent). Each phone line source has its own signing secret from a `0600` environment file, and the webhook handler verifies the signature against the raw body before storing a message.

## Security checklist

- REST API is not exposed on a public interface without TLS and an auth token.
- `phi.db` and generated engine configs are readable only by the service user.
- Firewall exposes only the REST API reach point and declared proxy inbound ports.
- Engine units do not run as root unless the engine needs `CAP_NET_ADMIN`; prefer ambient capability over full root.

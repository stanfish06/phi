---
name: phi-proxy-engines
description: Configure and manage proxy engines sing-box, clash (mihomo), xray and dae from phi: config rendering, validate/run/check commands, probes and permissions. Use when editing apps/proxy, configuring [proxy.engines.*] in phi.toml, or adding an engine adapter.
---

# Proxy engines

Public provider pricing and compatibility notes: `docs/proxy-providers.md`. Engine binaries stay external (D4/D14). WireGuard provider configs map to `type="wireguard"` nodes; OpenVPN provider `.ovpn` files map to the `[proxy.engines.openvpn]` profile engine. `apps/proxy` implements one adapter per engine behind `ProxyEngine` (`renderConfig`, `start`, `stop`, `check`) from `packages/shared/src/proxy.ts`; config/secret conventions are in `.agents/skills/phi-config/SKILL.md`.

## Implemented shared model and CLI

- `[proxy]` config: `final` (default first group/node/`direct`), `inbound` (`listen`, `mixed_port`, `socks_port`, `http_port`, `allow_lan`, `tun`), `[proxy.nodes.<name>]` (`socks|http|shadowsocks|vmess|vless|trojan|anytls|hysteria2|tuic|wireguard`, `server`, `port`, username, password/uuid/private_key/peer_public_key/pre_shared_key/obfs_password via `*_env`/`*_file`, method, alter_id/security/flow, shadowsocks `plugin`/`plugin_opts`, optional `dialer` naming a parent node/group for chained dialing; hysteria2 adds `up_mbps`/`down_mbps`/`obfs`/`obfs_password_*`; tuic adds `congestion_control` (cubic/new_reno/bbr) and `udp_relay_mode` (native/quic); anytls/hysteria2/tuic require TLS and reject transport/fingerprint for QUIC protocols; wireguard adds `addresses`, optional `mtu`/`reserved` and rejects non-WireGuard fields). Transport and TLS use structured objects: `transport = { type = "ws", path = "/", host = "cdn.example.com", headers = { ... } }` or `{ type = "grpc", service_name = "svc" }`; `tls = { enabled = true, server_name = "...", insecure = false, alpn = ["h2"], fingerprint = "chrome", reality = { public_key = "...", short_id = "...", spider_x = "/" } }`. Legacy flat `network`, `path`, `sni`, `tls = true`, `skip_cert_verify` remain accepted; cannot mix structured and legacy fields. Reality is VLESS-only. `[proxy.groups.<name>]` (`select|url-test|fallback`, `proxies`, `url`, `interval`, `tolerance`), `[[proxy.rules]]` (`domain|domain_suffix|domain_keyword|domain_regex|ip_cidr|geosite|geoip|asn|rule_set|process_name|process_path`, `values`, `outbound` node/group/`direct`/`reject`), `[proxy.rule_sets.<name>]` (`url` or `path` exactly one, `format` binary/source/yaml/text/mrs, `behavior` domain/ipcidr/classical, `interval`, `detour`), `[proxy.engines.<name>]` (`enabled`, `binary`, optional `api_port` + `api_secret_env`/`file` for singbox/clash; `openvpn` requires `config_file` pointing at a `.ovpn` profile and runs system-wide without nodes/groups/rules).
- Routing/system-wide: `final = "proxy"` sends all traffic via the group/node (global mode); `final = "direct"` plus rules such as `[[proxy.rules]] type="domain_suffix" values=["youtube.com","googlevideo.com","ytimg.com"] outbound="proxy"` sends only those sites through the proxy group while the rest stays direct. `[proxy.inbound] tun = true` enables OS-wide transparent routing (sing-box/clash; needs root or `CAP_NET_ADMIN`); dae is system-wide eBPF; xray rejects `tun`. Local mixed/socks/http ports remain available for apps that use an explicit HTTP/SOCKS proxy instead of TUN.
- Subscriptions: `[proxy.subscriptions.<name>]` declares `url`, `url_env` or `url_file` (exactly one), `refresh_interval` (default 3600s), `user_agent` (default `clash.meta`), `enabled`, `import_rules` (default true). `phi proxy subscription add NAME URL` writes the URL to `subscriptions/<name>.url` (mode 0600) next to `phi.toml` and records `url_file`; `list`, `update [NAME...]` and `remove NAME` manage config and cached snapshots. Updating fetches the source with conditional ETag requests, parses Clash YAML (`proxies`, `proxy-groups`, supported rule lines; warns for skipped providers/nodes/rules/fields) or base64/plain URI lists (`ss`, `vmess`, `vless`, `trojan`, `anytls`, `hysteria2`/`hy2`, `tuic`, `socks`, `http`, `wireguard`), and stores parsed nodes/groups/rules plus warnings in `${XDG_STATE_HOME}/phi/subscriptions/<name>.json` (raw body in `<name>.raw`, both 0600). `loadConfig` merges enabled subscription snapshots into the shared model before outbound/cycle validation; user rules come first, imported rules append when `import_rules` is true; missing snapshots are skipped, failed updates preserve the last good snapshot and record `lastError`. The URL is resolved only in `resolveSecrets:"proxy"` mode and redacted in config/list output.
- Health test: `phi proxy test [NODE|GROUP...]` expands groups to nodes (deduped), defaults to all nodes, and measures latency with `--url` (default generate_204), `--timeout` (ms), `--concurrency`. It uses Clash API `GET /proxies/<name>/delay?url=&timeout=` with bearer secret when a running enabled engine has `api_port` (singbox/clash), `--engine` forces a named engine (must be running with `api_port`), and `--tcp` or no running API engine falls back to direct TCP connect timing to each node's server:port. `--json` prints per-node results; any failure exits 1.
- Sharing helpers: `phi proxy pac [--host] [--port] [--output]` emits ES5 `FindProxyForURL` for domain/suffix/keyword/regex/IPv4-CIDR rules with DIRECT/reject/proxy targets (SOCKS5 for socks-only inbounds, HTTP PROXY otherwise; rejects geosite/geoip/ASN/process/rule_set and IPv6 CIDR); `phi proxy lan [--json]` reports `allow_lan`, listen, local ports, non-loopback interface addresses and proxy URLs with LAN/TUN hints; `phi proxy export [ENGINE] [--output FILE]` renders an enabled engine's native config (resolving node secrets, file mode `0600`, no binary validation) for router/mobile profiles.
- Self-hosted generator: `phi server render <shadowsocks|vless-reality|vless-ws-cdn|vmess-ws-cdn>` emits a bundle directory (sing-box or xray server JSON, hardened systemd unit, Nginx TLS+WS proxy config for CDN templates, `sysctl-bbr.conf`, `phi-client.toml` node snippet and `client.env` mode 0600) with generated UUID/password/X25519 Reality keys and a 0600/0644 file layout. `--server-address`, `--domain`, `--port`, `--ws-port`, `--ws-path`, `--method`, `--name`, `--output`, `--force`; refuses existing bundle files/non-empty dirs without `--force`. It does not SSH or modify remote hosts.
- CLI: `phi proxy start|stop|check [ENGINE...]`, `phi proxy test ...`, `phi proxy pac|lan|export`, `phi proxy subscription <add|list|update|remove>` and `phi server render ...`; `phi up/down [all|mail|messages|email|proxy|ENGINE...]`; `phi status` shows engines with mail services. `up` validates with the engine binary on a temp config, stages config mode `0600` under `${XDG_STATE_HOME}/phi/<engine>/`, spawns detached with pid/log beside it, stops at first failed engine; start is idempotent; check never mutates. Stop waits 5s then SIGKILL.
- Limits are validation errors: sing-box rejects `fallback` groups; xray rejects groups, `mixed_port`, `tun` and shadowsocks plugins; dae rejects local inbound ports, grpc, WireGuard `reserved`, reality, TLS alpn/fingerprint, ws host/headers, shadowsocks plugins, proxy chains, AnyTLS/Hysteria2/TUIC nodes, `rule_sets`, `asn`, `process_path`, `[proxy.dns]` and maps `reject` to built-in `block`; xray rejects AnyTLS/Hysteria2/TUIC nodes; sing-box renders AnyTLS/Hysteria2/TUIC (hysteria2 obfs only salamander); clash/mihomo renders AnyTLS (`client-fingerprint`/`alpn`/`sni`), Hysteria2 (`up`/`down`, `obfs`/`obfs-password`) and TUIC (`congestion-controller`, `udp-relay-mode`, default `alpn: ["h3"]`). sing-box renders `geosite`/`geoip` as remote binary rule_sets from `SagerNet/sing-geosite`/`sing-geoip` (requires network at engine start), rejects `asn`, non-binary/source rule_set formats and `dns.fake_ip.filter`, and applies DNS `detour` (or final when `leak_protection`) to servers; clash renders `GEOSITE`/`GEOIP`/`IP-ASN`/process/keyword/regex/`RULE-SET` lines, `rule-providers` (yaml/text/mrs; rejects rule_set detour, binary/source) and DNS (fake-ip/redir-host, nameserver, fake-ip-filter, `respect-rules` for leak_protection; rejects dns strategy/detour); xray renders `geosite:`/`geoip:` in domain/ip, `process` for `process_name`, blackhole `reject` and DNS servers/queryStrategy, and rejects AnyTLS/Hysteria2/TUIC nodes, `asn`, `rule_set`, `process_path`, `[proxy.rule_sets.*]`, DNS fake_ip and DNS detour/leak_protection; process liveness only for xray/dae/openvpn. Clash/mihomo renders ws/grpc, Reality, ALPN, uTLS fingerprint, shadowsocks plugin options and `dialer-proxy`; sing-box renders Reality over grpc/ws with uTLS and `detour`; xray renders Reality in `realitySettings` and `proxySettings.tag`; config validation rejects unknown/self dialers and cycles across nodes/groups. API probe `/version` with optional bearer secret for singbox/clash when `api_port` set. OpenVPN validates the profile with `openvpn --config <temp> --test-crypto` before staging/running; `.ovpn` profiles may include certs/keys and stay mode `0600` under the state dir.
- Files: `apps/proxy/src/engine.ts` (supervisor), `engines/{singbox,clash,xray,dae,openvpn}.ts` (render + validate/run args), `registry.ts`; CLI `proxy-cli.ts`/`targets.ts`; tests `apps/proxy/src/proxy.test.ts`, `apps/cli/src/proxy.integration.test.ts` (fake engines; no real binaries required).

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

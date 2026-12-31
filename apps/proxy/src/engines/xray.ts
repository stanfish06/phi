import type { ProxyDnsConfig, ProxyNodeConfig } from "@phi/shared";
import { createEngine } from "../engine";
import { effectiveFingerprint, effectiveListen, requireSecret, wsHeaders } from "../render";

function target(name: string): string {
  return name === "direct" ? "direct" : name;
}

function streamSettings(
  node: ProxyNodeConfig,
  forceTls = false,
): Record<string, unknown> | undefined {
  const tlsActive = forceTls || node.tls.enabled || node.tls.insecure || Boolean(node.tls.reality);
  if (node.transport.type === "tcp" && !tlsActive) return undefined;
  const stream: Record<string, unknown> = {
    network: node.transport.type,
    security: node.tls.reality ? "reality" : tlsActive ? "tls" : "none",
  };
  const serverName = node.tls.serverName ?? node.server;
  if (node.tls.reality) {
    stream.realitySettings = {
      serverName,
      publicKey: node.tls.reality.publicKey,
      ...(node.tls.reality.shortId ? { shortId: node.tls.reality.shortId } : {}),
      ...(node.tls.reality.spiderX ? { spiderX: node.tls.reality.spiderX } : {}),
      fingerprint: effectiveFingerprint(node) ?? "chrome",
      show: false,
    };
  } else if (tlsActive) {
    const fingerprint = effectiveFingerprint(node);
    stream.tlsSettings = {
      serverName,
      allowInsecure: node.tls.insecure,
      ...(node.tls.alpn ? { alpn: node.tls.alpn } : {}),
      ...(fingerprint ? { fingerprint } : {}),
    };
  }
  if (node.transport.type === "ws") {
    const headers = wsHeaders(node);
    stream.wsSettings = {
      path: node.transport.path ?? "/",
      ...(headers ? { headers } : {}),
    };
  }
  if (node.transport.type === "grpc") {
    stream.grpcSettings = { serviceName: node.transport.serviceName ?? "" };
  }
  return stream;
}

function renderXrayDns(dns: ProxyDnsConfig): Record<string, unknown> {
  if (dns.fakeIp) {
    throw new Error("xray adapter does not support proxy.dns.fake_ip; use sing-box or clash TUN");
  }
  if (dns.detour || dns.leakProtection) {
    throw new Error("xray adapter does not support proxy.dns.detour/leak_protection");
  }
  const strategyMap: Record<string, string> = {
    prefer_ipv4: "UseIP",
    prefer_ipv6: "UseIP",
    ipv4_only: "UseIPv4",
    ipv6_only: "UseIPv6",
  };
  return {
    servers: dns.servers,
    ...(dns.strategy ? { queryStrategy: strategyMap[dns.strategy] } : {}),
  };
}

function renderOutboundBody(node: ProxyNodeConfig): Record<string, unknown> {
  const label = `proxy.nodes.${node.name}`;
  const address = { address: node.server, port: node.port };
  switch (node.type) {
    case "socks":
      return {
        tag: node.name,
        protocol: "socks",
        settings: {
          servers: [
            {
              ...address,
              ...(node.username || node.password
                ? {
                    users: [
                      {
                        user: node.username ?? "",
                        pass: requireSecret(node.password ?? "", `${label}.password`),
                      },
                    ],
                  }
                : {}),
            },
          ],
        },
      };
    case "http":
      return {
        tag: node.name,
        protocol: "http",
        settings: {
          servers: [
            {
              ...address,
              ...(node.username || node.password
                ? {
                    users: [
                      {
                        user: node.username ?? "",
                        pass: requireSecret(node.password ?? "", `${label}.password`),
                      },
                    ],
                  }
                : {}),
            },
          ],
        },
      };
    case "shadowsocks":
      if (node.plugin) {
        throw new Error(`xray adapter does not support shadowsocks plugin for ${node.name}`);
      }
      return {
        tag: node.name,
        protocol: "shadowsocks",
        settings: {
          servers: [
            {
              ...address,
              method: node.method,
              password: requireSecret(node.password, `${label}.password`),
            },
          ],
        },
      };
    case "vmess": {
      const stream = streamSettings(node);
      return {
        tag: node.name,
        protocol: "vmess",
        settings: {
          vnext: [
            {
              ...address,
              users: [
                {
                  id: requireSecret(node.uuid, `${label}.uuid`),
                  alterId: node.alterId,
                  security: node.security || "auto",
                },
              ],
            },
          ],
        },
        ...(stream ? { streamSettings: stream } : {}),
      };
    }
    case "vless": {
      const stream = streamSettings(node);
      return {
        tag: node.name,
        protocol: "vless",
        settings: {
          vnext: [
            {
              ...address,
              users: [
                {
                  id: requireSecret(node.uuid, `${label}.uuid`),
                  encryption: "none",
                  ...(node.flow ? { flow: node.flow } : {}),
                },
              ],
            },
          ],
        },
        ...(stream ? { streamSettings: stream } : {}),
      };
    }
    case "anytls":
    case "hysteria2":
    case "tuic":
      throw new Error(`xray adapter does not support ${node.type} nodes for ${node.name}`);
    case "wireguard":
      return {
        tag: node.name,
        protocol: "wireguard",
        settings: {
          secretKey: requireSecret(node.privateKey, `${label}.private_key`),
          address: node.addresses,
          peers: [
            {
              publicKey: requireSecret(node.peerPublicKey, `${label}.peer_public_key`),
              ...(node.preSharedKey ? { preSharedKey: node.preSharedKey } : {}),
              endpoint: `${node.server}:${node.port}`,
              allowedIPs: ["0.0.0.0/0", "::/0"],
              keepAlive: 0,
            },
          ],
          ...(node.mtu !== undefined ? { mtu: node.mtu } : {}),
        },
      };
    case "trojan": {
      const stream = streamSettings(node, true) as Record<string, unknown>;
      return {
        tag: node.name,
        protocol: "trojan",
        settings: {
          servers: [
            {
              ...address,
              password: requireSecret(node.password, `${label}.password`),
            },
          ],
        },
        streamSettings: stream,
      };
    }
  }
}

function renderOutbound(node: ProxyNodeConfig): Record<string, unknown> {
  const outbound = renderOutboundBody(node);
  if (!node.dialer) return outbound;
  return { ...outbound, proxySettings: { tag: node.dialer } };
}

export const xrayEngine = createEngine({
  name: "xray",
  defaultBinary: "xray",
  configFileName: "config.json",
  renderConfig(context) {
    const model = context.model;
    if (model.groups.length > 0) {
      throw new Error(
        "xray adapter does not support proxy groups; remove [proxy.groups.*] and set final to a node or direct",
      );
    }
    const inbound = model.inbound;
    if (inbound?.tun) {
      throw new Error(
        "xray adapter does not support tun; use sing-box, clash or dae for system-wide routing",
      );
    }
    if (inbound?.mixedPort !== undefined) {
      throw new Error("xray adapter does not support mixed_port; set socks_port and/or http_port");
    }
    const listen = effectiveListen(context);
    const inbounds: Array<Record<string, unknown>> = [];
    const socksPort = inbound?.socksPort;
    const httpPort = inbound?.httpPort;
    if (socksPort === undefined && httpPort === undefined) {
      inbounds.push({
        tag: "socks-in",
        listen,
        port: 2080,
        protocol: "socks",
        settings: { auth: "noauth", udp: true },
      });
    } else {
      if (socksPort !== undefined) {
        inbounds.push({
          tag: "socks-in",
          listen,
          port: socksPort,
          protocol: "socks",
          settings: { auth: "noauth", udp: true },
        });
      }
      if (httpPort !== undefined) {
        inbounds.push({
          tag: "http-in",
          listen,
          port: httpPort,
          protocol: "http",
          settings: {},
        });
      }
    }
    if (model.ruleSets.length > 0) {
      throw new Error("xray adapter does not support rule_sets; remove [proxy.rule_sets.*]");
    }
    const outbounds = model.nodes.map(renderOutbound);
    outbounds.push({ tag: "reject", protocol: "blackhole", settings: {} });
    outbounds.push({ tag: "direct", protocol: "freedom" });
    const routingRules: Array<Record<string, unknown>> = [];
    for (const rule of model.rules) {
      const outboundTag = target(rule.outbound);
      switch (rule.type) {
        case "domain":
          routingRules.push({
            domain: rule.values.map((value) => `full:${value}`),
            outboundTag,
          });
          break;
        case "domain_suffix":
          routingRules.push({
            domain: rule.values.map((value) => `domain:${value}`),
            outboundTag,
          });
          break;
        case "domain_keyword":
          routingRules.push({
            domain: rule.values.map((value) => `keyword:${value}`),
            outboundTag,
          });
          break;
        case "domain_regex":
          routingRules.push({
            domain: rule.values.map((value) => `regexp:${value}`),
            outboundTag,
          });
          break;
        case "ip_cidr":
          routingRules.push({ ip: rule.values, outboundTag });
          break;
        case "geosite":
          routingRules.push({
            domain: rule.values.map((value) => `geosite:${value}`),
            outboundTag,
          });
          break;
        case "geoip":
          routingRules.push({
            ip: rule.values.map((value) => `geoip:${value}`),
            outboundTag,
          });
          break;
        case "process_name":
          routingRules.push({ process: rule.values, outboundTag });
          break;
        case "process_path":
          throw new Error("xray adapter does not support process_path rules; use process_name");
        case "asn":
          throw new Error("xray adapter does not support asn rules; use ip_cidr or geoip");
        case "rule_set":
          throw new Error("xray adapter does not support rule_set rules");
      }
    }
    routingRules.push({
      network: "tcp,udp",
      outboundTag: target(model.final),
    });
    return `${JSON.stringify(
      {
        log: { loglevel: "info" },
        ...(model.dns ? { dns: renderXrayDns(model.dns) } : {}),
        inbounds,
        outbounds,
        routing: { domainStrategy: "AsIs", rules: routingRules },
      },
      null,
      2,
    )}\n`;
  },
  validateArgs(_context, configPath) {
    return ["run", "-test", "-config", configPath];
  },
  runArgs(_context, configPath) {
    return ["run", "-config", configPath];
  },
  probe() {
    return Promise.resolve({ ok: true });
  },
});

import type { ProxyDnsConfig, ProxyNodeConfig, ProxyRuleSetConfig } from "@phi/shared";
import { createEngine } from "../engine";
import { effectiveFingerprint, effectiveListen, requireSecret, wsHeaders } from "../render";

function scalar(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map(scalar).join(", ")}]`;
  if (value && typeof value === "object") {
    return `{ ${Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}: ${scalar(item)}`)
      .join(", ")} }`;
  }
  return "null";
}

function target(name: string): string {
  if (name === "direct") return "DIRECT";
  if (name === "reject") return "REJECT";
  return name;
}

function providerFormat(format: string, name: string): "yaml" | "text" | "mrs" {
  if (format === "yaml" || format === "text" || format === "mrs") return format;
  throw new Error(
    `clash adapter does not support rule_set format ${format} for ${name}; use yaml, text or mrs`,
  );
}

function renderDns(dns: ProxyDnsConfig): string[] {
  if (dns.strategy) {
    throw new Error(`clash adapter does not support proxy.dns.strategy ${dns.strategy}`);
  }
  if (dns.detour) {
    throw new Error("clash adapter does not support proxy.dns.detour; use leak_protection");
  }
  const lines = ["dns:", "  enable: true"];
  if (dns.fakeIp?.enabled) {
    lines.push("  enhanced-mode: fake-ip");
    lines.push(`  fake-ip-range: ${scalar(dns.fakeIp.range ?? "198.18.0.0/15")}`);
    if (dns.fakeIp.range6) lines.push(`  fake-ip-range6: ${scalar(dns.fakeIp.range6)}`);
    if (dns.fakeIp.filter && dns.fakeIp.filter.length > 0) {
      lines.push("  fake-ip-filter:");
      for (const entry of dns.fakeIp.filter) lines.push(`    - ${scalar(entry)}`);
    }
  } else {
    lines.push("  enhanced-mode: redir-host");
  }
  if (dns.leakProtection) lines.push("  respect-rules: true");
  lines.push("  nameserver:");
  for (const server of dns.servers) lines.push(`    - ${scalar(server)}`);
  return lines;
}

function renderRuleProvider(ruleSet: ProxyRuleSetConfig): Record<string, unknown> {
  if (ruleSet.detour) {
    throw new Error(`clash adapter does not support rule_set detour for ${ruleSet.name}`);
  }
  const format = providerFormat(ruleSet.format, ruleSet.name);
  const behavior = ruleSet.behavior ?? "classical";
  if (!["domain", "ipcidr", "classical"].includes(behavior)) {
    throw new Error(
      `clash adapter does not support rule_set behavior ${behavior} for ${ruleSet.name}`,
    );
  }
  const extension = format === "mrs" ? "mrs" : format === "text" ? "txt" : "yaml";
  if (ruleSet.url) {
    return {
      type: "http",
      behavior,
      format,
      url: ruleSet.url,
      path: `./${ruleSet.name}.${extension}`,
      interval: ruleSet.interval,
    };
  }
  if (!ruleSet.path) throw new Error(`clash rule_set ${ruleSet.name} requires url or path`);
  return {
    type: "file",
    behavior,
    format,
    path: ruleSet.path,
  };
}

function clashTls(
  node: ProxyNodeConfig,
  serverNameKey: "servername" | "sni",
  includeTlsBoolean = true,
): Record<string, unknown> {
  if (!node.tls.enabled && !node.tls.insecure && !node.tls.reality) {
    return includeTlsBoolean ? { tls: false } : {};
  }
  const fingerprint = effectiveFingerprint(node);
  return {
    ...(includeTlsBoolean ? { tls: true } : {}),
    [serverNameKey]: node.tls.serverName ?? node.server,
    "skip-cert-verify": node.tls.insecure,
    ...(node.tls.alpn ? { alpn: node.tls.alpn } : {}),
    ...(fingerprint ? { "client-fingerprint": fingerprint } : {}),
    ...(node.tls.reality
      ? {
          "reality-opts": {
            "public-key": node.tls.reality.publicKey,
            ...(node.tls.reality.shortId ? { "short-id": node.tls.reality.shortId } : {}),
          },
        }
      : {}),
  };
}

function clashTransport(node: ProxyNodeConfig): Record<string, unknown> {
  if (node.transport.type === "ws") {
    const headers = wsHeaders(node);
    return {
      network: "ws",
      "ws-opts": {
        path: node.transport.path ?? "/",
        ...(headers ? { headers } : {}),
      },
    };
  }
  if (node.transport.type === "grpc") {
    return {
      network: "grpc",
      "grpc-opts": { "grpc-service-name": node.transport.serviceName ?? "" },
    };
  }
  return { network: "tcp" };
}

function pluginOptions(raw: string | undefined): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  if (!raw) return options;
  for (const part of raw.split(";")) {
    const entry = part.trim();
    if (!entry) continue;
    const index = entry.indexOf("=");
    if (index === -1) {
      options[entry] = true;
    } else {
      options[entry.slice(0, index).trim()] = entry.slice(index + 1).trim();
    }
  }
  return options;
}

function clashShadowsocksPlugin(node: ProxyNodeConfig): Record<string, unknown> {
  if (!node.plugin) return {};
  const plugin =
    node.plugin === "obfs-local" || node.plugin === "simple-obfs" ? "obfs" : node.plugin;
  const options = pluginOptions(node.pluginOpts);
  if (plugin === "obfs") {
    if (options.obfs) {
      options.mode = options.obfs;
      delete options.obfs;
    }
    if (options["obfs-host"]) {
      options.host = options["obfs-host"];
      delete options["obfs-host"];
    }
  }
  return { plugin, "plugin-opts": options };
}

function renderNode(node: ProxyNodeConfig): Record<string, unknown> {
  const base: Record<string, unknown> = {
    name: node.name,
    server: node.server,
    port: node.port,
    ...(node.dialer ? { "dialer-proxy": node.dialer } : {}),
  };
  const label = `proxy.nodes.${node.name}`;
  switch (node.type) {
    case "socks":
      return {
        ...base,
        type: "socks5",
        ...(node.username ? { username: node.username } : {}),
        ...(node.password ? { password: node.password } : {}),
      };
    case "http":
      return {
        ...base,
        type: "http",
        ...(node.username ? { username: node.username } : {}),
        ...(node.password ? { password: node.password } : {}),
      };
    case "shadowsocks":
      return {
        ...base,
        type: "ss",
        cipher: node.method,
        password: requireSecret(node.password, `${label}.password`),
        ...clashShadowsocksPlugin(node),
      };
    case "vmess": {
      const result: Record<string, unknown> = {
        ...base,
        type: "vmess",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        alterId: node.alterId,
        cipher: "auto",
        ...clashTls(node, "servername"),
        ...clashTransport(node),
      };
      return result;
    }
    case "vless": {
      return {
        ...base,
        type: "vless",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        ...(node.flow ? { flow: node.flow } : {}),
        ...clashTls(node, "servername"),
        ...clashTransport(node),
      };
    }
    case "trojan": {
      return {
        ...base,
        type: "trojan",
        password: requireSecret(node.password, `${label}.password`),
        ...clashTls(node, "sni"),
        ...(node.transport.type === "tcp" ? {} : clashTransport(node)),
      };
    }
    case "anytls":
      return {
        ...base,
        type: "anytls",
        password: requireSecret(node.password, `${label}.password`),
        ...clashTls(node, "sni", false),
      };
    case "hysteria2":
      return {
        ...base,
        type: "hysteria2",
        password: requireSecret(node.password, `${label}.password`),
        ...(node.upMbps !== undefined ? { up: `${node.upMbps} Mbps` } : {}),
        ...(node.downMbps !== undefined ? { down: `${node.downMbps} Mbps` } : {}),
        ...(node.obfs
          ? {
              obfs: node.obfs,
              "obfs-password": requireSecret(node.obfsPassword, `${label}.obfs_password`),
            }
          : {}),
        ...clashTls(node, "sni", false),
      };
    case "tuic": {
      const tls = clashTls(node, "sni", false);
      if (!node.tls.alpn) tls.alpn = ["h3"];
      return {
        ...base,
        type: "tuic",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        password: requireSecret(node.password, `${label}.password`),
        "congestion-controller": node.congestionControl ?? "cubic",
        "udp-relay-mode": node.udpRelayMode ?? "native",
        ...tls,
      };
    }
    case "wireguard": {
      const ipv4 = node.addresses.find((item) => !item.includes(":"))?.replace(/\/\d+$/, "");
      const ipv6 = node.addresses.find((item) => item.includes(":"))?.replace(/\/\d+$/, "");
      if (!ipv4 && !ipv6) {
        throw new Error(`proxy.nodes.${node.name}.addresses needs an IPv4 or IPv6 address`);
      }
      return {
        ...base,
        type: "wireguard",
        "private-key": requireSecret(node.privateKey, `${label}.private_key`),
        "public-key": requireSecret(node.peerPublicKey, `${label}.peer_public_key`),
        ...(node.preSharedKey ? { "pre-shared-key": node.preSharedKey } : {}),
        ...(ipv4 ? { ip: ipv4 } : {}),
        ...(ipv6 ? { ipv6 } : {}),
        ...(node.mtu !== undefined ? { mtu: node.mtu } : {}),
        ...(node.reserved ? { reserved: node.reserved } : {}),
      };
    }
  }
}

export const clashEngine = createEngine({
  name: "clash",
  defaultBinary: "mihomo",
  configFileName: "config.yaml",
  renderConfig(context) {
    const model = context.model;
    const inbound = model.inbound;
    const listen = effectiveListen(context);
    const lines: string[] = [];
    if (inbound?.mixedPort !== undefined) lines.push(`mixed-port: ${inbound.mixedPort}`);
    else if (!inbound?.tun && inbound?.socksPort === undefined && inbound?.httpPort === undefined) {
      lines.push("mixed-port: 2080");
    }
    if (inbound?.httpPort !== undefined) lines.push(`port: ${inbound.httpPort}`);
    if (inbound?.socksPort !== undefined) lines.push(`socks-port: ${inbound.socksPort}`);
    lines.push(`allow-lan: ${inbound?.allowLan ? "true" : "false"}`);
    lines.push(`bind-address: ${scalar(listen)}`);
    lines.push("mode: rule");
    lines.push("log-level: info");
    if (model.dns) lines.push(...renderDns(model.dns));
    if (inbound?.tun) {
      lines.push("tun:");
      lines.push("  enable: true");
      lines.push("  stack: system");
      lines.push("  auto-route: true");
      lines.push("  auto-detect-interface: true");
    }
    if (context.engine.apiPort !== undefined) {
      lines.push(`external-controller: ${scalar(`127.0.0.1:${context.engine.apiPort}`)}`);
      if (context.engine.apiSecret) lines.push(`secret: ${scalar(context.engine.apiSecret)}`);
    }
    if (model.nodes.length === 0) {
      lines.push("proxies: []");
    } else {
      lines.push("proxies:");
      for (const node of model.nodes) {
        lines.push(`  - ${scalar(renderNode(node))}`);
      }
    }
    if (model.groups.length === 0) {
      lines.push("proxy-groups: []");
    } else {
      lines.push("proxy-groups:");
      for (const group of model.groups) {
        const entry: Record<string, unknown> = {
          name: group.name,
          type: group.type,
          proxies: group.proxies.map(target),
        };
        if (group.type !== "select") {
          entry.url = group.url;
          entry.interval = group.interval;
          if (group.tolerance !== undefined) entry.tolerance = group.tolerance;
        }
        lines.push(`  - ${scalar(entry)}`);
      }
    }
    if (model.ruleSets.length > 0) {
      const providers: Record<string, unknown> = {};
      for (const ruleSet of model.ruleSets) {
        providers[ruleSet.name] = renderRuleProvider(ruleSet);
      }
      lines.push("rule-providers:");
      for (const [name, provider] of Object.entries(providers)) {
        lines.push(`  ${scalar(name)}: ${scalar(provider)}`);
      }
    }
    const ruleSetNames = new Set(model.ruleSets.map((ruleSet) => ruleSet.name));
    lines.push("rules:");
    for (const rule of model.rules) {
      for (const value of rule.values) {
        const outbound = target(rule.outbound);
        switch (rule.type) {
          case "domain":
            lines.push(`  - ${scalar(`DOMAIN,${value},${outbound}`)}`);
            break;
          case "domain_suffix":
            lines.push(`  - ${scalar(`DOMAIN-SUFFIX,${value},${outbound}`)}`);
            break;
          case "domain_keyword":
            lines.push(`  - ${scalar(`DOMAIN-KEYWORD,${value},${outbound}`)}`);
            break;
          case "domain_regex":
            lines.push(`  - ${scalar(`DOMAIN-REGEX,${value},${outbound}`)}`);
            break;
          case "ip_cidr": {
            const kind = value.includes(":") ? "IP-CIDR6" : "IP-CIDR";
            lines.push(`  - ${scalar(`${kind},${value},${outbound},no-resolve`)}`);
            break;
          }
          case "geosite":
            lines.push(`  - ${scalar(`GEOSITE,${value},${outbound}`)}`);
            break;
          case "geoip":
            lines.push(`  - ${scalar(`GEOIP,${value},${outbound},no-resolve`)}`);
            break;
          case "asn":
            lines.push(`  - ${scalar(`IP-ASN,${value},${outbound},no-resolve`)}`);
            break;
          case "rule_set":
            if (!ruleSetNames.has(value)) {
              throw new Error(`clash rule_set rule references unknown rule_set: ${value}`);
            }
            lines.push(`  - ${scalar(`RULE-SET,${value},${outbound}`)}`);
            break;
          case "process_name":
            lines.push(`  - ${scalar(`PROCESS-NAME,${value},${outbound}`)}`);
            break;
          case "process_path":
            lines.push(`  - ${scalar(`PROCESS-PATH,${value},${outbound}`)}`);
            break;
        }
      }
    }
    lines.push(`  - ${scalar(`MATCH,${target(model.final)}`)}`);
    return `${lines.join("\n")}\n`;
  },
  validateArgs(context, configPath) {
    return ["-t", "-d", context.paths.engineDir, "-f", configPath];
  },
  runArgs(context, configPath) {
    return ["-d", context.paths.engineDir, "-f", configPath];
  },
});

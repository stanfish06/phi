import type { ProxyNodeConfig } from "@phi/shared";
import { createEngine } from "../engine";
import { effectiveListen, requireSecret } from "../render";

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
  return name === "direct" ? "DIRECT" : name;
}

function renderNode(node: ProxyNodeConfig): Record<string, unknown> {
  const base: Record<string, unknown> = {
    name: node.name,
    server: node.server,
    port: node.port,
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
      };
    case "vmess": {
      if (node.network === "grpc") {
        throw new Error(`clash adapter does not support grpc transport for ${node.name}`);
      }
      const result: Record<string, unknown> = {
        ...base,
        type: "vmess",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        alterId: node.alterId,
        cipher: "auto",
        tls: node.tls,
        ...(node.tls
          ? { servername: node.sni ?? node.server, "skip-cert-verify": node.skipCertVerify }
          : {}),
        network: node.network === "ws" ? "ws" : "tcp",
      };
      if (node.network === "ws") result["ws-opts"] = { path: node.path ?? "/" };
      return result;
    }
    case "vless": {
      if (node.network === "grpc") {
        throw new Error(`clash adapter does not support grpc transport for ${node.name}`);
      }
      const result: Record<string, unknown> = {
        ...base,
        type: "vless",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        tls: node.tls,
        ...(node.flow ? { flow: node.flow } : {}),
        ...(node.tls
          ? { servername: node.sni ?? node.server, "skip-cert-verify": node.skipCertVerify }
          : {}),
        network: node.network === "ws" ? "ws" : "tcp",
      };
      if (node.network === "ws") result["ws-opts"] = { path: node.path ?? "/" };
      return result;
    }
    case "trojan": {
      if (node.network === "grpc") {
        throw new Error(`clash adapter does not support grpc transport for ${node.name}`);
      }
      const result: Record<string, unknown> = {
        ...base,
        type: "trojan",
        password: requireSecret(node.password, `${label}.password`),
        sni: node.sni ?? node.server,
        "skip-cert-verify": node.skipCertVerify,
      };
      if (node.network === "ws") {
        result.network = "ws";
        result["ws-opts"] = { path: node.path ?? "/" };
      }
      return result;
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
    lines.push("rules:");
    for (const rule of model.rules) {
      for (const value of rule.values) {
        if (rule.type === "domain")
          lines.push(`  - ${scalar(`DOMAIN,${value},${target(rule.outbound)}`)}`);
        else if (rule.type === "domain_suffix") {
          lines.push(`  - ${scalar(`DOMAIN-SUFFIX,${value},${target(rule.outbound)}`)}`);
        } else {
          const kind = value.includes(":") ? "IP-CIDR6" : "IP-CIDR";
          lines.push(`  - ${scalar(`${kind},${value},${target(rule.outbound)},no-resolve`)}`);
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

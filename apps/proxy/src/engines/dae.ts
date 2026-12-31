import type { ProxyNodeConfig } from "@phi/shared";
import { createEngine } from "../engine";
import { requireSecret } from "../render";

function quote(value: string): string {
  return `'${value.replaceAll("'", "\\'")}'`;
}

function target(name: string): string {
  if (name === "direct") return "direct";
  if (name === "reject") return "block";
  return name;
}

function renderNode(node: ProxyNodeConfig): string {
  const label = `proxy.nodes.${node.name}`;
  if (node.transport.type === "grpc") {
    throw new Error(`dae adapter does not support grpc transport for ${node.name}`);
  }
  if (node.tls.reality) {
    throw new Error(`dae adapter does not support reality tls for ${node.name}`);
  }
  if (node.tls.alpn || node.tls.fingerprint) {
    throw new Error(`dae adapter does not support tls alpn/fingerprint for ${node.name}`);
  }
  if (node.transport.host || node.transport.headers) {
    throw new Error(`dae adapter does not support ws host/headers for ${node.name}`);
  }
  if (node.plugin) {
    throw new Error(`dae adapter does not support shadowsocks plugin for ${node.name}`);
  }
  if (node.dialer) {
    throw new Error(`dae adapter does not support proxy chains for ${node.name}`);
  }
  if (node.type === "anytls" || node.type === "hysteria2" || node.type === "tuic") {
    throw new Error(`dae adapter does not support ${node.type} nodes for ${node.name}`);
  }
  const lines: string[] = ["node {", `    tag: ${quote(node.name)}`];
  const typeMap: Record<ProxyNodeConfig["type"], string> = {
    socks: "socks5",
    http: "http",
    shadowsocks: "ss",
    vmess: "vmess",
    vless: "vless",
    trojan: "trojan",
    anytls: "anytls",
    hysteria2: "hysteria2",
    tuic: "tuic",
    wireguard: "wg",
  };
  lines.push(`    type: ${quote(typeMap[node.type])}`);
  lines.push(`    server: ${quote(node.server)}`);
  lines.push(`    server_port: ${node.port}`);
  switch (node.type) {
    case "socks":
    case "http":
      if (node.username) lines.push(`    username: ${quote(node.username)}`);
      if (node.password) lines.push(`    password: ${quote(node.password)}`);
      break;
    case "shadowsocks":
      lines.push(`    cipher: ${quote(node.method ?? "")}`);
      lines.push(`    password: ${quote(requireSecret(node.password, `${label}.password`))}`);
      break;
    case "vmess":
      lines.push(`    uuid: ${quote(requireSecret(node.uuid, `${label}.uuid`))}`);
      lines.push(`    security: ${quote(node.security || "auto")}`);
      if (node.alterId) lines.push(`    alter_id: ${node.alterId}`);
      break;
    case "vless":
      lines.push(`    uuid: ${quote(requireSecret(node.uuid, `${label}.uuid`))}`);
      if (node.flow) lines.push(`    flow: ${quote(node.flow)}`);
      break;
    case "trojan":
      lines.push(`    password: ${quote(requireSecret(node.password, `${label}.password`))}`);
      break;
    case "wireguard":
      if (node.reserved) {
        throw new Error(`dae adapter does not support wireguard reserved bytes for ${node.name}`);
      }
      lines.push(
        `    private_key: ${quote(requireSecret(node.privateKey, `${label}.private_key`))}`,
      );
      lines.push(
        `    peer_public_key: ${quote(requireSecret(node.peerPublicKey, `${label}.peer_public_key`))}`,
      );
      if (node.preSharedKey) lines.push(`    pre_shared_key: ${quote(node.preSharedKey)}`);
      lines.push(`    local_ip: ${quote(node.addresses[0] ?? "")}`);
      if (node.mtu !== undefined) lines.push(`    mtu: ${node.mtu}`);
      break;
  }
  if (node.type === "vmess" || node.type === "vless" || node.type === "trojan") {
    if (node.tls.enabled || node.tls.insecure || node.type === "trojan") {
      lines.push("    tls: true");
      if (node.tls.serverName) lines.push(`    sni: ${quote(node.tls.serverName)}`);
      if (node.tls.insecure) lines.push("    skip_cert_verify: true");
    }
    if (node.transport.type === "ws") {
      lines.push("    network: 'ws'");
      if (node.transport.path) lines.push(`    path: ${quote(node.transport.path)}`);
    }
  }
  lines.push("}");
  return lines.join("\n");
}

export const daeEngine = createEngine({
  name: "dae",
  defaultBinary: "dae",
  configFileName: "config.dae",
  renderConfig(context) {
    const model = context.model;
    const inbound = model.inbound;
    if (
      inbound &&
      (inbound.mixedPort !== undefined ||
        inbound.socksPort !== undefined ||
        inbound.httpPort !== undefined)
    ) {
      throw new Error(
        "dae adapter does not support local inbound ports; remove [proxy.inbound] port fields for dae",
      );
    }
    if (model.ruleSets.length > 0) {
      throw new Error("dae adapter does not support rule_sets; remove [proxy.rule_sets.*]");
    }
    if (model.dns) {
      throw new Error("dae adapter does not support [proxy.dns]; remove it for dae");
    }
    const lines: string[] = [
      "global {",
      "    log_level: info",
      "    tproxy_port: 12345",
      "    lan_interface: auto",
      "    wan_interface: auto",
      "    auto_config_kernel_parameter: true",
      "}",
    ];
    for (const node of model.nodes) lines.push(renderNode(node));
    if (model.groups.length > 0) {
      lines.push("group {");
      for (const group of model.groups) {
        const filters = group.proxies.map((member) => `name(${quote(member)})`).join(" || ");
        const policy =
          group.type === "select"
            ? "fixed(0)"
            : group.type === "fallback"
              ? "min_moving_avg"
              : "min_avg_10s";
        lines.push(`    ${group.name} {`);
        lines.push(`        policy: ${policy}`);
        lines.push(`        filter: ${filters}`);
        lines.push("    }");
      }
      lines.push("}");
    }
    lines.push("routing {");
    for (const rule of model.rules) {
      const destination = target(rule.outbound);
      switch (rule.type) {
        case "domain":
          lines.push(
            `    domain(${rule.values.map((value) => `full: ${value}`).join(", ")}) -> ${destination}`,
          );
          break;
        case "domain_suffix":
          lines.push(
            `    domain(${rule.values.map((value) => `suffix: ${value}`).join(", ")}) -> ${destination}`,
          );
          break;
        case "domain_keyword":
          lines.push(
            `    domain(${rule.values.map((value) => `keyword: ${value}`).join(", ")}) -> ${destination}`,
          );
          break;
        case "domain_regex":
          lines.push(
            `    domain(${rule.values.map((value) => `regex: ${quote(value)}`).join(", ")}) -> ${destination}`,
          );
          break;
        case "ip_cidr":
          lines.push(`    dip(${rule.values.join(", ")}) -> ${destination}`);
          break;
        case "geosite":
          lines.push(
            `    domain(${rule.values.map((value) => `geosite:${value}`).join(", ")}) -> ${destination}`,
          );
          break;
        case "geoip":
          lines.push(
            `    dip(${rule.values.map((value) => `geoip:${value}`).join(", ")}) -> ${destination}`,
          );
          break;
        case "process_name":
          lines.push(
            `    pname(${rule.values.map((value) => quote(value)).join(", ")}) -> ${destination}`,
          );
          break;
        case "process_path":
          throw new Error("dae adapter does not support process_path rules; use process_name");
        case "asn":
          throw new Error("dae adapter does not support asn rules; use ip_cidr or geoip");
        case "rule_set":
          throw new Error("dae adapter does not support rule_set rules");
      }
    }
    lines.push(`    fallback: ${target(model.final)}`);
    lines.push("}");
    return `${lines.join("\n")}\n`;
  },
  validateArgs(_context, configPath) {
    return ["validate", "-c", configPath];
  },
  runArgs(_context, configPath) {
    return ["run", "--disable-timestamp", "-c", configPath];
  },
  probe() {
    return Promise.resolve({ ok: true });
  },
});

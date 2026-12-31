import type {
  ProxyDnsConfig,
  ProxyEngineContext,
  ProxyNodeConfig,
  ProxyRuleConfig,
  ProxyRuleSetConfig,
} from "@phi/shared";
import { createEngine } from "../engine";
import {
  effectiveListen,
  mandatoryTls,
  nodeTls,
  nodeTransport,
  outboundTag,
  requireSecret,
} from "../render";

function renderNode(node: ProxyNodeConfig, context: ProxyEngineContext): Record<string, unknown> {
  const base: Record<string, unknown> = {
    tag: node.name,
    server: node.server,
    server_port: node.port,
    ...(node.dialer ? { detour: node.dialer } : {}),
  };
  const label = `proxy.nodes.${node.name}`;
  switch (node.type) {
    case "socks":
      return {
        ...base,
        type: "socks",
        version: "5",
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
        type: "shadowsocks",
        method: node.method,
        password: requireSecret(node.password, `${label}.password`),
        ...(node.plugin ? { plugin: node.plugin } : {}),
        ...(node.pluginOpts ? { plugin_opts: node.pluginOpts } : {}),
      };
    case "vmess": {
      const tls = nodeTls(node);
      const transport = nodeTransport(node);
      return {
        ...base,
        type: "vmess",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        security: node.security || "auto",
        alter_id: node.alterId,
        ...(tls ? { tls } : {}),
        ...(transport ? { transport } : {}),
      };
    }
    case "vless": {
      const tls = nodeTls(node);
      const transport = nodeTransport(node);
      return {
        ...base,
        type: "vless",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        ...(node.flow ? { flow: node.flow } : {}),
        ...(tls ? { tls } : {}),
        ...(transport ? { transport } : {}),
      };
    }
    case "trojan": {
      const tls = nodeTls(node) ?? {
        enabled: true,
        server_name: node.tls.serverName ?? node.server,
        insecure: node.tls.insecure,
      };
      const transport = nodeTransport(node);
      return {
        ...base,
        type: "trojan",
        password: requireSecret(node.password, `${label}.password`),
        tls,
        ...(transport ? { transport } : {}),
      };
    }
    case "anytls":
      return {
        ...base,
        type: "anytls",
        password: requireSecret(node.password, `${label}.password`),
        tls: mandatoryTls(node),
      };
    case "hysteria2": {
      if (node.obfs && node.obfs !== "salamander") {
        throw new Error(
          `singbox adapter only supports hysteria2 obfs salamander, got ${node.obfs}`,
        );
      }
      return {
        ...base,
        type: "hysteria2",
        password: requireSecret(node.password, `${label}.password`),
        ...(node.upMbps !== undefined ? { up_mbps: node.upMbps } : {}),
        ...(node.downMbps !== undefined ? { down_mbps: node.downMbps } : {}),
        ...(node.obfs
          ? {
              obfs: {
                type: "salamander",
                password: requireSecret(node.obfsPassword, `${label}.obfs_password`),
              },
            }
          : {}),
        tls: mandatoryTls(node),
      };
    }
    case "tuic": {
      const tls = mandatoryTls(node);
      if (!node.tls.alpn) tls.alpn = ["h3"];
      return {
        ...base,
        type: "tuic",
        uuid: requireSecret(node.uuid, `${label}.uuid`),
        password: requireSecret(node.password, `${label}.password`),
        congestion_control: node.congestionControl ?? "cubic",
        udp_relay_mode: node.udpRelayMode ?? "native",
        tls,
      };
    }
    case "wireguard":
      return {
        ...base,
        type: "wireguard",
        local_address: node.addresses,
        private_key: requireSecret(node.privateKey, `${label}.private_key`),
        peer_public_key: requireSecret(node.peerPublicKey, `${label}.peer_public_key`),
        ...(node.preSharedKey ? { pre_shared_key: node.preSharedKey } : {}),
        ...(node.mtu !== undefined ? { mtu: node.mtu } : {}),
        ...(node.reserved ? { reserved: node.reserved } : {}),
      };
  }
  void context;
}

function renderDns(dns: ProxyDnsConfig, final: string): Record<string, unknown> {
  if (dns.fakeIp?.filter && dns.fakeIp.filter.length > 0) {
    throw new Error("singbox adapter does not support proxy.dns.fake_ip.filter");
  }
  if (
    dns.strategy &&
    !["prefer_ipv4", "prefer_ipv6", "ipv4_only", "ipv6_only"].includes(dns.strategy)
  ) {
    throw new Error(`singbox adapter does not support dns strategy ${dns.strategy}`);
  }
  const detour = dns.detour ?? (dns.leakProtection ? final : undefined);
  return {
    servers: dns.servers.map((address, index) => ({
      tag: `dns-${index + 1}`,
      address,
      ...(detour ? { detour: outboundTag(detour) } : {}),
    })),
    ...(dns.strategy ? { strategy: dns.strategy } : {}),
    ...(dns.fakeIp?.enabled
      ? {
          fakeip: {
            enabled: true,
            inet4_range: dns.fakeIp.range ?? "198.18.0.0/15",
            ...(dns.fakeIp.range6 ? { inet6_range: dns.fakeIp.range6 } : {}),
          },
        }
      : {}),
  };
}

function renderRuleSet(ruleSet: ProxyRuleSetConfig): Record<string, unknown> {
  if (ruleSet.format !== "binary" && ruleSet.format !== "source") {
    throw new Error(
      `singbox adapter does not support rule_set format ${ruleSet.format} for ${ruleSet.name}; use binary or source`,
    );
  }
  if (ruleSet.url) {
    return {
      type: "remote",
      tag: ruleSet.name,
      format: ruleSet.format,
      url: ruleSet.url,
      download_detour: ruleSet.detour ?? "direct",
    };
  }
  if (!ruleSet.path) {
    throw new Error(`singbox rule_set ${ruleSet.name} requires url or path`);
  }
  return {
    type: "local",
    tag: ruleSet.name,
    format: ruleSet.format,
    path: ruleSet.path,
  };
}

function geositeRuleSet(
  ruleSets: Array<Record<string, unknown>>,
  kind: "geosite" | "geoip",
  value: string,
): string {
  if (!/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new Error(`singbox ${kind} rule value contains unsupported characters: ${value}`);
  }
  const tag = `${kind}-${value}`;
  if (!ruleSets.some((ruleSet) => ruleSet.tag === tag)) {
    const repo = kind === "geosite" ? "sing-geosite" : "sing-geoip";
    ruleSets.push({
      type: "remote",
      tag,
      format: "binary",
      url: `https://raw.githubusercontent.com/SagerNet/${repo}/rule-set/${tag}.srs`,
      download_detour: "direct",
    });
  }
  return tag;
}

function renderRouteRule(
  rule: ProxyRuleConfig,
  ruleSets: Array<Record<string, unknown>>,
): Record<string, unknown> {
  const outbound = outboundTag(rule.outbound);
  switch (rule.type) {
    case "domain":
      return { domain: rule.values, outbound };
    case "domain_suffix":
      return { domain_suffix: rule.values, outbound };
    case "domain_keyword":
      return { domain_keyword: rule.values, outbound };
    case "domain_regex":
      return { domain_regex: rule.values, outbound };
    case "ip_cidr":
      return { ip_cidr: rule.values, outbound };
    case "geosite":
      return {
        rule_set: rule.values.map((value) => geositeRuleSet(ruleSets, "geosite", value)),
        outbound,
      };
    case "geoip":
      return {
        rule_set: rule.values.map((value) => geositeRuleSet(ruleSets, "geoip", value)),
        outbound,
      };
    case "rule_set":
      for (const value of rule.values) {
        if (!ruleSets.some((ruleSet) => ruleSet.tag === value)) {
          throw new Error(`singbox rule_set rule references unknown rule_set: ${value}`);
        }
      }
      return { rule_set: rule.values, outbound };
    case "process_name":
      return { process_name: rule.values, outbound };
    case "process_path":
      return { process_path: rule.values, outbound };
    case "asn":
      throw new Error("singbox adapter does not support asn rules; use ip_cidr or a rule_set");
  }
}

export const singboxEngine = createEngine({
  name: "singbox",
  defaultBinary: "sing-box",
  configFileName: "config.json",
  renderConfig(context) {
    for (const group of context.model.groups) {
      if (group.type === "fallback") {
        throw new Error("singbox adapter does not support fallback groups; use select or url-test");
      }
    }
    const listen = effectiveListen(context);
    const inbound = context.model.inbound;
    const inbounds: Array<Record<string, unknown>> = [];
    const addInbound = (type: string, tag: string, port: number) => {
      inbounds.push({ type, tag, listen, listen_port: port });
    };
    if (inbound?.tun) {
      inbounds.push({
        type: "tun",
        tag: "tun-in",
        interface_name: "phi0",
        address: ["172.19.0.1/30"],
        auto_route: true,
        strict_route: true,
        stack: "system",
      });
    }
    if (inbound?.mixedPort !== undefined) addInbound("mixed", "mixed-in", inbound.mixedPort);
    if (inbound?.socksPort !== undefined) addInbound("socks", "socks-in", inbound.socksPort);
    if (inbound?.httpPort !== undefined) addInbound("http", "http-in", inbound.httpPort);
    if (inbounds.length === 0) {
      addInbound("mixed", "mixed-in", 2080);
    }

    const outbounds: Array<Record<string, unknown>> = [];
    for (const group of context.model.groups) {
      const members = group.proxies.map(outboundTag);
      if (group.type === "select") {
        outbounds.push({
          type: "selector",
          tag: group.name,
          outbounds: members,
          default: members[0],
        });
      } else {
        outbounds.push({
          type: "urltest",
          tag: group.name,
          outbounds: members,
          url: group.url,
          interval: `${group.interval}s`,
          ...(group.tolerance !== undefined ? { tolerance: group.tolerance } : {}),
        });
      }
    }
    for (const node of context.model.nodes) {
      outbounds.push(renderNode(node, context));
    }
    outbounds.push({ type: "block", tag: "reject" });
    outbounds.push({ type: "direct", tag: "direct" });

    const ruleSets = context.model.ruleSets.map(renderRuleSet);
    const rules = context.model.rules.map((rule) => renderRouteRule(rule, ruleSets));
    const needsProcessLookup = context.model.rules.some(
      (rule) => rule.type === "process_name" || rule.type === "process_path",
    );
    const config: Record<string, unknown> = {
      log: { level: "info", timestamp: true },
      inbounds,
      outbounds,
      route: {
        rules,
        final: outboundTag(context.model.final),
        ...(ruleSets.length > 0 ? { rule_set: ruleSets } : {}),
        ...(needsProcessLookup ? { find_process: true } : {}),
        ...(inbound?.tun ? { auto_detect_interface: true } : {}),
      },
    };
    if (context.model.dns) {
      config.dns = renderDns(context.model.dns, context.model.final);
    }
    if (context.engine.apiPort !== undefined) {
      config.experimental = {
        clash_api: {
          external_controller: `127.0.0.1:${context.engine.apiPort}`,
          ...(context.engine.apiSecret ? { secret: context.engine.apiSecret } : {}),
        },
      };
    }
    return `${JSON.stringify(config, null, 2)}\n`;
  },
  validateArgs(_context, configPath) {
    return ["check", "-c", configPath];
  },
  runArgs(_context, configPath) {
    return ["run", "-c", configPath];
  },
});

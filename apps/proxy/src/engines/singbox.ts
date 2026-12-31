import type { ProxyEngineContext, ProxyNodeConfig } from "@phi/shared";
import { createEngine } from "../engine";
import { effectiveListen, nodeTls, nodeTransport, outboundTag, requireSecret } from "../render";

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
    outbounds.push({ type: "direct", tag: "direct" });

    const rules = context.model.rules.map((rule) => {
      if (rule.type === "domain")
        return { domain: rule.values, outbound: outboundTag(rule.outbound) };
      if (rule.type === "domain_suffix") {
        return { domain_suffix: rule.values, outbound: outboundTag(rule.outbound) };
      }
      return { ip_cidr: rule.values, outbound: outboundTag(rule.outbound) };
    });
    const config: Record<string, unknown> = {
      log: { level: "info", timestamp: true },
      inbounds,
      outbounds,
      route: {
        rules,
        final: outboundTag(context.model.final),
        ...(inbound?.tun ? { auto_detect_interface: true } : {}),
      },
    };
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

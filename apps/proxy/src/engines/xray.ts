import type { ProxyNodeConfig } from "@phi/shared";
import { createEngine } from "../engine";
import { effectiveListen, requireSecret } from "../render";

function target(name: string): string {
  return name === "direct" ? "direct" : name;
}

function streamSettings(node: ProxyNodeConfig): Record<string, unknown> | undefined {
  if (node.network === "tcp" && !node.tls && !node.skipCertVerify) return undefined;
  const stream: Record<string, unknown> = {
    network: node.network,
    security: node.tls ? "tls" : "none",
  };
  if (node.tls) {
    stream.tlsSettings = {
      serverName: node.sni ?? node.server,
      allowInsecure: node.skipCertVerify,
    };
  }
  if (node.network === "ws") stream.wsSettings = { path: node.path ?? "/" };
  if (node.network === "grpc") stream.grpcSettings = { serviceName: node.path ?? "" };
  return stream;
}

function renderOutbound(node: ProxyNodeConfig): Record<string, unknown> {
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
      const stream = streamSettings(node) ?? {
        network: node.network,
        security: "tls",
        tlsSettings: {
          serverName: node.sni ?? node.server,
          allowInsecure: node.skipCertVerify,
        },
      };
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
    const outbounds = model.nodes.map(renderOutbound);
    outbounds.push({ tag: "direct", protocol: "freedom" });
    const routingRules: Array<Record<string, unknown>> = [];
    for (const rule of model.rules) {
      const outboundTag = target(rule.outbound);
      if (rule.type === "domain") {
        routingRules.push({
          domain: rule.values.map((value) => `full:${value}`),
          outboundTag,
        });
      } else if (rule.type === "domain_suffix") {
        routingRules.push({
          domain: rule.values.map((value) => `domain:${value}`),
          outboundTag,
        });
      } else {
        routingRules.push({ ip: rule.values, outboundTag });
      }
    }
    routingRules.push({
      network: "tcp,udp",
      outboundTag: target(model.final),
    });
    return `${JSON.stringify(
      {
        log: { loglevel: "info" },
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

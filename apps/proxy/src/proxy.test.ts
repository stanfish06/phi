import { describe, expect, test } from "bun:test";
import type {
  ProxyConfig,
  ProxyEngineConfig,
  ProxyEngineContext,
  ProxyGroupConfig,
  ProxyNodeConfig,
} from "@phi/shared";
import { clashEngine } from "./engines/clash";
import { daeEngine } from "./engines/dae";
import { singboxEngine } from "./engines/singbox";
import { xrayEngine } from "./engines/xray";

function node(
  overrides: Partial<ProxyNodeConfig> & Pick<ProxyNodeConfig, "name" | "type">,
): ProxyNodeConfig {
  return {
    server: "proxy.example.com",
    port: 443,
    alterId: 0,
    security: "auto",
    network: "tcp",
    tls: false,
    skipCertVerify: false,
    addresses: [],
    ...overrides,
  };
}

const group: ProxyGroupConfig = {
  name: "proxy",
  type: "url-test",
  proxies: ["ss", "vmess", "direct"],
  url: "http://www.gstatic.com/generate_204",
  interval: 300,
};

function buildModel(
  options: { inbound?: ProxyConfig["inbound"]; groups?: ProxyGroupConfig[]; apiPort?: number } = {},
): ProxyConfig {
  const nodes: ProxyNodeConfig[] = [
    node({ name: "ss", type: "shadowsocks", method: "aes-256-gcm", password: "ss-pass" }),
    node({
      name: "vmess",
      type: "vmess",
      uuid: "vmess-uuid",
      network: "ws",
      path: "/ws",
      tls: true,
      sni: "vmess.example.com",
    }),
    node({ name: "vless", type: "vless", uuid: "vless-uuid", flow: "xtls-rprx-vision", tls: true }),
    node({ name: "trojan", type: "trojan", password: "trojan-pass", tls: true }),
  ];
  return {
    inbound: options.inbound,
    nodes,
    groups: options.groups ?? [group],
    rules: [
      { type: "domain", values: ["exact.example.com"], outbound: "proxy" },
      { type: "domain_suffix", values: ["example.com"], outbound: "proxy" },
      { type: "ip_cidr", values: ["10.0.0.0/8", "fd00::/8"], outbound: "direct" },
    ],
    final: "proxy",
    engines: [],
  };
}

function context(
  engineName: ProxyEngineConfig["name"],
  model: ProxyConfig,
  options: { apiPort?: number; apiSecret?: string } = {},
): ProxyEngineContext {
  const engine: ProxyEngineConfig = {
    name: engineName,
    enabled: true,
    binary: engineName === "clash" ? "mihomo" : engineName === "singbox" ? "sing-box" : engineName,
    apiPort: options.apiPort,
    apiSecret: options.apiSecret,
    apiSecretConfigured: Boolean(options.apiSecret),
  };
  return {
    model,
    engine,
    paths: {
      stateDir: "/state",
      engineDir: `/state/${engineName}`,
      configPath: `/state/${engineName}/config`,
      pidPath: `/state/${engineName}/engine.pid`,
      logPath: `/state/${engineName}/engine.log`,
    },
  };
}

describe("proxy adapters", () => {
  test("singbox renders inbounds, groups, nodes, rules and clash api", () => {
    const model = buildModel({
      inbound: { listen: "127.0.0.1", mixedPort: 2080, allowLan: false, tun: false },
      groups: [
        group,
        {
          name: "manual",
          type: "select",
          proxies: ["ss", "direct"],
          url: group.url,
          interval: group.interval,
        },
      ],
    });
    const output = singboxEngine.renderConfig(
      context("singbox", model, { apiPort: 9090, apiSecret: "secret" }),
    );
    const json = JSON.parse(output) as {
      inbounds: Array<Record<string, unknown>>;
      outbounds: Array<Record<string, unknown>>;
      route: { rules: unknown[]; final: string };
      experimental: { clash_api: Record<string, unknown> };
    };
    expect(json.inbounds[0]).toMatchObject({
      type: "mixed",
      listen_port: 2080,
      listen: "127.0.0.1",
    });
    expect(json.outbounds.map((item) => item.type)).toContain("selector");
    expect(json.outbounds.map((item) => item.type)).toContain("urltest");
    expect(json.outbounds.find((item) => item.tag === "ss")).toMatchObject({
      type: "shadowsocks",
      method: "aes-256-gcm",
      password: "ss-pass",
    });
    expect(json.outbounds.find((item) => item.tag === "vmess")).toMatchObject({
      type: "vmess",
      uuid: "vmess-uuid",
      transport: { type: "ws", path: "/ws" },
      tls: { enabled: true, server_name: "vmess.example.com" },
    });
    expect(json.route.final).toBe("proxy");
    expect(json.route.rules).toHaveLength(3);
    expect(json.experimental.clash_api).toEqual({
      external_controller: "127.0.0.1:9090",
      secret: "secret",
    });

    const fallbackModel = buildModel({ groups: [{ ...group, type: "fallback" }] });
    expect(() => singboxEngine.renderConfig(context("singbox", fallbackModel))).toThrow("fallback");
  });

  test("renders wireguard nodes across adapters", () => {
    const wgModel = buildModel();
    wgModel.nodes = [
      node({
        name: "wg",
        type: "wireguard",
        server: "wg.example.com",
        port: 51820,
        privateKey: "priv",
        peerPublicKey: "peer",
        preSharedKey: "psk",
        addresses: ["10.0.0.2/32", "fd00::2/128"],
        mtu: 1420,
        reserved: [1, 2, 3],
      }),
    ];
    wgModel.groups = [
      { name: "proxy", type: "select", proxies: ["wg"], url: group.url, interval: 300 },
    ];
    const singbox = JSON.parse(singboxEngine.renderConfig(context("singbox", wgModel))) as {
      outbounds: Array<Record<string, unknown>>;
    };
    expect(singbox.outbounds.find((item) => item.tag === "wg")).toMatchObject({
      type: "wireguard",
      local_address: ["10.0.0.2/32", "fd00::2/128"],
      private_key: "priv",
      peer_public_key: "peer",
      pre_shared_key: "psk",
      mtu: 1420,
      reserved: [1, 2, 3],
    });
    const clash = clashEngine.renderConfig(context("clash", wgModel));
    expect(clash).toContain('type: "wireguard"');
    expect(clash).toContain('private-key: "priv"');
    expect(clash).toContain('public-key: "peer"');
    expect(clash).toContain('ip: "10.0.0.2"');
    expect(clash).toContain('ipv6: "fd00::2"');
    const xrayModel = { ...wgModel, groups: [], final: "wg" };
    const xray = JSON.parse(xrayEngine.renderConfig(context("xray", xrayModel))) as {
      outbounds: Array<Record<string, unknown>>;
    };
    expect(xray.outbounds.find((item) => item.tag === "wg")).toMatchObject({
      protocol: "wireguard",
      settings: {
        secretKey: "priv",
        address: ["10.0.0.2/32", "fd00::2/128"],
        peers: [
          {
            publicKey: "peer",
            preSharedKey: "psk",
            endpoint: "wg.example.com:51820",
          },
        ],
      },
    });
    expect(() =>
      daeEngine.renderConfig(context("dae", { ...wgModel, inbound: undefined })),
    ).toThrow("reserved");
    const daeModel = {
      ...wgModel,
      inbound: undefined,
      nodes: [{ ...(wgModel.nodes[0] as ProxyNodeConfig), reserved: undefined }],
    };
    const dae = daeEngine.renderConfig(context("dae", daeModel));
    expect(dae).toContain("type: 'wg'");
    expect(dae).toContain("private_key: 'priv'");
    expect(dae).toContain("peer_public_key: 'peer'");
  });
  test("supports system-wide TUN and per-site group routing (YouTube via proxy, rest direct)", () => {
    const model = buildModel({
      inbound: { listen: "127.0.0.1", allowLan: false, tun: true },
    });
    model.final = "direct";
    model.rules = [
      {
        type: "domain_suffix",
        values: ["youtube.com", "googlevideo.com", "ytimg.com"],
        outbound: "proxy",
      },
    ];
    const singbox = JSON.parse(singboxEngine.renderConfig(context("singbox", model))) as {
      inbounds: Array<Record<string, unknown>>;
      route: { rules: unknown[]; final: string; auto_detect_interface?: boolean };
    };
    expect(singbox.inbounds).toHaveLength(1);
    expect(singbox.inbounds[0]).toMatchObject({
      type: "tun",
      auto_route: true,
      strict_route: true,
    });
    expect(singbox.route.final).toBe("direct");
    expect(singbox.route.auto_detect_interface).toBe(true);
    expect(singbox.route.rules).toEqual([
      { domain_suffix: ["youtube.com", "googlevideo.com", "ytimg.com"], outbound: "proxy" },
    ]);

    const clash = clashEngine.renderConfig(context("clash", model));
    expect(clash).toContain("tun:");
    expect(clash).toContain("  enable: true");
    expect(clash).not.toContain("mixed-port:");
    expect(clash).toContain('"DOMAIN-SUFFIX,youtube.com,proxy"');
    expect(clash).toContain('"MATCH,DIRECT"');

    expect(() =>
      xrayEngine.renderConfig(
        context("xray", { ...model, groups: [], rules: [], final: "direct" }),
      ),
    ).toThrow("tun");
  });
  test("clash renders yaml proxies, groups, rules and controller", () => {
    const model = buildModel({
      inbound: { listen: "127.0.0.1", socksPort: 1080, allowLan: false, tun: false },
    });
    const output = clashEngine.renderConfig(context("clash", model, { apiPort: 9093 }));
    expect(output).toContain("socks-port: 1080");
    expect(output).toContain('bind-address: "127.0.0.1"');
    expect(output).toContain('external-controller: "127.0.0.1:9093"');
    expect(output).toContain('name: "ss"');
    expect(output).toContain('cipher: "aes-256-gcm"');
    expect(output).toContain("DOMAIN-SUFFIX,example.com,proxy");
    expect(output).toContain("IP-CIDR6,fd00::/8,DIRECT,no-resolve");
    expect(output).toContain("MATCH,proxy");
  });

  test("xray rejects groups/mixed_port and renders socks/http/routing", () => {
    const grouped = buildModel();
    expect(() => xrayEngine.renderConfig(context("xray", grouped))).toThrow("groups");
    const mixed = buildModel({
      groups: [],
      inbound: { listen: "127.0.0.1", mixedPort: 2080, allowLan: false, tun: false },
    });
    expect(() => xrayEngine.renderConfig(context("xray", mixed))).toThrow("mixed_port");
    const model = buildModel({
      groups: [],
      inbound: {
        listen: "127.0.0.1",
        socksPort: 1080,
        httpPort: 8080,
        allowLan: false,
        tun: false,
      },
    });
    model.final = "vmess";
    const json = JSON.parse(xrayEngine.renderConfig(context("xray", model))) as {
      inbounds: Array<Record<string, unknown>>;
      outbounds: Array<Record<string, unknown>>;
      routing: { rules: Array<Record<string, unknown>> };
    };
    expect(json.inbounds.map((item) => item.protocol)).toEqual(["socks", "http"]);
    expect(json.outbounds.find((item) => item.tag === "vmess")).toMatchObject({
      protocol: "vmess",
      streamSettings: { network: "ws", security: "tls", wsSettings: { path: "/ws" } },
    });
    expect(json.routing.rules[0]).toEqual({
      domain: ["full:exact.example.com"],
      outboundTag: "proxy",
    });
    expect(json.routing.rules[json.routing.rules.length - 1]).toEqual({
      network: "tcp,udp",
      outboundTag: "vmess",
    });
  });

  test("dae renders nodes/groups/routing and rejects local inbounds", () => {
    const withInbound = buildModel({
      inbound: { listen: "127.0.0.1", mixedPort: 2080, allowLan: false, tun: false },
    });
    expect(() => daeEngine.renderConfig(context("dae", withInbound))).toThrow("inbound");
    const model = buildModel();
    const output = daeEngine.renderConfig(context("dae", model));
    expect(output).toContain("node {");
    expect(output).toContain("tag: 'vmess'");
    expect(output).toContain("uuid: 'vmess-uuid'");
    expect(output).toContain("group {");
    expect(output).toContain("policy: min_avg_10s");
    expect(output).toContain("filter: name('ss') || name('vmess') || name('direct')");
    expect(output).toContain("dip(10.0.0.0/8, fd00::/8) -> direct");
    expect(output).toContain("fallback: proxy");
  });
});

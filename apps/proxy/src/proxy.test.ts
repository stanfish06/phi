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
import { resolveProxyTestNodes } from "./health";

function node(
  overrides: Partial<ProxyNodeConfig> & Pick<ProxyNodeConfig, "name" | "type">,
): ProxyNodeConfig {
  return {
    server: "proxy.example.com",
    port: 443,
    alterId: 0,
    security: "auto",
    transport: { type: "tcp" },
    tls: { enabled: false, insecure: false },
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
      transport: { type: "ws", path: "/ws" },
      tls: { enabled: true, serverName: "vmess.example.com", insecure: false },
    }),
    node({
      name: "vless",
      type: "vless",
      uuid: "vless-uuid",
      flow: "xtls-rprx-vision",
      tls: { enabled: true, insecure: false },
    }),
    node({
      name: "trojan",
      type: "trojan",
      password: "trojan-pass",
      tls: { enabled: true, insecure: false },
    }),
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
    ruleSets: [],
    final: "proxy",
    subscriptions: [],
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

  test("renders reality, ws host headers, grpc and shadowsocks plugins with explicit limits", () => {
    const model = buildModel();
    model.nodes = [
      node({
        name: "reality",
        type: "vless",
        uuid: "reality-uuid",
        flow: "xtls-rprx-vision",
        transport: { type: "grpc", serviceName: "grpc-svc" },
        tls: {
          enabled: true,
          serverName: "cdn.example.com",
          insecure: false,
          alpn: ["h2"],
          fingerprint: "firefox",
          reality: { publicKey: "reality-pub", shortId: "abcd", spiderX: "/x" },
        },
      }),
      node({
        name: "ws-host",
        type: "vmess",
        uuid: "ws-uuid",
        transport: {
          type: "ws",
          path: "/ws",
          host: "front.example.com",
          headers: { "X-Test": "1" },
        },
        tls: { enabled: true, serverName: "front.example.com", insecure: false },
      }),
      node({
        name: "ss-plugin",
        type: "shadowsocks",
        method: "aes-256-gcm",
        password: "ss-pass",
        plugin: "obfs-local",
        pluginOpts: "obfs=http;obfs-host=example.com",
      }),
    ];
    const singbox = JSON.parse(singboxEngine.renderConfig(context("singbox", model))) as {
      outbounds: Array<Record<string, unknown>>;
    };
    expect(singbox.outbounds.find((item) => item.tag === "reality")).toMatchObject({
      transport: { type: "grpc", service_name: "grpc-svc" },
      tls: {
        enabled: true,
        server_name: "cdn.example.com",
        alpn: ["h2"],
        utls: { enabled: true, fingerprint: "firefox" },
        reality: { enabled: true, public_key: "reality-pub", short_id: "abcd" },
      },
    });
    expect(singbox.outbounds.find((item) => item.tag === "ws-host")).toMatchObject({
      transport: {
        type: "ws",
        path: "/ws",
        headers: { Host: "front.example.com", "X-Test": "1" },
      },
    });
    expect(singbox.outbounds.find((item) => item.tag === "ss-plugin")).toMatchObject({
      plugin: "obfs-local",
      plugin_opts: "obfs=http;obfs-host=example.com",
    });

    const clash = clashEngine.renderConfig(context("clash", model));
    expect(clash).toContain('reality-opts: { public-key: "reality-pub", short-id: "abcd" }');
    expect(clash).toContain('grpc-opts: { grpc-service-name: "grpc-svc" }');
    expect(clash).toContain('client-fingerprint: "firefox"');
    expect(clash).toContain('Host: "front.example.com"');
    expect(clash).toContain('X-Test: "1"');
    expect(clash).toContain('plugin: "obfs"');
    expect(clash).toContain('mode: "http"');

    model.groups = [];
    model.final = "reality";
    const xrayModel = {
      ...model,
      nodes: model.nodes.filter((item) => item.name !== "ss-plugin"),
    };
    const xray = JSON.parse(xrayEngine.renderConfig(context("xray", xrayModel))) as {
      outbounds: Array<Record<string, unknown>>;
    };
    expect(xray.outbounds.find((item) => item.tag === "reality")).toMatchObject({
      streamSettings: {
        network: "grpc",
        security: "reality",
        realitySettings: {
          serverName: "cdn.example.com",
          publicKey: "reality-pub",
          shortId: "abcd",
          spiderX: "/x",
          fingerprint: "firefox",
        },
        grpcSettings: { serviceName: "grpc-svc" },
      },
    });
    expect(xray.outbounds.find((item) => item.tag === "ws-host")).toMatchObject({
      streamSettings: {
        wsSettings: {
          path: "/ws",
          headers: { Host: "front.example.com", "X-Test": "1" },
        },
      },
    });
    const pluginOnly = {
      ...model,
      inbound: undefined,
      nodes: model.nodes.filter((item) => item.name === "ss-plugin"),
      final: "ss-plugin",
    };
    expect(() => xrayEngine.renderConfig(context("xray", pluginOnly))).toThrow("plugin");

    const daeReality = {
      ...model,
      inbound: undefined,
      nodes: [model.nodes.find((item) => item.name === "reality") as ProxyNodeConfig],
    };
    expect(() => daeEngine.renderConfig(context("dae", daeReality))).toThrow("reality");
    const daeAlpn = {
      ...model,
      inbound: undefined,
      nodes: [
        node({
          name: "tls-alpn",
          type: "vless",
          uuid: "uuid",
          tls: { enabled: true, alpn: ["h2"], insecure: false },
        }),
      ],
    };
    expect(() => daeEngine.renderConfig(context("dae", daeAlpn))).toThrow("alpn");
    const daeWsHost = {
      ...model,
      inbound: undefined,
      nodes: [
        node({
          name: "ws-host",
          type: "vless",
          uuid: "uuid",
          transport: { type: "ws", path: "/ws", host: "front.example.com" },
        }),
      ],
    };
    expect(() => daeEngine.renderConfig(context("dae", daeWsHost))).toThrow("host/headers");
  });

  test("renders chained proxy dialers and rejects dae chains", () => {
    const model = buildModel();
    model.nodes = [
      node({ name: "front", type: "socks", server: "front.example.com", port: 1080 }),
      node({
        name: "exit",
        type: "vless",
        server: "exit.example.com",
        port: 443,
        uuid: "exit-uuid",
        dialer: "front",
        tls: { enabled: true, insecure: false },
      }),
    ];
    model.groups = [
      { name: "proxy", type: "select", proxies: ["exit"], url: group.url, interval: 300 },
    ];
    const singbox = JSON.parse(singboxEngine.renderConfig(context("singbox", model))) as {
      outbounds: Array<Record<string, unknown>>;
    };
    expect(singbox.outbounds.find((item) => item.tag === "front")).not.toHaveProperty("detour");
    expect(singbox.outbounds.find((item) => item.tag === "exit")).toMatchObject({
      detour: "front",
    });

    const clash = clashEngine.renderConfig(context("clash", model));
    expect(clash).toContain('dialer-proxy: "front"');

    const xrayModel = { ...model, groups: [], final: "exit" };
    const xray = JSON.parse(xrayEngine.renderConfig(context("xray", xrayModel))) as {
      outbounds: Array<Record<string, unknown>>;
    };
    expect(xray.outbounds.find((item) => item.tag === "exit")).toMatchObject({
      proxySettings: { tag: "front" },
    });
    expect(() =>
      daeEngine.renderConfig(context("dae", { ...xrayModel, inbound: undefined })),
    ).toThrow("proxy chains");
  });

  test("resolves node and group test targets with dedupe", () => {
    const model = buildModel();
    expect(resolveProxyTestNodes(model, []).map((item) => item.name)).toEqual([
      "ss",
      "vmess",
      "vless",
      "trojan",
    ]);
    expect(resolveProxyTestNodes(model, ["proxy"]).map((item) => item.name)).toEqual([
      "ss",
      "vmess",
    ]);
    expect(resolveProxyTestNodes(model, ["vless", "proxy"]).map((item) => item.name)).toEqual([
      "vless",
      "ss",
      "vmess",
    ]);
    expect(() => resolveProxyTestNodes(model, ["missing"])).toThrow("unknown proxy node or group");
    expect(() => resolveProxyTestNodes({ ...model, nodes: [], groups: [] }, [])).toThrow(
      "no proxy nodes",
    );
  });

  test("renders geo, rule_set, ASN and process rules with explicit engine limits", () => {
    const base = buildModel();
    base.rules = [
      { type: "domain_keyword", values: ["ads"], outbound: "reject" },
      { type: "domain_regex", values: ["^ad\\."], outbound: "reject" },
      { type: "geosite", values: ["cn"], outbound: "direct" },
      { type: "geoip", values: ["cn"], outbound: "direct" },
      { type: "process_name", values: ["curl"], outbound: "proxy" },
      { type: "process_path", values: ["/usr/bin/curl"], outbound: "proxy" },
      { type: "rule_set", values: ["ads"], outbound: "reject" },
    ];
    const singboxModel = {
      ...base,
      ruleSets: [{ name: "ads", path: "/rules/ads.srs", format: "binary", interval: 86400 }],
    };
    const singbox = JSON.parse(singboxEngine.renderConfig(context("singbox", singboxModel))) as {
      outbounds: Array<Record<string, unknown>>;
      route: {
        rules: Array<Record<string, unknown>>;
        rule_set?: Array<Record<string, unknown>>;
        find_process?: boolean;
      };
    };
    expect(singbox.outbounds.find((item) => item.tag === "reject")).toEqual({
      type: "block",
      tag: "reject",
    });
    expect(singbox.route.find_process).toBe(true);
    expect(singbox.route.rules).toContainEqual({
      domain_keyword: ["ads"],
      outbound: "reject",
    });
    expect(singbox.route.rules).toContainEqual({
      domain_regex: ["^ad\\."],
      outbound: "reject",
    });
    expect(singbox.route.rules).toContainEqual({
      rule_set: ["geosite-cn"],
      outbound: "direct",
    });
    expect(singbox.route.rules).toContainEqual({
      rule_set: ["geoip-cn"],
      outbound: "direct",
    });
    expect(singbox.route.rules).toContainEqual({
      process_name: ["curl"],
      outbound: "proxy",
    });
    expect(singbox.route.rules).toContainEqual({
      process_path: ["/usr/bin/curl"],
      outbound: "proxy",
    });
    expect(singbox.route.rules).toContainEqual({
      rule_set: ["ads"],
      outbound: "reject",
    });
    expect(singbox.route.rule_set).toEqual(
      expect.arrayContaining([
        { type: "local", tag: "ads", format: "binary", path: "/rules/ads.srs" },
        {
          type: "remote",
          tag: "geosite-cn",
          format: "binary",
          url: "https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs",
          download_detour: "direct",
        },
        {
          type: "remote",
          tag: "geoip-cn",
          format: "binary",
          url: "https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-cn.srs",
          download_detour: "direct",
        },
      ]),
    );
    const asnModel: ProxyConfig = {
      ...base,
      rules: [{ type: "asn", values: ["13335"], outbound: "direct" }],
    };
    expect(() => singboxEngine.renderConfig(context("singbox", asnModel))).toThrow("asn");

    const clashModel: ProxyConfig = {
      ...base,
      ruleSets: [
        {
          name: "ads",
          url: "https://example.com/ads.yaml",
          format: "yaml",
          behavior: "classical",
          interval: 86400,
        },
      ],
      rules: [...base.rules, { type: "asn", values: ["13335"], outbound: "direct" }],
    };
    const clash = clashEngine.renderConfig(context("clash", clashModel));
    expect(clash).toContain("rule-providers:");
    expect(clash).toContain('"ads": {');
    expect(clash).toContain('"DOMAIN-KEYWORD,ads,REJECT"');
    expect(clash).toContain('"DOMAIN-REGEX,^ad\\\\.,REJECT"');
    expect(clash).toContain('"GEOSITE,cn,DIRECT"');
    expect(clash).toContain('"GEOIP,cn,DIRECT,no-resolve"');
    expect(clash).toContain('"IP-ASN,13335,DIRECT,no-resolve"');
    expect(clash).toContain('"PROCESS-NAME,curl,proxy"');
    expect(clash).toContain('"PROCESS-PATH,/usr/bin/curl,proxy"');
    expect(clash).toContain('"RULE-SET,ads,REJECT"');
    const unsupportedClashFormat: ProxyConfig = {
      ...clashModel,
      ruleSets: [{ name: "ads", path: "/rules/ads.srs", format: "binary", interval: 86400 }],
    };
    expect(() => clashEngine.renderConfig(context("clash", unsupportedClashFormat))).toThrow(
      "format binary",
    );

    const xrayModel: ProxyConfig = {
      ...base,
      groups: [],
      final: "vmess",
      rules: [
        { type: "domain_keyword", values: ["ads"], outbound: "reject" },
        { type: "domain_regex", values: ["^ad\\."], outbound: "reject" },
        { type: "geosite", values: ["cn"], outbound: "direct" },
        { type: "geoip", values: ["cn"], outbound: "direct" },
        { type: "process_name", values: ["curl"], outbound: "vmess" },
      ],
    };
    const xray = JSON.parse(xrayEngine.renderConfig(context("xray", xrayModel))) as {
      outbounds: Array<Record<string, unknown>>;
      routing: { rules: Array<Record<string, unknown>> };
    };
    expect(xray.outbounds.find((item) => item.tag === "reject")).toMatchObject({
      protocol: "blackhole",
    });
    expect(xray.routing.rules).toContainEqual({
      domain: ["keyword:ads"],
      outboundTag: "reject",
    });
    expect(xray.routing.rules).toContainEqual({ domain: ["geosite:cn"], outboundTag: "direct" });
    expect(xray.routing.rules).toContainEqual({ ip: ["geoip:cn"], outboundTag: "direct" });
    expect(xray.routing.rules).toContainEqual({ process: ["curl"], outboundTag: "vmess" });
    const xrayAsn: ProxyConfig = {
      ...xrayModel,
      rules: [{ type: "asn", values: ["13335"], outbound: "direct" }],
    };
    expect(() => xrayEngine.renderConfig(context("xray", xrayAsn))).toThrow("asn");
    const xrayRuleSet: ProxyConfig = {
      ...xrayModel,
      rules: [{ type: "rule_set", values: ["ads"], outbound: "reject" }],
      ruleSets: [],
    };
    expect(() => xrayEngine.renderConfig(context("xray", xrayRuleSet))).toThrow("rule_set");
    const xrayProcessPath: ProxyConfig = {
      ...xrayModel,
      rules: [{ type: "process_path", values: ["/usr/bin/curl"], outbound: "vmess" }],
    };
    expect(() => xrayEngine.renderConfig(context("xray", xrayProcessPath))).toThrow("process_path");

    const daeModel: ProxyConfig = {
      ...base,
      inbound: undefined,
      rules: [
        { type: "domain", values: ["exact.example.com"], outbound: "proxy" },
        { type: "domain_suffix", values: ["example.com"], outbound: "proxy" },
        { type: "domain_keyword", values: ["ads"], outbound: "reject" },
        { type: "domain_regex", values: ["^ad\\."], outbound: "reject" },
        { type: "geosite", values: ["cn"], outbound: "direct" },
        { type: "geoip", values: ["cn"], outbound: "direct" },
        { type: "process_name", values: ["curl"], outbound: "proxy" },
      ],
    };
    const dae = daeEngine.renderConfig(context("dae", daeModel));
    expect(dae).toContain("domain(full: exact.example.com) -> proxy");
    expect(dae).toContain("domain(suffix: example.com) -> proxy");
    expect(dae).toContain("domain(keyword: ads) -> block");
    expect(dae).toContain("domain(regex: '^ad\\.') -> block");
    expect(dae).toContain("domain(geosite:cn) -> direct");
    expect(dae).toContain("dip(geoip:cn) -> direct");
    expect(dae).toContain("pname('curl') -> proxy");
    const daeProcessPath: ProxyConfig = {
      ...daeModel,
      rules: [{ type: "process_path", values: ["/usr/bin/curl"], outbound: "proxy" }],
    };
    expect(() => daeEngine.renderConfig(context("dae", daeProcessPath))).toThrow("process_path");
    const daeRuleSet: ProxyConfig = {
      ...daeModel,
      rules: [{ type: "rule_set", values: ["ads"], outbound: "reject" }],
    };
    expect(() => daeEngine.renderConfig(context("dae", daeRuleSet))).toThrow("rule_set");
    const daeRuleSets: ProxyConfig = {
      ...daeModel,
      ruleSets: [{ name: "ads", path: "/tmp/ads", format: "binary", interval: 86400 }],
    };
    expect(() => daeEngine.renderConfig(context("dae", daeRuleSets))).toThrow("rule_sets");
  });

  test("renders DNS configuration and fake-IP options with explicit limits", () => {
    const base = buildModel();
    const dnsModel: ProxyConfig = {
      ...base,
      dns: {
        servers: ["https://1.1.1.1/dns-query", "1.1.1.1"],
        strategy: "prefer_ipv4",
        detour: "proxy",
        fakeIp: { enabled: true, range: "198.18.0.0/15", range6: "fc00::/18" },
        leakProtection: true,
      },
    };
    const singbox = JSON.parse(singboxEngine.renderConfig(context("singbox", dnsModel))) as {
      dns: {
        servers: Array<Record<string, unknown>>;
        strategy?: string;
        fakeip?: Record<string, unknown>;
      };
    };
    expect(singbox.dns).toEqual({
      servers: [
        { tag: "dns-1", address: "https://1.1.1.1/dns-query", detour: "proxy" },
        { tag: "dns-2", address: "1.1.1.1", detour: "proxy" },
      ],
      strategy: "prefer_ipv4",
      fakeip: { enabled: true, inet4_range: "198.18.0.0/15", inet6_range: "fc00::/18" },
    });
    const singboxFilter: ProxyConfig = {
      ...dnsModel,
      dns: {
        ...(dnsModel.dns as NonNullable<ProxyConfig["dns"]>),
        fakeIp: { enabled: true, filter: ["*.lan"] },
      },
    };
    expect(() => singboxEngine.renderConfig(context("singbox", singboxFilter))).toThrow(
      "fake_ip.filter",
    );

    const clashModel: ProxyConfig = {
      ...base,
      dns: {
        servers: ["https://1.1.1.1/dns-query"],
        fakeIp: { enabled: true, filter: ["*.lan", "geosite:cn"] },
        leakProtection: true,
      },
    };
    const clash = clashEngine.renderConfig(context("clash", clashModel));
    expect(clash).toContain("dns:");
    expect(clash).toContain("enhanced-mode: fake-ip");
    expect(clash).toContain('fake-ip-range: "198.18.0.0/15"');
    expect(clash).toContain('"*.lan"');
    expect(clash).toContain('"geosite:cn"');
    expect(clash).toContain("respect-rules: true");
    expect(clash).toContain('- "https://1.1.1.1/dns-query"');
    const dnsBase = dnsModel.dns as NonNullable<ProxyConfig["dns"]>;
    expect(() =>
      clashEngine.renderConfig(
        context("clash", {
          ...dnsModel,
          dns: { ...dnsBase, strategy: undefined, detour: "proxy" },
        }),
      ),
    ).toThrow("detour");
    expect(() =>
      clashEngine.renderConfig(
        context("clash", {
          ...dnsModel,
          dns: { ...dnsBase, strategy: "ipv4_only", detour: undefined },
        }),
      ),
    ).toThrow("strategy");

    const xrayModel: ProxyConfig = {
      ...base,
      groups: [],
      final: "vmess",
      dns: { servers: ["https://1.1.1.1/dns-query"], strategy: "ipv4_only", leakProtection: false },
    };
    const xray = JSON.parse(xrayEngine.renderConfig(context("xray", xrayModel))) as {
      dns: { servers: string[]; queryStrategy?: string };
    };
    expect(xray.dns).toEqual({
      servers: ["https://1.1.1.1/dns-query"],
      queryStrategy: "UseIPv4",
    });
    expect(() =>
      xrayEngine.renderConfig(
        context("xray", {
          ...xrayModel,
          dns: { servers: ["1.1.1.1"], fakeIp: { enabled: true }, leakProtection: false },
        }),
      ),
    ).toThrow("fake_ip");
    expect(() =>
      xrayEngine.renderConfig(
        context("xray", {
          ...xrayModel,
          dns: { servers: ["1.1.1.1"], detour: "embed", leakProtection: false },
        }),
      ),
    ).toThrow("detour");

    const daeModel: ProxyConfig = { ...base, inbound: undefined, dns: dnsModel.dns };
    expect(() => daeEngine.renderConfig(context("dae", daeModel))).toThrow("[proxy.dns]");
  });

  test("renders AnyTLS, Hysteria2 and TUIC nodes in sing-box/clash and rejects them in xray/dae", () => {
    const model: ProxyConfig = {
      ...buildModel(),
      groups: [],
      final: "anytls",
      nodes: [
        node({
          name: "anytls",
          type: "anytls",
          password: "any-pass",
          tls: {
            enabled: true,
            serverName: "anytls.example.com",
            insecure: false,
            alpn: ["h2"],
            fingerprint: "chrome",
          },
        }),
        node({
          name: "hy2",
          type: "hysteria2",
          password: "hy2-pass",
          upMbps: 30,
          downMbps: 200,
          obfs: "salamander",
          obfsPassword: "obfs-pass",
          tls: { enabled: true, serverName: "hy2.example.com", insecure: true },
        }),
        node({
          name: "tuic",
          type: "tuic",
          uuid: "tuic-uuid",
          password: "tuic-pass",
          congestionControl: "bbr",
          udpRelayMode: "quic",
          tls: { enabled: true, serverName: "tuic.example.com", insecure: false },
        }),
      ],
    };
    const singbox = JSON.parse(singboxEngine.renderConfig(context("singbox", model))) as {
      outbounds: Array<Record<string, unknown>>;
    };
    expect(singbox.outbounds.find((item) => item.tag === "anytls")).toMatchObject({
      type: "anytls",
      password: "any-pass",
      tls: {
        enabled: true,
        server_name: "anytls.example.com",
        alpn: ["h2"],
        utls: { enabled: true, fingerprint: "chrome" },
      },
    });
    expect(singbox.outbounds.find((item) => item.tag === "hy2")).toMatchObject({
      type: "hysteria2",
      password: "hy2-pass",
      up_mbps: 30,
      down_mbps: 200,
      obfs: { type: "salamander", password: "obfs-pass" },
      tls: { enabled: true, server_name: "hy2.example.com", insecure: true },
    });
    expect(singbox.outbounds.find((item) => item.tag === "tuic")).toMatchObject({
      type: "tuic",
      uuid: "tuic-uuid",
      password: "tuic-pass",
      congestion_control: "bbr",
      udp_relay_mode: "quic",
      tls: { enabled: true, server_name: "tuic.example.com", alpn: ["h3"] },
    });
    const gecko: ProxyConfig = {
      ...model,
      nodes: [
        node({
          name: "hy2",
          type: "hysteria2",
          password: "p",
          obfs: "gecko",
          obfsPassword: "o",
          tls: { enabled: true, insecure: false },
        }),
      ],
      final: "hy2",
    };
    expect(() => singboxEngine.renderConfig(context("singbox", gecko))).toThrow("salamander");

    const clash = clashEngine.renderConfig(context("clash", model));
    expect(clash).toContain('type: "anytls"');
    expect(clash).toContain('password: "any-pass"');
    expect(clash).toContain('client-fingerprint: "chrome"');
    expect(clash).toContain('type: "hysteria2"');
    expect(clash).toContain('up: "30 Mbps"');
    expect(clash).toContain('down: "200 Mbps"');
    expect(clash).toContain('obfs: "salamander"');
    expect(clash).toContain('obfs-password: "obfs-pass"');
    expect(clash).toContain('type: "tuic"');
    expect(clash).toContain('congestion-controller: "bbr"');
    expect(clash).toContain('udp-relay-mode: "quic"');
    expect(clash).toContain('alpn: ["h3"]');
    expect(clash).not.toContain('tls: true, sni: "anytls.example.com"');

    for (const subset of [
      { ...model, nodes: [model.nodes[0] as ProxyNodeConfig], final: "anytls" },
      { ...model, nodes: [model.nodes[1] as ProxyNodeConfig], final: "hy2" },
      { ...model, nodes: [model.nodes[2] as ProxyNodeConfig], final: "tuic" },
    ]) {
      expect(() => xrayEngine.renderConfig(context("xray", subset))).toThrow("does not support");
      expect(() =>
        daeEngine.renderConfig(context("dae", { ...subset, inbound: undefined })),
      ).toThrow("does not support");
    }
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

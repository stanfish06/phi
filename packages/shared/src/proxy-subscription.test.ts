import { describe, expect, test } from "bun:test";
import { parseProxySubscription } from "./proxy-subscription";

function b64(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

describe("proxy subscription parsing", () => {
  test("parses plain and base64 URI lists with ss/vmess/vless reality/trojan/socks/wireguard", () => {
    const vmess = b64(
      JSON.stringify({
        v: "2",
        ps: "VMess WS",
        add: "vmess.example.com",
        port: "443",
        id: "vmess-uuid",
        aid: "0",
        scy: "auto",
        net: "ws",
        path: "/ws",
        host: "cdn.example.com",
        tls: "tls",
        sni: "cdn.example.com",
        alpn: "h2,http/1.1",
        fp: "chrome",
      }),
    );
    const uris = [
      "ss://YWVzLTI1Ni1nY206cGFzcw==@ss.example.com:8388?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dexample.com#SS%20Node",
      `vmess://${vmess}`,
      "vless://11111111-1111-1111-1111-111111111111@vless.example.com:443?type=grpc&serviceName=svc&security=reality&sni=cdn.example.com&pbk=pub-key&sid=abcd&spx=%2F&fp=firefox&flow=xtls-rprx-vision#VLESS%20Reality",
      "trojan://tpass@trojan.example.com:443?type=ws&path=%2Ft&host=front.example.com&sni=trojan.example.com#Trojan",
      `socks://${b64("user:pass")}@socks.example.com:1080#Socks`,
      "wireguard://priv-key@wg.example.com:51820?publicKey=peer-key&address=10.0.0.2%2F32&address=fd00%3A%3A2%2F128&mtu=1420&reserved=1%2C2%2C3#WG",
      "anytls://atpass@anytls.example.com:443?sni=anytls.example.com&alpn=h2&insecure=1#AnyTLS",
      "hysteria2://hy2pass@hy2.example.com:8443?sni=hy2.example.com&obfs=salamander&obfs-password=opass&upmbps=30&downmbps=200#HY2",
      "tuic://tuic-uuid:tuic-pass@tuic.example.com:8443?sni=tuic.example.com&alpn=h3&congestion_control=bbr&udp_relay_mode=quic#TUIC",
    ];
    const result = parseProxySubscription(uris.join("\n"));
    expect(result.format).toBe("uri-list");
    expect(result.warnings).toEqual([]);
    expect(result.nodes.map((node) => node.name)).toEqual([
      "SS Node",
      "VMess WS",
      "VLESS Reality",
      "Trojan",
      "Socks",
      "WG",
      "AnyTLS",
      "HY2",
      "TUIC",
    ]);
    expect(result.nodes[0]).toMatchObject({
      type: "shadowsocks",
      method: "aes-256-gcm",
      password: "pass",
      plugin: "obfs-local",
      pluginOpts: "obfs=http;obfs-host=example.com",
    });
    expect(result.nodes[1]).toMatchObject({
      type: "vmess",
      uuid: "vmess-uuid",
      transport: { type: "ws", path: "/ws", host: "cdn.example.com" },
      tls: {
        enabled: true,
        serverName: "cdn.example.com",
        alpn: ["h2", "http/1.1"],
        fingerprint: "chrome",
      },
    });
    expect(result.nodes[2]).toMatchObject({
      type: "vless",
      uuid: "11111111-1111-1111-1111-111111111111",
      flow: "xtls-rprx-vision",
      transport: { type: "grpc", serviceName: "svc" },
      tls: {
        enabled: true,
        serverName: "cdn.example.com",
        fingerprint: "firefox",
        reality: { publicKey: "pub-key", shortId: "abcd", spiderX: "/" },
      },
    });
    expect(result.nodes[3]).toMatchObject({
      type: "trojan",
      password: "tpass",
      transport: { type: "ws", path: "/t", host: "front.example.com" },
      tls: { enabled: true, serverName: "trojan.example.com" },
    });
    expect(result.nodes[4]).toMatchObject({ type: "socks", username: "user", password: "pass" });
    expect(result.nodes[5]).toMatchObject({
      type: "wireguard",
      privateKey: "priv-key",
      peerPublicKey: "peer-key",
      addresses: ["10.0.0.2/32", "fd00::2/128"],
      mtu: 1420,
      reserved: [1, 2, 3],
    });

    expect(result.nodes[6]).toMatchObject({
      type: "anytls",
      password: "atpass",
      tls: {
        enabled: true,
        insecure: true,
        serverName: "anytls.example.com",
        alpn: ["h2"],
      },
    });
    expect(result.nodes[7]).toMatchObject({
      type: "hysteria2",
      password: "hy2pass",
      upMbps: 30,
      downMbps: 200,
      obfs: "salamander",
      obfsPassword: "opass",
      tls: { enabled: true, serverName: "hy2.example.com" },
    });
    expect(result.nodes[8]).toMatchObject({
      type: "tuic",
      uuid: "tuic-uuid",
      password: "tuic-pass",
      congestionControl: "bbr",
      udpRelayMode: "quic",
      tls: { enabled: true, serverName: "tuic.example.com", alpn: ["h3"] },
    });
    const encoded = b64(uris.slice(0, 2).join("\n"));
    const wrapped = encoded.match(/.{1,64}/g)?.join("\n") ?? encoded;
    const decoded = parseProxySubscription(wrapped);
    expect(decoded.nodes.map((node) => node.name)).toEqual(["SS Node", "VMess WS"]);
  });

  test("parses Clash YAML proxies, groups, rules and warnings", () => {
    const yaml = `
mixed-port: 7890
proxy-providers:
  provider:
    url: https://example.com/sub
proxies:
  - name: SS
    type: ss
    server: ss.example.com
    port: 8388
    cipher: aes-256-gcm
    password: pass
    plugin: obfs
    plugin-opts:
      mode: http
      host: example.com
    udp: true
  - name: VLESS
    type: vless
    server: vless.example.com
    port: 443
    uuid: uuid
    flow: xtls-rprx-vision
    tls: true
    servername: cdn.example.com
    network: grpc
    grpc-opts:
      grpc-service-name: svc
    dialer-proxy: SS
    reality-opts:
      public-key: pub
      short-id: abcd
    client-fingerprint: chrome
    alpn:
      - h2
  - name: WG
    type: wireguard
    server: wg.example.com
    port: 51820
    private-key: priv
    public-key: peer
    pre-shared-key: psk
    ip: 10.0.0.2
    ipv6: fd00::2
    mtu: 1420
    reserved: [1, 2, 3]
  - name: AnyTLS
    type: anytls
    server: anytls.example.com
    port: 443
    password: anytls-pass
    sni: anytls.example.com
    skip-cert-verify: true
    client-fingerprint: chrome
    alpn: [h2]
  - name: HY2
    type: hysteria2
    server: hy2.example.com
    port: 8443
    password: hy2-pass
    up: "30 Mbps"
    down: 200
    obfs: salamander
    obfs-password: obfs-pass
    sni: hy2.example.com
  - name: TUIC
    type: tuic
    server: tuic.example.com
    port: 8443
    uuid: tuic-uuid
    password: tuic-pass
    congestion-controller: bbr
    udp-relay-mode: quic
    sni: tuic.example.com
    alpn: [h3]
  - name: Unsupported
    type: ssr
    server: ssr.example.com
    port: 443
    password: p
proxy-groups:
  - name: Proxy
    type: url-test
    proxies: [SS, VLESS, DIRECT, REJECT, Missing]
    url: http://www.gstatic.com/generate_204
    interval: 120
  - name: Unsupported
    type: load-balance
    proxies: [SS]
rules:
  - DOMAIN-SUFFIX,example.com,Proxy
  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve
  - DOMAIN,exact.example.com,Proxy
  - DOMAIN-KEYWORD,ads,Proxy
  - DOMAIN-REGEX,^ad[0-9]+\\.,REJECT
  - GEOSITE,cn,DIRECT
  - GEOIP,cn,DIRECT,no-resolve
  - IP-ASN,13335,DIRECT
  - PROCESS-NAME,curl,Proxy
  - PROCESS-PATH,/usr/bin/curl,Proxy
  - RULE-SET,ads,REJECT
  - MATCH,Proxy
`;
    const result = parseProxySubscription(yaml);
    expect(result.format).toBe("clash");
    expect(result.nodes.map((node) => node.name)).toEqual([
      "SS",
      "VLESS",
      "WG",
      "AnyTLS",
      "HY2",
      "TUIC",
    ]);
    expect(result.nodes[0]).toMatchObject({
      type: "shadowsocks",
      plugin: "obfs-local",
      pluginOpts: "mode=http;host=example.com",
    });
    expect(result.nodes[1]).toMatchObject({
      type: "vless",
      transport: { type: "grpc", serviceName: "svc" },
      dialer: "SS",
      tls: {
        enabled: true,
        serverName: "cdn.example.com",
        fingerprint: "chrome",
        alpn: ["h2"],
        reality: { publicKey: "pub", shortId: "abcd" },
      },
    });
    expect(result.nodes[2]).toMatchObject({
      type: "wireguard",
      addresses: ["10.0.0.2/32", "fd00::2/128"],
      reserved: [1, 2, 3],
    });
    expect(result.nodes[3]).toMatchObject({
      type: "anytls",
      password: "anytls-pass",
      tls: {
        enabled: true,
        serverName: "anytls.example.com",
        insecure: true,
        fingerprint: "chrome",
        alpn: ["h2"],
      },
    });
    expect(result.nodes[4]).toMatchObject({
      type: "hysteria2",
      password: "hy2-pass",
      upMbps: 30,
      downMbps: 200,
      obfs: "salamander",
      obfsPassword: "obfs-pass",
      tls: { enabled: true, serverName: "hy2.example.com" },
    });
    expect(result.nodes[5]).toMatchObject({
      type: "tuic",
      uuid: "tuic-uuid",
      password: "tuic-pass",
      congestionControl: "bbr",
      udpRelayMode: "quic",
      tls: { enabled: true, serverName: "tuic.example.com", alpn: ["h3"] },
    });
    expect(result.groups).toEqual([
      {
        name: "Proxy",
        type: "url-test",
        proxies: ["SS", "VLESS", "direct", "reject"],
        url: "http://www.gstatic.com/generate_204",
        interval: 120,
      },
    ]);
    expect(result.rules).toEqual([
      { type: "domain_suffix", values: ["example.com"], outbound: "Proxy" },
      { type: "ip_cidr", values: ["10.0.0.0/8"], outbound: "direct" },
      { type: "domain", values: ["exact.example.com"], outbound: "Proxy" },
      { type: "domain_keyword", values: ["ads"], outbound: "Proxy" },
      { type: "domain_regex", values: ["^ad[0-9]+\\."], outbound: "reject" },
      { type: "geosite", values: ["cn"], outbound: "direct" },
      { type: "geoip", values: ["cn"], outbound: "direct" },
      { type: "asn", values: ["13335"], outbound: "direct" },
      { type: "process_name", values: ["curl"], outbound: "Proxy" },
      { type: "process_path", values: ["/usr/bin/curl"], outbound: "Proxy" },
    ]);
    expect(result.warnings.join("\n")).toContain("proxy-providers");
    expect(result.warnings.join("\n")).toContain("ssr");
    expect(result.warnings.join("\n")).toContain("ignored field(s) udp");
    expect(result.warnings.join("\n")).toContain("load-balance");
    expect(result.warnings.join("\n")).toContain("Missing");
    expect(result.warnings.join("\n")).toContain("RULE-SET");
    expect(result.warnings.join("\n")).toContain("MATCH");
  });

  test("rejects invalid or unsupported subscriptions", () => {
    expect(() => parseProxySubscription("")).toThrow("empty");
    expect(() => parseProxySubscription("not a subscription")).toThrow("unrecognized");
    expect(() => parseProxySubscription("ssr://abc")).toThrow("no supported proxy nodes");
    expect(() =>
      parseProxySubscription("vless://uuid@example.com:443?security=reality&sni=x#R"),
    ).toThrow("pbk");
    expect(() =>
      parseProxySubscription(`
proxies:
  - name: bad
    type: vless
    server: example.com
    port: 443
    uuid: id
    tls: true
    tls: true
`),
    ).not.toThrow();
    expect(() =>
      parseProxySubscription(`
proxies:
  - name: bad
    type: vless
    server: example.com
`),
    ).toThrow("no supported proxy nodes");
  });
});

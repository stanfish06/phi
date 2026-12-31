import { describe, expect, test } from "bun:test";
import type { ProxyConfig } from "@phi/shared";
import { generatePac } from "./pac";

function model(overrides: Partial<ProxyConfig> = {}): ProxyConfig {
  return {
    inbound: { listen: "127.0.0.1", mixedPort: 2080, allowLan: false, tun: false },
    nodes: [],
    groups: [],
    rules: [],
    ruleSets: [],
    final: "proxy",
    subscriptions: [],
    engines: [],
    ...overrides,
  };
}

describe("PAC generation", () => {
  test("renders domain/suffix/keyword/regex/CIDR rules, DIRECT and reject", () => {
    const pac = generatePac(
      model({
        final: "direct",
        rules: [
          { type: "domain", values: ["exact.example.com"], outbound: "direct" },
          { type: "domain_suffix", values: ["example.com"], outbound: "proxy" },
          { type: "domain_keyword", values: ["ads"], outbound: "reject" },
          { type: "domain_regex", values: ["^ad[0-9]+\\."], outbound: "reject" },
          { type: "ip_cidr", values: ["10.0.0.0/8"], outbound: "proxy" },
        ],
      }),
    );
    expect(pac).toContain("function FindProxyForURL(url, host)");
    expect(pac).toContain('if (host === "exact.example.com") return "DIRECT";');
    expect(pac).toContain(
      'if ((host === "example.com" || dnsDomainIs(host, ".example.com"))) return "PROXY 127.0.0.1:2080";',
    );
    expect(pac).toContain('if (host.indexOf("ads") !== -1) return "PROXY 127.0.0.1:9";');
    expect(pac).toContain('new RegExp("^ad[0-9]+\\\\.", "i").test(host)');
    expect(pac).toContain('isInNet(host, "10.0.0.0", "255.0.0.0")');
    expect(pac).toContain('return "DIRECT";');
  });

  test("supports SOCKS-only inbounds, overrides and rejects unsupported rules", () => {
    const socks = generatePac(
      model({
        inbound: { listen: "127.0.0.1", socksPort: 1080, allowLan: false, tun: false },
        final: "proxy",
      }),
    );
    expect(socks).toContain('return "SOCKS5 127.0.0.1:1080";');
    expect(socks).toContain('return "SOCKS5 127.0.0.1:1080";');
    const override = generatePac(model(), { host: "192.168.1.10", port: 8888 });
    expect(override).toContain('return "PROXY 192.168.1.10:8888";');
    expect(() =>
      generatePac(
        model({
          rules: [{ type: "geosite", values: ["cn"], outbound: "direct" }],
        }),
      ),
    ).toThrow("geosite");
    expect(() =>
      generatePac(
        model({
          rules: [{ type: "ip_cidr", values: ["fd00::/8"], outbound: "direct" }],
        }),
      ),
    ).toThrow("IPv6");
    expect(() =>
      generatePac(
        model({
          inbound: { listen: "127.0.0.1", allowLan: false, tun: true },
        }),
      ),
    ).toThrow("local HTTP/SOCKS inbound port");
    expect(() => generatePac(model(), { host: "bad host" })).toThrow("host");
  });
});

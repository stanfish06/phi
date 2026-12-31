import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "@phi/shared";
import { generateServerBundle, type ServerTemplate } from "./server-config";

function loadClient(template: ServerTemplate, options: Parameters<typeof generateServerBundle>[0]) {
  const bundle = generateServerBundle(options);
  const client = bundle.files.find((file) => file.name === "phi-client.toml");
  const env = bundle.files.find((file) => file.name === "client.env");
  if (!client || !env) throw new Error("missing client bundle files");
  const dir = mkdtempSync(path.join(tmpdir(), "phi-server-"));
  try {
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(configPath, client.content);
    writeFileSync(path.join(dir, ".env"), env.content);
    const config = loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } });
    return { bundle, config, dir };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

describe("self-hosted server bundles", () => {
  test("generates a shadowsocks bundle with matching client node", () => {
    const bundle = generateServerBundle({
      template: "shadowsocks",
      serverAddress: "203.0.113.10",
      port: 8388,
      password: "test-password",
    });
    const config = JSON.parse(
      bundle.files.find((file) => file.name === "config.json")!.content,
    ) as {
      inbounds: Array<Record<string, unknown>>;
    };
    expect(config.inbounds[0]).toMatchObject({
      type: "shadowsocks",
      listen_port: 8388,
      method: "aes-256-gcm",
      password: "test-password",
    });
    expect(bundle.files.map((file) => file.name)).toEqual([
      "config.json",
      "sing-box.service",
      "phi-client.toml",
      "client.env",
      "sysctl-bbr.conf",
    ]);
    expect(bundle.files.find((file) => file.name === "client.env")?.mode).toBe(0o600);
    const client = loadClient("shadowsocks", {
      template: "shadowsocks",
      serverAddress: "203.0.113.10",
      port: 8388,
      password: "test-password",
    });
    expect(client.config.proxy.nodes[0]).toMatchObject({
      name: "ss-server",
      type: "shadowsocks",
      server: "203.0.113.10",
      port: 8388,
      method: "aes-256-gcm",
      password: "test-password",
    });
    rmSync(client.dir, { recursive: true, force: true });
  });

  test("generates a VLESS Reality bundle with X25519 keys and client config", () => {
    const client = loadClient("vless-reality", {
      template: "vless-reality",
      serverAddress: "203.0.113.10",
      domain: "www.example.com",
      port: 443,
      shortId: "abcd1234",
    });
    const config = JSON.parse(
      client.bundle.files.find((file) => file.name === "config.json")!.content,
    ) as {
      inbounds: Array<{
        port: number;
        streamSettings: { realitySettings: Record<string, unknown> };
      }>;
    };
    const reality = config.inbounds[0]?.streamSettings.realitySettings as {
      dest: string;
      serverNames: string[];
      privateKey: string;
      shortIds: string[];
    };
    expect(config.inbounds[0]?.port).toBe(443);
    expect(reality.dest).toBe("www.example.com:443");
    expect(reality.serverNames).toEqual(["www.example.com"]);
    expect(reality.shortIds).toEqual(["abcd1234"]);
    expect(reality.privateKey.length).toBeGreaterThan(20);
    expect(client.config.proxy.nodes[0]).toMatchObject({
      name: "vless-reality",
      type: "vless",
      server: "203.0.113.10",
      port: 443,
      flow: "xtls-rprx-vision",
      tls: {
        enabled: true,
        serverName: "www.example.com",
        fingerprint: "chrome",
        reality: {
          publicKey: expect.stringMatching(/^[A-Za-z0-9_-]{20,}$/),
          shortId: "abcd1234",
          spiderX: "/",
        },
      },
    });
    const xml = client.bundle.files.find((file) => file.name === "xray.service")?.content ?? "";
    expect(xml).toContain("ExecStart=/usr/local/bin/xray run -config /etc/phi/server/config.json");
    expect(client.bundle.files.find((file) => file.name === "sysctl-bbr.conf")?.content).toContain(
      "tcp_congestion_control = bbr",
    );
    rmSync(client.dir, { recursive: true, force: true });
  });

  test("generates VLESS and VMess WebSocket CDN bundles with Nginx config", () => {
    for (const template of ["vless-ws-cdn", "vmess-ws-cdn"] as const) {
      const client = loadClient(template, {
        template,
        domain: "cdn.example.com",
        wsPort: 10000,
        wsPath: "/ws",
        uuid: "11111111-1111-1111-1111-111111111111",
      });
      const config = JSON.parse(
        client.bundle.files.find((file) => file.name === "config.json")!.content,
      ) as {
        inbounds: Array<{
          listen: string;
          port: number;
          protocol: string;
          streamSettings: { wsSettings: { path: string } };
        }>;
      };
      expect(config.inbounds[0]).toMatchObject({
        listen: "127.0.0.1",
        port: 10000,
        protocol: template === "vless-ws-cdn" ? "vless" : "vmess",
        streamSettings: { wsSettings: { path: "/ws" } },
      });
      const nginx = client.bundle.files.find((file) => file.name === "nginx.conf")!.content;
      expect(nginx).toContain("listen 443 ssl http2;");
      expect(nginx).toContain("server_name cdn.example.com;");
      expect(nginx).toContain("location /ws {");
      expect(nginx).toContain("proxy_pass http://127.0.0.1:10000;");
      expect(nginx).toContain("proxy_set_header Upgrade $http_upgrade;");
      expect(client.config.proxy.nodes[0]).toMatchObject({
        type: template === "vless-ws-cdn" ? "vless" : "vmess",
        server: "cdn.example.com",
        port: 443,
        uuid: "11111111-1111-1111-1111-111111111111",
        transport: { type: "ws", path: "/ws", host: "cdn.example.com" },
        tls: { enabled: true, serverName: "cdn.example.com", insecure: false },
      });
      rmSync(client.dir, { recursive: true, force: true });
    }
  });

  test("rejects missing or invalid server options", () => {
    expect(() => generateServerBundle({ template: "shadowsocks" })).toThrow("server-address");
    expect(() =>
      generateServerBundle({ template: "shadowsocks", serverAddress: "203.0.113.10", port: 0 }),
    ).toThrow("port");
    expect(() =>
      generateServerBundle({ template: "vless-reality", serverAddress: "203.0.113.10" }),
    ).toThrow("domain");
    expect(() =>
      generateServerBundle({
        template: "vless-reality",
        serverAddress: "203.0.113.10",
        domain: "www.example.com",
        privateKey: "only-private",
      }),
    ).toThrow("both");
    expect(() =>
      generateServerBundle({
        template: "vless-reality",
        serverAddress: "203.0.113.10",
        domain: "www.example.com",
        shortId: "xyz",
      }),
    ).toThrow("shortId");
    expect(() =>
      generateServerBundle({ template: "vless-ws-cdn", domain: "cdn.example.com", wsPath: "ws" }),
    ).toThrow("ws path");
    expect(() =>
      generateServerBundle({
        template: "vless-ws-cdn",
        domain: "cdn.example.com",
        uuid: "not-a-uuid",
      }),
    ).toThrow("uuid");
  });
});

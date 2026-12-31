import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getPhiPaths, loadConfig, parseListenAddress } from "./config";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-config-"));
  tempDirs.push(dir);
  return dir;
}

describe("config loading", () => {
  test("defaults when phi.toml is absent", () => {
    const dir = tempDir();
    const config = loadConfig({
      cwd: dir,
      env: {
        HOME: dir,
        PHI_CONFIG: path.join(dir, "missing.toml"),
      },
    });
    expect(config.configExists).toBe(false);
    expect(config.mail.enabled).toBe(true);
    expect(config.mail.listen).toEqual({ host: "127.0.0.1", port: 8787 });
    expect(config.mail.sources).toEqual([]);
    expect(config.mail.accounts).toEqual([]);
    expect(config.mail.databasePath).toBe(getPhiPaths({ HOME: dir }).databasePath);
  });

  test("parses webhook sources with env and file secrets", () => {
    const dir = tempDir();
    const tokenFile = path.join(dir, "virtual.token");
    writeFileSync(tokenFile, "file-secret\n");
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[services.mail]
listen = "127.0.0.1:9000"
auth_token_env = "PHI_API_TOKEN"

[mail.sources.us-line]
type = "webhook"
country = "US"
phone_number = "+12025550123"
token_env = "PHI_US_TOKEN"

[mail.sources.cn-line]
type = "webhook"
country = "cn"
phone_number = "+8613800138000"
token_file = "virtual.token"
device_id = "line-1"
`,
    );
    const config = loadConfig({
      configPath,
      env: {
        HOME: dir,
        PHI_API_TOKEN: "api-secret",
        PHI_US_TOKEN: "us-secret",
      },
    });
    expect(config.mail.listen).toEqual({ host: "127.0.0.1", port: 9000 });
    expect(config.mail.authToken).toBe("api-secret");
    expect(config.mail.sources).toEqual([
      {
        name: "us-line",
        type: "webhook",
        country: "US",
        phoneNumber: "+12025550123",
        token: "us-secret",
        deviceId: undefined,
        simSlot: undefined,
        carrier: undefined,
      },
      {
        name: "cn-line",
        type: "webhook",
        country: "CN",
        phoneNumber: "+8613800138000",
        token: "file-secret",
        deviceId: "line-1",
        simSlot: undefined,
        carrier: undefined,
      },
    ]);
  });

  test("rejects missing secrets, invalid countries and non-loopback without token", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[mail.sources.us-line]
type = "webhook"
country = "US"
phone_number = "+12025550123"
token_env = "MISSING_TOKEN"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("MISSING_TOKEN");

    writeFileSync(
      configPath,
      `
[mail.sources.bad]
type = "webhook"
country = "ZZ"
phone_number = "123"
token_env = "TOKEN"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, TOKEN: "x" } })).toThrow("country");

    writeFileSync(
      configPath,
      `
[services.mail]
listen = "0.0.0.0:8787"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("loopback");
  });

  test("parses IMAP accounts with secret modes and validates fields", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(path.join(dir, "gmail.pass"), "app-password\n");
    writeFileSync(
      configPath,
      `
[services.mail]
listen = "0.0.0.0:8787"
auth_token_env = "PHI_API_TOKEN"

[mail.sources.us-line]
country = "US"
phone_number = "+12025550123"
token_env = "PHI_US_TOKEN"

[mail.accounts.gmail]
host = "imap.gmail.com"
username = "me@gmail.com"
password_file = "gmail.pass"
maildir = "gmail"
folders = ["INBOX", "[Gmail]/All Mail"]
poll_interval_seconds = 30

[mail.accounts.disabled]
host = "imap.example.com"
username = "x"
password_env = "OTHER_PASSWORD"
enabled = false
`,
    );
    const accountsOnly = loadConfig({ configPath, resolveSecrets: "accounts", env: { HOME: dir } });
    expect(accountsOnly.mail.accounts).toEqual([
      {
        name: "gmail",
        type: "imap",
        host: "imap.gmail.com",
        port: 993,
        tls: true,
        username: "me@gmail.com",
        password: "app-password",
        folderPrefix: "gmail",
        folders: ["INBOX", "[Gmail]/All Mail"],
        pollIntervalSeconds: 30,
      },
    ]);
    expect(accountsOnly.mail.sources[0]?.token).toBe("");
    expect(accountsOnly.mail.authToken).toBeUndefined();

    const noSecrets = loadConfig({ configPath, resolveSecrets: false, env: { HOME: dir } });
    expect(noSecrets.mail.accounts[0]?.password).toBe("");
    expect(() =>
      loadConfig({
        configPath,
        env: { HOME: dir, PHI_US_TOKEN: "token", PHI_API_TOKEN: "api" },
      }),
    ).not.toThrow();
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("PHI_API_TOKEN");

    writeFileSync(
      configPath,
      `
[mail.accounts.bad]
host = "imap.example.com"
username = "x"
password_env = "PASS"
maildir = "../escape"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, PASS: "secret" } })).toThrow(
      "folder_prefix",
    );

    writeFileSync(
      configPath,
      `
[mail.accounts.bad]
host = "imap.example.com"
username = "x"
password_env = "PASS"
poll_interval_seconds = 1
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, PASS: "secret" } })).toThrow(
      "poll_interval_seconds",
    );

    writeFileSync(
      configPath,
      `
[mail.accounts.bad]
host = "imap.example.com"
username = "x"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "password_env or password_file",
    );
  });

  test("reads env secrets from .env next to config when process env is unset", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[services.mail]
auth_token_env = "PHI_API_TOKEN"

[mail.sources.us-line]
country = "US"
phone_number = "+12025550123"
token_env = "PHI_US_TOKEN"

[mail.accounts.gmail]
host = "imap.gmail.com"
username = "me@gmail.com"
password_env = "PHI_GMAIL_PASSWORD"
`,
    );
    writeFileSync(
      path.join(dir, ".env"),
      [
        "# local secrets",
        "PHI_US_TOKEN=dotenv-us",
        'export PHI_API_TOKEN="api-dotenv" # inline comment',
        "PHI_GMAIL_PASSWORD='app password from dotenv'",
        "PHI_OVERRIDE_TEST=from-dotenv",
      ].join("\n"),
    );
    const config = loadConfig({
      configPath,
      env: { HOME: dir, PHI_API_TOKEN: "process-api", PHI_UNUSED: "ignored" },
    });
    expect(config.mail.authToken).toBe("process-api");
    expect(config.mail.sources[0]?.token).toBe("dotenv-us");
    expect(config.mail.accounts[0]?.password).toBe("app password from dotenv");

    const accountsOnly = loadConfig({
      configPath,
      resolveSecrets: "accounts",
      env: { HOME: dir },
    });
    expect(accountsOnly.mail.accounts[0]?.password).toBe("app password from dotenv");
    expect(accountsOnly.mail.sources[0]?.token).toBe("");

    writeFileSync(path.join(dir, ".env"), "NOT VALID LINE\n");
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(".env:1");
    writeFileSync(path.join(dir, ".env"), 'PHI_US_TOKEN="unterminated\n');
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("unterminated");
  });

  test("parses backup config and resolves target secrets from env/.env", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(path.join(dir, ".env"), "PHI_R2_KEY=dotenv-key\nPHI_R2_SECRET=dotenv-secret\n");
    writeFileSync(
      configPath,
      `
[backup]
dir = "backups"
keep = 3

[backup.targets.disk]
type = "local"
path = "/mnt/backup/phi"

[backup.targets.server]
type = "ssh"
host = "backup@example.com"
path = "/srv/backups/phi"

[backup.targets.r2]
type = "s3"
endpoint = "https://account.r2.cloudflarestorage.com/"
bucket = "phi-backups"
region = "auto"
prefix = "phi"
access_key_id_env = "PHI_R2_KEY"
secret_access_key_env = "PHI_R2_SECRET"
`,
    );
    const noSecrets = loadConfig({ configPath, resolveSecrets: false, env: { HOME: dir } });
    expect(noSecrets.backup.dir).toBe(path.join(dir, "backups"));
    expect(noSecrets.backup.keep).toBe(3);
    expect(noSecrets.backup.targets).toHaveLength(3);
    expect(noSecrets.backup.targets.find((t) => t.name === "r2")).toMatchObject({
      type: "s3",
      endpoint: "https://account.r2.cloudflarestorage.com",
      bucket: "phi-backups",
      prefix: "phi",
      accessKeyId: undefined,
      accessKeyIdConfigured: true,
      secretAccessKeyConfigured: true,
    });

    const resolved = loadConfig({ configPath, resolveSecrets: "backup", env: { HOME: dir } });
    expect(resolved.backup.targets.find((t) => t.name === "r2")).toMatchObject({
      accessKeyId: "dotenv-key",
      secretAccessKey: "dotenv-secret",
    });

    writeFileSync(
      configPath,
      `
[backup.targets.bad]
type = "s3"
endpoint = "https://example.com"
bucket = "b"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("access_key_id_env/file");
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "secret_access_key_env/file",
    );
  });

  test("parses proxy model, resolves node secrets and validates references", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      path.join(dir, ".env"),
      "PHI_NODE_PASS=node-pass\nPHI_NODE_UUID=node-uuid\nPHI_API_SECRET=api-secret\n",
    );
    writeFileSync(
      configPath,
      `
[proxy]
final = "proxy"

[proxy.inbound]
listen = "127.0.0.1"
mixed_port = 2080
allow_lan = false

[proxy.nodes.ss]
type = "shadowsocks"
server = "ss.example.com"
port = 8388
method = "aes-256-gcm"
password_env = "PHI_NODE_PASS"

[proxy.nodes.vmess]
type = "vmess"
server = "vmess.example.com"
port = 443
uuid_env = "PHI_NODE_UUID"
alter_id = 0
security = "auto"
network = "ws"
path = "/ws"
tls = true
sni = "vmess.example.com"

[proxy.groups.proxy]
type = "url-test"
proxies = ["ss", "vmess", "direct"]
url = "http://www.gstatic.com/generate_204"
interval = 120

[[proxy.rules]]
type = "domain_suffix"
values = ["example.com"]
outbound = "proxy"

[proxy.engines.singbox]
binary = "/usr/bin/sing-box"
api_port = 9090
api_secret_env = "PHI_API_SECRET"

[proxy.engines.clash]
enabled = false
`,
    );
    const noSecrets = loadConfig({ configPath, resolveSecrets: false, env: { HOME: dir } });
    expect(noSecrets.proxy.final).toBe("proxy");
    expect(noSecrets.proxy.inbound).toEqual({
      listen: "127.0.0.1",
      mixedPort: 2080,
      socksPort: undefined,
      httpPort: undefined,
      allowLan: false,
      tun: false,
    });
    expect(noSecrets.proxy.nodes.map((n) => n.name)).toEqual(["ss", "vmess"]);
    expect(noSecrets.proxy.nodes[0]?.password).toBeUndefined();
    expect(noSecrets.proxy.nodes[1]?.uuid).toBeUndefined();
    expect(noSecrets.proxy.engines).toEqual([
      {
        name: "singbox",
        enabled: true,
        binary: "/usr/bin/sing-box",
        apiPort: 9090,
        apiSecret: undefined,
        apiSecretConfigured: true,
      },
    ]);

    const resolved = loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } });
    expect(resolved.proxy.nodes[0]?.password).toBe("node-pass");
    expect(resolved.proxy.nodes[1]).toMatchObject({
      uuid: "node-uuid",
      transport: { type: "ws", path: "/ws" },
      tls: { enabled: true, serverName: "vmess.example.com", insecure: false },
      security: "auto",
      alterId: 0,
    });
    expect(resolved.proxy.engines[0]?.apiSecret).toBe("api-secret");
    expect(resolved.proxy.groups[0]).toMatchObject({
      name: "proxy",
      type: "url-test",
      interval: 120,
    });
    expect(resolved.proxy.rules).toEqual([
      { type: "domain_suffix", values: ["example.com"], outbound: "proxy" },
    ]);

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "vmess"
server = "a.example.com"
port = 443

[proxy.groups.a]
type = "select"
proxies = ["a"]
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "uuid_env or proxy.nodes.a.uuid_file",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080

[proxy.groups.g]
type = "select"
proxies = ["missing"]
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("unknown outbound");

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080

[proxy.groups.g1]
type = "select"
proxies = ["g2"]

[proxy.groups.g2]
type = "select"
proxies = ["g1"]
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("cycle");

    writeFileSync(
      configPath,
      `
[proxy.engines.xray]
api_port = 9090
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "api_port is not supported",
    );
  });

  test("parses structured tls/transport fields, reality and shadowsocks plugins", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[proxy.nodes.reality]
type = "vless"
server = "vless.example.com"
port = 443
uuid_env = "VLESS_UUID"
flow = "xtls-rprx-vision"
tls = { enabled = true, server_name = "cdn.example.com", insecure = false, alpn = ["h2", "http/1.1"], fingerprint = "chrome", reality = { public_key = "pub-key", short_id = "abcd", spider_x = "/" } }
transport = { type = "grpc", service_name = "svc" }

[proxy.nodes.ws]
type = "vmess"
server = "ws.example.com"
port = 443
uuid_env = "VLESS_UUID"
transport = { type = "ws", path = "/ws", host = "front.example.com", headers = { "User-Agent" = "phi" } }

[proxy.nodes.ss]
type = "shadowsocks"
server = "ss.example.com"
port = 8388
method = "aes-256-gcm"
password_env = "SS_PASS"
plugin = "obfs-local"
plugin_opts = "obfs=http;obfs-host=example.com"
`,
    );
    const config = loadConfig({
      configPath,
      resolveSecrets: "proxy",
      env: { HOME: dir, VLESS_UUID: "uuid", SS_PASS: "pass" },
    });
    expect(config.proxy.nodes[0]).toMatchObject({
      name: "reality",
      transport: { type: "grpc", serviceName: "svc" },
      tls: {
        enabled: true,
        serverName: "cdn.example.com",
        insecure: false,
        alpn: ["h2", "http/1.1"],
        fingerprint: "chrome",
        reality: { publicKey: "pub-key", shortId: "abcd", spiderX: "/" },
      },
    });
    expect(config.proxy.nodes[1]).toMatchObject({
      transport: {
        type: "ws",
        path: "/ws",
        host: "front.example.com",
        headers: { "User-Agent": "phi" },
      },
      tls: { enabled: false, insecure: false },
    });
    expect(config.proxy.nodes[2]).toMatchObject({
      plugin: "obfs-local",
      pluginOpts: "obfs=http;obfs-host=example.com",
    });

    writeFileSync(
      configPath,
      `
[proxy.nodes.bad]
type = "vless"
server = "a.example.com"
port = 443
uuid_env = "VLESS_UUID"
network = "ws"
transport = { type = "ws", path = "/" }
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, VLESS_UUID: "uuid" } })).toThrow(
      "not both",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.bad]
type = "vless"
server = "a.example.com"
port = 443
uuid_env = "VLESS_UUID"
tls = { enabled = false, reality = { public_key = "pub" } }
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, VLESS_UUID: "uuid" } })).toThrow(
      "require tls enabled",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.bad]
type = "trojan"
server = "a.example.com"
port = 443
password_env = "SS_PASS"
tls = { reality = { public_key = "pub" } }
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, SS_PASS: "pass" } })).toThrow(
      "only valid for vless",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.bad]
type = "socks"
server = "a.example.com"
port = 1080
transport = { type = "ws", path = "/" }
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "only valid for vmess/vless/trojan",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.bad]
type = "shadowsocks"
server = "a.example.com"
port = 8388
method = "aes-256-gcm"
password_env = "SS_PASS"
plugin_opts = "obfs=http"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, SS_PASS: "pass" } })).toThrow(
      "requires plugin",
    );
  });

  test("merges subscription snapshots and validates collisions", () => {
    const dir = tempDir();
    const stateHome = path.join(dir, "state");
    const stateDir = path.join(stateHome, "phi");
    const subscriptionsDir = path.join(stateDir, "subscriptions");
    mkdirSync(subscriptionsDir, { recursive: true });
    const digest = "a".repeat(64);
    writeFileSync(
      path.join(subscriptionsDir, "airport.json"),
      JSON.stringify({
        version: 1,
        name: "airport",
        updatedAt: "2026-01-01T00:00:00.000Z",
        nodes: [
          {
            name: "hk",
            type: "socks",
            server: "hk.example.com",
            port: 1080,
            alterId: 0,
            security: "auto",
            transport: { type: "tcp" },
            tls: { enabled: false, insecure: false },
            addresses: [],
          },
        ],
        groups: [
          {
            name: "auto",
            type: "select",
            proxies: ["hk", "direct"],
            url: "http://www.gstatic.com/generate_204",
            interval: 300,
          },
        ],
        rules: [{ type: "domain_suffix", values: ["example.com"], outbound: "auto" }],
        warnings: [],
      }),
    );
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[proxy]
final = "auto"

[proxy.nodes.local]
type = "socks"
server = "local.example.com"
port = 1080

[[proxy.rules]]
type = "domain"
values = ["local.example.com"]
outbound = "direct"

[proxy.subscriptions.airport]
url_env = "SUB_URL"
refresh_interval = 600
user_agent = "TestAgent"
import_rules = true
`,
    );
    const noSecrets = loadConfig({
      configPath,
      resolveSecrets: false,
      env: { HOME: dir, XDG_STATE_HOME: stateHome },
    });
    expect(noSecrets.proxy.subscriptions).toEqual([
      {
        name: "airport",
        url: undefined,
        urlConfigured: true,
        refreshInterval: 600,
        userAgent: "TestAgent",
        enabled: true,
        importRules: true,
      },
    ]);
    expect(noSecrets.proxy.nodes.map((node) => node.name)).toEqual(["local", "hk"]);
    expect(noSecrets.proxy.groups.map((group) => group.name)).toEqual(["auto"]);
    expect(noSecrets.proxy.rules).toEqual([
      { type: "domain", values: ["local.example.com"], outbound: "direct" },
      { type: "domain_suffix", values: ["example.com"], outbound: "auto" },
    ]);
    expect(noSecrets.proxy.final).toBe("auto");

    const resolved = loadConfig({
      configPath,
      resolveSecrets: "proxy",
      env: { HOME: dir, XDG_STATE_HOME: stateHome, SUB_URL: `https://example.com/${digest}` },
    });
    expect(resolved.proxy.subscriptions[0]?.url).toBe(`https://example.com/${digest}`);

    writeFileSync(
      configPath,
      `
[proxy.nodes.hk]
type = "socks"
server = "local.example.com"
port = 1080

[proxy.subscriptions.airport]
url = "https://example.com/sub"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, XDG_STATE_HOME: stateHome } })).toThrow(
      "conflicts with another node",
    );

    writeFileSync(
      configPath,
      `
[proxy.subscriptions.bad]
url = "https://example.com/sub"
enabled = false
`,
    );
    const disabled = loadConfig({
      configPath,
      env: { HOME: dir, XDG_STATE_HOME: stateHome },
    });
    expect(disabled.proxy.nodes).toEqual([]);
    expect(disabled.proxy.subscriptions[0]?.enabled).toBe(false);

    writeFileSync(
      configPath,
      `
[proxy.subscriptions.bad]
url = "https://example.com/sub"
url_env = "SUB_URL"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir, XDG_STATE_HOME: stateHome } })).toThrow(
      "set only one",
    );
  });

  test("validates chained proxy dialers and cycles", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[proxy.nodes.front]
type = "socks"
server = "front.example.com"
port = 1080

[proxy.nodes.exit]
type = "vless"
server = "exit.example.com"
port = 443
uuid_env = "UUID"
dialer = "front"
`,
    );
    const config = loadConfig({
      configPath,
      resolveSecrets: "proxy",
      env: { HOME: dir, UUID: "uuid" },
    });
    expect(config.proxy.nodes.find((node) => node.name === "exit")?.dialer).toBe("front");

    writeFileSync(
      configPath,
      `
[proxy.nodes.exit]
type = "socks"
server = "exit.example.com"
port = 1080
dialer = "missing"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "dialer references unknown outbound",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080
dialer = "b"

[proxy.nodes.b]
type = "socks"
server = "b.example.com"
port = 1080
dialer = "a"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("cycle");

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080
dialer = "g"

[proxy.groups.g]
type = "select"
proxies = ["a"]
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("cycle");

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080
dialer = "a"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("itself");

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080
dialer = "direct"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("proxy node or group");
  });

  test("parses rule sets, reject rules and validates rule references", () => {
    const dir = tempDir();
    const localRules = path.join(dir, "rules.source");
    writeFileSync(localRules, "{}");
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080

[proxy.rule_sets.ads]
url = "https://example.com/ads.srs"
format = "binary"
detour = "direct"

[proxy.rule_sets.local]
path = "rules.source"
format = "source"
behavior = "classical"
interval = 600

[[proxy.rules]]
type = "geosite"
values = ["cn"]
outbound = "direct"

[[proxy.rules]]
type = "rule_set"
values = ["ads"]
outbound = "reject"
`,
    );
    const config = loadConfig({ configPath, env: { HOME: dir } });
    expect(config.proxy.ruleSets).toEqual([
      {
        name: "ads",
        url: "https://example.com/ads.srs",
        format: "binary",
        interval: 86400,
        detour: "direct",
      },
      {
        name: "local",
        path: localRules,
        format: "source",
        behavior: "classical",
        interval: 600,
      },
    ]);
    expect(config.proxy.rules).toEqual([
      { type: "geosite", values: ["cn"], outbound: "direct" },
      { type: "rule_set", values: ["ads"], outbound: "reject" },
    ]);

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080

[[proxy.rules]]
type = "rule_set"
values = ["missing"]
outbound = "direct"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("unknown rule_set");

    writeFileSync(
      configPath,
      `
[proxy.rule_sets.bad]
url = "https://example.com/r.srs"
path = "rules.source"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("exactly one");

    writeFileSync(
      configPath,
      `
[proxy.rule_sets.bad]
path = "missing.source"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("path not found");

    writeFileSync(
      configPath,
      `
[proxy.rule_sets.bad]
url = "https://example.com/r.srs"
format = "weird"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("format");

    writeFileSync(
      configPath,
      `
[proxy.rule_sets.bad]
url = "https://example.com/r.srs"
detour = "missing"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "detour references unknown",
    );
  });

  test("parses proxy DNS config and validates detour and fake-IP fields", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080

[proxy.groups.proxy]
type = "select"
proxies = ["a"]

[proxy.dns]
servers = ["https://1.1.1.1/dns-query", "tls://8.8.8.8"]
strategy = "prefer_ipv4"
detour = "proxy"
leak_protection = true

[proxy.dns.fake_ip]
enabled = true
range = "198.18.0.0/15"
range6 = "fc00::/18"
filter = ["*.lan"]
`,
    );
    const config = loadConfig({ configPath, env: { HOME: dir } });
    expect(config.proxy.dns).toEqual({
      servers: ["https://1.1.1.1/dns-query", "tls://8.8.8.8"],
      strategy: "prefer_ipv4",
      detour: "proxy",
      leakProtection: true,
      fakeIp: {
        enabled: true,
        range: "198.18.0.0/15",
        range6: "fc00::/18",
        filter: ["*.lan"],
      },
    });

    writeFileSync(
      configPath,
      `
[proxy.nodes.a]
type = "socks"
server = "a.example.com"
port = 1080

[proxy.dns]
servers = ["1.1.1.1"]
detour = "missing"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "dns.detour references unknown outbound",
    );

    writeFileSync(
      configPath,
      `
[proxy.dns]
servers = []
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow(
      "servers must not be empty",
    );
  });

  test("parses AnyTLS, Hysteria2 and TUIC nodes with validation", () => {
    const dir = tempDir();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      path.join(dir, ".env"),
      "ANY_PASS=any-pass\nHY2_PASS=hy2-pass\nOBFS_PASS=obfs-pass\nTUIC_UUID=tuic-uuid\nTUIC_PASS=tuic-pass\n",
    );
    writeFileSync(
      configPath,
      `
[proxy.nodes.anytls]
type = "anytls"
server = "anytls.example.com"
port = 443
password_env = "ANY_PASS"
tls = { server_name = "anytls.example.com", alpn = ["h2"], fingerprint = "chrome" }

[proxy.nodes.hy2]
type = "hysteria2"
server = "hy2.example.com"
port = 8443
password_env = "HY2_PASS"
up_mbps = 30
down_mbps = 200
obfs = "salamander"
obfs_password_env = "OBFS_PASS"
tls = { server_name = "hy2.example.com", insecure = true }

[proxy.nodes.tuic]
type = "tuic"
server = "tuic.example.com"
port = 8443
uuid_env = "TUIC_UUID"
password_env = "TUIC_PASS"
congestion_control = "bbr"
udp_relay_mode = "quic"
tls = { server_name = "tuic.example.com", alpn = ["h3"] }
`,
    );
    const config = loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } });
    expect(config.proxy.nodes[0]).toMatchObject({
      type: "anytls",
      password: "any-pass",
      tls: {
        enabled: true,
        serverName: "anytls.example.com",
        alpn: ["h2"],
        fingerprint: "chrome",
      },
    });
    expect(config.proxy.nodes[1]).toMatchObject({
      type: "hysteria2",
      password: "hy2-pass",
      upMbps: 30,
      downMbps: 200,
      obfs: "salamander",
      obfsPassword: "obfs-pass",
      tls: { enabled: true, serverName: "hy2.example.com", insecure: true },
    });
    expect(config.proxy.nodes[2]).toMatchObject({
      type: "tuic",
      uuid: "tuic-uuid",
      password: "tuic-pass",
      congestionControl: "bbr",
      udpRelayMode: "quic",
      tls: { enabled: true, serverName: "tuic.example.com", alpn: ["h3"] },
    });

    writeFileSync(
      configPath,
      `
[proxy.nodes.hy2]
type = "hysteria2"
server = "hy.example.com"
port = 443
password_env = "HY2_PASS"
obfs = "salamander"
`,
    );
    expect(() => loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } })).toThrow(
      "obfs_password_env",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.hy2]
type = "hysteria2"
server = "hy.example.com"
port = 443
password_env = "HY2_PASS"
obfs = "salamander"
obfs_password_env = "OBFS_PASS"
tls = { fingerprint = "chrome" }
`,
    );
    expect(() => loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } })).toThrow(
      "fingerprint is not supported",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.tuic]
type = "tuic"
server = "tuic.example.com"
port = 8443
password_env = "TUIC_PASS"
`,
    );
    expect(() => loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } })).toThrow(
      "uuid_env or proxy.nodes.tuic.uuid_file",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.anytls]
type = "anytls"
server = "anytls.example.com"
port = 443
password_env = "ANY_PASS"
tls = false
`,
    );
    expect(() => loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } })).toThrow(
      "tls must be enabled",
    );

    writeFileSync(
      configPath,
      `
[proxy.nodes.anytls]
type = "anytls"
server = "anytls.example.com"
port = 443
password_env = "ANY_PASS"
up_mbps = 10
`,
    );
    expect(() => loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } })).toThrow(
      "only valid for hysteria2",
    );
  });

  test("parses wireguard nodes and openvpn profile engine", () => {
    const dir = tempDir();
    const profile = path.join(dir, "provider.ovpn");
    writeFileSync(profile, "client\ndev tun\nremote vpn.example.com 1194\n");
    writeFileSync(path.join(dir, ".env"), "WG_PRIVATE=priv\nWG_PEER=peer\nWG_PSK=psk\n");
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[proxy.nodes.wg]
type = "wireguard"
server = "wg.example.com"
port = 51820
private_key_env = "WG_PRIVATE"
peer_public_key_env = "WG_PEER"
pre_shared_key_env = "WG_PSK"
addresses = ["10.0.0.2/32", "fd00::2/128"]
mtu = 1420
reserved = [1, 2, 3]

[proxy.engines.openvpn]
config_file = "provider.ovpn"
`,
    );
    const config = loadConfig({ configPath, resolveSecrets: "proxy", env: { HOME: dir } });
    expect(config.proxy.nodes[0]).toMatchObject({
      name: "wg",
      type: "wireguard",
      privateKey: "priv",
      peerPublicKey: "peer",
      preSharedKey: "psk",
      addresses: ["10.0.0.2/32", "fd00::2/128"],
      mtu: 1420,
      reserved: [1, 2, 3],
    });
    expect(config.proxy.engines).toEqual([
      {
        name: "openvpn",
        enabled: true,
        binary: "openvpn",
        apiPort: undefined,
        apiSecret: undefined,
        apiSecretConfigured: false,
        configFile: profile,
      },
    ]);

    writeFileSync(
      configPath,
      `
[proxy.nodes.wg]
type = "wireguard"
server = "wg.example.com"
port = 51820
private_key_env = "WG_PRIVATE"
peer_public_key_env = "WG_PEER"
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("addresses");
    writeFileSync(
      configPath,
      `
[proxy.engines.openvpn]
`,
    );
    expect(() => loadConfig({ configPath, env: { HOME: dir } })).toThrow("config_file is required");
  });

  test("parses listen addresses", () => {
    expect(parseListenAddress("127.0.0.1:8787")).toEqual({ host: "127.0.0.1", port: 8787 });
    expect(parseListenAddress("[::1]:8080")).toEqual({ host: "::1", port: 8080 });
    expect(() => parseListenAddress("localhost")).toThrow();
  });
});

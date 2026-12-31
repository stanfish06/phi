import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const cliEntry = path.resolve(import.meta.dir, "index.ts");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function runCli(
  args: string[],
  env: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, cliEntry, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function freePort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
  const port = server.port;
  server.stop(true);
  if (!port) throw new Error("no port");
  return port;
}

function writeFakeEngine(dir: string): string {
  const script = path.join(dir, "fake-engine.ts");
  writeFileSync(
    script,
    `#!${process.execPath}
const args = process.argv.slice(2);
const validate = args[0] === "check" || args[0] === "validate" || args[0] === "-t" || args.includes("-test") || args.includes("--test-crypto");
if (validate) {
  if (process.env.FAKE_ENGINE_VALIDATE_FAIL) {
    console.error("bad config");
    process.exit(1);
  }
  process.exit(0);
}
if (process.env.FAKE_ENGINE_RUN_FAIL) process.exit(2);
if (process.env.FAKE_ENGINE_API_PORT) {
  Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.env.FAKE_ENGINE_API_PORT),
    fetch(request) {
      const expected = process.env.FAKE_ENGINE_API_SECRET;
      if (expected && request.headers.get("authorization") !== "Bearer " + expected) {
        return new Response("unauthorized", { status: 401 });
      }
      const url = new URL(request.url);
      if (url.pathname.startsWith("/proxies/") && url.pathname.endsWith("/delay")) {
        if (!url.searchParams.get("url") || !url.searchParams.get("timeout")) {
          return new Response("missing delay parameters", { status: 400 });
        }
        const name = decodeURIComponent(
          url.pathname.slice("/proxies/".length, -"/delay".length),
        );
        if (process.env.FAKE_ENGINE_DELAY_FAIL === name) {
          return Response.json({ message: "timeout" }, { status: 408 });
        }
        return Response.json({ delay: name === "local" ? 42 : 7 });
      }
      return Response.json({ version: "fake" });
    },
  });
}
setInterval(() => {}, 1000);
`,
  );
  chmodSync(script, 0o755);
  return script;
}

function setupProxy() {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-proxy-"));
  tempDirs.push(dir);
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  const fake = writeFakeEngine(dir);
  const mailPort = freePort();
  const apiPort = freePort();
  const localPort = freePort();
  const configPath = path.join(dir, "phi.toml");
  writeFileSync(
    configPath,
    `
[services.mail]
enabled = true
listen = "127.0.0.1:${mailPort}"

[proxy]
final = "proxy"

[proxy.inbound]
listen = "127.0.0.1"
mixed_port = 2080

[proxy.nodes.local]
type = "socks"
server = "127.0.0.1"
port = ${localPort}

[proxy.groups.proxy]
type = "select"
proxies = ["local"]

[[proxy.rules]]
type = "domain_suffix"
values = ["example.com"]
outbound = "proxy"

[proxy.engines.singbox]
binary = "${fake}"
api_port = ${apiPort}
api_secret_env = "FAKE_API_SECRET"
`,
  );
  writeFileSync(path.join(dir, ".env"), "FAKE_API_SECRET=api-secret\n");
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    FAKE_ENGINE_API_PORT: String(apiPort),
    FAKE_ENGINE_API_SECRET: "api-secret",
    NO_COLOR: "1",
  };
  const cfg = ["--config", configPath];
  const stateDir = path.join(env.XDG_STATE_HOME, "phi");
  return { dir, configPath, env, cfg, mailPort, apiPort, localPort, stateDir };
}

describe("phi proxy lifecycle", () => {
  test("starts, validates, checks, stops and integrates with up/down/status", async () => {
    const { env, cfg, stateDir, apiPort } = setupProxy();
    try {
      const start = await runCli(["proxy", "start", "singbox", ...cfg], env);
      expect(start.code).toBe(0);
      expect(start.stdout).toMatch(/singbox\s+running\s+pid=\d+/);
      const configFile = path.join(stateDir, "singbox", "config.json");
      expect(existsSync(configFile)).toBe(true);
      expect(statSync(configFile).mode & 0o777).toBe(0o600);
      const rendered = JSON.parse(readFileSync(configFile, "utf8")) as {
        inbounds: unknown[];
        experimental: { clash_api: { external_controller: string; secret: string } };
      };
      expect(rendered.inbounds).toHaveLength(1);
      expect(rendered.experimental.clash_api).toEqual({
        external_controller: `127.0.0.1:${apiPort}`,
        secret: "api-secret",
      });

      const again = await runCli(["proxy", "start", "singbox", ...cfg], env);
      expect(again.code).toBe(0);
      expect(again.stdout).toContain("already running");

      const check = await runCli(["proxy", "check", "singbox", ...cfg], env);
      expect(check.code).toBe(0);
      expect(check.stdout).toMatch(/singbox\s+running/);

      const status = await runCli(["status", "--json", ...cfg], env);
      expect(status.code).toBe(0);
      const parsedStatus = JSON.parse(status.stdout) as Array<{
        name: string;
        state: string;
      }>;
      expect(parsedStatus).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "singbox", state: "running" })]),
      );

      const stop = await runCli(["proxy", "stop", "singbox", ...cfg], env);
      expect(stop.code).toBe(0);
      expect(stop.stdout).toMatch(/singbox\s+stopped/);
      const checkStopped = await runCli(["proxy", "check", "singbox", ...cfg], env);
      expect(checkStopped.code).toBe(1);
      expect(checkStopped.stdout).toMatch(/singbox\s+stopped/);

      const upProxy = await runCli(["up", "proxy", ...cfg], env);
      expect(upProxy.code).toBe(0);
      expect(upProxy.stdout).toMatch(/singbox\s+running/);
      expect(upProxy.stdout).not.toContain("messages");
      const downProxy = await runCli(["down", "proxy", ...cfg], env);
      expect(downProxy.code).toBe(0);
      expect(downProxy.stdout).toMatch(/singbox\s+stopped/);

      const upAll = await runCli(["up", "all", ...cfg], env);
      expect(upAll.code).toBe(0);
      expect(upAll.stdout).toMatch(/messages\s+running/);
      expect(upAll.stdout).toMatch(/singbox\s+running/);
      const statusAll = await runCli(["status", "--json", ...cfg], env);
      const allStatuses = JSON.parse(statusAll.stdout) as Array<{ name: string; state: string }>;
      expect(allStatuses.find((item) => item.name === "messages")?.state).toBe("running");
      expect(allStatuses.find((item) => item.name === "singbox")?.state).toBe("running");
      const downAll = await runCli(["down", "all", ...cfg], env);
      expect(downAll.code).toBe(0);
      expect(downAll.stdout).toMatch(/messages\s+stopped/);
      expect(downAll.stdout).toMatch(/singbox\s+stopped/);
    } finally {
      await runCli(["down", "all", ...cfg], env);
    }
  }, 20000);

  test("validation failure leaves no config, pid or running process", async () => {
    const { env, cfg, stateDir } = setupProxy();
    const failed = await runCli(["proxy", "start", "singbox", ...cfg], {
      ...env,
      FAKE_ENGINE_VALIDATE_FAIL: "1",
    });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("validation failed");
    expect(failed.stderr).toContain("bad config");
    expect(existsSync(path.join(stateDir, "singbox", "config.json"))).toBe(false);
    expect(existsSync(path.join(stateDir, "singbox", "engine.pid"))).toBe(false);
  });

  test("adds, updates, lists and removes proxy subscriptions", async () => {
    const { env, cfg, configPath, stateDir } = setupProxy();
    const yaml = `proxies:
  - name: HK
    type: socks5
    server: 127.0.0.1
    port: 1080
proxy-groups:
  - name: Auto
    type: select
    proxies: [HK, DIRECT]
rules:
  - DOMAIN-SUFFIX,example.org,Auto
`;
    let status = 200;
    let body = yaml;
    let seenUserAgent = "";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        seenUserAgent = request.headers.get("user-agent") ?? "";
        return new Response(status === 200 ? body : "upstream error", { status });
      },
    });
    const url = `http://127.0.0.1:${server.port}/sub?token=secret123`;
    try {
      const added = await runCli(
        [
          "proxy",
          "subscription",
          "add",
          "airport",
          url,
          "--refresh-interval",
          "600",
          "--user-agent",
          "PhiTest/1",
          "--config",
          configPath,
        ],
        env,
      );
      expect(added.code).toBe(0);
      expect(added.stdout).toContain("added subscription airport");
      const configText = readFileSync(configPath, "utf8");
      expect(configText).toContain("[proxy.subscriptions.airport]");
      expect(configText).not.toContain("secret123");
      expect(configText).toContain('url_file = "subscriptions/airport.url"');
      const urlFile = path.join(path.dirname(configPath), "subscriptions", "airport.url");
      expect(statSync(urlFile).mode & 0o777).toBe(0o600);
      expect(readFileSync(urlFile, "utf8")).toContain("secret123");

      const missing = await runCli(["proxy", "subscription", "add", "airport", url, ...cfg], env);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain("already configured");

      const listBefore = await runCli(["proxy", "subscription", "list", ...cfg], env);
      expect(listBefore.code).toBe(0);
      expect(listBefore.stdout).toContain("airport");
      expect(listBefore.stdout).not.toContain("secret123");

      const update = await runCli(["proxy", "subscription", "update", ...cfg], env);
      expect(update.code).toBe(0);
      expect(update.stdout).toContain("airport: updated nodes=1 groups=1 rules=1");
      expect(seenUserAgent).toBe("PhiTest/1");
      const snapshotPath = path.join(stateDir, "subscriptions", "airport.json");
      expect(statSync(snapshotPath).mode & 0o777).toBe(0o600);
      expect(existsSync(path.join(stateDir, "subscriptions", "airport.raw"))).toBe(true);

      const listAfter = await runCli(["proxy", "subscription", "list", "--json", ...cfg], env);
      expect(listAfter.code).toBe(0);
      const listed = JSON.parse(listAfter.stdout) as Array<Record<string, unknown>>;
      expect(listed[0]).toMatchObject({
        name: "airport",
        enabled: true,
        refreshInterval: 600,
        userAgent: "PhiTest/1",
        importRules: true,
        nodes: 1,
        groups: 1,
        rules: 1,
        lastError: null,
      });
      expect(listAfter.stdout).not.toContain("secret123");

      const start = await runCli(["proxy", "start", "singbox", ...cfg], env);
      expect(start.code).toBe(0);
      const rendered = JSON.parse(
        readFileSync(path.join(stateDir, "singbox", "config.json"), "utf8"),
      ) as {
        outbounds: Array<{ tag?: string; type?: string }>;
        route: { rules: Array<{ domain_suffix?: string[]; outbound?: string }> };
      };
      expect(rendered.outbounds.some((item) => item.tag === "HK")).toBe(true);
      expect(
        rendered.outbounds.some((item) => item.tag === "Auto" && item.type === "selector"),
      ).toBe(true);
      expect(rendered.route.rules).toContainEqual({
        domain_suffix: ["example.org"],
        outbound: "Auto",
      });
      await runCli(["proxy", "stop", "singbox", ...cfg], env);

      status = 500;
      const failed = await runCli(["proxy", "subscription", "update", ...cfg], env);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toContain("airport: failed: HTTP 500");
      const listFailed = await runCli(["proxy", "subscription", "list", "--json", ...cfg], env);
      const failedItems = JSON.parse(listFailed.stdout) as Array<Record<string, unknown>>;
      expect(failedItems[0]).toMatchObject({ nodes: 1, lastError: "HTTP 500" });

      status = 200;
      body = `socks://dXNlcjpwYXNz@socks.example.com:1080#%E9%A6%99%E6%B8%AF`;
      const recovered = await runCli(["proxy", "subscription", "update", ...cfg], env);
      expect(recovered.code).toBe(0);
      expect(recovered.stdout).toContain("nodes=1 groups=0 rules=0");
      const listRecovered = await runCli(["proxy", "subscription", "list", "--json", ...cfg], env);
      const recoveredItems = JSON.parse(listRecovered.stdout) as Array<Record<string, unknown>>;
      expect(recoveredItems[0]).toMatchObject({ nodes: 1, lastError: null });

      const removed = await runCli(["proxy", "subscription", "remove", "airport", ...cfg], env);
      expect(removed.code).toBe(0);
      expect(readFileSync(configPath, "utf8")).not.toContain("[proxy.subscriptions.airport]");
      expect(existsSync(snapshotPath)).toBe(false);
      expect(existsSync(urlFile)).toBe(false);
      const listEmpty = await runCli(["proxy", "subscription", "list", ...cfg], env);
      expect(listEmpty.stdout).toContain("(no subscriptions)");
    } finally {
      server.stop(true);
      await runCli(["down", "all", ...cfg], env);
    }
  }, 20000);

  test("tests node latency through engine API and TCP fallback", async () => {
    const { env, cfg, localPort } = setupProxy();
    let tcpServer: ReturnType<typeof createServer> | undefined;
    try {
      const notRunning = await runCli(["proxy", "test", "--engine", "singbox", ...cfg], env);
      expect(notRunning.code).toBe(1);
      expect(notRunning.stderr).toContain("stopped");

      const start = await runCli(["proxy", "start", "singbox", ...cfg], env);
      expect(start.code).toBe(0);
      const apiTest = await runCli(
        [
          "proxy",
          "test",
          "--json",
          "--url",
          "http://example.com/health",
          "--timeout",
          "1234",
          "--concurrency",
          "2",
          ...cfg,
        ],
        env,
      );
      expect(apiTest.code).toBe(0);
      expect(JSON.parse(apiTest.stdout)).toEqual([
        { name: "local", ok: true, mode: "api", delayMs: 42 },
      ]);
      const groupTest = await runCli(["proxy", "test", "proxy", ...cfg], env);
      expect(groupTest.code).toBe(0);
      expect(groupTest.stdout).toContain("local");
      expect(groupTest.stdout).toContain("42 ms");
      expect(groupTest.stdout).toContain("api");
      const unknown = await runCli(["proxy", "test", "missing", ...cfg], env);
      expect(unknown.code).toBe(1);
      expect(unknown.stderr).toContain("unknown proxy node or group");
      await runCli(["proxy", "stop", "singbox", ...cfg], env);

      const failStart = await runCli(["proxy", "start", "singbox", ...cfg], {
        ...env,
        FAKE_ENGINE_DELAY_FAIL: "local",
      });
      expect(failStart.code).toBe(0);
      const failedTest = await runCli(["proxy", "test", "--json", ...cfg], env);
      expect(failedTest.code).toBe(1);
      expect(JSON.parse(failedTest.stdout)).toEqual([
        {
          name: "local",
          ok: false,
          mode: "api",
          error: "HTTP 408: timeout",
        },
      ]);
      await runCli(["proxy", "stop", "singbox", ...cfg], env);

      tcpServer = createServer((socket) => socket.end());
      await new Promise<void>((resolve) => tcpServer?.listen(localPort, "127.0.0.1", resolve));
      const tcpTest = await runCli(["proxy", "test", "--json", ...cfg], env);
      expect(tcpTest.code).toBe(0);
      const tcpResults = JSON.parse(tcpTest.stdout) as Array<Record<string, unknown>>;
      expect(tcpResults[0]).toMatchObject({ name: "local", ok: true, mode: "tcp" });
      expect(typeof tcpResults[0]?.delayMs).toBe("number");
      const forcedTcp = await runCli(["proxy", "test", "--tcp", ...cfg], env);
      expect(forcedTcp.code).toBe(0);
      expect(forcedTcp.stdout).toContain("tcp");
    } finally {
      tcpServer?.close();
      await runCli(["down", "all", ...cfg], env);
    }
  }, 20000);

  test("generates PAC, reports LAN info and exports engine profiles", async () => {
    const { env, cfg, dir, stateDir } = setupProxy();
    try {
      const pac = await runCli(["proxy", "pac", ...cfg], env);
      expect(pac.code).toBe(0);
      expect(pac.stdout).toContain("function FindProxyForURL(url, host)");
      expect(pac.stdout).toContain("PROXY 127.0.0.1:2080");
      expect(pac.stdout).toContain("example.com");
      const pacFile = path.join(dir, "phi.pac");
      const pacSaved = await runCli(
        ["proxy", "pac", "--host", "192.168.1.10", "--port", "8888", "--output", pacFile, ...cfg],
        env,
      );
      expect(pacSaved.code).toBe(0);
      expect(readFileSync(pacFile, "utf8")).toContain("PROXY 192.168.1.10:8888");

      const lan = await runCli(["proxy", "lan", "--json", ...cfg], env);
      expect(lan.code).toBe(0);
      const lanInfo = JSON.parse(lan.stdout) as {
        allowLan: boolean;
        listen: string;
        ports: { mixedPort?: number };
      };
      expect(lanInfo.allowLan).toBe(false);
      expect(lanInfo.listen).toBe("127.0.0.1");
      expect(lanInfo.ports.mixedPort).toBe(2080);
      const lanPlain = await runCli(["proxy", "lan", ...cfg], env);
      expect(lanPlain.stdout).toContain("allow_lan: no");
      expect(lanPlain.stdout).toContain("hint:");

      const exported = await runCli(
        ["proxy", "export", "singbox", "--output", path.join(dir, "profile.json"), ...cfg],
        env,
      );
      expect(exported.code).toBe(0);
      const profilePath = path.join(dir, "profile.json");
      expect(statSync(profilePath).mode & 0o777).toBe(0o600);
      const profile = JSON.parse(readFileSync(profilePath, "utf8")) as {
        inbounds: unknown[];
        outbounds: Array<{ tag?: string }>;
      };
      expect(profile.inbounds).toHaveLength(1);
      expect(profile.outbounds.some((item) => item.tag === "local")).toBe(true);

      const defaultExport = await runCli(["proxy", "export", ...cfg], env);
      expect(defaultExport.code).toBe(0);
      expect(defaultExport.stdout).toContain('"inbounds"');
      const badExport = await runCli(["proxy", "export", "nope", ...cfg], env);
      expect(badExport.code).toBe(1);
      expect(badExport.stderr).toContain("unknown proxy engine");
      void stateDir;
    } finally {
      await runCli(["down", "all", ...cfg], env);
    }
  }, 20000);

  test("renders self-hosted server bundles and protects existing files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-server-cli-"));
    tempDirs.push(dir);
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const env = { HOME: home, NO_COLOR: "1" };
    const out = path.join(dir, "bundle");
    const first = await runCli(
      ["server", "render", "shadowsocks", "--server-address", "203.0.113.10", "--output", out],
      env,
    );
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("wrote");
    expect(existsSync(path.join(out, "config.json"))).toBe(true);
    expect(statSync(path.join(out, "client.env")).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(out, "phi-client.toml")).mode & 0o777).toBe(0o644);
    const again = await runCli(
      ["server", "render", "shadowsocks", "--server-address", "203.0.113.10", "--output", out],
      env,
    );
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("already contains");
    const forced = await runCli(
      [
        "server",
        "render",
        "shadowsocks",
        "--server-address",
        "203.0.113.10",
        "--output",
        out,
        "--force",
        "--quiet",
      ],
      env,
    );
    expect(forced.code).toBe(0);
    expect(forced.stdout).toBe("");
    const missingDomain = await runCli(
      [
        "server",
        "render",
        "vless-reality",
        "--server-address",
        "203.0.113.10",
        "--output",
        path.join(dir, "r"),
      ],
      env,
    );
    expect(missingDomain.code).toBe(1);
    expect(missingDomain.stderr).toContain("domain");
    const badTemplate = await runCli(["server", "render", "nope"], env);
    expect(badTemplate.code).toBe(1);
    expect(badTemplate.stderr).toContain("unknown server template");
  });

  test("starts an openvpn engine from a provider .ovpn profile", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-openvpn-"));
    tempDirs.push(dir);
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const fake = writeFakeEngine(dir);
    const profile = "client\ndev tun\nproto udp\nremote vpn.example.com 1194\n";
    writeFileSync(path.join(dir, "provider.ovpn"), profile);
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[proxy.engines.openvpn]
binary = "${fake}"
config_file = "provider.ovpn"
`,
    );
    const env = {
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      NO_COLOR: "1",
    };
    const cfg = ["--config", configPath];
    try {
      const start = await runCli(["proxy", "start", "openvpn", ...cfg], env);
      expect(start.code).toBe(0);
      expect(start.stdout).toMatch(/openvpn\s+running\s+pid=\d+/);
      const staged = path.join(env.XDG_STATE_HOME, "phi", "openvpn", "config.ovpn");
      expect(readFileSync(staged, "utf8")).toBe(profile);
      expect((await runCli(["proxy", "check", "openvpn", ...cfg], env)).code).toBe(0);
    } finally {
      await runCli(["proxy", "stop", "openvpn", ...cfg], env);
    }
  });
});

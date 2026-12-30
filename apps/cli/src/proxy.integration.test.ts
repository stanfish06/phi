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
port = 1080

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
  return { dir, configPath, env, cfg, mailPort, apiPort, stateDir };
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

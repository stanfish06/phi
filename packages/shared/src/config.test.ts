import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    expect(config.mail.databasePath).toBe(getPhiPaths({ HOME: dir }).databasePath);
  });

  test("parses iphone and virtual-phone sources with env and file secrets", () => {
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

[mail.sources.iphone]
type = "iphone"
country = "US"
phone_number = "+12025550123"
token_env = "PHI_IPHONE_TOKEN"

[mail.sources.virtual]
type = "virtual-phone"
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
        PHI_IPHONE_TOKEN: "iphone-secret",
      },
    });
    expect(config.mail.listen).toEqual({ host: "127.0.0.1", port: 9000 });
    expect(config.mail.authToken).toBe("api-secret");
    expect(config.mail.sources).toEqual([
      {
        name: "iphone",
        type: "iphone",
        country: "US",
        phoneNumber: "+12025550123",
        token: "iphone-secret",
        deviceId: undefined,
        simSlot: undefined,
        carrier: undefined,
      },
      {
        name: "virtual",
        type: "virtual-phone",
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
[mail.sources.iphone]
type = "iphone"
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
type = "iphone"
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

  test("parses listen addresses", () => {
    expect(parseListenAddress("127.0.0.1:8787")).toEqual({ host: "127.0.0.1", port: 8787 });
    expect(parseListenAddress("[::1]:8080")).toEqual({ host: "::1", port: 8080 });
    expect(() => parseListenAddress("localhost")).toThrow();
  });
});

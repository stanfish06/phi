import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const cliEntry = path.resolve(import.meta.dir, "index.ts");
const tempDirs: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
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

function emailFixture(subject: string, messageId: string, body: string): string {
  return [
    "From: Alice <alice@example.com>",
    "To: Me <me@example.com>",
    `Subject: ${subject}`,
    "Date: Mon, 01 Jan 2024 10:00:00 +0000",
    `Message-Id: <${messageId}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    "",
  ].join("\r\n");
}

function setupBackupConfig(options: { s3?: boolean; s3Port?: number } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-backup-"));
  tempDirs.push(dir);
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  const port = freePort();
  const configPath = path.join(dir, "phi.toml");
  const s3Block = options.s3
    ? `
[backup.targets.r2]
type = "s3"
endpoint = "http://127.0.0.1:${options.s3Port}"
bucket = "phi-backups"
region = "auto"
prefix = "backups"
access_key_id_env = "PHI_TEST_S3_KEY"
secret_access_key_env = "PHI_TEST_S3_SECRET"
`
    : "";
  writeFileSync(
    configPath,
    `
[services.mail]
enabled = true
listen = "127.0.0.1:${port}"

[backup]
dir = "backups"
keep = 2

[backup.targets.disk]
type = "local"
path = "remote-disk"
${s3Block}
`,
  );
  if (options.s3) {
    writeFileSync(
      path.join(dir, ".env"),
      "PHI_TEST_S3_KEY=test-key\nPHI_TEST_S3_SECRET=test-secret\n",
    );
  }
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    NO_COLOR: "1",
  };
  const cfg = ["--config", configPath];
  return { dir, port, configPath, env, cfg };
}

describe("phi CLI backup", () => {
  test("creates online snapshots, one-off overrides, pushes, pulls and restores", async () => {
    const { dir, env, cfg } = setupBackupConfig();
    const firstEmail = path.join(dir, "first.eml");
    writeFileSync(firstEmail, emailFixture("First message", "first@example.com", "first body"));
    const init = await runCli(
      ["email", "init", "--personal-address", "me@example.com", ...cfg],
      env,
    );
    expect(init.code).toBe(0);
    const add = await runCli(["email", "add", firstEmail, ...cfg], env);
    expect(add.code).toBe(0);

    const create = await runCli(["backup", ...cfg], env);
    expect(create.code).toBe(0);
    expect(create.stdout).toContain("created ");
    expect(create.stdout).toContain("pushed ");
    const backupDir = path.join(dir, "backups");
    const remoteDisk = path.join(dir, "remote-disk");
    const localSnapshots = readdirSync(backupDir).filter((name) => name.endsWith(".db"));
    expect(localSnapshots).toHaveLength(1);
    const firstSnapshot = path.join(backupDir, localSnapshots[0] as string);
    expect(existsSync(path.join(remoteDisk, localSnapshots[0] as string))).toBe(true);

    const listJson = await runCli(["backup", "list", "--json", ...cfg], env);
    expect(listJson.code).toBe(0);
    const listed = JSON.parse(listJson.stdout) as Array<{ name: string; size: number }>;
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe(localSnapshots[0]);
    expect(listed[0]!.size).toBeGreaterThan(0);

    const listTarget = await runCli(["backup", "list", "--target", "disk", ...cfg], env);
    expect(listTarget.code).toBe(0);
    expect(listTarget.stdout).toContain(localSnapshots[0] as string);

    // One-off backup to an exact file, local only; must not prune configured dir or push.
    const oneOff = path.join(dir, "one-off.db");
    const oneOffRun = await runCli(
      ["backup", "create", "--output", oneOff, "--no-targets", "--keep", "1", ...cfg],
      env,
    );
    expect(oneOffRun.code).toBe(0);
    expect(existsSync(oneOff)).toBe(true);
    expect(readdirSync(backupDir).filter((name) => name.endsWith(".db"))).toHaveLength(1);
    expect(readdirSync(remoteDisk)).toHaveLength(1);

    // One-off directory override with pruning.
    const altDir = path.join(dir, "alt");
    const alt1 = await runCli(
      ["backup", "create", "--dir", altDir, "--keep", "1", "--no-targets", ...cfg],
      env,
    );
    expect(alt1.code).toBe(0);
    const alt2 = await runCli(
      ["backup", "create", "--dir", altDir, "--keep", "1", "--no-targets", ...cfg],
      env,
    );
    expect(alt2.code).toBe(0);
    expect(readdirSync(altDir).filter((name) => name.endsWith(".db"))).toHaveLength(1);

    // Push latest local snapshot and pull it from target.
    const push = await runCli(["backup", "push", "--target", "disk", ...cfg], env);
    expect(push.code).toBe(0);
    expect(push.stdout).toContain("pushed");
    const pulled = path.join(dir, "pulled.db");
    const pull = await runCli(
      [
        "backup",
        "pull",
        localSnapshots[0] as string,
        "--target",
        "disk",
        "--output",
        pulled,
        ...cfg,
      ],
      env,
    );
    expect(pull.code).toBe(0);
    expect(readFileSync(pulled).equals(readFileSync(firstSnapshot))).toBe(true);

    // Online backup while daemon is running; restore is refused until stopped.
    const secondEmail = path.join(dir, "second.eml");
    writeFileSync(secondEmail, emailFixture("Second message", "second@example.com", "second body"));
    const addSecond = await runCli(["email", "add", secondEmail, ...cfg], env);
    expect(addSecond.code).toBe(0);
    expect((await runCli(["email", "info", "store", ...cfg], env)).stdout).toContain("messages: 2");
    const up = await runCli(["up", "messages", ...cfg], env);
    expect(up.code).toBe(0);
    const onlineCreate = await runCli(["backup", "create", "--no-targets", ...cfg], env);
    expect(onlineCreate.code).toBe(0);
    expect(onlineCreate.stdout).toContain("created ");
    const refused = await runCli(["backup", "restore", pulled, ...cfg], env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("mail services are running");
    await runCli(["down", "all", ...cfg], env);

    const restore = await runCli(["backup", "restore", pulled, ...cfg], env);
    expect(restore.code).toBe(0);
    expect(restore.stdout).toContain("restored");
    const afterRestore = await runCli(["email", "info", "store", ...cfg], env);
    expect(afterRestore.stdout).toContain("messages: 1");
    expect((await runCli(["email", "find", "subject:First", ...cfg], env)).stdout).toContain(
      "First",
    );
    expect((await runCli(["email", "find", "subject:Second", ...cfg], env)).stdout).toBe("");

    const prune = await runCli(["backup", "prune", "--keep", "1", ...cfg], env);
    expect(prune.code).toBe(0);
    expect(readdirSync(backupDir).filter((name) => name.endsWith(".db"))).toHaveLength(1);
    expect(existsSync(firstSnapshot)).toBe(false);
    expect(statSync(path.join(remoteDisk, localSnapshots[0] as string)).size).toBeGreaterThan(0);
  }, 20000);

  test("uploads, lists and downloads snapshots on an S3-compatible target", async () => {
    const objects = new Map<string, Buffer>();
    const requests: Array<{ method: string; path: string; auth: string | null }> = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const auth = request.headers.get("authorization");
        requests.push({ method: request.method, path: url.pathname + url.search, auth });
        if (!auth?.startsWith("AWS4-HMAC-SHA256 Credential=test-key/")) {
          return new Response("forbidden", { status: 403 });
        }
        const key = decodeURIComponent(url.pathname.slice(1));
        if (request.method === "PUT") {
          objects.set(key, Buffer.from(await request.arrayBuffer()));
          return new Response("", { status: 200 });
        }
        if (request.method === "GET" && url.searchParams.get("list-type") === "2") {
          const bucket = url.pathname.replace(/^\/+/, "");
          const prefix = `${bucket}/${url.searchParams.get("prefix") ?? ""}`;
          const keys = [...objects.keys()]
            .filter((item) => item.startsWith(prefix))
            .map((item) => item.slice(bucket.length + 1));
          const contents = keys
            .map((item) => `<Contents><Key>${item.replaceAll("&", "&amp;")}</Key></Contents>`)
            .join("");
          return new Response(
            `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>${contents}</ListBucketResult>`,
          );
        }
        if (request.method === "GET") {
          const data = objects.get(key);
          if (!data) return new Response("not found", { status: 404 });
          return new Response(new Uint8Array(data));
        }
        return new Response("method not allowed", { status: 405 });
      },
    });
    servers.push(server);
    if (!server.port) throw new Error("fake S3 server did not bind");
    const { dir, env, cfg } = setupBackupConfig({ s3: true, s3Port: server.port });
    const email = path.join(dir, "s3.eml");
    writeFileSync(email, emailFixture("S3 message", "s3@example.com", "s3 body"));
    expect((await runCli(["email", "init", ...cfg], env)).code).toBe(0);
    expect((await runCli(["email", "add", email, ...cfg], env)).code).toBe(0);

    const create = await runCli(["backup", "create", "--target", "r2", "--no-prune", ...cfg], env);
    expect(create.code).toBe(0);
    expect(create.stdout).toContain("pushed ");
    expect(create.stdout).toContain("-> r2");
    const put = requests.find((item) => item.method === "PUT");
    expect(put?.path.startsWith("/phi-backups/backups/phi-")).toBe(true);
    expect(objects.size).toBe(1);
    const [key, uploaded] = [...objects.entries()][0] as [string, Buffer];
    expect(key).toMatch(/^phi-backups\/backups\/phi-.*\.db$/);
    const filename = key.split("/").pop() as string;

    const list = await runCli(["backup", "list", "--target", "r2", "--json", ...cfg], env);
    expect(list.code).toBe(0);
    expect(JSON.parse(list.stdout)).toContain(filename);

    const pulledPath = path.join(dir, "pulled-s3.db");
    const pull = await runCli(
      ["backup", "pull", filename, "--target", "r2", "--output", pulledPath, ...cfg],
      env,
    );
    expect(pull.code).toBe(0);
    expect(readFileSync(pulledPath).equals(uploaded)).toBe(true);
  }, 20000);
});

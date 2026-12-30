import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("probe"),
  });
  const port = server.port;
  server.stop(true);
  if (port === undefined) throw new Error("probe server did not bind a port");
  return port;
}

describe("phi CLI lifecycle", () => {
  test("starts mail, ingests via webhooks, queries sqlite and stops", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-cli-"));
    tempDirs.push(dir);
    const port = freePort();
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[services.mail]
listen = "127.0.0.1:${port}"

[mail.sources.us-line]
type = "webhook"
country = "US"
phone_number = "+12025550123"
token_env = "PHI_TEST_US_TOKEN"

[mail.sources.cn-line]
type = "webhook"
country = "CN"
phone_number = "+8613800138000"
token_env = "PHI_TEST_CN_TOKEN"
`,
    );
    const env = {
      HOME: dir,
      XDG_CONFIG_HOME: path.join(dir, "config"),
      XDG_DATA_HOME: path.join(dir, "data"),
      XDG_STATE_HOME: path.join(dir, "state"),
      PHI_TEST_US_TOKEN: "us-secret",
      PHI_TEST_CN_TOKEN: "cn-secret",
    };
    const configArgs = ["--config", configPath];
    try {
      const up = await runCli(["up", "messages", ...configArgs], env);
      expect(up.code).toBe(0);
      expect(up.stdout).toMatch(/messages\s+running\s+pid=\d+/);
      expect(up.stdout).toContain(`listening http://127.0.0.1:${port}`);

      const status = await runCli(["status", ...configArgs], env);
      expect(status.code).toBe(0);
      expect(status.stdout).toMatch(
        /messages\s+running\s+pid=\d+\s+http:\/\/127\.0\.0\.1:\d+ sources=2/,
      );
      expect(status.stdout).toMatch(/email\s+stopped\s+not started/);

      const watchProc = Bun.spawn(
        [process.execPath, cliEntry, "status", "--watch", "--interval", "1", ...configArgs],
        { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" },
      );
      const reader = watchProc.stdout.getReader();
      const decoder = new TextDecoder();
      let watchOutput = "";
      const deadline = Date.now() + 3000;
      while (!watchOutput.includes("messages") && Date.now() < deadline) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ value?: undefined; done: true }>((resolve) =>
            setTimeout(() => resolve({ done: true }), 500),
          ),
        ]);
        if (chunk.value) watchOutput += decoder.decode(chunk.value, { stream: true });
        if (chunk.done) break;
      }
      watchProc.kill("SIGINT");
      await watchProc.exited;
      expect(watchOutput).toContain("messages");
      expect(watchOutput).toContain("email");
      expect(watchOutput).toMatch(/^# 20/);

      const usLine = await fetch(`http://127.0.0.1:${port}/api/hooks/sms/us-line?token=us-secret`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "cli-msg-1",
        },
        body: JSON.stringify({
          content: "Your code is 445566",
          sender: "(202) 555-0100",
          date: "2026-01-02T03:04:05Z",
        }),
      });
      expect(usLine.status).toBe(201);

      const virtual = await fetch(
        `http://127.0.0.1:${port}/api/hooks/sms/cn-line?token=cn-secret`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            MessageSid: "virt-1",
            From: "13800138001",
            Body: "银行验证码 778899",
          }).toString(),
        },
      );
      expect(virtual.status).toBe(201);

      const usQuery = await runCli(
        ["messages", "--source", "us-line", "--format", "json", ...configArgs],
        env,
      );
      expect(usQuery.code).toBe(0);
      const usBody = JSON.parse(usQuery.stdout) as { items: Array<Record<string, unknown>> };
      expect(usBody.items).toHaveLength(1);
      expect(usBody.items[0]).toMatchObject({
        source: "us-line",
        country: "US",
        body: "Your code is 445566",
      });

      const cnQuery = await runCli(
        ["messages", "--source", "cn-line", "--format", "json", ...configArgs],
        env,
      );
      expect(cnQuery.code).toBe(0);
      const cnBody = JSON.parse(cnQuery.stdout) as { items: Array<Record<string, unknown>> };
      expect(cnBody.items).toHaveLength(1);
      expect(cnBody.items[0]).toMatchObject({
        source: "cn-line",
        country: "CN",
        body: "银行验证码 778899",
      });

      const fts = await runCli(["messages", "778899", "--format", "json", ...configArgs], env);
      expect(fts.code).toBe(0);
      expect((JSON.parse(fts.stdout) as { items: unknown[] }).items).toHaveLength(1);

      const table = await runCli(["messages", "--source", "us-line", ...configArgs], env);
      expect(table.code).toBe(0);
      expect(table.stdout).toContain("received_at");
      expect(table.stdout).toContain("us-line");
      expect(table.stdout).toContain("Your code is 445566");
      const mdFile = path.join(dir, "messages.md");
      const mdExport = await runCli(
        ["messages", "--source", "us-line", "--format", "md", "--output", mdFile, ...configArgs],
        env,
      );
      expect(mdExport.code).toBe(0);
      expect(mdExport.stdout).toContain("wrote");
      expect(readFileSync(mdFile, "utf8")).toContain(
        "| id | received_at | source | country | from | body |",
      );
      expect(readFileSync(mdFile, "utf8")).toContain("Your code is 445566");

      const jsonFile = path.join(dir, "messages.json");
      const jsonExport = await runCli(
        ["messages", "--country", "CN", "--output", jsonFile, ...configArgs],
        env,
      );
      expect(jsonExport.code).toBe(0);
      expect(
        (JSON.parse(readFileSync(jsonFile, "utf8")) as { items: unknown[] }).items,
      ).toHaveLength(1);

      const txtFile = path.join(dir, "messages.txt");
      const txtExport = await runCli(
        ["messages", "--source", "us-line", "--format", "txt", "--output", txtFile, ...configArgs],
        env,
      );
      expect(txtExport.code).toBe(0);
      expect(readFileSync(txtFile, "utf8")).toContain("Your code is 445566");

      const usId = usBody.items[0]?.id as number;
      const cnId = cnBody.items[0]?.id as number;
      expect(usId).toBeNumber();
      expect(cnId).toBeNumber();

      const foundSubcommand = await runCli(
        ["messages", "find", "--source", "us-line", "--format", "json", ...configArgs],
        env,
      );
      expect(foundSubcommand.code).toBe(0);
      expect(
        (JSON.parse(foundSubcommand.stdout) as { items: Array<Record<string, unknown>> }).items[0]
          ?.body,
      ).toBe("Your code is 445566");

      const view = await runCli(["messages", "view", String(usId), ...configArgs], env);
      expect(view.code).toBe(0);
      expect(view.stdout).toContain("From: +12025550100");
      expect(view.stdout).toContain("Source: us-line (US)");
      expect(view.stdout).toContain("Your code is 445566");

      const viewJson = await runCli(
        ["messages", "view", String(usId), "--format", "json", ...configArgs],
        env,
      );
      expect(viewJson.code).toBe(0);
      expect(JSON.parse(viewJson.stdout)).toMatchObject({
        id: usId,
        source: "us-line",
        body: "Your code is 445566",
      });

      const rawView = await runCli(["messages", "view", String(usId), "--raw", ...configArgs], env);
      expect(rawView.code).toBe(0);
      expect(rawView.stdout).toContain("Your code is 445566");

      const exportedOne = path.join(dir, "message-export.json");
      const exportOne = await runCli(
        [
          "messages",
          "export",
          String(usId),
          "--format",
          "json",
          "--output",
          exportedOne,
          ...configArgs,
        ],
        env,
      );
      expect(exportOne.code).toBe(0);
      expect(JSON.parse(readFileSync(exportedOne, "utf8"))).toMatchObject({
        id: usId,
        source: "us-line",
        body: "Your code is 445566",
      });

      const exportBatchFile = path.join(dir, "batch-export.json");
      const exportBatch = await runCli(
        [
          "messages",
          "export",
          "--format",
          "json",
          "--limit",
          "2",
          "--output",
          exportBatchFile,
          ...configArgs,
        ],
        env,
      );
      expect(exportBatch.code).toBe(0);
      expect(JSON.parse(readFileSync(exportBatchFile, "utf8"))).toHaveLength(2);

      const splitDir = path.join(dir, "split");
      const splitExport = await runCli(
        [
          "messages",
          "export",
          "--source",
          "us-line",
          "--format",
          "txt",
          "--output",
          `${splitDir}/`,
          ...configArgs,
        ],
        env,
      );
      expect(splitExport.code).toBe(0);
      expect(readdirSync(splitDir)).toHaveLength(1);
      expect(
        readFileSync(path.join(splitDir, readdirSync(splitDir)[0] as string), "utf8"),
      ).toContain("Your code is 445566");

      const infoStore = await runCli(["messages", "info", ...configArgs], env);
      expect(infoStore.code).toBe(0);
      expect(infoStore.stdout).toContain("messages: 2");
      const infoSources = await runCli(["messages", "info", "sources", ...configArgs], env);
      expect(infoSources.code).toBe(0);
      expect(infoSources.stdout).toContain("us-line");
      expect(infoSources.stdout).toContain("cn-line");

      const removed = await runCli(["messages", "remove", String(cnId), ...configArgs], env);
      expect(removed.code).toBe(0);
      expect(removed.stdout).toContain("removed 1");
      const afterRemove = await runCli(
        ["messages", "find", "--source", "cn-line", "--format", "json", ...configArgs],
        env,
      );
      expect((JSON.parse(afterRemove.stdout) as { items: unknown[] }).items).toHaveLength(0);

      const statusJson = await runCli(["status", "--json", ...configArgs], env);
      expect(statusJson.code).toBe(0);
      const parsedStatus = JSON.parse(statusJson.stdout) as Array<{
        name: string;
        state: string;
        detail?: string;
      }>;
      expect(parsedStatus).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "messages", state: "running" }),
          expect.objectContaining({ name: "email", state: "stopped", detail: "not started" }),
        ]),
      );

      const upAll = await runCli(["up", "all", ...configArgs], env);
      expect(upAll.code).toBe(0);
      expect(upAll.stdout).toMatch(/messages\s+running/);
      expect(upAll.stdout).toMatch(/email\s+stopped\s+no IMAP accounts configured/);
      const downMessages = await runCli(["down", "messages", ...configArgs], env);
      expect(downMessages.code).toBe(0);
      expect(downMessages.stdout).toMatch(/messages\s+stopped\s+not started/);
      expect(downMessages.stdout).toMatch(/email\s+stopped/);
    } finally {
      await runCli(["down", "all", ...configArgs], env);
    }

    const after = await runCli(["status", ...configArgs], env);
    expect(after.stdout).toMatch(/messages\s+stopped/);
    expect(after.stdout).toMatch(/email\s+stopped/);

    const logs = await runCli(["logs", "--lines", "5", ...configArgs], env);
    expect(logs.code).toBe(0);
    expect(logs.stdout).toContain("mail server listening");
  }, 15000);
});

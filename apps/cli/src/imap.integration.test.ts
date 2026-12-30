import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const cliEntry = path.resolve(import.meta.dir, "index.ts");
const tempDirs: string[] = [];
const servers: net.Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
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

function rawEmail(subject: string, messageId: string, body: string): Buffer {
  return Buffer.from(
    [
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
    ].join("\r\n"),
  );
}

function startFakeImap(
  messages: Array<{ uid: number; flags: string[]; raw: Buffer }>,
): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      socket.write("* OK [CAPABILITY IMAP4rev1] fake ready\r\n");
      let buffer = "";
      socket.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        let index = buffer.indexOf("\r\n");
        while (index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const space = line.indexOf(" ");
          const tag = line.slice(0, space);
          const rest = line.slice(space + 1);
          const command = rest.split(" ")[0]?.toUpperCase();
          if (command === "LOGIN") {
            socket.write(`${tag} OK LOGIN completed\r\n`);
          } else if (command === "SELECT") {
            socket.write(`* ${messages.length} EXISTS\r\n`);
            socket.write("* OK [UIDVALIDITY 42] UIDs valid\r\n");
            socket.write("* OK [UIDNEXT 100] Predicted next UID\r\n");
            socket.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
          } else if (command === "UID") {
            const includeBody = rest.toUpperCase().includes("BODY.PEEK[]");
            for (const [position, message] of messages.entries()) {
              if (includeBody) {
                socket.write(
                  `* ${position + 1} FETCH (UID ${message.uid} FLAGS (${message.flags.join(" ")}) INTERNALDATE "01-Jan-2024 10:00:00 +0000" BODY[] {${message.raw.length}}\r\n`,
                );
                socket.write(message.raw);
                socket.write(")\r\n");
              } else {
                socket.write(
                  `* ${position + 1} FETCH (UID ${message.uid} FLAGS (${message.flags.join(" ")}))\r\n`,
                );
              }
            }
            socket.write(`${tag} OK FETCH completed\r\n`);
          } else if (command === "LOGOUT") {
            socket.write("* BYE Logging out\r\n");
            socket.write(`${tag} OK LOGOUT completed\r\n`);
            socket.end();
          } else {
            socket.write(`${tag} BAD Unknown command\r\n`);
          }
          index = buffer.indexOf("\r\n");
        }
      });
      socket.on("error", () => {});
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

describe("phi CLI IMAP sync", () => {
  test("initializes email store, syncs a configured IMAP account and searches messages", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-imap-cli-"));
    tempDirs.push(dir);
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const port = await startFakeImap([
      {
        uid: 11,
        flags: ["\\Seen"],
        raw: rawEmail("Sync CLI subject", "cli-sync-1@example.com", "imap cli body"),
      },
      {
        uid: 12,
        flags: [],
        raw: rawEmail("Second CLI message", "cli-sync-2@example.com", "another body"),
      },
    ]);
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[services.mail]
listen = "127.0.0.1:8787"

[mail.accounts.gmail]
host = "127.0.0.1"
port = ${port}
tls = false
username = "me@gmail.com"
password_env = "PHI_TEST_GMAIL_PASSWORD"
folder_prefix = "gmail"
folders = ["INBOX"]
poll_interval_seconds = 5
`,
    );
    writeFileSync(path.join(dir, ".env"), "PHI_TEST_GMAIL_PASSWORD=app-password\n");
    const env = {
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      NO_COLOR: "1",
    };
    const cfg = ["--config", configPath];

    const init = await runCli(["email", "init"], env);
    expect(init.code).toBe(0);

    const sync = await runCli(["email", "sync", "gmail", ...cfg], env);
    expect(sync.code).toBe(0);
    expect(sync.stdout).toContain("synced gmail/INBOX: fetched 2");
    expect(existsSync(path.join(home, "Maildir"))).toBe(false);
    expect(existsSync(path.join(dir, "Maildir"))).toBe(false);

    const find = await runCli(["email", "find", "subject:CLI", "--format", "json2", ...cfg], env);
    expect(find.code).toBe(0);
    const parsed = JSON.parse(find.stdout) as Array<{
      subject: string;
      maildir: string;
      path: string;
    }>;
    expect(parsed.map((item) => item.subject).sort()).toEqual([
      "Second CLI message",
      "Sync CLI subject",
    ]);
    expect(parsed[0]?.maildir).toBe("/gmail/INBOX");
    expect(parsed[0]?.path).toMatch(/^db:\/\/email\/\d+$/);

    const pathRef = (
      await runCli(["email", "find", "subject:Sync CLI", "-f", "l", ...cfg], env)
    ).stdout.trim();
    const view = await runCli(["email", "view", pathRef, ...cfg], env);
    expect(view.code).toBe(0);
    expect(view.stdout).toContain("Sync CLI subject");
    expect(view.stdout).toContain("imap cli body");

    const exportFile = path.join(dir, "top.md");
    const exported = await runCli(
      ["email", "export", "subject:Sync CLI", "--format", "md", "--output", exportFile, ...cfg],
      env,
    );
    expect(exported.code).toBe(0);
    expect(readFileSync(exportFile, "utf8")).toContain("# Sync CLI subject");

    const second = await runCli(["email", "sync", "gmail", ...cfg], env);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("fetched 0");

    const missingAccount = await runCli(["email", "sync", "missing", ...cfg], env);
    expect(missingAccount.code).toBe(1);
    expect(missingAccount.stderr).toContain("unknown IMAP account");

    const upEmail = await runCli(["up", "email", ...cfg], env);
    expect(upEmail.code).toBe(0);
    expect(upEmail.stdout).toMatch(/email\s+running\s+pid=\d+\s+accounts=gmail/);
    expect(upEmail.stdout).not.toContain("messages");
    const status = await runCli(["status", "--json", ...cfg], env);
    expect(status.code).toBe(0);
    const statuses = JSON.parse(status.stdout) as Array<{
      name: string;
      state: string;
      detail?: string;
    }>;
    expect(statuses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "messages", state: "stopped", detail: "not started" }),
        expect.objectContaining({ name: "email", state: "running" }),
      ]),
    );
    expect(statuses.find((item) => item.name === "email")?.detail).toContain("accounts=gmail");
    const downAll = await runCli(["down", "all", ...cfg], env);
    expect(downAll.code).toBe(0);
  }, 15000);
});

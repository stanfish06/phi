import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig, type ImapAccountConfig } from "@phi/shared";
import { openDatabase } from "../store";
import { initEmailStore } from "../email/store";
import { findEmailMessages } from "../email/query";
import { updateLabels } from "../email/labels";
import { emailRef, getEmailRaw } from "../email/store";
import { startMailServer, type MailServer } from "../server";
import { ImapClient, parseFetchRecord } from "./client";
import { syncImapAccounts } from "./sync";

interface FakeMessage {
  uid: number;
  flags: string[];
  raw: Buffer;
}

function splitImapArgs(input: string): string[] {
  const args: string[] = [];
  let index = 0;
  while (index < input.length) {
    while (input[index] === " ") index += 1;
    if (index >= input.length) break;
    if (input[index] === '"') {
      index += 1;
      let value = "";
      while (index < input.length) {
        const char = input[index] as string;
        if (char === "\\") {
          index += 1;
          value += input[index] ?? "";
        } else if (char === '"') {
          index += 1;
          break;
        } else {
          value += char;
        }
        index += 1;
      }
      args.push(value);
    } else {
      let value = "";
      while (index < input.length && input[index] !== " ") {
        value += input[index] as string;
        index += 1;
      }
      args.push(value);
    }
  }
  return args;
}

class FakeImapServer {
  private server: net.Server | null = null;
  private sockets = new Set<net.Socket>();
  port = 0;
  uidValidity = 111;
  messages: FakeMessage[] = [];
  loginFail = false;
  loginError = "Invalid credentials";
  commands: string[] = [];
  bodyFetchCount = 0;
  flagFetchCount = 0;
  username = "me@gmail.com";
  password = "app-password";

  setMessage(message: FakeMessage): void {
    const index = this.messages.findIndex((item) => item.uid === message.uid);
    if (index >= 0) this.messages[index] = message;
    else this.messages.push(message);
    this.messages.sort((a, b) => a.uid - b.uid);
  }

  private uidNext(): number {
    const max = this.messages.reduce((value, message) => Math.max(value, message.uid), 0);
    return max + 1;
  }

  async start(): Promise<void> {
    this.server = net.createServer((socket) => {
      this.sockets.add(socket);
      socket.write("* OK [CAPABILITY IMAP4rev1] fake ready\r\n");
      let buffer = "";
      socket.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        let index = buffer.indexOf("\r\n");
        while (index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          this.handleLine(socket, line);
          index = buffer.indexOf("\r\n");
        }
      });
      socket.on("close", () => this.sockets.delete(socket));
      socket.on("error", () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve) => {
      this.server?.listen(0, "127.0.0.1", () => {
        const address = this.server?.address();
        this.port = typeof address === "object" && address ? address.port : 0;
        resolve();
      });
    });
  }

  private handleLine(socket: net.Socket, line: string): void {
    const firstSpace = line.indexOf(" ");
    if (firstSpace <= 0) return;
    const tag = line.slice(0, firstSpace);
    const rest = line.slice(firstSpace + 1);
    this.commands.push(rest);
    const [command = ""] = rest.toUpperCase().split(" ");
    if (command === "LOGIN") {
      const args = splitImapArgs(rest.slice("LOGIN".length).trim());
      if (this.loginFail || args[0] !== this.username || args[1] !== this.password) {
        socket.write(`${tag} NO [AUTHENTICATIONFAILED] ${this.loginError}\r\n`);
      } else {
        socket.write(`${tag} OK LOGIN completed\r\n`);
      }
      return;
    }
    if (command === "SELECT") {
      const args = splitImapArgs(rest.slice("SELECT".length).trim());
      if (args[0] !== "INBOX") {
        socket.write(`${tag} NO Mailbox does not exist\r\n`);
        return;
      }
      socket.write(`* ${this.messages.length} EXISTS\r\n`);
      socket.write(`* OK [UIDVALIDITY ${this.uidValidity}] UIDs valid\r\n`);
      socket.write(`* OK [UIDNEXT ${this.uidNext()}] Predicted next UID\r\n`);
      socket.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
      return;
    }
    if (command === "UID") {
      const fetchMatch = /^UID\s+FETCH\s+(\S+)\s+\((.*)\)$/i.exec(rest);
      if (!fetchMatch) {
        socket.write(`${tag} BAD Unsupported UID command\r\n`);
        return;
      }
      const range = fetchMatch[1] as string;
      const items = (fetchMatch[2] as string).toUpperCase();
      const selected = this.selectRange(range);
      if (items.includes("BODY.PEEK[]")) {
        this.bodyFetchCount += 1;
        for (const message of selected) {
          const sequence = this.messages.findIndex((item) => item.uid === message.uid) + 1;
          socket.write(
            `* ${sequence} FETCH (UID ${message.uid} FLAGS (${message.flags.join(" ")}) INTERNALDATE "01-Jan-2024 10:00:00 +0000" BODY[] {${message.raw.length}}\r\n`,
          );
          socket.write(message.raw);
          socket.write(")\r\n");
        }
      } else {
        this.flagFetchCount += 1;
        for (const message of selected) {
          const sequence = this.messages.findIndex((item) => item.uid === message.uid) + 1;
          socket.write(
            `* ${sequence} FETCH (UID ${message.uid} FLAGS (${message.flags.join(" ")}))\r\n`,
          );
        }
      }
      socket.write(`${tag} OK FETCH completed\r\n`);
      return;
    }
    if (command === "LOGOUT") {
      socket.write("* BYE Logging out\r\n");
      socket.write(`${tag} OK LOGOUT completed\r\n`);
      socket.end();
      return;
    }
    socket.write(`${tag} BAD Unknown command\r\n`);
  }

  private selectRange(range: string): FakeMessage[] {
    if (range === "1:*") return [...this.messages];
    const selected = new Set<number>();
    for (const part of range.split(",")) {
      if (!part.includes(":")) {
        selected.add(Number(part));
        continue;
      }
      const [startRaw, endRaw] = part.split(":");
      const start = Number(startRaw);
      const end = endRaw === "*" ? Number.POSITIVE_INFINITY : Number(endRaw);
      for (const message of this.messages) {
        if (message.uid >= start && message.uid <= end) selected.add(message.uid);
      }
    }
    return this.messages.filter((message) => selected.has(message.uid));
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    });
    this.server = null;
  }
}

function makeEmail(options: {
  subject: string;
  messageId: string;
  body?: string;
  from?: string;
}): Buffer {
  return Buffer.from(
    [
      `From: ${options.from ?? "Alice <alice@example.com>"}`,
      "To: Me <me@example.com>",
      `Subject: ${options.subject}`,
      "Date: Mon, 01 Jan 2024 10:00:00 +0000",
      `Message-Id: <${options.messageId}>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      options.body ?? "sync body text\r\nwith ) paren and {123} braces",
      "",
    ].join("\r\n"),
    "utf8",
  );
}

const tempDirs: string[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];
const servers: FakeImapServer[] = [];
const mailServers: MailServer[] = [];

afterEach(async () => {
  for (const instance of mailServers.splice(0)) {
    try {
      instance.stop();
    } catch {
      // already stopped
    }
  }
  for (const server of servers.splice(0)) await server.stop();
  for (const db of databases.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-imap-"));
  tempDirs.push(dir);
  const db = openDatabase(path.join(dir, "phi.db"));
  databases.push(db);
  initEmailStore(db, { personalAddresses: ["me@example.com"] });
  const server = new FakeImapServer();
  servers.push(server);
  return { dir, db, server };
}

function account(server: FakeImapServer): ImapAccountConfig {
  return {
    name: "gmail",
    type: "imap",
    host: "127.0.0.1",
    port: server.port,
    tls: false,
    username: server.username,
    password: server.password,
    folderPrefix: "gmail",
    folders: ["INBOX"],
    pollIntervalSeconds: 5,
  };
}

describe("IMAP client and sync", () => {
  test("parses FETCH records with literals containing closing parentheses and braces", () => {
    const raw = Buffer.from("Subject: x\r\n\r\nbody ) and {10}\r\n");
    const record = {
      segments: [
        '* 1 FETCH (UID 101 FLAGS (\\Seen \\Flagged) INTERNALDATE "01-Jan-2024 10:00:00 +0000" BODY[] {24}',
        raw,
        ")",
      ],
      text: '* 1 FETCH (UID 101 FLAGS (\\Seen \\Flagged) INTERNALDATE "01-Jan-2024 10:00:00 +0000" BODY[] {24}\uE000L0\uE001)',
    };
    const parsed = parseFetchRecord(record);
    expect(parsed?.uid).toBe(101);
    expect(parsed?.flags).toEqual(["\\Seen", "\\Flagged"]);
    expect(parsed?.body?.toString()).toBe(raw.toString());
  });

  test("connects, logs in, selects and closes", async () => {
    const { server } = setup();
    await server.start();
    server.setMessage({
      uid: 1,
      flags: ["\\Seen"],
      raw: makeEmail({ subject: "Hi", messageId: "m1@example.com" }),
    });
    const client = await ImapClient.connect({
      host: "127.0.0.1",
      port: server.port,
      tls: false,
      username: server.username,
      password: server.password,
    });
    const info = await client.select("INBOX");
    expect(info).toEqual({ exists: 1, uidValidity: 111, uidNext: 2 });
    const messages: unknown[] = [];
    await client.uidFetchMessages("1:*", (message) => messages.push(message));
    expect(messages).toHaveLength(1);
    await client.logout();
    expect(
      server.commands.some((command) =>
        command.startsWith("UID FETCH 1:* (UID FLAGS INTERNALDATE BODY.PEEK[])"),
      ),
    ).toBe(true);

    const failing = setup();
    await failing.server.start();
    failing.server.loginFail = true;
    await expect(
      ImapClient.connect({
        host: "127.0.0.1",
        port: failing.server.port,
        tls: false,
        username: failing.server.username,
        password: "wrong",
      }),
    ).rejects.toThrow("IMAP login failed");
  });

  test("syncs messages into sqlite, updates flags, labels and resets on UIDVALIDITY change", async () => {
    const { dir, db, server } = setup();
    await server.start();
    const rawOne = makeEmail({
      subject: "Sync test one",
      messageId: "sync-1@example.com",
      body: "first ) body\r\nsecond line",
    });
    const rawTwo = makeEmail({
      subject: "Sync test two",
      messageId: "sync-2@example.com",
      from: "Bob <bob@example.com>",
    });
    server.setMessage({ uid: 101, flags: ["\\Seen", "\\Flagged"], raw: rawOne });
    server.setMessage({ uid: 102, flags: [], raw: rawTwo });

    const first = await syncImapAccounts(db, [account(server)]);
    expect(first.errors).toEqual([]);
    expect(first.folders).toHaveLength(1);
    expect(first.folders[0]).toMatchObject({
      account: "gmail",
      folder: "INBOX",
      uidValidity: 111,
      uidNext: 103,
      lastUid: 102,
      fetched: 2,
      flagsUpdated: 0,
      recovered: false,
    });
    expect(existsSync(path.join(dir, "Maildir"))).toBe(false);
    expect(existsSync(path.join(dir, "gmail"))).toBe(false);

    const found = findEmailMessages(db, "subject:one");
    expect(found.items).toHaveLength(1);
    expect(found.items[0]?.from_text).toContain("Alice");
    expect(found.items[0]?.body).toContain("first ) body");
    expect(found.items[0]?.maildir).toBe("/gmail/INBOX");
    expect(found.items[0]?.path).toMatch(/^db:\/\/email\/\d+$/);
    expect(found.items[0]?.maildir_flags).toBe("FS");
    expect(getEmailRaw(db, found.items[0]!.id)?.equals(rawOne)).toBe(true);
    expect(findEmailMessages(db, "subject:two").items[0]?.maildir_flags).toBe("");
    updateLabels(db, "subject:one", ["+keep"]);
    const beforeId = found.items[0]?.id;
    expect(beforeId).toBeNumber();

    const firstBodyFetches = server.bodyFetchCount;
    const second = await syncImapAccounts(db, [account(server)]);
    expect(second.errors).toEqual([]);
    expect(second.folders[0]?.fetched).toBe(0);
    expect(server.bodyFetchCount).toBe(firstBodyFetches);

    server.setMessage({ uid: 101, flags: ["\\Seen"], raw: rawOne });
    const flagsUpdate = await syncImapAccounts(db, [account(server)]);
    expect(flagsUpdate.errors).toEqual([]);
    expect(flagsUpdate.folders[0]?.flagsUpdated).toBe(1);
    const afterFlags = findEmailMessages(db, "label:keep");
    expect(afterFlags.items).toHaveLength(1);
    expect(afterFlags.items[0]?.id).toBe(beforeId);
    expect(afterFlags.items[0]?.path).toBe(emailRef(beforeId!));
    expect(afterFlags.items[0]?.maildir_flags).toBe("S");
    expect(db.query("SELECT count(*) AS n FROM email_messages").get()).toEqual({ n: 2 });

    server.setMessage({
      uid: 105,
      flags: ["\\Seen"],
      raw: makeEmail({
        subject: "Sync test three",
        messageId: "sync-3@example.com",
        body: "third message",
      }),
    });
    const third = await syncImapAccounts(db, [account(server)]);
    expect(third.errors).toEqual([]);
    expect(third.folders[0]?.fetched).toBe(1);
    expect(third.folders[0]?.lastUid).toBe(105);
    expect(findEmailMessages(db, "subject:three").items).toHaveLength(1);

    server.uidValidity = 999;
    server.messages = [];
    server.setMessage({
      uid: 1,
      flags: ["\\Seen"],
      raw: makeEmail({ subject: "Reset message", messageId: "reset-1@example.com" }),
    });
    const reset = await syncImapAccounts(db, [account(server)]);
    expect(reset.errors).toEqual([]);
    expect(reset.folders[0]).toMatchObject({ uidValidity: 999, fetched: 1, lastUid: 1 });
    expect(findEmailMessages(db, "subject:reset").items).toHaveLength(1);
    expect(findEmailMessages(db, "subject:one").items).toHaveLength(0);
    expect(db.query("SELECT count(*) AS n FROM email_messages").get()).toEqual({ n: 1 });
    expect(existsSync(path.join(dir, "Maildir"))).toBe(false);
  });

  test("recovers missing state and missing UIDs from sqlite", async () => {
    const { db, server } = setup();
    await server.start();
    server.setMessage({
      uid: 10,
      flags: ["\\Seen"],
      raw: makeEmail({ subject: "Recovery one", messageId: "recovery-1@example.com" }),
    });
    server.setMessage({
      uid: 11,
      flags: ["\\Seen"],
      raw: makeEmail({ subject: "Recovery two", messageId: "recovery-2@example.com" }),
    });
    const progress: string[] = [];
    const first = await syncImapAccounts(db, [account(server)], {
      onProgress: (event) => progress.push(event.phase),
    });
    expect(first.errors).toEqual([]);
    expect(progress).toContain("fetch");
    expect(progress[progress.length - 1]).toBe("index");

    db.exec("DELETE FROM email_imap_folders");
    const bodyFetches = server.bodyFetchCount;
    const recovered = await syncImapAccounts(db, [account(server)]);
    expect(recovered.errors).toEqual([]);
    expect(recovered.folders[0]).toMatchObject({ fetched: 0, recovered: true });
    expect(server.bodyFetchCount).toBe(bodyFetches);
    expect(findEmailMessages(db, "subject:Recovery").items).toHaveLength(2);

    db.exec("DELETE FROM email_messages WHERE imap_uid = 11");
    const repaired = await syncImapAccounts(db, [account(server)]);
    expect(repaired.errors).toEqual([]);
    expect(repaired.folders[0]).toMatchObject({ fetched: 1, flagsUpdated: 0 });
    expect(server.bodyFetchCount).toBe(bodyFetches + 1);
    expect(findEmailMessages(db, "subject:Recovery").items).toHaveLength(2);
  });

  test("mail daemon polls configured IMAP accounts", async () => {
    const { dir, server } = setup();
    await server.start();
    server.setMessage({
      uid: 7,
      flags: ["\\Seen"],
      raw: makeEmail({ subject: "Daemon sync", messageId: "daemon-1@example.com" }),
    });
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(
      configPath,
      `
[services.mail]
listen = "127.0.0.1:8787"

[mail.accounts.gmail]
host = "127.0.0.1"
port = ${server.port}
tls = false
username = "me@gmail.com"
password_env = "PHI_TEST_GMAIL_PASSWORD"
poll_interval_seconds = 5
`,
    );
    const config = loadConfig({
      configPath,
      env: { HOME: dir, PHI_TEST_GMAIL_PASSWORD: "app-password" },
    });
    config.mail.listen.port = 0;
    const dbPath = config.mail.databasePath;
    const setupDb = openDatabase(dbPath);
    initEmailStore(setupDb, { personalAddresses: ["me@example.com"] });
    setupDb.close();
    const instance = startMailServer(config, { quiet: true });
    mailServers.push(instance);
    const deadline = Date.now() + 5000;
    let count = 0;
    while (Date.now() < deadline) {
      count = (instance.db.query("SELECT count(*) AS n FROM email_messages").get() as { n: number })
        .n;
      if (count === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(count).toBe(1);
    const found = findEmailMessages(instance.db, "subject:daemon");
    expect(found.items[0]?.subject).toBe("Daemon sync");
  });
  test("reports account login errors without throwing", async () => {
    const { db, server } = setup();
    await server.start();
    server.loginFail = true;
    const result = await syncImapAccounts(db, [account(server)]);
    expect(result.folders).toEqual([]);
    expect(result.errors[0]).toContain("IMAP login failed");
  });
});

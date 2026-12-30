import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Database } from "bun:sqlite";
import { openDatabase } from "../store";
import { addEmailFile, removeEmailFiles } from "./store";
import {
  emailIndex,
  getEmailRowByMessageId,
  getEmailRowByPath,
  initEmailStore,
  rebuildContacts,
  getContacts,
} from "./store";
import { findEmailMessages } from "./query";
import { clearLabels, exportLabels, importLabels, listLabels, updateLabels } from "./labels";
import { findContacts } from "./contacts";
import {
  extractEmailBuffer,
  emailInfo,
  moveEmailFile,
  verifyEmailBuffer,
  viewEmailBuffer,
} from "./operations";
import { createMaildir } from "./maildir";

const tempDirs: string[] = [];
const openDbs: Database[] = [];
afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-email-"));
  tempDirs.push(dir);
  return dir;
}

function makeMaildir(root: string, folder: string): string {
  const dir = folder === "/" ? root : path.join(root, folder.replace(/^\/+/, ""));
  mkdirSync(path.join(dir, "cur"), { recursive: true });
  mkdirSync(path.join(dir, "new"), { recursive: true });
  mkdirSync(path.join(dir, "tmp"), { recursive: true });
  return dir;
}

function rawEmail(options: {
  from: string;
  to: string;
  cc?: string;
  subject: string;
  date: string;
  messageId: string;
  inReplyTo?: string;
  references?: string;
  listId?: string;
  body: string;
  attachment?: { filename: string; mime: string; content: string };
}): string {
  const headers = [
    `From: ${options.from}`,
    `To: ${options.to}`,
    options.cc ? `Cc: ${options.cc}` : "",
    `Subject: ${options.subject}`,
    `Date: ${options.date}`,
    `Message-Id: <${options.messageId}>`,
    options.inReplyTo ? `In-Reply-To: <${options.inReplyTo}>` : "",
    options.references ? `References: ${options.references}` : "",
    options.listId ? `List-Id: ${options.listId}` : "",
  ].filter(Boolean);
  if (!options.attachment) {
    return `${headers.join("\n")}\nMIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\n\n${options.body}\n`;
  }
  const boundary = "phi-test-boundary";
  return [
    ...headers,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    options.body,
    `--${boundary}`,
    `Content-Type: ${options.attachment.mime}; name="${options.attachment.filename}"`,
    `Content-Disposition: attachment; filename="${options.attachment.filename}"`,
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(options.attachment.content).toString("base64"),
    `--${boundary}--`,
    "",
  ].join("\n");
}

function setup() {
  const dir = tempDir();
  const maildir = path.join(dir, "Maildir");
  const inbox = makeMaildir(maildir, "/inbox");
  const lists = makeMaildir(maildir, "/lists/foo");
  const frozen = makeMaildir(maildir, "/frozen");
  const skipped = makeMaildir(maildir, "/skip");
  writeFileSync(path.join(skipped, ".noindex"), "");
  writeFileSync(path.join(frozen, ".noupdate"), "");
  mkdirSync(path.join(inbox, "tmp"), { recursive: true });

  const msg1 = rawEmail({
    from: "Alice Example <alice@example.com>",
    to: "Me <me@example.com>",
    cc: "Carol <carol@example.com>",
    subject: "Hello World",
    date: "Mon, 01 Jan 2024 10:00:00 +0000",
    messageId: "m1@example.com",
    body: "Hello there capybara",
    attachment: { filename: "report.txt", mime: "text/plain", content: "attachment-content" },
  });
  const msg2 = rawEmail({
    from: "Bob <bob@example.com>",
    to: "me@example.com",
    subject: "Re: Hello World",
    date: "Tue, 02 Jan 2024 11:00:00 +0000",
    messageId: "m2@example.com",
    inReplyTo: "m1@example.com",
    references: "<m1@example.com>",
    body: "reply about wombat",
  });
  const msg3 = rawEmail({
    from: "List <list@example.com>",
    to: "me@example.com",
    subject: "List post",
    date: "Wed, 03 Jan 2024 12:00:00 +0000",
    messageId: "m3@example.com",
    listId: "Foo List <foo.example.com>",
    body: "mailing list body",
  });
  const msg4 = rawEmail({
    from: "Frozen <frozen@example.com>",
    to: "me@example.com",
    subject: "Frozen message",
    date: "Thu, 04 Jan 2024 12:00:00 +0000",
    messageId: "m4@example.com",
    body: "frozen body",
  });
  const msgSkip = rawEmail({
    from: "Skip <skip@example.com>",
    to: "me@example.com",
    subject: "Skipped",
    date: "Fri, 05 Jan 2024 12:00:00 +0000",
    messageId: "m5@example.com",
    body: "should not index",
  });
  const msgTmp = rawEmail({
    from: "Tmp <tmp@example.com>",
    to: "me@example.com",
    subject: "Tmp",
    date: "Sat, 06 Jan 2024 12:00:00 +0000",
    messageId: "m6@example.com",
    body: "tmp should not index",
  });

  const file1 = path.join(inbox, "cur", "msg1:2,S");
  const file2 = path.join(inbox, "new", "msg2");
  const file3 = path.join(lists, "cur", "msg3:2,FS");
  const file4 = path.join(frozen, "cur", "msg4");
  writeFileSync(file1, msg1);
  writeFileSync(file2, msg2);
  writeFileSync(file3, msg3);
  writeFileSync(file4, msg4);
  writeFileSync(path.join(skipped, "cur", "msg5"), msgSkip);
  writeFileSync(path.join(inbox, "tmp", "msg6"), msgTmp);

  const db = openDatabase(path.join(dir, "phi.db"));
  openDbs.push(db);
  initEmailStore(db, {
    maildir,
    personalAddresses: ["me@example.com"],
  });
  return { dir, maildir, inbox, lists, frozen, db, files: { file1, file2, file3, file4 } };
}

describe("email store and query", () => {
  test("indexes Maildir messages and supports mu-style query language", async () => {
    const { db, maildir, files } = setup();
    const result = await emailIndex(db);
    expect(result.total).toBe(4);
    expect(result.indexed).toBe(4);
    expect(result.errors).toEqual([]);

    const byFrom = findEmailMessages(db, "from:alice");
    expect(byFrom.items).toHaveLength(1);
    expect(byFrom.items[0]?.subject).toBe("Hello World");
    expect(byFrom.items[0]?.from_text).toBe("Alice Example <alice@example.com>");
    expect(byFrom.items[0]?.is_personal).toBe(1);
    expect(byFrom.items[0]?.labels).toEqual([]);

    expect(findEmailMessages(db, 'subject:"Hello World"').items).toHaveLength(2);
    expect(findEmailMessages(db, "capybara").items).toHaveLength(1);
    expect(findEmailMessages(db, "wombat").items).toHaveLength(1);
    expect(findEmailMessages(db, "wombat OR capybara").items).toHaveLength(2);
    expect(findEmailMessages(db, "not from:alice").items).toHaveLength(3);
    expect(findEmailMessages(db, "flag:attach").items).toHaveLength(1);
    expect(findEmailMessages(db, "flag:unread").items.map((m) => m.subject)).not.toContain(
      "Hello World",
    );
    expect(findEmailMessages(db, "flag:unread").items.map((m) => m.subject)).toContain(
      "Re: Hello World",
    );
    expect(findEmailMessages(db, "maildir:/inbox").items).toHaveLength(2);
    expect(findEmailMessages(db, "maildir:/lists/foo").items).toHaveLength(1);
    expect(findEmailMessages(db, "mime:text/plain").items).toHaveLength(1);
    expect(findEmailMessages(db, "file:report.txt").items).toHaveLength(1);
    expect(findEmailMessages(db, "flag:list").items).toHaveLength(1);
    expect(findEmailMessages(db, "subject:/^Hello/").items).toHaveLength(1);
    expect(findEmailMessages(db, "date:2024-01-01..2024-01-02").items).toHaveLength(2);
    expect(findEmailMessages(db, "size:1..100000").items).toHaveLength(4);
    expect(findEmailMessages(db, "prio:normal").items).toHaveLength(4);
    expect(findEmailMessages(db, "list:foo.example.com").items).toHaveLength(1);

    const sorted = findEmailMessages(db, "", { reverse: true, maxnum: 2 });
    expect(sorted.items.map((m) => m.subject)).toEqual(["Frozen message", "List post"]);

    const skipDup = findEmailMessages(db, "", { skipDups: true });
    expect(skipDup.items).toHaveLength(4);

    const related = findEmailMessages(db, "wombat", { includeRelated: true });
    expect(related.items.map((m) => m.subject)).toContain("Hello World");
    expect(related.items.length).toBeGreaterThanOrEqual(2);

    const row = getEmailRowByMessageId(db, "m1@example.com");
    expect(row?.path).toBe(files.file1);
    expect(row?.thread_id).toBe("m1@example.com");
    expect(row?.maildir_flags).toBe("S");
    expect(getEmailRowByMessageId(db, "m2@example.com")?.thread_id).toBe("m1@example.com");

    expect(emailInfo(db, "store")).toContain("messages: 4");
    expect(emailInfo(db, "fields")).toContain("flag");
    expect(emailInfo(db, "maildirs")).toContain("/inbox");
    void maildir;
  });

  test("handles labels, contacts, add/remove/move and extract/view", async () => {
    const { dir, db, files, maildir } = setup();
    await emailIndex(db);

    updateLabels(db, "subject:Hello AND from:alice", ["+project", "+important"]);
    expect(listLabels(db)).toEqual(
      expect.arrayContaining([
        { name: "project", count: 1 },
        { name: "important", count: 1 },
      ]),
    );
    expect(findEmailMessages(db, "label:project").items).toHaveLength(1);
    expect(findEmailMessages(db, "tag:important").items).toHaveLength(1);

    const exportFile = path.join(dir, "labels.txt");
    exportLabels(db, exportFile);
    expect(readFileSync(exportFile, "utf8")).toContain("labels:important,project");
    clearLabels(db, "label:project");
    expect(findEmailMessages(db, "label:project").items).toHaveLength(0);
    const imported = importLabels(db, exportFile);
    expect(imported.updated).toBe(1);
    expect(findEmailMessages(db, "label:project").items).toHaveLength(1);

    rebuildContacts(db, {
      maildir,
      personalAddresses: ["me@example.com"],
      ignoredAddresses: [],
      maxMessageSize: 1000,
      batchSize: 100,
      supportNgrams: true,
      enableExtractors: false,
    });
    const contacts = getContacts(db);
    expect(contacts.map((c) => c.email)).toContain("alice@example.com");
    expect(contacts.find((c) => c.email === "alice@example.com")?.frequency).toBe(1);
    expect(contacts.find((c) => c.email === "alice@example.com")?.personal).toBe(1);
    expect(findContacts(db, "alice").text).toContain("alice@example.com");
    expect(findContacts(db, "me@example", { format: "json" }).text).toContain('"frequency"');
    expect(findContacts(db, undefined, { format: "mutt-alias" }).text).toContain("alias ");

    const raw = readFileSync(files.file1);
    const viewed = await viewEmailBuffer(raw);
    expect(viewed).toContain("Subject: Hello World");
    expect(viewed).toContain("Hello there capybara");
    expect(viewed).toContain("report.txt");
    const extractList = await extractEmailBuffer(raw);
    expect(extractList).toContain("MIME-parts in this message");
    const outDir = path.join(dir, "out");
    const saved = await extractEmailBuffer(raw, { saveAttachments: true, targetDir: outDir });
    expect(readFileSync(saved.trim(), "utf8")).toBe("attachment-content");
    expect(() => verifyEmailBuffer(raw)).not.toThrow();
    expect(verifyEmailBuffer(raw).ok).toBe(false);

    const moved = moveEmailFile(db, { src: files.file2, flags: "+S" });
    expect(moved.changed).toBe(true);
    expect(moved.path).toContain(`${path.sep}cur${path.sep}`);
    expect(path.basename(moved.path)).toEndWith(":2,S");
    expect(getEmailRowByPath(db, files.file2)).toBeNull();
    expect(getEmailRowByPath(db, moved.path)).not.toBeNull();

    const archive = makeMaildir(maildir, "/archive");
    const dry = moveEmailFile(db, { src: files.file3, dest: "/archive", dryRun: true });
    expect(dry.path).toContain("/archive/cur/");
    expect(getEmailRowByPath(db, files.file3)).not.toBeNull();
    const moved3 = moveEmailFile(db, { src: files.file3, dest: "/archive", flags: "F" });
    expect(moved3.path.startsWith(archive)).toBe(true);
    expect(getEmailRowByPath(db, moved3.path)?.maildir).toBe("/archive");
    expect(getEmailRowByPath(db, moved3.path)?.maildir_flags).toBe("F");

    const removed = removeEmailFiles(db, [moved3.path]);
    expect(removed).toBe(1);
    expect(getEmailRowByPath(db, moved3.path)).toBeNull();

    const extraRaw = rawEmail({
      from: "Zed <zed@example.com>",
      to: "me@example.com",
      subject: "Added later",
      date: "Sun, 07 Jan 2024 12:00:00 +0000",
      messageId: "m7@example.com",
      body: "added body",
    });
    const addedPath = path.join(maildir, "inbox", "cur", "msg7:2,S");
    writeFileSync(addedPath, extraRaw);
    const added = await addEmailFile(db, addedPath);
    expect(added.inserted).toBe(true);
    expect(findEmailMessages(db, "subject:Added").items).toHaveLength(1);
  });

  test("supports mkdir and incremental index with lazy check and cleanup", async () => {
    const dir = tempDir();
    const maildir = path.join(dir, "Maildir");
    const inbox = makeMaildir(maildir, "/inbox");
    const file = path.join(inbox, "cur", "one:2,S");
    writeFileSync(
      file,
      rawEmail({
        from: "A <a@example.com>",
        to: "b@example.com",
        subject: "One",
        date: "Mon, 01 Jan 2024 10:00:00 +0000",
        messageId: "one@example.com",
        body: "one",
      }),
    );
    const db = openDatabase(path.join(dir, "phi.db"));
    openDbs.push(db);
    initEmailStore(db, { maildir, personalAddresses: [] });
    const first = await emailIndex(db);
    expect(first.indexed).toBe(1);

    const second = await emailIndex(db, { lazycheck: true });
    expect(second.unchanged).toBe(1);
    expect(second.indexed).toBe(0);

    rmSync(file);
    const removed = await emailIndex(db, { lazycheck: true });
    expect(removed.removed).toBe(1);
    expect(findEmailMessages(db, "subject:One").items).toHaveLength(0);

    const created = path.join(tempDir(), "newmaildir");
    createMaildir(created, 0o700);
    expect(existsSync(path.join(created, "cur"))).toBe(true);
    expect(existsSync(path.join(created, "new"))).toBe(true);
    expect(existsSync(path.join(created, "tmp"))).toBe(true);
    expect(() => createMaildir(created)).toThrow("already exists");
  });
});

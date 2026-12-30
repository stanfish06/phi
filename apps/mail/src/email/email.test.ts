import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { openDatabase } from "../store";
import { parseRawEmail } from "./parser";
import { emailInfo } from "./operations";
import {
  extractEmailBuffer,
  getEmailRawByRef,
  moveEmailMessage,
  verifyEmailBuffer,
  viewEmailBuffer,
} from "./operations";
import { findContacts } from "./contacts";
import { clearLabels, exportLabels, importLabels, listLabels, updateLabels } from "./labels";
import { findEmailMessages } from "./query";
import {
  addEmailFile,
  emailIndex,
  emailRef,
  getContacts,
  getEmailRaw,
  getEmailRowById,
  initEmailStore,
  removeEmailMessages,
  storeEmailBuffer,
} from "./store";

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

function rawMessage(options: {
  from: string;
  to: string;
  subject: string;
  date: string;
  messageId: string;
  body: string;
  extraHeaders?: string[];
}): Buffer {
  return Buffer.from(
    [
      `From: ${options.from}`,
      `To: ${options.to}`,
      `Subject: ${options.subject}`,
      `Date: ${options.date}`,
      `Message-Id: <${options.messageId}>`,
      ...(options.extraHeaders ?? []),
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      options.body,
      "",
    ].join("\r\n"),
    "utf8",
  );
}

async function setup() {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, "phi.db"));
  openDbs.push(db);
  initEmailStore(db, { personalAddresses: ["me@example.com"] });
  const msg1 = rawMessage({
    from: "Alice Example <alice@example.com>",
    to: "Me <me@example.com>",
    subject: "Hello World",
    date: "Mon, 01 Jan 2024 10:00:00 +0000",
    messageId: "msg1@example.com",
    body: "capybara body text",
  });
  const msg2 = rawMessage({
    from: "Bob <bob@example.com>",
    to: "Me <me@example.com>",
    subject: "Re: Hello World",
    date: "Tue, 02 Jan 2024 11:00:00 +0000",
    messageId: "msg2@example.com",
    body: "wombat reply",
    extraHeaders: ["In-Reply-To: <msg1@example.com>", "References: <msg1@example.com>"],
  });
  const msg3 = rawMessage({
    from: "List <list@example.com>",
    to: "list@example.com",
    subject: "List subject",
    date: "Wed, 03 Jan 2024 12:00:00 +0000",
    messageId: "msg3@example.com",
    body: "list body",
    extraHeaders: ["List-Id: Example List <list.example.com>"],
  });
  const first = await storeEmailBuffer(db, msg1, { folder: "/inbox", flags: "S", source: "file" });
  const second = await storeEmailBuffer(db, msg2, { folder: "/inbox", flags: "", source: "file" });
  const third = await storeEmailBuffer(db, msg3, {
    folder: "/lists/foo",
    flags: "FS",
    source: "file",
  });
  return {
    dir,
    db,
    msg1,
    msg2,
    msg3,
    ids: { first: first.id, second: second.id, third: third.id },
  };
}

describe("email store and query", () => {
  test("stores raw messages in sqlite and supports the mu-style query language", async () => {
    const { db, msg1, ids } = await setup();
    const row = getEmailRowById(db, ids.first)!;
    expect(row.subject).toBe("Hello World");
    expect(row.from_text).toBe("Alice Example <alice@example.com>");
    expect(row.from_email).toBe("alice@example.com");
    expect(row.is_personal).toBe(1);
    expect(row.maildir).toBe("/inbox");
    expect(row.path).toBe(emailRef(ids.first));
    expect(row.maildir_flags).toBe("S");
    expect(row.size).toBe(msg1.length);
    expect(getEmailRaw(db, ids.first)?.equals(msg1)).toBe(true);
    expect(getEmailRawByRef(db, row.path)?.equals(msg1)).toBe(true);
    expect(getEmailRowById(db, ids.second)?.thread_id).toBe(row.thread_id);

    expect(findEmailMessages(db, "from:alice").items).toHaveLength(1);
    expect(findEmailMessages(db, 'subject:"Hello World"').items).toHaveLength(2);
    expect(findEmailMessages(db, "capybara").items).toHaveLength(1);
    expect(findEmailMessages(db, "wombat").items).toHaveLength(1);
    expect(findEmailMessages(db, "wombat OR capybara").items).toHaveLength(2);
    expect(findEmailMessages(db, "wombat AND from:bob").items).toHaveLength(1);
    expect(findEmailMessages(db, "subject:/^Hello/").items).toHaveLength(1);
    expect(findEmailMessages(db, "NOT from:alice").items).toHaveLength(2);
    expect(findEmailMessages(db, "maildir:/inbox").items).toHaveLength(2);
    expect(findEmailMessages(db, "maildir:/lists/foo").items).toHaveLength(1);
    expect(findEmailMessages(db, "flag:seen").items).toHaveLength(2);
    expect(findEmailMessages(db, "flag:unread").items).toHaveLength(1);
    expect(findEmailMessages(db, "flag:list").items).toHaveLength(1);
    expect(findEmailMessages(db, "from:alice", { reverse: true, maxnum: 1 }).items[0]?.id).toBe(
      ids.first,
    );
    expect(findEmailMessages(db, "subject:Hello", { includeRelated: true }).items).toHaveLength(2);
    expect(findEmailMessages(db, `path:${emailRef(ids.first)}`).items).toHaveLength(1);
    expect(emailInfo(db, "store")).toContain("messages: 3");
    expect(emailInfo(db, "maildirs")).toContain("/inbox\t2");
  });

  test("migrates legacy maildir rows into sqlite blobs and drops missing files", () => {
    const dir = tempDir();
    const legacyFile = path.join(dir, "legacy.eml");
    const raw = rawMessage({
      from: "Alice <alice@example.com>",
      to: "Me <me@example.com>",
      subject: "Legacy message",
      date: "Mon, 01 Jan 2024 10:00:00 +0000",
      messageId: "legacy@example.com",
      body: "legacy body",
    });
    writeFileSync(legacyFile, raw);
    const dbPath = path.join(dir, "legacy.db");
    const legacy = new Database(dbPath, { create: true });
    legacy.exec(`
      CREATE TABLE email_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        maildir TEXT NOT NULL,
        filename TEXT NOT NULL,
        maildir_flags TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE email_imap_messages (
        account TEXT NOT NULL,
        folder TEXT NOT NULL,
        uid_validity INTEGER NOT NULL,
        uid INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        flags TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
      INSERT INTO email_messages (path, maildir, filename, maildir_flags, subject)
      VALUES ('${legacyFile.replaceAll("'", "''")}', '/gmail/INBOX', 'legacy.eml', 'S', 'Legacy message');
      INSERT INTO email_messages (path, maildir, filename, maildir_flags, subject)
      VALUES ('${path.join(dir, "missing.eml").replaceAll("'", "''")}', '/gmail/INBOX', 'missing.eml', '', 'Missing');
      INSERT INTO email_imap_messages (account, folder, uid_validity, uid, file_path, flags, updated_at)
      VALUES ('gmail', 'INBOX', 42, 7, '${legacyFile.replaceAll("'", "''")}', 'S', 1);
      PRAGMA user_version = 3;
    `);
    legacy.close();

    const db = openDatabase(dbPath);
    openDbs.push(db);
    const rows = db
      .query<{ id: number; path: string; subject: string; raw: Uint8Array; imap_uid: number }, []>(
        "SELECT id, path, subject, raw, imap_uid FROM email_messages",
      )
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.path).toBe("db://email/1");
    expect(rows[0]?.imap_uid).toBe(7);
    expect(Buffer.from(rows[0]!.raw).equals(raw)).toBe(true);
    expect(
      db
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_imap_messages'",
        )
        .get(),
    ).toBeNull();
  });
  test("handles labels, contacts, move, remove, import and reparse", async () => {
    const { dir, db, ids, msg1 } = await setup();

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

    const contacts = getContacts(db);
    expect(contacts.map((c) => c.email)).toContain("alice@example.com");
    expect(contacts.find((c) => c.email === "alice@example.com")?.personal).toBe(1);
    expect(findContacts(db, "alice").text).toContain("alice@example.com");

    const dry = moveEmailMessage(db, {
      src: ids.first,
      dest: "/archive",
      flags: "+F",
      dryRun: true,
    });
    expect(dry.changed).toBe(true);
    expect(dry.maildir).toBe("/archive");
    expect(getEmailRowById(db, ids.first)?.maildir).toBe("/inbox");

    const moved = moveEmailMessage(db, { src: emailRef(ids.first), dest: "/archive", flags: "+F" });
    expect(moved.path).toBe(emailRef(ids.first));
    expect(getEmailRowById(db, ids.first)).toMatchObject({
      maildir: "/archive",
      maildir_flags: "FS",
    });
    expect(findEmailMessages(db, "label:project").items).toHaveLength(1);
    const movedBack = moveEmailMessage(db, { src: ids.first, flags: "-F" });
    expect(movedBack.flags).toBe("S");

    const raw = await parseRawEmail(msg1);
    expect(await viewEmailBuffer(msg1)).toContain("Subject: Hello World");
    expect(await viewEmailBuffer(msg1)).toContain("capybara body text");
    expect(raw.subject).toBe("Hello World");

    const importFile = path.join(dir, "single.eml");
    const importedRaw = rawMessage({
      from: "Carol <carol@example.com>",
      to: "Me <me@example.com>",
      subject: "Imported file",
      date: "Thu, 04 Jan 2024 13:00:00 +0000",
      messageId: "import@example.com",
      body: "imported body",
    });
    writeFileSync(importFile, importedRaw);
    const added = await addEmailFile(db, importFile);
    expect(added.inserted).toBe(true);
    const addedRow = getEmailRowById(db, added.id)!;
    expect(addedRow.subject).toBe("Imported file");
    expect(addedRow.maildir).toBe("/imported");
    expect(getEmailRaw(db, added.id)?.equals(importedRaw)).toBe(true);

    const attachmentRaw = Buffer.from(
      [
        "From: Alice <alice@example.com>",
        "To: Me <me@example.com>",
        "Subject: Attachment",
        "Date: Fri, 05 Jan 2024 14:00:00 +0000",
        "Message-Id: <attachment@example.com>",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "Content-Type: text/plain",
        "",
        "attachment body",
        "--b",
        'Content-Type: text/plain; name="notes.txt"',
        'Content-Disposition: attachment; filename="notes.txt"',
        "",
        "attached notes",
        "--b--",
        "",
      ].join("\r\n"),
    );
    const attachmentRow = await storeEmailBuffer(db, attachmentRaw, {
      folder: "/inbox",
      flags: "S",
    });
    expect(getEmailRowById(db, attachmentRow.id)?.has_attachment).toBe(1);
    expect(findEmailMessages(db, "flag:attach").items).toHaveLength(1);
    const mime = await extractEmailBuffer(attachmentRaw);
    expect(mime).toContain("notes.txt");

    const reparsed = await emailIndex(db);
    expect(reparsed.total).toBe(5);
    expect(reparsed.errors).toEqual([]);
    expect(reparsed.updated).toBe(5);
    expect(findEmailMessages(db, "subject:Attachment").items).toHaveLength(1);
    expect(findEmailMessages(db, "label:project").items).toHaveLength(1);

    const removed = removeEmailMessages(db, [ids.second, emailRef(ids.third)]);
    expect(removed).toBe(2);
    expect(getEmailRowById(db, ids.second)).toBeNull();
    expect(getEmailRaw(db, ids.first)?.equals(msg1)).toBe(true);
    expect(verifyEmailBuffer(msg1).ok).toBe(false);
  });
});

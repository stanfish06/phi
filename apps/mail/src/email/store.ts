import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Database } from "bun:sqlite";
import { parseRawEmail, type AddressEntry, type ParsedEmail } from "./parser";
import { maildirRelative, parseMaildirFilename, scanMaildir, type MaildirFile } from "./maildir";

export interface EmailSettings {
  maildir: string;
  personalAddresses: string[];
  ignoredAddresses: string[];
  maxMessageSize: number;
  batchSize: number;
  supportNgrams: boolean;
  enableExtractors: boolean;
}

export interface EmailSettingsInput {
  maildir?: string;
  personalAddresses?: string[];
  ignoredAddresses?: string[];
  maxMessageSize?: number;
  batchSize?: number;
  supportNgrams?: boolean;
  enableExtractors?: boolean;
}

export interface EmailRow {
  id: number;
  message_id: string | null;
  subject: string;
  from_name: string;
  from_email: string;
  from_text: string;
  to_text: string;
  cc_text: string;
  bcc_text: string;
  reply_to_text: string;
  addresses_json: string;
  date_ms: number | null;
  priority: string;
  list_id: string | null;
  in_reply_to: string | null;
  references_text: string;
  thread_id: string | null;
  maildir: string;
  path: string;
  filename: string;
  size: number;
  mtime_ms: number;
  ctime_ms: number;
  maildir_flags: string;
  is_new: number;
  has_attachment: number;
  is_signed: number;
  is_encrypted: number;
  is_list: number;
  is_personal: number;
  is_calendar: number;
  language: string;
  body: string;
  embed: string;
  attachments_text: string;
  headers_json: string;
  content_hash: string;
  raw_size: number;
  created_at: number;
  updated_at: number;
}

export interface EmailPartRow {
  message_id: number;
  part_index: number;
  mime_type: string;
  filename: string | null;
  content_id: string | null;
  disposition: string | null;
  is_attachment: number;
  size: number;
}

export interface EmailDocument extends Omit<EmailRow, "addresses_json" | "headers_json"> {
  labels: string[];
  tags: string[];
  parts: EmailPartRow[];
}

export interface EmailInitOptions extends EmailSettingsInput {
  reinit?: boolean;
}

export interface EmailIndexOptions {
  nocleanup?: boolean;
  lazycheck?: boolean;
  reindex?: boolean;
  quiet?: boolean;
}

export interface EmailIndexResult {
  total: number;
  indexed: number;
  updated: number;
  unchanged: number;
  removed: number;
  skipped: number;
  errors: string[];
}

export interface ContactRow {
  email: string;
  name: string;
  display: string;
  last_seen: number;
  personal: number;
  frequency: number;
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed))
      return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    // fall through
  }
  return [];
}

export function getEmailSettings(db: Database): EmailSettings | null {
  const row = db
    .query<
      {
        maildir: string;
        personal_addresses: string;
        ignored_addresses: string;
        max_message_size: number;
        batch_size: number;
        support_ngrams: number;
        enable_extractors: number;
      },
      []
    >(
      "SELECT maildir, personal_addresses, ignored_addresses, max_message_size, batch_size, support_ngrams, enable_extractors FROM email_settings WHERE id = 1",
    )
    .get();
  if (!row) return null;
  return {
    maildir: row.maildir,
    personalAddresses: parseJsonArray(row.personal_addresses),
    ignoredAddresses: parseJsonArray(row.ignored_addresses),
    maxMessageSize: row.max_message_size,
    batchSize: row.batch_size,
    supportNgrams: Boolean(row.support_ngrams),
    enableExtractors: Boolean(row.enable_extractors),
  };
}

export function initEmailStore(db: Database, options: EmailInitOptions = {}): EmailSettings {
  const existing = getEmailSettings(db);
  if (options.reinit) {
    if (!existing) throw new Error("email store not initialized; cannot reinit");
    db.exec("BEGIN");
    try {
      db.exec("DELETE FROM email_message_labels");
      db.exec("DELETE FROM email_labels");
      db.exec("DELETE FROM email_parts");
      db.exec("DELETE FROM email_messages");
      db.exec("DELETE FROM email_contacts");
      db.exec("DELETE FROM email_folders");
      db.exec("DELETE FROM email_imap_messages");
      db.exec("DELETE FROM email_imap_folders");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return existing;
  }
  const maildir = options.maildir ?? existing?.maildir;
  if (!maildir) throw new Error("missing --maildir (and MAILDIR is not set)");
  const absoluteMaildir = path.resolve(maildir.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
  if (!existsSync(absoluteMaildir)) {
    mkdirSync(absoluteMaildir, { recursive: true, mode: 0o700 });
  } else if (!statSync(absoluteMaildir).isDirectory()) {
    throw new Error(`maildir is not a directory: ${absoluteMaildir}`);
  }
  const settings: EmailSettings = {
    maildir: absoluteMaildir,
    personalAddresses: options.personalAddresses ?? existing?.personalAddresses ?? [],
    ignoredAddresses: options.ignoredAddresses ?? existing?.ignoredAddresses ?? [],
    maxMessageSize: options.maxMessageSize ?? existing?.maxMessageSize ?? 100_000_000,
    batchSize: options.batchSize ?? existing?.batchSize ?? 50_000,
    supportNgrams: options.supportNgrams ?? existing?.supportNgrams ?? true,
    enableExtractors: options.enableExtractors ?? existing?.enableExtractors ?? false,
  };
  db.query(
    `INSERT INTO email_settings
       (id, maildir, personal_addresses, ignored_addresses, max_message_size, batch_size, support_ngrams, enable_extractors, created_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       maildir = excluded.maildir,
       personal_addresses = excluded.personal_addresses,
       ignored_addresses = excluded.ignored_addresses,
       max_message_size = excluded.max_message_size,
       batch_size = excluded.batch_size,
       support_ngrams = excluded.support_ngrams,
       enable_extractors = excluded.enable_extractors`,
  ).run(
    settings.maildir,
    JSON.stringify(settings.personalAddresses),
    JSON.stringify(settings.ignoredAddresses),
    settings.maxMessageSize,
    settings.batchSize,
    settings.supportNgrams ? 1 : 0,
    settings.enableExtractors ? 1 : 0,
    Date.now(),
  );
  return settings;
}

function compileMatchers(patterns: string[], ignoreCase = true): Array<(value: string) => boolean> {
  const matchers: Array<(value: string) => boolean> = [];
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    let regex: RegExp;
    if (pattern.length >= 2 && pattern.startsWith("/") && pattern.endsWith("/")) {
      regex = new RegExp(pattern.slice(1, -1), ignoreCase ? "i" : "");
    } else {
      const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      regex = new RegExp(`^${escaped}$`, ignoreCase ? "i" : "");
    }
    matchers.push((value) => regex.test(value));
  }
  return matchers;
}

export function isPersonalMessage(parsed: ParsedEmail, settings: EmailSettings): boolean {
  const matchers = compileMatchers(settings.personalAddresses);
  if (matchers.length === 0) return false;
  return parsed.addresses.some((address) => matchers.some((match) => match(address.email)));
}

function extractEmbeddedText(parsed: ParsedEmail): string {
  const chunks: string[] = [];
  for (const attachment of parsed.attachments) {
    if (attachment.mimeType.toLowerCase() !== "application/pdf") continue;
    try {
      const proc = Bun.spawnSync(["pdftotext", "-", "-"], {
        stdin: attachment.content,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (proc.exitCode === 0) chunks.push(proc.stdout.toString("utf8").trim());
    } catch {
      // pdftotext is optional
    }
  }
  return chunks.filter(Boolean).join("\n");
}

function getThreadId(parsed: ParsedEmail, map: Map<string, string>): string | null {
  const keys = [
    ...(parsed.threadKey ? [parsed.threadKey] : []),
    ...(parsed.inReplyTo ? [parsed.inReplyTo] : []),
    ...parsed.references,
    ...(parsed.messageId ? [parsed.messageId] : []),
  ];
  for (const key of keys) {
    const existing = map.get(key);
    if (existing) return existing;
  }
  const threadId = parsed.threadKey ?? parsed.messageId ?? null;
  if (threadId && parsed.messageId) map.set(parsed.messageId, threadId);
  if (threadId && parsed.inReplyTo) map.set(parsed.inReplyTo, threadId);
  return threadId;
}

function upsertEmail(
  db: Database,
  parsed: ParsedEmail,
  file: MaildirFile,
  settings: EmailSettings,
  threadMap: Map<string, string>,
): { id: number; inserted: boolean } {
  const isPersonal = isPersonalMessage(parsed, settings);
  const isList = Boolean(parsed.listId);
  const fileContentFlags = file.isNew ? "" : file.flags;
  const threadId = getThreadId(parsed, threadMap);
  const existing = db
    .query<{ id: number }, [string]>("SELECT id FROM email_messages WHERE path = ?")
    .get(file.path);
  const now = Date.now();
  const dateMs = parsed.dateMs ?? file.mtimeMs;
  const addressesJson = JSON.stringify(parsed.addresses);
  const headersJson = JSON.stringify(parsed.headers);
  const referencesText = parsed.references.join(" ");

  let id: number;
  let inserted = false;
  db.exec("BEGIN");
  try {
    if (existing) {
      id = existing.id;
      db.query(
        `UPDATE email_messages SET
           message_id = ?, subject = ?, from_name = ?, from_email = ?, from_text = ?, to_text = ?, cc_text = ?,
           bcc_text = ?, reply_to_text = ?, addresses_json = ?, date_ms = ?, priority = ?, list_id = ?,
           in_reply_to = ?, references_text = ?, thread_id = ?, maildir = ?, filename = ?, size = ?, mtime_ms = ?,
           ctime_ms = ?, maildir_flags = ?, is_new = ?, has_attachment = ?, is_signed = ?, is_encrypted = ?,
           is_list = ?, is_personal = ?, is_calendar = ?, body = ?, embed = ?, attachments_text = ?,
           headers_json = ?, content_hash = ?, raw_size = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        parsed.messageId || null,
        parsed.subject,
        parsed.fromName,
        parsed.fromEmail,
        parsed.fromText,
        parsed.toText,
        parsed.ccText,
        parsed.bccText,
        parsed.replyToText,
        addressesJson,
        dateMs,
        parsed.priority,
        parsed.listId,
        parsed.inReplyTo,
        referencesText,
        threadId,
        file.maildir,
        file.filename,
        file.size,
        file.mtimeMs,
        file.ctimeMs,
        fileContentFlags,
        file.isNew ? 1 : 0,
        parsed.attachments.length > 0 ? 1 : 0,
        parsed.isSigned ? 1 : 0,
        parsed.isEncrypted ? 1 : 0,
        isList ? 1 : 0,
        isPersonal ? 1 : 0,
        parsed.isCalendar ? 1 : 0,
        parsed.body,
        parsed.embed,
        parsed.attachmentsText,
        headersJson,
        parsed.contentHash,
        parsed.rawSize,
        now,
        id,
      );
      db.query("DELETE FROM email_parts WHERE message_id = ?").run(id);
    } else {
      const row = db
        .query<{ id: number }, (string | number | null)[]>(
          `INSERT INTO email_messages
             (message_id, subject, from_name, from_email, from_text, to_text, cc_text, bcc_text, reply_to_text,
              addresses_json, date_ms, priority, list_id, in_reply_to, references_text, thread_id, maildir, path,
              filename, size, mtime_ms, ctime_ms, maildir_flags, is_new, has_attachment, is_signed, is_encrypted,
              is_list, is_personal, is_calendar, body, embed, attachments_text, headers_json, content_hash, raw_size,
              created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             RETURNING id`,
        )
        .get(
          parsed.messageId || null,
          parsed.subject,
          parsed.fromName,
          parsed.fromEmail,
          parsed.fromText,
          parsed.toText,
          parsed.ccText,
          parsed.bccText,
          parsed.replyToText,
          addressesJson,
          dateMs,
          parsed.priority,
          parsed.listId,
          parsed.inReplyTo,
          referencesText,
          threadId,
          file.maildir,
          file.path,
          file.filename,
          file.size,
          file.mtimeMs,
          file.ctimeMs,
          fileContentFlags,
          file.isNew ? 1 : 0,
          parsed.attachments.length > 0 ? 1 : 0,
          parsed.isSigned ? 1 : 0,
          parsed.isEncrypted ? 1 : 0,
          isList ? 1 : 0,
          isPersonal ? 1 : 0,
          parsed.isCalendar ? 1 : 0,
          parsed.body,
          parsed.embed,
          parsed.attachmentsText,
          headersJson,
          parsed.contentHash,
          parsed.rawSize,
          now,
          now,
        );
      if (!row) throw new Error("failed to insert email message");
      id = row.id;
      inserted = true;
    }
    for (const part of parsed.parts) {
      db.query(
        `INSERT INTO email_parts (message_id, part_index, mime_type, filename, content_id, disposition, is_attachment, size)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        part.partIndex,
        part.mimeType,
        part.filename,
        part.contentId,
        part.disposition,
        part.isAttachment ? 1 : 0,
        part.size,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { id, inserted };
}

export async function emailIndex(
  db: Database,
  options: EmailIndexOptions = {},
): Promise<EmailIndexResult> {
  const settings = getEmailSettings(db);
  if (!settings)
    throw new Error("email store not initialized; run 'phi email init --maildir <path>'");
  const result: EmailIndexResult = {
    total: 0,
    indexed: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    skipped: 0,
    errors: [],
  };
  const existingRows = db
    .query<
      {
        id: number;
        path: string;
        size: number;
        mtime_ms: number;
        ctime_ms: number;
        content_hash: string;
      },
      []
    >("SELECT id, path, size, mtime_ms, ctime_ms, content_hash FROM email_messages")
    .all();
  const existingByPath = new Map(existingRows.map((row) => [row.path, row]));
  const existingCount = existingRows.length;
  const scan = scanMaildir(settings.maildir, {
    skipNoUpdate: existingCount > 0 && !options.reindex,
  });
  result.total = scan.files.length;

  if (options.reindex) {
    db.exec("DELETE FROM email_message_labels");
    db.exec("DELETE FROM email_parts");
    db.exec("DELETE FROM email_messages");
    db.exec("DELETE FROM email_contacts");
    db.exec("DELETE FROM email_folders");
    existingByPath.clear();
  }

  const folderStates = new Map(
    db
      .query<{ path: string; mtime_ms: number }, []>("SELECT path, mtime_ms FROM email_folders")
      .all()
      .map((row) => [row.path, row.mtime_ms]),
  );

  const threadMap = new Map<string, string>();
  for (const row of db
    .query<{ message_id: string | null; thread_id: string | null }, []>(
      "SELECT message_id, thread_id FROM email_messages WHERE thread_id IS NOT NULL",
    )
    .all()) {
    if (row.message_id && row.thread_id) threadMap.set(row.message_id, row.thread_id);
  }

  const seenPaths = new Set<string>();
  const folderMtimes = new Map<string, { maildir: string; mtimeMs: number }>();

  for (const folder of scan.folders) {
    folderMtimes.set(folder.absPath, { maildir: folder.maildir, mtimeMs: folder.mtimeMs });
  }

  for (const file of scan.files) seenPaths.add(file.path);

  for (const file of scan.files) {
    const folderMtime = folderMtimes.get(file.folderAbs)?.mtimeMs;
    const previousFolderMtime = folderStates.get(file.maildir);
    if (
      options.lazycheck &&
      !options.reindex &&
      folderMtime !== undefined &&
      previousFolderMtime !== undefined &&
      folderMtime === previousFolderMtime &&
      existingByPath.has(file.path)
    ) {
      result.unchanged += 1;
      continue;
    }
    const existing = existingByPath.get(file.path);
    if (
      existing &&
      !options.reindex &&
      existing.size === file.size &&
      existing.mtime_ms === file.mtimeMs
    ) {
      result.unchanged += 1;
      continue;
    }
    if (file.size > settings.maxMessageSize) {
      result.skipped += 1;
      result.errors.push(`skipped oversized message: ${file.path}`);
      continue;
    }
    try {
      const raw = readFileSync(file.path);
      const parsed = await parseRawEmail(raw);
      const upserted = upsertEmail(db, parsed, file, settings, threadMap);
      if (upserted.inserted) result.indexed += 1;
      else result.updated += 1;
    } catch (error) {
      result.skipped += 1;
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push(`${file.path}: ${message}`);
    }
  }

  if (!options.nocleanup && !options.reindex) {
    const skippedPrefixes = scan.skippedDirs.map((dir) => `${path.resolve(dir)}${path.sep}`);
    for (const row of existingRows) {
      if (seenPaths.has(row.path)) continue;
      if (skippedPrefixes.some((prefix) => path.resolve(row.path).startsWith(prefix))) continue;
      db.query("DELETE FROM email_messages WHERE id = ?").run(row.id);
      result.removed += 1;
    }
  }

  const now = Date.now();
  for (const [folderAbs, info] of folderMtimes) {
    db.query(
      `INSERT INTO email_folders (path, maildir, mtime_ms, scanned_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET maildir = excluded.maildir, mtime_ms = excluded.mtime_ms, scanned_at = excluded.scanned_at`,
    ).run(folderAbs, info.maildir, info.mtimeMs, now);
  }
  rebuildContacts(db, settings);
  return result;
}

export async function addEmailFile(
  db: Database,
  filePath: string,
): Promise<{ id: number; inserted: boolean }> {
  const settings = getEmailSettings(db);
  if (!settings)
    throw new Error("email store not initialized; run 'phi email init --maildir <path>'");
  const absolute = path.resolve(filePath);
  if (!path.isAbsolute(filePath)) throw new Error(`file path must be absolute: ${filePath}`);
  const stat = statSync(absolute);
  if (!stat.isFile()) throw new Error(`not a file: ${absolute}`);
  const folderAbs = path.dirname(path.dirname(absolute));
  if (
    !absolute.includes(`${path.sep}cur${path.sep}`) &&
    !absolute.includes(`${path.sep}new${path.sep}`)
  ) {
    throw new Error(
      `not a Maildir message path (expected .../cur/<file> or .../new/<file>): ${absolute}`,
    );
  }
  const filename = path.basename(absolute);
  const subdir = absolute.includes(`${path.sep}new${path.sep}`) ? "new" : "cur";
  const parsedName = parseMaildirFilename(filename);
  const maildir = maildirRelative(settings.maildir, folderAbs);
  const file: MaildirFile = {
    path: absolute,
    folderAbs,
    maildir,
    subdir,
    filename,
    basename: parsedName.basename,
    flags: subdir === "new" ? "" : parsedName.flags,
    isNew: subdir === "new",
    size: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    ctimeMs: Math.round(stat.ctimeMs),
  };
  const threadMap = new Map<string, string>();
  for (const row of db
    .query<{ message_id: string | null; thread_id: string | null }, []>(
      "SELECT message_id, thread_id FROM email_messages WHERE thread_id IS NOT NULL",
    )
    .all()) {
    if (row.message_id && row.thread_id) threadMap.set(row.message_id, row.thread_id);
  }
  const raw = readFileSync(absolute);
  const parsed = await parseRawEmail(raw);
  if (settings.enableExtractors) parsed.embed = extractEmbeddedText(parsed);
  const upserted = upsertEmail(db, parsed, file, settings, threadMap);
  rebuildContacts(db, settings);
  return upserted;
}

export function removeEmailFiles(db: Database, files: string[]): number {
  let removed = 0;
  for (const file of files) {
    const result = db.query("DELETE FROM email_messages WHERE path = ?").run(path.resolve(file));
    removed += Number(result.changes);
  }
  const settings = getEmailSettings(db);
  if (settings) rebuildContacts(db, settings);
  return removed;
}

export function getEmailRowById(db: Database, id: number): EmailRow | null {
  return db.query<EmailRow, [number]>("SELECT * FROM email_messages WHERE id = ?").get(id) ?? null;
}

export function getEmailRowByPath(db: Database, filePath: string): EmailRow | null {
  return (
    db
      .query<EmailRow, [string]>("SELECT * FROM email_messages WHERE path = ?")
      .get(path.resolve(filePath)) ?? null
  );
}

export function getEmailRowByMessageId(db: Database, messageId: string): EmailRow | null {
  const normalized = messageId.replace(/^<|>$/g, "");
  return (
    db
      .query<EmailRow, [string]>("SELECT * FROM email_messages WHERE message_id = ? LIMIT 1")
      .get(normalized) ?? null
  );
}

export function getEmailParts(db: Database, messageId: number): EmailPartRow[] {
  return db
    .query<EmailPartRow, [number]>(
      "SELECT * FROM email_parts WHERE message_id = ? ORDER BY part_index",
    )
    .all(messageId);
}

export function getEmailLabelsForMessage(db: Database, messageId: number): string[] {
  return db
    .query<{ name: string }, [number]>(
      `SELECT l.name FROM email_labels l
       JOIN email_message_labels ml ON ml.label_id = l.id
       WHERE ml.message_id = ? ORDER BY l.name`,
    )
    .all(messageId)
    .map((row) => row.name);
}

export function rowToDocument(db: Database, row: EmailRow): EmailDocument {
  const labels = getEmailLabelsForMessage(db, row.id);
  const { addresses_json: _addresses, headers_json: _headers, ...rest } = row;
  void _addresses;
  void _headers;
  return {
    ...rest,
    labels,
    tags: labels,
    parts: getEmailParts(db, row.id),
  };
}

export function rebuildContacts(db: Database, settings: EmailSettings): void {
  const ignored = compileMatchers(settings.ignoredAddresses);
  const rows = db
    .query<
      {
        from_name: string;
        from_email: string;
        addresses_json: string;
        date_ms: number | null;
        mtime_ms: number;
        is_personal: number;
        body: string;
      },
      []
    >(
      "SELECT from_name, from_email, addresses_json, date_ms, mtime_ms, is_personal, body FROM email_messages ORDER BY COALESCE(date_ms, mtime_ms) ASC",
    )
    .all();
  interface Acc {
    email: string;
    name: string;
    lastSeen: number;
    frequency: number;
    personal: boolean;
  }
  const contacts = new Map<string, Acc>();
  for (const row of rows) {
    let addresses: AddressEntry[] = [];
    try {
      const parsed: unknown = JSON.parse(row.addresses_json);
      if (Array.isArray(parsed)) addresses = parsed as AddressEntry[];
    } catch {
      addresses = [];
    }
    if (addresses.length === 0 && row.from_email) {
      addresses = [{ name: row.from_name, email: row.from_email, kind: "from" }];
    }
    const ts = Math.floor((row.date_ms ?? row.mtime_ms) / 1000);
    const seen = new Set<string>();
    for (const address of addresses) {
      const email = address.email.trim().toLowerCase();
      if (!email || seen.has(email)) continue;
      seen.add(email);
      if (ignored.some((match) => match(email))) continue;
      let acc = contacts.get(email);
      if (!acc) {
        acc = { email, name: "", lastSeen: 0, frequency: 0, personal: false };
        contacts.set(email, acc);
      }
      if (address.name.trim()) acc.name = address.name.trim();
      acc.frequency += 1;
      acc.lastSeen = Math.max(acc.lastSeen, ts);
      if (row.is_personal) acc.personal = true;
    }
  }
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM email_contacts");
    for (const contact of contacts.values()) {
      const display = contact.name
        ? /[",]/.test(contact.name)
          ? `"${contact.name.replaceAll('"', '\\"')}" <${contact.email}>`
          : `${contact.name} <${contact.email}>`
        : contact.email;
      db.query(
        "INSERT INTO email_contacts (email, name, display, last_seen, personal, frequency) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        contact.email,
        contact.name,
        display,
        contact.lastSeen,
        contact.personal ? 1 : 0,
        contact.frequency,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getContacts(db: Database): ContactRow[] {
  return db
    .query<ContactRow, []>(
      "SELECT email, name, display, last_seen, personal, frequency FROM email_contacts ORDER BY email",
    )
    .all();
}

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Database } from "bun:sqlite";
import { parseRawEmail, type AddressEntry, type ParsedEmail } from "./parser";

export interface EmailSettings {
  personalAddresses: string[];
  ignoredAddresses: string[];
  maxMessageSize: number;
  batchSize: number;
  supportNgrams: boolean;
  enableExtractors: boolean;
}

export interface EmailSettingsInput {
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
  source: string;
  imap_account: string | null;
  imap_folder: string | null;
  imap_uid_validity: number | null;
  imap_uid: number | null;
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
  quiet?: boolean;
}

export interface EmailIndexResult {
  total: number;
  updated: number;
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

export interface ImapIdentity {
  account: string;
  folder: string;
  uidValidity: number;
  uid: number;
}

export interface StoreEmailOptions {
  folder?: string;
  flags?: string;
  isNew?: boolean;
  source?: "local" | "file" | "imap";
  imap?: ImapIdentity;
  rebuildContacts?: boolean;
}

export interface ImapRawMessage {
  uid: number;
  flags: string[];
  raw: Buffer;
}

const EMAIL_ROW_COLUMNS = `id, message_id, subject, from_name, from_email, from_text, to_text, cc_text, bcc_text,
  reply_to_text, addresses_json, date_ms, priority, list_id, in_reply_to, references_text, thread_id,
  maildir, path, filename, size, mtime_ms, ctime_ms, maildir_flags, is_new, has_attachment, is_signed,
  is_encrypted, is_list, is_personal, is_calendar, language, body, embed, attachments_text, headers_json,
  content_hash, raw_size, created_at, updated_at, source, imap_account, imap_folder, imap_uid_validity, imap_uid`;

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
        personal_addresses: string;
        ignored_addresses: string;
        max_message_size: number;
        batch_size: number;
        support_ngrams: number;
        enable_extractors: number;
      },
      []
    >(
      "SELECT personal_addresses, ignored_addresses, max_message_size, batch_size, support_ngrams, enable_extractors FROM email_settings WHERE id = 1",
    )
    .get();
  if (!row) return null;
  return {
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
      db.exec("DELETE FROM email_imap_folders");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return existing;
  }
  const settings: EmailSettings = {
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
     VALUES (1, '', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       personal_addresses = excluded.personal_addresses,
       ignored_addresses = excluded.ignored_addresses,
       max_message_size = excluded.max_message_size,
       batch_size = excluded.batch_size,
       support_ngrams = excluded.support_ngrams,
       enable_extractors = excluded.enable_extractors`,
  ).run(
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

function loadThreadMap(db: Database): Map<string, string> {
  const threadMap = new Map<string, string>();
  for (const row of db
    .query<{ message_id: string | null; thread_id: string | null }, []>(
      "SELECT message_id, thread_id FROM email_messages WHERE thread_id IS NOT NULL",
    )
    .all()) {
    if (row.message_id && row.thread_id) threadMap.set(row.message_id, row.thread_id);
  }
  return threadMap;
}

export function normalizeFolder(folder: string | undefined): string {
  const trimmed = (folder ?? "").trim();
  if (!trimmed) return "/local";
  return `/${trimmed.replace(/^\/+/, "").replace(/\/+$/, "")}`;
}

export function parseEmailRef(ref: string | number): number | null {
  if (typeof ref === "number") return Number.isInteger(ref) && ref > 0 ? ref : null;
  const match = /^(?:db:\/\/email\/)?(\d+)$/.exec(ref.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function emailRef(id: number): string {
  return `db://email/${id}`;
}

function upsertParsedEmail(
  db: Database,
  raw: Buffer,
  parsed: ParsedEmail,
  meta: StoreEmailOptions,
  settings: EmailSettings,
  threadMap: Map<string, string>,
  existingId?: number,
): { id: number; inserted: boolean } {
  const isPersonal = isPersonalMessage(parsed, settings);
  const isList = Boolean(parsed.listId);
  const threadId = getThreadId(parsed, threadMap);
  const now = Date.now();
  const dateMs = parsed.dateMs ?? now;
  const folder = normalizeFolder(meta.folder);
  const flags = meta.flags ?? "";
  const isNew = meta.isNew ? 1 : 0;
  const source = meta.source ?? (meta.imap ? "imap" : "local");
  const addressesJson = JSON.stringify(parsed.addresses);
  const headersJson = JSON.stringify(parsed.headers);
  const referencesText = parsed.references.join(" ");
  const totalSize = raw.length;

  let existing: { id: number; created_at: number } | null = null;
  if (existingId !== undefined) {
    existing =
      db
        .query<{ id: number; created_at: number }, [number]>(
          "SELECT id, created_at FROM email_messages WHERE id = ?",
        )
        .get(existingId) ?? null;
  } else if (meta.imap) {
    existing =
      db
        .query<{ id: number; created_at: number }, [string, string, number, number]>(
          `SELECT id, created_at FROM email_messages
           WHERE imap_account = ? AND imap_folder = ? AND imap_uid_validity = ? AND imap_uid = ?`,
        )
        .get(meta.imap.account, meta.imap.folder, meta.imap.uidValidity, meta.imap.uid) ?? null;
  }

  let id: number;
  let inserted = false;
  if (existing) {
    id = existing.id;
    db.query(
      `UPDATE email_messages SET
         message_id = ?, subject = ?, from_name = ?, from_email = ?, from_text = ?, to_text = ?, cc_text = ?,
         bcc_text = ?, reply_to_text = ?, addresses_json = ?, date_ms = ?, priority = ?, list_id = ?,
         in_reply_to = ?, references_text = ?, thread_id = ?, maildir = ?, path = ?, filename = ?, size = ?,
         mtime_ms = ?, ctime_ms = ?, maildir_flags = ?, is_new = ?, has_attachment = ?, is_signed = ?,
         is_encrypted = ?, is_list = ?, is_personal = ?, is_calendar = ?, body = ?, embed = ?,
         attachments_text = ?, headers_json = ?, content_hash = ?, raw_size = ?, raw = ?,
         source = ?, imap_account = ?, imap_folder = ?, imap_uid_validity = ?, imap_uid = ?, updated_at = ?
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
      folder,
      emailRef(id),
      `email-${id}`,
      totalSize,
      parsed.dateMs ?? now,
      now,
      flags,
      isNew,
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
      raw,
      source,
      meta.imap?.account ?? null,
      meta.imap?.folder ?? null,
      meta.imap?.uidValidity ?? null,
      meta.imap?.uid ?? null,
      now,
      id,
    );
    db.query("DELETE FROM email_parts WHERE message_id = ?").run(id);
  } else {
    const tempPath = `pending:${randomUUID()}`;
    const row = db
      .query<{ id: number }, (string | number | Buffer | null)[]>(
        `INSERT INTO email_messages
           (message_id, subject, from_name, from_email, from_text, to_text, cc_text, bcc_text, reply_to_text,
            addresses_json, date_ms, priority, list_id, in_reply_to, references_text, thread_id, maildir, path,
            filename, size, mtime_ms, ctime_ms, maildir_flags, is_new, has_attachment, is_signed, is_encrypted,
            is_list, is_personal, is_calendar, body, embed, attachments_text, headers_json, content_hash, raw_size,
            raw, source, imap_account, imap_folder, imap_uid_validity, imap_uid, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        folder,
        tempPath,
        "email.eml",
        totalSize,
        parsed.dateMs ?? now,
        now,
        flags,
        isNew,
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
        raw,
        source,
        meta.imap?.account ?? null,
        meta.imap?.folder ?? null,
        meta.imap?.uidValidity ?? null,
        meta.imap?.uid ?? null,
        now,
        now,
      );
    if (!row) throw new Error("failed to insert email message");
    id = row.id;
    db.query("UPDATE email_messages SET path = ?, filename = ? WHERE id = ?").run(
      emailRef(id),
      `email-${id}`,
      id,
    );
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
  return { id, inserted };
}

export async function storeEmailBuffer(
  db: Database,
  raw: Buffer,
  options: StoreEmailOptions = {},
): Promise<{ id: number; inserted: boolean }> {
  const settings = getEmailSettings(db);
  if (!settings) throw new Error("email store not initialized; run 'phi email init'");
  const parsed = await parseRawEmail(raw);
  if (settings.enableExtractors) parsed.embed = extractEmbeddedText(parsed);
  const threadMap = loadThreadMap(db);
  db.exec("BEGIN");
  try {
    const result = upsertParsedEmail(db, raw, parsed, options, settings, threadMap);
    db.exec("COMMIT");
    if (options.rebuildContacts !== false) rebuildContacts(db, settings);
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function storeImapMessages(
  db: Database,
  identity: { account: string; folder: string; uidValidity: number; logicalFolder: string },
  messages: ImapRawMessage[],
  options: { rebuildContacts?: boolean } = {},
): Promise<{ inserted: number; updated: number; errors: string[] }> {
  const settings = getEmailSettings(db);
  if (!settings) throw new Error("email store not initialized; run 'phi email init'");
  const parsedMessages: Array<{ raw: Buffer; parsed: ParsedEmail; uid: number; flags: string }> =
    [];
  const errors: string[] = [];
  for (const message of messages) {
    try {
      const parsed = await parseRawEmail(message.raw);
      if (settings.enableExtractors) parsed.embed = extractEmbeddedText(parsed);
      const flags = formatFlagLetters(message.flags);
      parsedMessages.push({ raw: message.raw, parsed, uid: message.uid, flags });
    } catch (error) {
      errors.push(`UID ${message.uid}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (parsedMessages.length === 0) return { inserted: 0, updated: 0, errors };
  const threadMap = loadThreadMap(db);
  let inserted = 0;
  let updated = 0;
  db.exec("BEGIN");
  try {
    for (const item of parsedMessages) {
      const result = upsertParsedEmail(
        db,
        item.raw,
        item.parsed,
        {
          folder: identity.logicalFolder,
          flags: item.flags,
          source: "imap",
          imap: {
            account: identity.account,
            folder: identity.folder,
            uidValidity: identity.uidValidity,
            uid: item.uid,
          },
        },
        settings,
        threadMap,
      );
      if (result.inserted) inserted += 1;
      else updated += 1;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (options.rebuildContacts) rebuildContacts(db, settings);
  return { inserted, updated, errors };
}

function formatFlagLetters(flags: string[]): string {
  const map: Record<string, string> = {
    "\\seen": "S",
    "\\answered": "R",
    "\\flagged": "F",
    "\\deleted": "T",
    "\\draft": "D",
  };
  const letters = new Set<string>();
  for (const flag of flags) {
    const letter = map[flag.toLowerCase()];
    if (letter) letters.add(letter);
  }
  return [...letters].sort().join("");
}

export async function emailIndex(
  db: Database,
  options: EmailIndexOptions = {},
): Promise<EmailIndexResult> {
  const settings = getEmailSettings(db);
  if (!settings) throw new Error("email store not initialized; run 'phi email init'");
  void options;
  const rows = db
    .query<
      {
        id: number;
        raw: Uint8Array | null;
        maildir: string;
        maildir_flags: string;
        is_new: number;
        source: string;
        imap_account: string | null;
        imap_folder: string | null;
        imap_uid_validity: number | null;
        imap_uid: number | null;
      },
      []
    >(
      `SELECT id, raw, maildir, maildir_flags, is_new, source, imap_account, imap_folder,
              imap_uid_validity, imap_uid FROM email_messages ORDER BY id`,
    )
    .all();
  const result: EmailIndexResult = { total: rows.length, updated: 0, errors: [] };
  const threadMap = loadThreadMap(db);
  for (const row of rows) {
    if (!row.raw) continue;
    try {
      const raw = Buffer.from(row.raw);
      const parsed = await parseRawEmail(raw);
      if (settings.enableExtractors) parsed.embed = extractEmbeddedText(parsed);
      db.exec("BEGIN");
      try {
        upsertParsedEmail(
          db,
          raw,
          parsed,
          {
            folder: row.maildir,
            flags: row.maildir_flags,
            isNew: Boolean(row.is_new),
            source: row.source as StoreEmailOptions["source"],
            imap:
              row.imap_account &&
              row.imap_folder &&
              row.imap_uid_validity !== null &&
              row.imap_uid !== null
                ? {
                    account: row.imap_account,
                    folder: row.imap_folder,
                    uidValidity: row.imap_uid_validity,
                    uid: row.imap_uid,
                  }
                : undefined,
          },
          settings,
          threadMap,
          row.id,
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      result.updated += 1;
    } catch (error) {
      result.errors.push(
        `message ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  rebuildContacts(db, settings);
  return result;
}

export async function addEmailFile(
  db: Database,
  filePath: string,
): Promise<{ id: number; inserted: boolean }> {
  const absolute = path.resolve(filePath);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new Error(`not a file: ${absolute}`);
  }
  const raw = readFileSync(absolute);
  return storeEmailBuffer(db, raw, {
    folder: "/imported",
    source: "file",
    rebuildContacts: true,
  });
}

export function removeEmailMessages(db: Database, refs: Array<string | number>): number {
  let removed = 0;
  for (const ref of refs) {
    const id = parseEmailRef(ref);
    if (id === null) continue;
    const result = db.query("DELETE FROM email_messages WHERE id = ?").run(id);
    removed += Number(result.changes);
  }
  const settings = getEmailSettings(db);
  if (settings) rebuildContacts(db, settings);
  return removed;
}

export function getEmailRowById(db: Database, id: number): EmailRow | null {
  return (
    db
      .query<EmailRow, [number]>(`SELECT ${EMAIL_ROW_COLUMNS} FROM email_messages WHERE id = ?`)
      .get(id) ?? null
  );
}

export function getEmailRowByPath(db: Database, filePath: string): EmailRow | null {
  return (
    db
      .query<EmailRow, [string]>(`SELECT ${EMAIL_ROW_COLUMNS} FROM email_messages WHERE path = ?`)
      .get(filePath.trim()) ?? null
  );
}

export function getEmailRowByMessageId(db: Database, messageId: string): EmailRow | null {
  const normalized = messageId.replace(/^<|>$/g, "");
  return (
    db
      .query<EmailRow, [string]>(
        `SELECT ${EMAIL_ROW_COLUMNS} FROM email_messages WHERE message_id = ? LIMIT 1`,
      )
      .get(normalized) ?? null
  );
}

export function getEmailRaw(db: Database, id: number): Buffer | null {
  const row = db
    .query<{ raw: Uint8Array | null }, [number]>("SELECT raw FROM email_messages WHERE id = ?")
    .get(id);
  if (!row?.raw) return null;
  return Buffer.from(row.raw);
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
      "SELECT email, name, display, last_seen, personal, frequency FROM email_contacts ORDER BY frequency DESC, last_seen DESC, email ASC",
    )
    .all();
}

import { chmodSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import type {
  MessageDirection,
  MessageListQuery,
  MessageListResponse,
  MessageRecord,
  PhoneSourceConfig,
} from "@phi/shared";
import type { IngestResult, InboundMessage } from "./types";

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lines (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  country TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  device_id TEXT,
  sim_slot INTEGER,
  carrier TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL DEFAULT 'sms',
  line_id TEXT NOT NULL REFERENCES lines(id),
  provider_message_id TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'inbound',
  from_e164 TEXT,
  from_raw TEXT,
  to_e164 TEXT,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  raw_payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(line_id, provider_message_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_received_at ON messages(received_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_e164);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  body,
  from_e164,
  to_e164,
  content='messages',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, body, from_e164, to_e164)
  VALUES (new.id, new.body, coalesce(new.from_e164, ''), coalesce(new.to_e164, ''));
END;

CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body, from_e164, to_e164)
  VALUES ('delete', old.id, old.body, coalesce(old.from_e164, ''), coalesce(old.to_e164, ''));
END;

CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body, from_e164, to_e164)
  VALUES ('delete', old.id, old.body, coalesce(old.from_e164, ''), coalesce(old.to_e164, ''));
  INSERT INTO messages_fts(rowid, body, from_e164, to_e164)
  VALUES (new.id, new.body, coalesce(new.from_e164, ''), coalesce(new.to_e164, ''));
END;
`;

const MESSAGE_SELECT = `
SELECT
  m.id,
  m.channel,
  l.id AS source,
  l.country,
  l.phone_e164 AS line_phone,
  m.provider_message_id,
  m.direction,
  m.from_e164,
  m.from_raw,
  m.to_e164,
  m.body,
  m.received_at,
  m.created_at
FROM messages m
JOIN lines l ON l.id = m.line_id
`;

interface MessageRow {
  id: number;
  channel: string;
  source: string;
  country: string;
  line_phone: string;
  provider_message_id: string;
  direction: string;
  from_e164: string | null;
  from_raw: string | null;
  to_e164: string | null;
  body: string;
  received_at: number;
  created_at: number;
}

function rowToMessage(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    channel: "sms",
    source: row.source,
    country: row.country,
    linePhone: row.line_phone,
    providerMessageId: row.provider_message_id,
    direction: row.direction as MessageDirection,
    from: row.from_e164,
    fromRaw: row.from_raw,
    to: row.to_e164,
    body: row.body,
    receivedAt: new Date(row.received_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function openDatabase(databasePath: string): Database {
  const dir = path.dirname(databasePath);
  const existed = existsSync(databasePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(databasePath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  if (!existed) {
    try {
      chmodSync(databasePath, 0o600);
    } catch {
      // chmod is best effort on filesystems without POSIX modes.
    }
  }
  return db;
}

export function migrate(db: Database): void {
  const versionRow = db.query("PRAGMA user_version").get() as { user_version: number } | null;
  const version = versionRow?.user_version ?? 0;
  if (version === SCHEMA_VERSION) return;
  if (version > SCHEMA_VERSION) {
    throw new Error(`database schema ${version} is newer than supported ${SCHEMA_VERSION}`);
  }
  db.exec("BEGIN");
  try {
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function upsertLine(db: Database, source: PhoneSourceConfig): void {
  db.query(
    `INSERT INTO lines (id, kind, country, phone_e164, device_id, sim_slot, carrier, enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(id) DO UPDATE SET
       kind = excluded.kind,
       country = excluded.country,
       phone_e164 = excluded.phone_e164,
       device_id = excluded.device_id,
       sim_slot = excluded.sim_slot,
       carrier = excluded.carrier,
       enabled = 1,
       updated_at = excluded.updated_at`,
  ).run(
    source.name,
    source.type,
    source.country,
    source.phoneNumber,
    source.deviceId ?? null,
    source.simSlot ?? null,
    source.carrier ?? null,
    Date.now(),
  );
}

export function insertMessage(
  db: Database,
  sourceName: string,
  message: InboundMessage,
): IngestResult {
  const inserted = db
    .query<
      { id: number },
      [string, string, string | null, string | null, string | null, string, number, string, number]
    >(
      `INSERT INTO messages
        (channel, line_id, provider_message_id, direction, from_e164, from_raw, to_e164, body, received_at, raw_payload, created_at)
       VALUES ('sms', ?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(line_id, provider_message_id) DO NOTHING
       RETURNING id`,
    )
    .get(
      sourceName,
      message.providerMessageId,
      message.from,
      message.fromRaw,
      message.to,
      message.body,
      message.receivedAt,
      JSON.stringify(message.raw),
      Date.now(),
    );
  if (inserted) return { id: inserted.id, deduped: false };
  const existing = db
    .query<{ id: number }, [string, string]>(
      "SELECT id FROM messages WHERE line_id = ? AND provider_message_id = ?",
    )
    .get(sourceName, message.providerMessageId);
  if (!existing) throw new Error("message insert conflicted but no existing row was found");
  return { id: existing.id, deduped: true };
}

interface ListFilters {
  where: string[];
  params: (string | number)[];
}

function buildFilters(query: MessageListQuery): ListFilters {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (query.source) {
    where.push("m.line_id = ?");
    params.push(query.source);
  }
  if (query.country) {
    where.push("l.country = ?");
    params.push(query.country.toUpperCase());
  }
  if (query.from) {
    where.push("(m.from_e164 = ? OR m.from_raw = ?)");
    params.push(query.from, query.from);
  }
  if (query.since !== undefined) {
    where.push("m.received_at >= ?");
    params.push(parseMessageTime(query.since, "since"));
  }
  if (query.until !== undefined) {
    where.push("m.received_at <= ?");
    params.push(parseMessageTime(query.until, "until"));
  }
  return { where, params };
}

export function parseMessageTime(value: string | number, label = "timestamp"): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new Error(`invalid ${label}`);
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return parseMessageTime(Number(trimmed), label);
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) throw new Error(`invalid ${label}: ${value}`);
  return parsed;
}

function executeList(db: Database, query: MessageListQuery, ftsTerm?: string): MessageListResponse {
  const filters = buildFilters(query);
  const where = [...filters.where];
  const params = [...filters.params];
  let from = "FROM messages m JOIN lines l ON l.id = m.line_id";
  if (ftsTerm !== undefined) {
    where.unshift("m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
    params.unshift(ftsTerm);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;
  const rows = db
    .query<MessageRow, (string | number)[]>(
      `${MESSAGE_SELECT} ${whereSql} ORDER BY m.received_at DESC, m.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit + 1, offset);
  const hasMore = rows.length > limit;
  return {
    items: rows.slice(0, limit).map(rowToMessage),
    limit,
    offset,
    hasMore,
  };
}

function quoteFtsTerms(query: string): string {
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => `"${term.replaceAll('"', '""')}"`)
    .join(" ");
}

export function listMessages(db: Database, query: MessageListQuery): MessageListResponse {
  if (!query.q) return executeList(db, query);
  const q = query.q.trim();
  if (!q) return executeList(db, { ...query, q: undefined });
  // Trigram FTS cannot match terms shorter than three characters; use LIKE for those.
  const plainTerm = q.replace(/^"|"$/g, "");
  if (plainTerm.length < 3 || /[^\p{L}\p{N}\s"*:()^-]/u.test(q)) {
    return executeLike(db, query, q);
  }
  try {
    return executeList(db, query, q);
  } catch {
    const literal = quoteFtsTerms(q);
    if (!literal) return executeList(db, { ...query, q: undefined });
    try {
      return executeList(db, query, literal);
    } catch {
      return executeLike(db, query, q);
    }
  }
}

function executeLike(db: Database, query: MessageListQuery, q: string): MessageListResponse {
  const filters = buildFilters(query);
  const where = [...filters.where];
  const params = [...filters.params];
  const pattern = `%${q.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
  where.unshift(
    "(m.body LIKE ? ESCAPE '\\' OR coalesce(m.from_e164, m.from_raw, '') LIKE ? ESCAPE '\\')",
  );
  params.unshift(pattern, pattern);
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;
  const rows = db
    .query<MessageRow, (string | number)[]>(
      `${MESSAGE_SELECT} ${whereSql} ORDER BY m.received_at DESC, m.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit + 1, offset);
  const hasMore = rows.length > limit;
  return {
    items: rows.slice(0, limit).map(rowToMessage),
    limit,
    offset,
    hasMore,
  };
}

export function getMessage(db: Database, id: number): MessageRecord | null {
  const row = db.query<MessageRow, [number]>(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id);
  return row ? rowToMessage(row) : null;
}

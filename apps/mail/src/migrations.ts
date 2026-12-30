import { existsSync, readFileSync, statSync } from "node:fs";
import type { Database } from "bun:sqlite";

export interface Migration {
  version: number;
  name: string;
  up: (db: Database) => void;
}

export interface MigrationInfo {
  version: number;
  name: string;
}

export interface MigrationStatus {
  currentVersion: number;
  latestVersion: number;
  pending: MigrationInfo[];
}

export interface MigrationRunResult {
  fromVersion: number;
  toVersion: number;
  applied: MigrationInfo[];
}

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

const EMAIL_SCHEMA = `
CREATE TABLE IF NOT EXISTS email_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  maildir TEXT NOT NULL,
  personal_addresses TEXT NOT NULL DEFAULT '[]',
  ignored_addresses TEXT NOT NULL DEFAULT '[]',
  max_message_size INTEGER NOT NULL DEFAULT 100000000,
  batch_size INTEGER NOT NULL DEFAULT 50000,
  support_ngrams INTEGER NOT NULL DEFAULT 1,
  enable_extractors INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS email_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT,
  subject TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  from_email TEXT NOT NULL DEFAULT '',
  from_text TEXT NOT NULL DEFAULT '',
  to_text TEXT NOT NULL DEFAULT '',
  cc_text TEXT NOT NULL DEFAULT '',
  bcc_text TEXT NOT NULL DEFAULT '',
  reply_to_text TEXT NOT NULL DEFAULT '',
  addresses_json TEXT NOT NULL DEFAULT '[]',
  date_ms INTEGER,
  priority TEXT NOT NULL DEFAULT 'normal',
  list_id TEXT,
  in_reply_to TEXT,
  references_text TEXT NOT NULL DEFAULT '',
  thread_id TEXT,
  maildir TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  ctime_ms INTEGER NOT NULL,
  maildir_flags TEXT NOT NULL DEFAULT '',
  is_new INTEGER NOT NULL DEFAULT 0,
  has_attachment INTEGER NOT NULL DEFAULT 0,
  is_signed INTEGER NOT NULL DEFAULT 0,
  is_encrypted INTEGER NOT NULL DEFAULT 0,
  is_list INTEGER NOT NULL DEFAULT 0,
  is_personal INTEGER NOT NULL DEFAULT 0,
  is_calendar INTEGER NOT NULL DEFAULT 0,
  language TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  embed TEXT NOT NULL DEFAULT '',
  attachments_text TEXT NOT NULL DEFAULT '',
  headers_json TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL,
  raw_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_messages_date ON email_messages(date_ms);
CREATE INDEX IF NOT EXISTS idx_email_messages_msgid ON email_messages(message_id);
CREATE INDEX IF NOT EXISTS idx_email_messages_thread ON email_messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_email_messages_maildir ON email_messages(maildir);
CREATE INDEX IF NOT EXISTS idx_email_messages_changed ON email_messages(ctime_ms);

CREATE TABLE IF NOT EXISTS email_parts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  part_index INTEGER NOT NULL,
  mime_type TEXT NOT NULL,
  filename TEXT,
  content_id TEXT,
  disposition TEXT,
  is_attachment INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  UNIQUE(message_id, part_index)
);
CREATE INDEX IF NOT EXISTS idx_email_parts_message ON email_parts(message_id);

CREATE TABLE IF NOT EXISTS email_contacts (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  display TEXT NOT NULL DEFAULT '',
  last_seen INTEGER NOT NULL DEFAULT 0,
  personal INTEGER NOT NULL DEFAULT 0,
  frequency INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS email_labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS email_message_labels (
  message_id INTEGER NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES email_labels(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, label_id)
);
CREATE INDEX IF NOT EXISTS idx_email_message_labels_label ON email_message_labels(label_id);

CREATE TABLE IF NOT EXISTS email_folders (
  path TEXT PRIMARY KEY,
  maildir TEXT NOT NULL,
  mtime_ms INTEGER NOT NULL,
  scanned_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS email_fts USING fts5(
  subject,
  from_text,
  to_text,
  cc_text,
  bcc_text,
  body,
  embed,
  attachments_text,
  content='email_messages',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS email_messages_ai AFTER INSERT ON email_messages BEGIN
  INSERT INTO email_fts(rowid, subject, from_text, to_text, cc_text, bcc_text, body, embed, attachments_text)
  VALUES (new.id, new.subject, new.from_text, new.to_text, new.cc_text, new.bcc_text, new.body, new.embed, new.attachments_text);
END;

CREATE TRIGGER IF NOT EXISTS email_messages_ad AFTER DELETE ON email_messages BEGIN
  INSERT INTO email_fts(email_fts, rowid, subject, from_text, to_text, cc_text, bcc_text, body, embed, attachments_text)
  VALUES ('delete', old.id, old.subject, old.from_text, old.to_text, old.cc_text, old.bcc_text, old.body, old.embed, old.attachments_text);
END;

CREATE TRIGGER IF NOT EXISTS email_messages_au AFTER UPDATE ON email_messages BEGIN
  INSERT INTO email_fts(email_fts, rowid, subject, from_text, to_text, cc_text, bcc_text, body, embed, attachments_text)
  VALUES ('delete', old.id, old.subject, old.from_text, old.to_text, old.cc_text, old.bcc_text, old.body, old.embed, old.attachments_text);
  INSERT INTO email_fts(rowid, subject, from_text, to_text, cc_text, bcc_text, body, embed, attachments_text)
  VALUES (new.id, new.subject, new.from_text, new.to_text, new.cc_text, new.bcc_text, new.body, new.embed, new.attachments_text);
END;
`;

const IMAP_SCHEMA = `
CREATE TABLE IF NOT EXISTS email_imap_folders (
  account TEXT NOT NULL,
  folder TEXT NOT NULL,
  uid_validity INTEGER,
  uid_next INTEGER,
  last_uid INTEGER NOT NULL DEFAULT 0,
  last_sync_at INTEGER,
  last_error TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(account, folder)
);

CREATE TABLE IF NOT EXISTS email_imap_messages (
  account TEXT NOT NULL,
  folder TEXT NOT NULL,
  uid_validity INTEGER NOT NULL,
  uid INTEGER NOT NULL,
  file_path TEXT NOT NULL,
  flags TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(account, folder, uid_validity, uid)
);
CREATE INDEX IF NOT EXISTS idx_email_imap_messages_path ON email_imap_messages(file_path);
`;

function migrateV4(db: Database): void {
  const columns = new Set(
    (db.query("PRAGMA table_info(email_messages)").all() as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  if (!columns.has("raw")) db.exec("ALTER TABLE email_messages ADD COLUMN raw BLOB");
  if (!columns.has("source")) {
    db.exec("ALTER TABLE email_messages ADD COLUMN source TEXT NOT NULL DEFAULT 'local'");
  }
  if (!columns.has("imap_account"))
    db.exec("ALTER TABLE email_messages ADD COLUMN imap_account TEXT");
  if (!columns.has("imap_folder"))
    db.exec("ALTER TABLE email_messages ADD COLUMN imap_folder TEXT");
  if (!columns.has("imap_uid_validity")) {
    db.exec("ALTER TABLE email_messages ADD COLUMN imap_uid_validity INTEGER");
  }
  if (!columns.has("imap_uid")) db.exec("ALTER TABLE email_messages ADD COLUMN imap_uid INTEGER");

  type LegacyRow = {
    id: number;
    path: string;
    imap_account: string | null;
    imap_folder: string | null;
    imap_uid_validity: number | null;
    imap_uid: number | null;
  };
  const legacyRows = db
    .query<LegacyRow, []>(
      `SELECT m.id, m.path, im.account AS imap_account, im.folder AS imap_folder,
              im.uid_validity AS imap_uid_validity, im.uid AS imap_uid
       FROM email_messages m
       LEFT JOIN email_imap_messages im ON im.file_path = m.path`,
    )
    .all();
  for (const row of legacyRows) {
    let raw: Buffer | null = null;
    try {
      if (existsSync(row.path) && statSync(row.path).isFile()) {
        raw = readFileSync(row.path);
      }
    } catch {
      raw = null;
    }
    if (!raw) {
      db.query("DELETE FROM email_messages WHERE id = ?").run(row.id);
      continue;
    }
    db.query(
      `UPDATE email_messages SET
         raw = ?, path = ?, filename = ?, source = ?,
         imap_account = ?, imap_folder = ?, imap_uid_validity = ?, imap_uid = ?
       WHERE id = ?`,
    ).run(
      raw,
      `db://email/${row.id}`,
      `email-${row.id}`,
      row.imap_account ? "imap" : "local",
      row.imap_account,
      row.imap_folder,
      row.imap_uid_validity,
      row.imap_uid,
      row.id,
    );
  }
  db.exec("DROP TABLE IF EXISTS email_imap_messages");
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_email_messages_imap_identity
     ON email_messages(imap_account, imap_folder, imap_uid_validity, imap_uid)
     WHERE imap_account IS NOT NULL`,
  );
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "phone messages and FTS",
    up: (db) => db.exec(SCHEMA),
  },
  {
    version: 2,
    name: "email storage and FTS",
    up: (db) => db.exec(EMAIL_SCHEMA),
  },
  {
    version: 3,
    name: "IMAP sync state",
    up: (db) => db.exec(IMAP_SCHEMA),
  },
  {
    version: 4,
    name: "SQLite email raw blobs",
    up: migrateV4,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export function getSchemaVersion(db: Database): number {
  const row = db.query("PRAGMA user_version").get() as { user_version: number } | null;
  return row?.user_version ?? 0;
}

export function migrationStatus(db: Database): MigrationStatus {
  const currentVersion = getSchemaVersion(db);
  return {
    currentVersion,
    latestVersion: LATEST_SCHEMA_VERSION,
    pending: MIGRATIONS.filter((migration) => migration.version > currentVersion).map(
      (migration) => ({ version: migration.version, name: migration.name }),
    ),
  };
}

export function runMigrations(db: Database): MigrationRunResult {
  const status = migrationStatus(db);
  if (status.currentVersion > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `database schema ${status.currentVersion} is newer than supported ${LATEST_SCHEMA_VERSION}`,
    );
  }
  if (status.pending.length === 0) {
    return {
      fromVersion: status.currentVersion,
      toVersion: status.currentVersion,
      applied: [],
    };
  }
  const applied: MigrationInfo[] = [];
  db.exec("BEGIN");
  try {
    for (const migration of MIGRATIONS) {
      if (migration.version <= status.currentVersion) continue;
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      applied.push({ version: migration.version, name: migration.name });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return {
    fromVersion: status.currentVersion,
    toVersion: applied[applied.length - 1]?.version ?? status.currentVersion,
    applied,
  };
}

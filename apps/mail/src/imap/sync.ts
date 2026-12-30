import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type { ImapAccountConfig } from "@phi/shared";
import { sortFlags } from "../email/maildir";
import { emailIndex, getEmailSettings, type EmailIndexResult } from "../email/store";
import {
  formatImapFlags,
  ImapClient,
  type ImapFetchedMessage,
  type ImapFlagsMessage,
} from "./client";

export interface ImapFolderState {
  account: string;
  folder: string;
  uidValidity: number | null;
  uidNext: number | null;
  lastUid: number;
  lastSyncAt: number | null;
  lastError: string | null;
}

export interface ImapMapping {
  account: string;
  folder: string;
  uidValidity: number;
  uid: number;
  filePath: string;
  flags: string;
}

export interface ImapFolderSyncResult {
  account: string;
  folder: string;
  uidValidity: number;
  uidNext: number | null;
  lastUid: number;
  exists: number;
  fetched: number;
  flagsUpdated: number;
}

export interface ImapSyncLoggerEvent {
  level: "info" | "error";
  msg: string;
  fields?: Record<string, unknown>;
}

export interface ImapSyncOptions {
  full?: boolean;
  signal?: AbortSignal;
  logger?: (event: ImapSyncLoggerEvent) => void;
  timeoutMs?: number;
}

export interface ImapSyncResult {
  folders: ImapFolderSyncResult[];
  errors: string[];
  index: EmailIndexResult | null;
}

function getFolderState(db: Database, account: string, folder: string): ImapFolderState | null {
  const row = db
    .query<
      {
        account: string;
        folder: string;
        uid_validity: number | null;
        uid_next: number | null;
        last_uid: number;
        last_sync_at: number | null;
        last_error: string | null;
      },
      [string, string]
    >(
      `SELECT account, folder, uid_validity, uid_next, last_uid, last_sync_at, last_error
       FROM email_imap_folders WHERE account = ? AND folder = ?`,
    )
    .get(account, folder);
  if (!row) return null;
  return {
    account: row.account,
    folder: row.folder,
    uidValidity: row.uid_validity,
    uidNext: row.uid_next,
    lastUid: row.last_uid,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
  };
}

function upsertFolderState(
  db: Database,
  state: {
    account: string;
    folder: string;
    uidValidity: number;
    uidNext: number | null;
    lastUid: number;
    lastSyncAt: number | null;
    lastError: string | null;
  },
): void {
  db.query(
    `INSERT INTO email_imap_folders
       (account, folder, uid_validity, uid_next, last_uid, last_sync_at, last_error, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account, folder) DO UPDATE SET
       uid_validity = excluded.uid_validity,
       uid_next = excluded.uid_next,
       last_uid = excluded.last_uid,
       last_sync_at = excluded.last_sync_at,
       last_error = excluded.last_error,
       updated_at = excluded.updated_at`,
  ).run(
    state.account,
    state.folder,
    state.uidValidity,
    state.uidNext,
    state.lastUid,
    state.lastSyncAt,
    state.lastError,
    Date.now(),
  );
}

function getMappings(
  db: Database,
  account: string,
  folder: string,
  uidValidity: number,
): Map<number, ImapMapping> {
  const rows = db
    .query<
      {
        account: string;
        folder: string;
        uid_validity: number;
        uid: number;
        file_path: string;
        flags: string;
      },
      [string, string, number]
    >(
      `SELECT account, folder, uid_validity, uid, file_path, flags
       FROM email_imap_messages
       WHERE account = ? AND folder = ? AND uid_validity = ?`,
    )
    .all(account, folder, uidValidity);
  return new Map(
    rows.map((row) => [
      row.uid,
      {
        account: row.account,
        folder: row.folder,
        uidValidity: row.uid_validity,
        uid: row.uid,
        filePath: row.file_path,
        flags: row.flags,
      },
    ]),
  );
}

function upsertMapping(
  db: Database,
  mapping: {
    account: string;
    folder: string;
    uidValidity: number;
    uid: number;
    filePath: string;
    flags: string;
  },
): void {
  db.query(
    `INSERT INTO email_imap_messages
       (account, folder, uid_validity, uid, file_path, flags, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account, folder, uid_validity, uid) DO UPDATE SET
       file_path = excluded.file_path,
       flags = excluded.flags,
       updated_at = excluded.updated_at`,
  ).run(
    mapping.account,
    mapping.folder,
    mapping.uidValidity,
    mapping.uid,
    mapping.filePath,
    mapping.flags,
    Date.now(),
  );
}

function deleteMapping(db: Database, mapping: ImapMapping): void {
  db.query(
    `DELETE FROM email_imap_messages
     WHERE account = ? AND folder = ? AND uid_validity = ? AND uid = ?`,
  ).run(mapping.account, mapping.folder, mapping.uidValidity, mapping.uid);
}

function ensureMaildir(folderAbs: string): void {
  mkdirSync(folderAbs, { recursive: true, mode: 0o755 });
  for (const subdir of ["cur", "new", "tmp"]) {
    mkdirSync(path.join(folderAbs, subdir), { recursive: true, mode: 0o755 });
  }
}

export function folderDirectoryName(folder: string): string {
  const cleaned = folder.replaceAll("/", ".").replaceAll("\\", ".").replaceAll("\0", "").trim();
  const safe = cleaned.replace(/^\.+/, "_");
  return safe || "INBOX";
}

export function imapFolderPath(
  maildirRoot: string,
  account: ImapAccountConfig,
  folder: string,
): string {
  return path.join(maildirRoot, account.maildir, folderDirectoryName(folder));
}

function removeSyncedFolder(
  db: Database,
  accountName: string,
  folder: string,
  root: string,
  account: ImapAccountConfig,
): void {
  const mappingRows = db
    .query<
      { uid_validity: number; uid: number; file_path: string; flags: string },
      [string, string]
    >(
      `SELECT uid_validity, uid, file_path, flags FROM email_imap_messages
       WHERE account = ? AND folder = ?`,
    )
    .all(accountName, folder);
  const accountRoot = path.resolve(root, account.maildir);
  for (const row of mappingRows) {
    const mapping: ImapMapping = {
      account: accountName,
      folder,
      uidValidity: row.uid_validity,
      uid: row.uid,
      filePath: row.file_path,
      flags: row.flags,
    };
    const resolved = path.resolve(mapping.filePath);
    if (resolved.startsWith(`${accountRoot}${path.sep}`)) {
      try {
        unlinkSync(resolved);
      } catch {
        // file may already be gone
      }
    }
    db.query("DELETE FROM email_messages WHERE path = ?").run(resolved);
    deleteMapping(db, mapping);
  }
  db.query("DELETE FROM email_imap_messages WHERE account = ? AND folder = ?").run(
    accountName,
    folder,
  );
}

function writeMaildirMessage(folderAbs: string, uid: number, flags: string, body: Buffer): string {
  const curDir = path.join(folderAbs, "cur");
  const tmpDir = path.join(folderAbs, "tmp");
  mkdirSync(curDir, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });
  const filename = `imap-${uid}:2,${sortFlags(flags)}`;
  const target = path.join(curDir, filename);
  const temp = path.join(
    tmpDir,
    `imap-${uid}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`,
  );
  writeFileSync(temp, body, { mode: 0o600 });
  renameSync(temp, target);
  return target;
}

function syncFolder(
  db: Database,
  client: ImapClient,
  account: ImapAccountConfig,
  folder: string,
  root: string,
  options: ImapSyncOptions,
): Promise<ImapFolderSyncResult> {
  return syncFolderInner(db, client, account, folder, root, options);
}

async function syncFolderInner(
  db: Database,
  client: ImapClient,
  account: ImapAccountConfig,
  folder: string,
  root: string,
  options: ImapSyncOptions,
): Promise<ImapFolderSyncResult> {
  const folderAbs = imapFolderPath(root, account, folder);
  ensureMaildir(folderAbs);
  const selected = await client.select(folder);
  if (selected.uidValidity === null) {
    throw new Error(`IMAP server did not report UIDVALIDITY for ${account.name}/${folder}`);
  }
  const uidValidity = selected.uidValidity;
  const previous = getFolderState(db, account.name, folder);
  const reset =
    Boolean(options.full) ||
    (previous !== null && previous.uidValidity !== null && previous.uidValidity !== uidValidity);
  if (reset) {
    removeSyncedFolder(db, account.name, folder, root, account);
  }

  const effectivePrevious = reset ? null : previous;
  const lastUidBefore = effectivePrevious?.lastUid ?? 0;
  const startUid = options.full || reset ? 1 : lastUidBefore + 1;
  const uidNext = selected.uidNext;
  const shouldFetch =
    options.full || reset || (uidNext === null ? selected.exists > 0 : startUid < uidNext);
  let fetched = 0;
  let maxFetchedUid = 0;
  let flagsUpdated = 0;
  let stateLastUid = reset ? 0 : lastUidBefore;

  if (shouldFetch) {
    const range = reset || options.full ? "1:*" : `${startUid}:*`;
    const currentMappings = getMappings(db, account.name, folder, uidValidity);
    await client.uidFetchMessages(range, (message: ImapFetchedMessage) => {
      const flags = formatImapFlags(message.flags);
      const target = writeMaildirMessage(folderAbs, message.uid, flags, message.body);
      const previousMapping = currentMappings.get(message.uid);
      if (previousMapping && previousMapping.filePath !== target) {
        const previousPath = path.resolve(previousMapping.filePath);
        const accountRoot = path.resolve(root, account.maildir);
        if (previousPath.startsWith(`${accountRoot}${path.sep}`)) {
          try {
            unlinkSync(previousPath);
          } catch {
            // old file already gone
          }
        }
        db.query("DELETE FROM email_messages WHERE path = ?").run(previousPath);
      }
      upsertMapping(db, {
        account: account.name,
        folder,
        uidValidity,
        uid: message.uid,
        filePath: target,
        flags,
      });
      currentMappings.set(message.uid, {
        account: account.name,
        folder,
        uidValidity,
        uid: message.uid,
        filePath: target,
        flags,
      });
      fetched += 1;
      if (message.uid > maxFetchedUid) maxFetchedUid = message.uid;
    });
    const uidNextFloor = uidNext !== null && uidNext > 0 ? uidNext - 1 : 0;
    stateLastUid = Math.max(reset ? 0 : lastUidBefore, maxFetchedUid, uidNextFloor, stateLastUid);
  } else {
    stateLastUid = Math.max(stateLastUid, uidNext !== null && uidNext > 0 ? uidNext - 1 : 0);
  }

  upsertFolderState(db, {
    account: account.name,
    folder,
    uidValidity,
    uidNext,
    lastUid: stateLastUid,
    lastSyncAt: Date.now(),
    lastError: null,
  });

  if (selected.exists > 0) {
    const mappings = getMappings(db, account.name, folder, uidValidity);
    await client.uidFetchFlags("1:*", (message: ImapFlagsMessage) => {
      const mapping = mappings.get(message.uid);
      if (!mapping) return;
      const newFlags = formatImapFlags(message.flags);
      if (newFlags === mapping.flags) return;
      const oldPath = path.resolve(mapping.filePath);
      if (!existsSync(oldPath)) return;
      const curDir = path.join(folderAbs, "cur");
      mkdirSync(curDir, { recursive: true });
      const newPath = path.join(curDir, `imap-${message.uid}:2,${sortFlags(newFlags)}`);
      if (newPath !== oldPath) {
        renameSync(oldPath, newPath);
        db.query(
          `UPDATE email_messages
           SET path = ?, filename = ?, maildir_flags = ?, updated_at = ?
           WHERE path = ?`,
        ).run(newPath, path.basename(newPath), sortFlags(newFlags), Date.now(), oldPath);
      }
      upsertMapping(db, {
        account: account.name,
        folder,
        uidValidity,
        uid: message.uid,
        filePath: newPath,
        flags: newFlags,
      });
      mapping.filePath = newPath;
      mapping.flags = newFlags;
      flagsUpdated += 1;
    });
  }

  return {
    account: account.name,
    folder,
    uidValidity,
    uidNext,
    lastUid: stateLastUid,
    exists: selected.exists,
    fetched,
    flagsUpdated,
  };
}

export async function syncImapAccounts(
  db: Database,
  accounts: ImapAccountConfig[],
  options: ImapSyncOptions = {},
): Promise<ImapSyncResult> {
  const settings = getEmailSettings(db);
  if (!settings) {
    throw new Error("email store not initialized; run 'phi email init --maildir <path>'");
  }
  const result: ImapSyncResult = { folders: [], errors: [], index: null };
  const log = options.logger ?? (() => {});
  let needsIndex = false;
  for (const account of accounts) {
    let client: ImapClient | null = null;
    try {
      client = await ImapClient.connect({
        host: account.host,
        port: account.port,
        tls: account.tls,
        username: account.username,
        password: account.password,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      });
      for (const folder of account.folders) {
        try {
          const synced = await syncFolder(db, client, account, folder, settings.maildir, options);
          result.folders.push(synced);
          if (synced.fetched > 0 || synced.flagsUpdated > 0) needsIndex = true;
          log({
            level: "info",
            msg: "imap folder synced",
            fields: {
              account: account.name,
              folder,
              fetched: synced.fetched,
              flagsUpdated: synced.flagsUpdated,
              lastUid: synced.lastUid,
            },
          });
        } catch (error) {
          const message = `${account.name}/${folder}: ${errorMessage(error)}`;
          result.errors.push(message);
          needsIndex = true;
          log({
            level: "error",
            msg: "imap folder sync failed",
            fields: { account: account.name, folder, error: errorMessage(error) },
          });
          const state = getFolderState(db, account.name, folder);
          if (state?.uidValidity !== null && state?.uidValidity !== undefined) {
            upsertFolderState(db, {
              ...state,
              uidValidity: state.uidValidity,
              lastError: errorMessage(error),
            });
          }
        }
      }
    } catch (error) {
      const message = `${account.name}: ${errorMessage(error)}`;
      result.errors.push(message);
      log({
        level: "error",
        msg: "imap account sync failed",
        fields: { account: account.name, error: errorMessage(error) },
      });
    } finally {
      if (client) await client.logout();
    }
  }
  if (needsIndex) {
    result.index = await emailIndex(db);
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

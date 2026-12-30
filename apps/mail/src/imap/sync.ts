import type { Database } from "bun:sqlite";
import type { ImapAccountConfig } from "@phi/shared";
import { getEmailSettings, normalizeFolder, rebuildContacts } from "../email/store";
import {
  formatImapFlags,
  ImapClient,
  type ImapFetchedMessage,
  type ImapFlagsMessage,
} from "./client";
import { storeImapMessages, type ImapRawMessage } from "../email/store";

export interface ImapFolderState {
  account: string;
  folder: string;
  uidValidity: number | null;
  uidNext: number | null;
  lastUid: number;
  lastSyncAt: number | null;
  lastError: string | null;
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
  recovered: boolean;
  errors: string[];
}

export interface ImapSyncLoggerEvent {
  level: "info" | "error";
  msg: string;
  fields?: Record<string, unknown>;
}

export interface ImapSyncProgress {
  phase: "fetch" | "index";
  account?: string;
  folder?: string;
  fetched?: number;
  uid?: number;
}

export interface ImapSyncOptions {
  full?: boolean;
  signal?: AbortSignal;
  logger?: (event: ImapSyncLoggerEvent) => void;
  onProgress?: (progress: ImapSyncProgress) => void;
  timeoutMs?: number;
  batchSize?: number;
}

export interface ImapSyncResult {
  folders: ImapFolderSyncResult[];
  errors: string[];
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

export function folderDirectoryName(folder: string): string {
  const cleaned = folder.replaceAll("/", ".").replaceAll("\\", ".").replaceAll("\0", "").trim();
  const safe = cleaned.replace(/^\.+/, "_");
  return safe || "INBOX";
}

export function logicalFolderPath(account: ImapAccountConfig, folder: string): string {
  const prefix = account.folderPrefix || account.name;
  return normalizeFolder(`/${prefix}/${folderDirectoryName(folder)}`);
}

function compressUidSet(uids: number[]): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  let index = 0;
  while (index < sorted.length) {
    const start = sorted[index] as number;
    let end = start;
    while (index + 1 < sorted.length && (sorted[index + 1] as number) === end + 1) {
      index += 1;
      end = sorted[index] as number;
    }
    parts.push(start === end ? `${start}` : `${start}:${end}`);
    index += 1;
  }
  return parts.join(",");
}

function deleteFolderMessages(db: Database, account: string, folder: string): void {
  db.query("DELETE FROM email_messages WHERE imap_account = ? AND imap_folder = ?").run(
    account,
    folder,
  );
}

function loadExistingImapRows(
  db: Database,
  account: string,
  folder: string,
  uidValidity: number,
): Map<number, { id: number; flags: string }> {
  const rows = db
    .query<{ id: number; imap_uid: number; maildir_flags: string }, [string, string, number]>(
      `SELECT id, imap_uid, maildir_flags FROM email_messages
       WHERE imap_account = ? AND imap_folder = ? AND imap_uid_validity = ?`,
    )
    .all(account, folder, uidValidity);
  return new Map(rows.map((row) => [row.imap_uid, { id: row.id, flags: row.maildir_flags }]));
}

async function syncFolder(
  db: Database,
  client: ImapClient,
  account: ImapAccountConfig,
  folder: string,
  options: ImapSyncOptions,
): Promise<ImapFolderSyncResult> {
  const selected = await client.select(folder);
  if (selected.uidValidity === null) {
    throw new Error(`IMAP server did not report UIDVALIDITY for ${account.name}/${folder}`);
  }
  const uidValidity = selected.uidValidity;
  const logicalFolder = logicalFolderPath(account, folder);
  const previous = getFolderState(db, account.name, folder);
  const hasOtherValidity = Boolean(
    db
      .query<{ present: number }, [string, string, number]>(
        `SELECT 1 AS present FROM email_messages
         WHERE imap_account = ? AND imap_folder = ? AND imap_uid_validity != ? LIMIT 1`,
      )
      .get(account.name, folder, uidValidity),
  );
  const reset =
    Boolean(options.full) ||
    hasOtherValidity ||
    (previous !== null && previous.uidValidity !== null && previous.uidValidity !== uidValidity);
  if (reset) {
    deleteFolderMessages(db, account.name, folder);
  }
  const existing = reset
    ? new Map<number, { id: number; flags: string }>()
    : loadExistingImapRows(db, account.name, folder, uidValidity);
  const recovered = !reset && previous === null && existing.size > 0;

  const serverFlags = new Map<number, string[]>();
  await client.uidFetchFlags("1:*", (message: ImapFlagsMessage) => {
    serverFlags.set(message.uid, message.flags);
  });

  let flagsUpdated = 0;
  const missingUids: number[] = [];
  for (const [uid, rawFlags] of serverFlags) {
    const row = existing.get(uid);
    const flags = formatImapFlags(rawFlags);
    if (!row) {
      missingUids.push(uid);
      continue;
    }
    if (flags !== row.flags) {
      const now = Date.now();
      db.query(
        `UPDATE email_messages
         SET maildir_flags = ?, is_new = 0, ctime_ms = ?, updated_at = ?
         WHERE id = ?`,
      ).run(flags, now, now, row.id);
      flagsUpdated += 1;
    }
  }
  missingUids.sort((a, b) => a - b);

  const maxServerUid = Math.max(0, ...serverFlags.keys());
  const batchSize = Math.max(1, options.batchSize ?? 50);
  let fetched = 0;
  let lastUid = maxServerUid;
  const parseErrors: string[] = [];

  const persistState = () => {
    upsertFolderState(db, {
      account: account.name,
      folder,
      uidValidity,
      uidNext: selected.uidNext,
      lastUid,
      lastSyncAt: Date.now(),
      lastError: null,
    });
  };
  persistState();

  for (let index = 0; index < missingUids.length; index += batchSize) {
    const batchUids = missingUids.slice(index, index + batchSize);
    const batchMessages: ImapRawMessage[] = [];
    const flagsByUid = new Map<number, string[]>();
    for (const uid of batchUids) flagsByUid.set(uid, serverFlags.get(uid) ?? []);
    await client.uidFetchMessages(compressUidSet(batchUids), (message: ImapFetchedMessage) => {
      batchMessages.push({
        uid: message.uid,
        flags: message.flags.length > 0 ? message.flags : (flagsByUid.get(message.uid) ?? []),
        raw: message.body,
      });
    });
    const stored = await storeImapMessages(
      db,
      {
        account: account.name,
        folder,
        uidValidity,
        logicalFolder,
      },
      batchMessages,
      { rebuildContacts: false },
    );
    fetched += stored.inserted + stored.updated;
    for (const error of stored.errors) parseErrors.push(error);
    if (batchUids.length > 0) {
      lastUid = Math.max(lastUid, ...batchUids);
    }
    persistState();
    options.onProgress?.({
      phase: "fetch",
      account: account.name,
      folder,
      fetched,
      uid: lastUid,
    });
  }

  return {
    account: account.name,
    folder,
    uidValidity,
    uidNext: selected.uidNext,
    lastUid,
    exists: selected.exists,
    fetched,
    flagsUpdated,
    recovered,
    errors: parseErrors.map((error) => `${account.name}/${folder}: ${error}`),
  };
}

export async function syncImapAccounts(
  db: Database,
  accounts: ImapAccountConfig[],
  options: ImapSyncOptions = {},
): Promise<ImapSyncResult> {
  const emailSettings = getEmailSettings(db);
  if (!emailSettings) throw new Error("email store not initialized; run 'phi email init'");
  const result: ImapSyncResult = { folders: [], errors: [] };
  const log = options.logger ?? (() => {});
  let needsContacts = false;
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
          const synced = await syncFolder(db, client, account, folder, options);
          result.folders.push(synced);
          for (const error of synced.errors) result.errors.push(error);
          if (synced.fetched > 0 || synced.flagsUpdated > 0 || synced.recovered) {
            needsContacts = true;
          }
          log({
            level: "info",
            msg: "imap folder synced",
            fields: {
              account: account.name,
              folder,
              fetched: synced.fetched,
              flagsUpdated: synced.flagsUpdated,
              lastUid: synced.lastUid,
              recovered: synced.recovered,
            },
          });
        } catch (error) {
          const message = `${account.name}/${folder}: ${errorMessage(error)}`;
          result.errors.push(message);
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
  if (needsContacts) {
    options.onProgress?.({ phase: "index" });
    rebuildContacts(db, emailSettings);
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

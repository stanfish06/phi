import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Database } from "bun:sqlite";
import { findEmailMessages } from "./query";
import { getEmailRowByPath, getEmailLabelsForMessage } from "./store";

export function validateLabel(label: string): void {
  if (!label) throw new Error("label must not be empty");
  const first = label[0] as string;
  if (first === "+" || first === "-") {
    throw new Error(`invalid label (must not start with + or -): ${label}`);
  }
  for (const char of label) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || /\s/.test(char) || `"$',/\``.includes(char)) {
      throw new Error(`invalid label character in: ${label}`);
    }
  }
}

export function parseLabelDelta(input: string[]): { add: string[]; remove: string[] } {
  const add: string[] = [];
  const remove: string[] = [];
  for (const token of input) {
    for (const part of token.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("+")) {
        const name = trimmed.slice(1);
        validateLabel(name);
        add.push(name);
      } else if (trimmed.startsWith("-")) {
        const name = trimmed.slice(1);
        validateLabel(name);
        remove.push(name);
      } else {
        throw new Error(`label delta must start with + or -: ${trimmed}`);
      }
    }
  }
  return { add, remove };
}

function ensureLabel(db: Database, name: string): number {
  const existing = db
    .query<{ id: number }, [string]>("SELECT id FROM email_labels WHERE name = ?")
    .get(name);
  if (existing) return existing.id;
  const inserted = db
    .query<{ id: number }, [string]>("INSERT INTO email_labels (name) VALUES (?) RETURNING id")
    .get(name);
  if (!inserted) throw new Error(`failed to create label: ${name}`);
  return inserted.id;
}

function getLabelId(db: Database, name: string): number | null {
  return (
    db.query<{ id: number }, [string]>("SELECT id FROM email_labels WHERE name = ?").get(name)
      ?.id ?? null
  );
}

function cleanUnusedLabels(db: Database): void {
  db.query(
    "DELETE FROM email_labels WHERE id NOT IN (SELECT DISTINCT label_id FROM email_message_labels)",
  ).run();
}

export interface LabelUpdateResult {
  matched: number;
  updated: number;
  messages: string[];
}

export function updateLabels(
  db: Database,
  query: string,
  deltaInput: string[],
  options: { dryRun?: boolean } = {},
): LabelUpdateResult {
  const { add, remove } = parseLabelDelta(deltaInput);
  const labelDelta = [...add.map((name) => `+${name}`), ...remove.map((name) => `-${name}`)].join(
    ",",
  );
  const matches = findEmailMessages(db, query, { sortfield: "date" });
  const lines = matches.items.map((item) => item.path);

  if (options.dryRun) {
    for (const item of matches.items) {
      console.log(`labels: apply ${labelDelta} to ${item.path}`);
    }
    return { matched: matches.items.length, updated: 0, messages: lines };
  }

  db.exec("BEGIN");
  try {
    for (const item of matches.items) {
      for (const label of add) {
        const labelId = ensureLabel(db, label);
        db.query(
          "INSERT OR IGNORE INTO email_message_labels (message_id, label_id) VALUES (?, ?)",
        ).run(item.id, labelId);
      }
      for (const label of remove) {
        const labelId = getLabelId(db, label);
        if (labelId !== null) {
          db.query("DELETE FROM email_message_labels WHERE message_id = ? AND label_id = ?").run(
            item.id,
            labelId,
          );
        }
      }
    }
    cleanUnusedLabels(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { matched: matches.items.length, updated: matches.items.length, messages: lines };
}

export function clearLabels(
  db: Database,
  query: string,
  options: { dryRun?: boolean } = {},
): LabelUpdateResult {
  const matches = findEmailMessages(db, query, { sortfield: "date" });
  if (options.dryRun) {
    for (const item of matches.items) console.log(`labels: clear all from ${item.path}`);
    return {
      matched: matches.items.length,
      updated: 0,
      messages: matches.items.map((item) => item.path),
    };
  }
  db.exec("BEGIN");
  try {
    for (const item of matches.items) {
      db.query("DELETE FROM email_message_labels WHERE message_id = ?").run(item.id);
    }
    cleanUnusedLabels(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return {
    matched: matches.items.length,
    updated: matches.items.length,
    messages: matches.items.map((item) => item.path),
  };
}

export function listLabels(db: Database, _verbose = false): Array<{ name: string; count: number }> {
  return db
    .query<{ name: string; count: number }, []>(
      `SELECT l.name AS name, COUNT(ml.message_id) AS count
       FROM email_labels l
       LEFT JOIN email_message_labels ml ON ml.label_id = l.id
       GROUP BY l.id
       ORDER BY l.name COLLATE NOCASE`,
    )
    .all()
    .map((row) => ({ name: row.name, count: row.count }));
}

export function exportLabels(db: Database, target?: string): string {
  const messages = db
    .query<{ id: number; path: string; message_id: string | null }, []>(
      `SELECT DISTINCT m.id, m.path, m.message_id
       FROM email_messages m
       JOIN email_message_labels ml ON ml.message_id = m.id
       ORDER BY m.path`,
    )
    .all();
  const rows = messages.map((message) => ({
    path: message.path,
    message_id: message.message_id,
    labels: getEmailLabelsForMessage(db, message.id).join(","),
  }));

  let outputPath: string;
  if (!target) {
    outputPath = path.resolve(
      process.cwd(),
      `mu-labels-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`,
    );
  } else if (existsSync(target) && statSync(target).isDirectory()) {
    outputPath = path.join(
      target,
      `mu-labels-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`,
    );
  } else if (target.endsWith("/")) {
    mkdirSync(target, { recursive: true });
    outputPath = path.join(
      target,
      `mu-labels-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`,
    );
  } else {
    outputPath = path.resolve(target);
  }

  const blocks: string[] = [";; mu-labels-export v1"];
  for (const row of rows) {
    blocks.push(`path:${row.path}`);
    blocks.push(`message-id:${row.message_id ?? ""}`);
    blocks.push(`labels:${row.labels}`);
    blocks.push("");
  }
  writeFileSync(outputPath, `${blocks.join("\n")}\n`, "utf8");
  return outputPath;
}

export function importLabels(
  db: Database,
  file: string,
  options: { dryRun?: boolean } = {},
): { updated: number; skipped: number } {
  const content = readFileSync(file, "utf8");
  const lines = content.split(/\r?\n/);
  const entries: Array<{ path: string; messageId: string; labels: string[] }> = [];
  let current: { path?: string; messageId?: string; labels?: string[] } = {};
  const flush = () => {
    if (current.path !== undefined || current.messageId !== undefined) {
      entries.push({
        path: current.path ?? "",
        messageId: current.messageId ?? "",
        labels: current.labels ?? [],
      });
    }
    current = {};
  };
  for (const line of lines) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (line.startsWith(";;")) continue;
    if (line.startsWith("path:")) current.path = line.slice("path:".length).trim();
    else if (line.startsWith("message-id:"))
      current.messageId = line.slice("message-id:".length).trim();
    else if (line.startsWith("labels:")) {
      current.labels = line
        .slice("labels:".length)
        .split(",")
        .map((label) => label.trim())
        .filter(Boolean);
    }
  }
  flush();

  let updated = 0;
  let skipped = 0;
  db.exec("BEGIN");
  try {
    for (const entry of entries) {
      let targets: Array<{ id: number; path: string }> = [];
      if (entry.path) {
        const row = getEmailRowByPath(db, entry.path);
        if (row) targets = [{ id: row.id, path: row.path }];
      }
      if (targets.length === 0 && entry.messageId) {
        targets = db
          .query<{ id: number; path: string }, [string]>(
            "SELECT id, path FROM email_messages WHERE message_id = ?",
          )
          .all(entry.messageId);
      }
      if (targets.length === 0) {
        skipped += 1;
        continue;
      }
      for (const label of entry.labels) validateLabel(label);
      for (const target of targets) {
        if (options.dryRun) {
          console.log(`labels: set ${entry.labels.join(",")} on ${target.path}`);
          continue;
        }
        db.query("DELETE FROM email_message_labels WHERE message_id = ?").run(target.id);
        for (const label of entry.labels) {
          const labelId = ensureLabel(db, label);
          db.query(
            "INSERT OR IGNORE INTO email_message_labels (message_id, label_id) VALUES (?, ?)",
          ).run(target.id, labelId);
        }
        updated += 1;
      }
    }
    cleanUnusedLabels(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { updated, skipped };
}

export function labelsForMessage(db: Database, id: number): string[] {
  return getEmailLabelsForMessage(db, id);
}

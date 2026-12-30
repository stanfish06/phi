import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { Database } from "bun:sqlite";
import { parseRawEmail, parsePartsForExtract } from "./parser";
import { FIELDS, FLAGS } from "./fields";
import { getEmailSettings, getEmailRowByPath, type EmailRow } from "./store";
import {
  looksLikeMaildir,
  maildirAbsolute,
  maildirFileName,
  maildirRelative,
  sortFlags,
} from "./maildir";

export interface ViewOptions {
  format?: "plain" | "html" | "sexp";
  summaryLen?: number;
  terminate?: boolean;
}

export async function viewEmailBuffer(raw: Buffer, options: ViewOptions = {}): Promise<string> {
  const message = await parseRawEmail(raw);
  const format = options.format ?? "plain";
  if (format === "html") {
    return message.html || message.body;
  }
  if (format === "sexp") {
    return `(:subject ${JSON.stringify(message.subject)} :from ${JSON.stringify(message.fromText)} :to ${JSON.stringify(message.toText)} :cc ${JSON.stringify(message.ccText)} :bcc ${JSON.stringify(message.bccText)} :date ${JSON.stringify(message.dateMs ? new Date(message.dateMs).toISOString() : null)} :message-id ${JSON.stringify(message.messageId)} :body ${JSON.stringify(message.body)})`;
  }
  const lines: string[] = [];
  const add = (label: string, value: string) => {
    if (value) lines.push(`${label}: ${value}`);
  };
  add("From", message.fromText);
  add("To", message.toText);
  add("Cc", message.ccText);
  add("Bcc", message.bccText);
  add("Subject", message.subject);
  if (message.dateMs) lines.push(`Date: ${new Date(message.dateMs).toUTCString()}`);
  if (message.messageId) lines.push(`Message-Id: ${message.messageId}`);
  const attachments = message.parts.filter((part) => part.isAttachment);
  if (attachments.length > 0) {
    lines.push(
      `Attachments: ${attachments
        .map((part) => part.filename ?? `part-${part.partIndex}`)
        .join(", ")}`,
    );
  }
  let body = message.body;
  if (options.summaryLen !== undefined) {
    body = body.split("\n").slice(0, options.summaryLen).join("\n");
  }
  return `${lines.join("\n")}\n\n${body}`;
}

export interface ExtractOptions {
  saveAttachments?: boolean;
  saveAll?: boolean;
  parts?: number[];
  targetDir?: string;
  overwrite?: boolean;
  uncooked?: boolean;
  matches?: string;
  play?: boolean;
}

function safeFilename(name: string, uncooked: boolean): string {
  let base = path.basename(name.replaceAll("\\", "/"));
  if (!uncooked) {
    base = base.replace(/\s+/g, "-").replace(/[<>:"|?*\0]/g, "_");
  }
  return base || "attachment";
}

function playFile(file: string): void {
  const program =
    process.env.MU_PLAY_PROGRAM ?? (process.platform === "darwin" ? "open" : "xdg-open");
  try {
    Bun.spawn([program, file], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
  } catch {
    // best effort
  }
}

export async function extractEmailBuffer(
  raw: Buffer,
  options: ExtractOptions = {},
): Promise<string> {
  const { parts } = await parsePartsForExtract(raw);
  const saveRequested =
    Boolean(options.saveAttachments) ||
    Boolean(options.saveAll) ||
    (options.parts?.length ?? 0) > 0 ||
    Boolean(options.matches) ||
    Boolean(options.play);

  const pattern = options.matches ? new RegExp(options.matches) : null;
  if (options.matches) {
    try {
      new RegExp(options.matches);
    } catch {
      throw new Error(`invalid match pattern: ${options.matches}`);
    }
  }
  const selected = parts.filter((part) => {
    if (options.saveAll) return true;
    if (options.saveAttachments) return part.isAttachment;
    if (options.parts?.includes(part.partIndex)) return true;
    if (pattern && part.filename && pattern.test(part.filename)) return true;
    return false;
  });

  if (!saveRequested) {
    const lines = ["MIME-parts in this message:"];
    for (const part of parts) {
      const filename = part.filename ?? "";
      const attach = part.isAttachment ? "[attachment]" : "[inline]";
      lines.push(
        ` [${part.partIndex}] ${attach} ${filename}${filename ? " " : ""}(${part.mimeType}) (${part.size} bytes)`,
      );
    }
    return lines.join("\n");
  }

  if (selected.length === 0) {
    throw new Error(
      `no ${options.saveAttachments ? "attachments" : "parts"} extracted from this message`,
    );
  }

  const targetDir = path.resolve(options.targetDir ?? process.cwd());
  mkdirSync(targetDir, { recursive: true });
  const saved: string[] = [];
  for (const part of selected) {
    const desiredName =
      part.filename && (!pattern || pattern.test(part.filename))
        ? safeFilename(part.filename, Boolean(options.uncooked))
        : `part-${part.partIndex}`;
    const targetPath = path.join(targetDir, desiredName);
    if (existsSync(targetPath) && !options.overwrite) {
      throw new Error(`output file already exists: ${targetPath}`);
    }
    writeFileSync(targetPath, part.content, { flag: options.overwrite ? "w" : "wx" });
    saved.push(targetPath);
    if (options.play) playFile(targetPath);
  }
  return saved.join("\n");
}

export interface VerifyOptions {
  decrypt?: boolean;
  autoRetrieve?: boolean;
}

export interface VerifyResult {
  ok: boolean;
  output: string;
}

function splitHeaders(raw: Buffer): {
  headerText: string;
  bodyText: string;
  rawHeaderMap: Map<string, string>;
} {
  const text = raw.toString("latin1");
  const match = /\r?\n\r?\n/.exec(text);
  const headerText = match ? text.slice(0, match.index) : text;
  const bodyText = match ? text.slice(match.index + match[0].length) : "";
  const map = new Map<string, string>();
  let currentKey = "";
  for (const line of headerText.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && currentKey) {
      map.set(currentKey, `${map.get(currentKey)} ${line.trim()}`);
    } else {
      const index = line.indexOf(":");
      if (index > 0) {
        currentKey = line.slice(0, index).trim().toLowerCase();
        map.set(currentKey, line.slice(index + 1).trim());
      }
    }
  }
  return { headerText, bodyText, rawHeaderMap: map };
}

function contentBoundary(contentType: string | undefined): string | null {
  if (!contentType) return null;
  const match = /boundary="?([^";]+)"?/i.exec(contentType);
  return match?.[1] ?? null;
}

export function verifyEmailBuffer(raw: Buffer, options: VerifyOptions = {}): VerifyResult {
  const { rawHeaderMap, bodyText } = splitHeaders(raw);
  const contentType = rawHeaderMap.get("content-type") ?? "";
  const boundary = contentBoundary(contentType);
  const gpgArgs = options.autoRetrieve ? ["--auto-key-retrieve"] : [];

  if (contentType.toLowerCase().includes("multipart/encrypted")) {
    if (!options.decrypt) {
      return { ok: false, output: "message is encrypted; pass --decrypt to decrypt it" };
    }
    if (!boundary) return { ok: false, output: "encrypted message has no MIME boundary" };
    const parts = bodyText.split(`--${boundary}`);
    const encryptedPart = parts.find((part) =>
      /^content-type:\s*application\/octet-stream/im.test(part),
    );
    const payload = encryptedPart
      ? encryptedPart.replace(/^[\s\S]*?\r?\n\r?\n/, "").trim()
      : bodyText;
    try {
      const proc = Bun.spawnSync(["gpg", ...gpgArgs, "--decrypt"], {
        stdin: Buffer.from(payload),
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = Buffer.concat([proc.stdout, proc.stderr]).toString("utf8").trim();
      return { ok: proc.exitCode === 0, output: out };
    } catch {
      return { ok: false, output: "gpg is not installed or not on PATH" };
    }
  }

  if (!contentType.toLowerCase().includes("multipart/signed")) {
    return { ok: false, output: "no signed parts found in message" };
  }
  if (!boundary) return { ok: false, output: "signed message has no MIME boundary" };
  const segments = bodyText.split(`--${boundary}`);
  const signedPart = segments[1] ?? "";
  const signaturePart =
    segments.find((part) =>
      /^content-type:\s*(application\/pgp-signature|application\/x-pkcs7-signature|application\/pkcs7-signature)/im.test(
        part,
      ),
    ) ?? "";
  if (!signedPart || !signaturePart)
    return { ok: false, output: "could not locate signed part or signature part" };
  const signedContent = signedPart.replace(/^\r?\n/, "");
  const signatureContent = signaturePart.replace(/^[\s\S]*?\r?\n\r?\n/, "").trim();
  const dir = mkdirTempDir();
  const dataPath = path.join(dir, "signed.txt");
  const sigPath = path.join(dir, "signature.asc");
  writeFileSync(dataPath, signedContent);
  writeFileSync(sigPath, signatureContent);
  try {
    const proc = Bun.spawnSync(["gpg", ...gpgArgs, "--verify", sigPath, dataPath], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = Buffer.concat([proc.stdout, proc.stderr]).toString("utf8").trim();
    return { ok: proc.exitCode === 0, output: out };
  } catch {
    return { ok: false, output: "gpg is not installed or not on PATH" };
  }
}

function mkdirTempDir(): string {
  const dir = path.join(os.tmpdir(), `phi-verify-${randomBytes(6).toString("hex")}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export interface MoveOptions {
  src: string;
  dest?: string;
  flags?: string;
  changeName?: boolean;
  updateDups?: boolean;
  dryRun?: boolean;
}

function validateFlagLetters(flags: string): string {
  const invalid = flags.split("").filter((char) => !/[DFPRSTN]/.test(char));
  if (invalid.length > 0) throw new Error(`invalid flags: ${invalid.join("")}`);
  return flags;
}

function applyFlags(
  currentFlags: string,
  isNew: boolean,
  input: string,
): { flags: string; isNew: boolean } {
  if (input.includes("+") || input.includes("-")) {
    let flags = currentFlags;
    let newFlag = isNew;
    let seenToken = false;
    const tokens = input.match(/[+-][DFPRSTN]/g) ?? [];
    if (tokens.join("") !== input) throw new Error(`invalid relative flags: ${input}`);
    for (const token of tokens) {
      seenToken = true;
      const op = token[0];
      const letter = token[1] as string;
      if (letter === "N") {
        newFlag = op === "+";
        if (newFlag) flags = "";
      } else if (op === "+") {
        flags = sortFlags(`${flags}${letter}`);
        newFlag = false;
      } else {
        flags = flags.replaceAll(letter, "");
      }
    }
    if (!seenToken) throw new Error(`invalid flags: ${input}`);
    return { flags, isNew: newFlag };
  }
  validateFlagLetters(input);
  if (input.includes("N")) return { flags: "", isNew: true };
  return { flags: sortFlags(input), isNew: false };
}

function moveOneRow(
  root: string,
  row: EmailRow,
  targetFolderAbs: string,
  permissions: { changeName?: boolean; newBasename?: string },
  newFlags: { flags: string; isNew: boolean } | null,
): { newPath: string; newMaildir: string; flags: string; isNew: boolean; filename: string } {
  const sourceFolder = path.dirname(path.dirname(row.path));
  const folderAbs = targetFolderAbs || sourceFolder;
  const srcParsed = path.basename(row.path);
  const suffixIndex = srcParsed.search(/(?::2,|!2,|;2,)/);
  const oldBasename = suffixIndex >= 0 ? srcParsed.slice(0, suffixIndex) : srcParsed;
  const basename = permissions.newBasename ?? oldBasename;
  const flags = newFlags ? newFlags.flags : row.maildir_flags;
  const isNew = newFlags ? newFlags.isNew : Boolean(row.is_new);
  const filename = newFlags ? maildirFileName(basename, flags, isNew) : path.basename(row.path);
  const newPath = path.join(folderAbs, isNew ? "new" : "cur", filename);
  return {
    newPath,
    newMaildir: maildirRelative(root, folderAbs),
    flags,
    isNew,
    filename,
  };
}

export function moveEmailFile(
  db: Database,
  options: MoveOptions,
): { path: string; changed: boolean } {
  const settings = getEmailSettings(db);
  if (!settings)
    throw new Error("email store not initialized; run 'phi email init --maildir <path>'");
  const root = settings.maildir;
  const src = path.resolve(options.src);
  const row = getEmailRowByPath(db, src);
  if (!row) throw new Error(`message not found in email store: ${src}`);
  if (!existsSync(src)) throw new Error(`source message file does not exist: ${src}`);
  const srcFolder = path.dirname(path.dirname(src));
  const targetFolderAbs = options.dest ? resolveTargetFolder(root, options.dest) : srcFolder;
  if (!looksLikeMaildir(maildirAbsolute(root, maildirRelative(root, targetFolderAbs)))) {
    // resolveTargetFolder creates/checks below; keep explicit
  }
  if (
    !existsSync(path.join(targetFolderAbs, "cur")) ||
    !existsSync(path.join(targetFolderAbs, "new"))
  ) {
    throw new Error(`destination is not a Maildir (missing cur/new): ${targetFolderAbs}`);
  }
  const newFlags = options.flags
    ? applyFlags(row.maildir_flags, Boolean(row.is_new), options.flags)
    : null;
  const newBasename = options.changeName
    ? `${Math.floor(Date.now() / 1000)}.${randomBytes(6).toString("hex")}.phi`
    : undefined;
  const target = moveOneRow(root, row, targetFolderAbs, { newBasename }, newFlags);
  const changed = target.newPath !== src;
  if (!changed) return { path: src, changed: false };
  if (options.dryRun) return { path: target.newPath, changed: true };
  if (existsSync(target.newPath)) throw new Error(`destination already exists: ${target.newPath}`);
  renameSync(src, target.newPath);
  const stat = statSync(target.newPath);
  db.query(
    `UPDATE email_messages SET path = ?, maildir = ?, filename = ?, maildir_flags = ?, is_new = ?,
       size = ?, mtime_ms = ?, ctime_ms = ?, updated_at = ? WHERE id = ?`,
  ).run(
    target.newPath,
    target.newMaildir,
    target.filename,
    target.flags,
    target.isNew ? 1 : 0,
    stat.size,
    Math.round(stat.mtimeMs),
    Math.round(stat.ctimeMs),
    Date.now(),
    row.id,
  );

  if (options.updateDups && row.message_id) {
    const dups = db
      .query<EmailRow, [string, number]>(
        "SELECT * FROM email_messages WHERE message_id = ? AND id != ?",
      )
      .all(row.message_id, row.id);
    for (const dup of dups) {
      if (!existsSync(dup.path)) continue;
      const dupDFT = dup.maildir_flags.replace(/[PRS]/g, "");
      const newPRS = target.flags.replace(/[DFT]/g, "");
      const dupFlags = sortFlags(`${dupDFT}${newPRS}`);
      const dupIsNew = target.isNew ? Boolean(dup.is_new) : false;
      const dupTarget = moveOneRow(
        root,
        dup,
        path.dirname(path.dirname(dup.path)),
        {},
        { flags: dupFlags, isNew: dupIsNew },
      );
      if (dupTarget.newPath !== dup.path) {
        if (existsSync(dupTarget.newPath)) continue;
        renameSync(dup.path, dupTarget.newPath);
        db.query(
          "UPDATE email_messages SET path = ?, filename = ?, maildir_flags = ?, is_new = ?, updated_at = ? WHERE id = ?",
        ).run(
          dupTarget.newPath,
          dupTarget.filename,
          dupFlags,
          dupTarget.isNew ? 1 : 0,
          Date.now(),
          dup.id,
        );
      } else {
        db.query(
          "UPDATE email_messages SET maildir_flags = ?, is_new = ?, updated_at = ? WHERE id = ?",
        ).run(dupFlags, dupTarget.isNew ? 1 : 0, Date.now(), dup.id);
      }
    }
  }
  return { path: target.newPath, changed: true };
}

function resolveTargetFolder(root: string, dest: string): string {
  if (path.isAbsolute(dest)) {
    const resolved = path.resolve(dest);
    if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) return resolved;
  }
  if (dest.startsWith("/")) return path.join(root, dest.replace(/^\/+/, ""));
  return path.join(root, dest);
}

export function emailInfo(db: Database, topic = "mu"): string {
  const settings = getEmailSettings(db);
  switch (topic) {
    case "mu":
      return [
        "phi email (mu-compatible store)",
        "version: 0.1.0",
        "database: SQLite + FTS5 (trigram)",
        "features: maildir indexing, query language, labels, contacts cache, extract, verify",
      ].join("\n");
    case "store": {
      if (!settings) return "email store not initialized";
      const counts = db
        .query<
          { messages: number; parts: number; contacts: number; labels: number; folders: number },
          []
        >(
          `SELECT
             (SELECT COUNT(*) FROM email_messages) AS messages,
             (SELECT COUNT(*) FROM email_parts) AS parts,
             (SELECT COUNT(*) FROM email_contacts) AS contacts,
             (SELECT COUNT(*) FROM email_labels) AS labels,
             (SELECT COUNT(*) FROM email_folders) AS folders`,
        )
        .get();
      return [
        `maildir: ${settings.maildir}`,
        `personal-addresses: ${settings.personalAddresses.join(", ")}`,
        `ignored-addresses: ${settings.ignoredAddresses.join(", ")}`,
        `max-message-size: ${settings.maxMessageSize}`,
        `batch-size: ${settings.batchSize}`,
        `support-ngrams: ${settings.supportNgrams}`,
        `enable-extractors: ${settings.enableExtractors}`,
        `messages: ${counts?.messages ?? 0}`,
        `parts: ${counts?.parts ?? 0}`,
        `contacts: ${counts?.contacts ?? 0}`,
        `labels: ${counts?.labels ?? 0}`,
        `folders: ${counts?.folders ?? 0}`,
      ].join("\n");
    }
    case "fields": {
      const lines = ["field\talias/short\tdescription", "-----\t------------\t-----------"];
      const seen = new Set<string>();
      for (const field of FIELDS) {
        if (seen.has(field.name)) continue;
        seen.add(field.name);
        lines.push(`${field.name}\t${field.short ?? ""}\t${field.description}`);
      }
      lines.push("", "flags:");
      for (const flag of FLAGS) lines.push(`${flag.name}\t${flag.short}\t${flag.description}`);
      return lines.join("\n");
    }
    case "maildirs": {
      if (!settings) return "email store not initialized";
      const rows = db
        .query<{ maildir: string; count: number }, []>(
          "SELECT maildir, COUNT(*) AS count FROM email_messages GROUP BY maildir ORDER BY maildir",
        )
        .all();
      return rows.map((row) => `${row.maildir}\t${row.count}`).join("\n");
    }
    default:
      throw new Error(`unknown info topic: ${topic}`);
  }
}

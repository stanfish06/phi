import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { loadConfig, type PhiConfig } from "@phi/shared";
import {
  addEmailFile,
  clearLabels,
  createMaildir,
  emailIndex,
  emailInfo,
  exportLabels,
  extractEmailBuffer,
  findContacts,
  findEmailMessages,
  importLabels,
  initEmailStore,
  listLabels,
  moveEmailFile,
  openDatabase,
  removeEmailFiles,
  resolveField,
  updateLabels,
  syncImapAccounts,
  verifyEmailBuffer,
  viewEmailBuffer,
  FIELD_BY_SHORT,
  type EmailDocument,
  type CfindFormat,
} from "@phi/mail";

interface OptionSpec {
  names: string[];
  key: string;
  arg: "none" | "required";
  multi?: boolean;
}

interface ParsedCommandArgs {
  values: Record<string, string | boolean | string[] | undefined>;
  rest: string[];
}

class CliError extends Error {}

function parseOptions(argv: string[], specs: OptionSpec[]): ParsedCommandArgs {
  const byName = new Map<string, OptionSpec>();
  for (const spec of specs) for (const name of spec.names) byName.set(name, spec);
  const values: Record<string, string | boolean | string[] | undefined> = {};
  const rest: string[] = [];
  let optionsDone = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (optionsDone) {
      rest.push(arg);
      continue;
    }
    if (arg === "--") {
      optionsDone = true;
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      rest.push(arg);
      continue;
    }
    let name = arg;
    let inlineValue: string | undefined;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      name = arg.slice(0, eq);
      inlineValue = arg.slice(eq + 1);
    }
    const spec = byName.get(name);
    if (!spec) throw new CliError(`unknown option: ${name}`);
    if (spec.arg === "none") {
      values[spec.key] = true;
      continue;
    }
    const value = inlineValue ?? argv[index + 1];
    if (value === undefined) throw new CliError(`option ${name} requires a value`);
    if (inlineValue === undefined) index += 1;
    if (spec.multi) {
      const current = (values[spec.key] as string[] | undefined) ?? [];
      current.push(value);
      values[spec.key] = current;
    } else {
      values[spec.key] = value;
    }
  }
  return { values, rest };
}

function stringValue(args: ParsedCommandArgs, key: string): string | undefined {
  const value = args.values[key];
  return typeof value === "string" ? value : undefined;
}

function multiValues(args: ParsedCommandArgs, key: string): string[] {
  const value = args.values[key];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return [value];
  return [];
}

function intValue(args: ParsedCommandArgs, key: string, label?: string): number | undefined {
  const raw = stringValue(args, key);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw new CliError(`${label ?? key} must be a non-negative integer`);
  return Number(raw);
}

function openMailConfig(
  configPath: string | undefined,
  resolveSecrets: boolean | "accounts" = false,
): {
  config: PhiConfig;
  db: ReturnType<typeof openDatabase>;
} {
  const config = loadConfig({ configPath, resolveSecrets });
  const db = openDatabase(config.mail.databasePath);
  return { config, db };
}

function formatDate(ms: number | null): string {
  if (ms === null) return "";
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function fieldText(item: EmailDocument, fieldName: string): string {
  switch (fieldName) {
    case "date":
      return formatDate(item.date_ms);
    case "from":
      return item.from_text;
    case "to":
      return item.to_text;
    case "cc":
      return item.cc_text;
    case "bcc":
      return item.bcc_text;
    case "subject":
      return item.subject;
    case "size":
      return String(item.size);
    case "path":
      return item.path;
    case "maildir":
      return item.maildir;
    case "message-id":
      return item.message_id ?? "";
    case "priority":
      return item.priority;
    case "flags":
      return formatDocumentFlags(item);
    case "labels":
    case "tags":
      return item.labels.join(",");
    case "thread":
      return item.thread_id ?? "";
    case "references":
      return item.references_text;
    case "list":
      return item.list_id ?? "";
    case "language":
      return item.language;
    case "body":
      return item.body;
    case "embed":
      return item.embed;
    case "changed":
      return formatDate(item.ctime_ms);
    case "file":
      return item.parts
        .map((part) => part.filename ?? "")
        .filter(Boolean)
        .join(",");
    case "mime":
      return item.parts
        .map((part) => part.mime_type)
        .filter(Boolean)
        .join(",");
    default:
      return "";
  }
}

function formatDocumentFlags(item: EmailDocument): string {
  const out: string[] = [];
  if (item.is_new) out.push("N");
  for (const letter of "DFPRST") {
    if (item.maildir_flags.includes(letter)) out.push(letter);
  }
  if (item.is_signed) out.push("z");
  if (item.is_encrypted) out.push("x");
  if (item.has_attachment) out.push("a");
  if (item.is_list) out.push("l");
  if (item.is_personal) out.push("q");
  if (item.is_calendar) out.push("c");
  return out.join("");
}

function expandFields(fieldsString: string, item: EmailDocument): string {
  let result = "";
  for (const char of Array.from(fieldsString)) {
    if (char === " ") {
      result += " ";
      continue;
    }
    const field = FIELD_BY_SHORT.get(char);
    if (field) result += fieldText(item, field.name);
    else {
      const maybe = resolveField(char);
      if (maybe && char.length > 1) result += fieldText(item, maybe.name);
      else result += char;
    }
  }
  return result;
}

function jsonObject(item: EmailDocument, prefixColon: boolean): Record<string, unknown> {
  const key = (name: string) => (prefixColon ? `:${name}` : name);
  return {
    [key("subject")]: item.subject,
    [key("from")]: item.from_text,
    [key("to")]: item.to_text,
    [key("cc")]: item.cc_text,
    [key("bcc")]: item.bcc_text,
    [key("date")]: item.date_ms ? new Date(item.date_ms).toISOString() : null,
    [key("message-id")]: item.message_id,
    [key("path")]: item.path,
    [key("maildir")]: item.maildir,
    [key("flags")]: formatDocumentFlags(item),
    [key("size")]: item.size,
    [key("priority")]: item.priority,
    [key("labels")]: item.labels,
    [key("tags")]: item.tags,
    [key("thread")]: item.thread_id,
    [key("references")]: item.references_text,
    [key("list")]: item.list_id,
  };
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatXml(items: EmailDocument[]): string {
  const lines = ['<?xml version="1.0" encoding="UTF-8" ?>', "<messages>"];
  for (const item of items) {
    lines.push(
      `  <message from="${xmlEscape(item.from_text)}" to="${xmlEscape(item.to_text)}" cc="${xmlEscape(item.cc_text)}" subject="${xmlEscape(item.subject)}" date="${item.date_ms ? new Date(item.date_ms).toISOString() : ""}" msgid="${xmlEscape(item.message_id ?? "")}" path="${xmlEscape(item.path)}" maildir="${xmlEscape(item.maildir)}" tags="${xmlEscape(item.labels.join(","))}" size="${item.size}" flags="${xmlEscape(formatDocumentFlags(item))}" />`,
    );
  }
  lines.push("</messages>");
  return lines.join("\n");
}

function loadBookmark(name: string): string {
  const bookmarksPath = path.join(
    process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"),
    "phi",
    "bookmarks",
  );
  const candidates = [bookmarksPath, path.join(homedir(), ".config", "mu", "bookmarks")];
  const file = candidates.find((candidate) => existsSync(candidate));
  if (!file) throw new CliError(`bookmarks file not found (expected ${bookmarksPath})`);
  let inMu = false;
  for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (line === "[mu]") {
      inMu = true;
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      inMu = false;
      continue;
    }
    if (!inMu) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    if (line.slice(0, eq).trim() === name) return line.slice(eq + 1).trim();
  }
  throw new CliError(`unknown bookmark: ${name}`);
}

function ensureLinksMaildir(linksdir: string, clear: boolean): void {
  const absolute = path.resolve(linksdir);
  mkdirSync(path.join(absolute, "cur"), { recursive: true });
  mkdirSync(path.join(absolute, "new"), { recursive: true });
  mkdirSync(path.join(absolute, "tmp"), { recursive: true });
  const noindex = path.join(absolute, ".noindex");
  if (!existsSync(noindex)) {
    // Write a marker so future mu/phi indexing skips the links maildir.
    writeFileSync(noindex, "");
  }
  if (clear) {
    for (const subdir of ["cur", "new"]) {
      const dir = path.join(absolute, subdir);
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        try {
          if (lstatSync(full).isSymbolicLink()) unlinkSync(full);
        } catch {
          // ignore
        }
      }
    }
  }
}

function runShellCommand(command: string, filePath: string): void {
  const proc = Bun.spawnSync(["/bin/sh", "-c", `${command} "$1"`, "sh", filePath], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) throw new CliError(`command failed for ${filePath}`);
}

async function readInputFiles(files: string[]): Promise<Buffer[]> {
  if (files.length === 0) {
    const chunks: Buffer[] = [];
    for await (const chunk of Bun.stdin.stream()) chunks.push(Buffer.from(chunk));
    return [Buffer.concat(chunks)];
  }
  return files.map((file) => readFileSync(path.resolve(file)));
}

async function cmdFind(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["-f", "--fields"], key: "fields", arg: "required" },
    { names: ["-s", "--sortfield"], key: "sortfield", arg: "required" },
    { names: ["-z", "--reverse"], key: "reverse", arg: "none" },
    { names: ["-n", "--maxnum"], key: "maxnum", arg: "required" },
    { names: ["--summary-len"], key: "summaryLen", arg: "required" },
    { names: ["-o", "--format"], key: "format", arg: "required" },
    { names: ["--linksdir"], key: "linksdir", arg: "required" },
    { names: ["--clearlinks"], key: "clearlinks", arg: "none" },
    { names: ["--after"], key: "after", arg: "required" },
    { names: ["--exec"], key: "exec", arg: "required" },
    { names: ["-b", "--bookmark"], key: "bookmark", arg: "required" },
    { names: ["-u", "--skip-dups"], key: "skipDups", arg: "none" },
    { names: ["-r", "--include-related"], key: "includeRelated", arg: "none" },
    { names: ["-t", "--threads"], key: "threads", arg: "none" },
    { names: ["--analyze"], key: "analyze", arg: "none" },
  ]);
  const query = parsed.rest.join(" ");
  const bookmarkName = stringValue(parsed, "bookmark");
  if (!query && !bookmarkName) throw new CliError("neither bookmark nor query");
  const { db } = openMailConfig(configPath);
  try {
    const bookmark = bookmarkName ? loadBookmark(bookmarkName) : undefined;
    const format = stringValue(parsed, "format") ?? "plain";
    if (!["plain", "links", "xml", "sexp", "json", "json2"].includes(format)) {
      throw new CliError(`unknown format: ${format}`);
    }
    const result = findEmailMessages(
      db,
      query,
      {
        sortfield: stringValue(parsed, "sortfield"),
        reverse: Boolean(parsed.values.reverse),
        maxnum: intValue(parsed, "maxnum"),
        skipDups: Boolean(parsed.values.skipDups),
        includeRelated: Boolean(parsed.values.includeRelated),
        after: parsed.values.after !== undefined ? intValue(parsed, "after", "--after") : undefined,
      },
      bookmark,
    );
    if (parsed.values.analyze) {
      console.log(`* query:\n  ${query}`);
      console.log(`* parsed query:\n  ${result.parsedQuery}`);
      console.log(`* SQL:\n  ${result.sql}`);
      return 0;
    }
    const summaryLen = intValue(parsed, "summaryLen");
    const threads = Boolean(parsed.values.threads);
    if (format === "links") {
      const linksdir = stringValue(parsed, "linksdir");
      if (!linksdir) throw new CliError("--linksdir is required with --format=links");
      ensureLinksMaildir(linksdir, Boolean(parsed.values.clearlinks));
      const absolute = path.resolve(linksdir);
      for (const item of result.items) {
        if (!existsSync(item.path)) continue;
        const basename = `${item.id}-${path.basename(item.path)}`;
        const target = path.join(absolute, "cur", basename);
        if (!existsSync(target)) symlinkSync(path.resolve(item.path), target);
      }
      return 0;
    }
    if (parsed.values.exec) {
      const command = stringValue(parsed, "exec") as string;
      for (const item of result.items) runShellCommand(command, item.path);
      return 0;
    }
    if (format === "json") {
      console.log(
        JSON.stringify(
          result.items.map((item) => jsonObject(item, true)),
          null,
          2,
        ),
      );
      return 0;
    }
    if (format === "json2") {
      console.log(
        JSON.stringify(
          result.items.map((item) => jsonObject(item, false)),
          null,
          2,
        ),
      );
      return 0;
    }
    if (format === "xml") {
      console.log(formatXml(result.items));
      return 0;
    }
    if (format === "sexp") {
      for (const item of result.items) console.log(JSON.stringify(jsonObject(item, true)));
      return 0;
    }
    const fields = stringValue(parsed, "fields") ?? "d f s";
    let lastThread: string | null = null;
    for (const item of result.items) {
      let prefix = "";
      if (threads) {
        if (item.thread_id && item.thread_id === lastThread) prefix = "  ";
        lastThread = item.thread_id;
      }
      console.log(`${prefix}${expandFields(fields, item)}`);
      if (summaryLen !== undefined) {
        const summary = item.body.split("\n").slice(0, summaryLen).join("\n");
        if (summary) console.log(`Summary: ${summary}`);
      }
    }
    return 0;
  } finally {
    db.close();
  }
}

async function cmdView(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["-o", "--format"], key: "format", arg: "required" },
    { names: ["--summary-len"], key: "summaryLen", arg: "required" },
    { names: ["--terminate"], key: "terminate", arg: "none" },
    { names: ["--decrypt"], key: "decrypt", arg: "none" },
    { names: ["-r", "--auto-retrieve"], key: "autoRetrieve", arg: "none" },
  ]);
  void configPath;
  const format = stringValue(parsed, "format") ?? "plain";
  if (!["plain", "html", "sexp"].includes(format)) throw new CliError(`unknown format: ${format}`);
  const buffers = await readInputFiles(parsed.rest);
  const outputs: string[] = [];
  for (const buffer of buffers) {
    if (parsed.values.decrypt) {
      const decrypted = verifyEmailBuffer(buffer, {
        decrypt: true,
        autoRetrieve: Boolean(parsed.values.autoRetrieve),
      });
      if (!decrypted.ok) throw new CliError(decrypted.output || "decryption failed");
      outputs.push(decrypted.output);
    } else {
      outputs.push(
        await viewEmailBuffer(buffer, {
          format: format as "plain" | "html" | "sexp",
          summaryLen: intValue(parsed, "summaryLen"),
        }),
      );
    }
  }
  const separator = parsed.values.terminate ? "\f" : "";
  process.stdout.write(outputs.join(separator) + (outputs.length ? "\n" : ""));
  return 0;
}

async function cmdExtract(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["-a", "--save-attachments"], key: "saveAttachments", arg: "none" },
    { names: ["--save-all"], key: "saveAll", arg: "none" },
    { names: ["--parts"], key: "parts", arg: "required" },
    { names: ["--target-dir"], key: "targetDir", arg: "required" },
    { names: ["--overwrite"], key: "overwrite", arg: "none" },
    { names: ["-u", "--uncooked"], key: "uncooked", arg: "none" },
    { names: ["--matches"], key: "matches", arg: "required" },
    { names: ["--play"], key: "play", arg: "none" },
    { names: ["--decrypt"], key: "decrypt", arg: "none" },
    { names: ["-r", "--auto-retrieve"], key: "autoRetrieve", arg: "none" },
  ]);
  void configPath;
  let files = parsed.rest;
  let pattern = stringValue(parsed, "matches");
  const fileArg = files[0];
  const stdinMode = !fileArg || fileArg === "-";
  if (!stdinMode && files.length > 1 && !pattern && !parsed.values.matches) {
    pattern = files[1];
    files = [files[0] as string];
  }
  const rawBuffers = await readInputFiles(stdinMode ? [] : [files[0] as string]);
  const partsText = stringValue(parsed, "parts");
  const parts = partsText
    ? partsText.split(",").map((part) => {
        const num = Number(part.trim());
        if (!Number.isInteger(num) || num < 1) throw new CliError(`invalid part number: ${part}`);
        return num;
      })
    : undefined;
  for (let bufferIndex = 0; bufferIndex < rawBuffers.length; bufferIndex += 1) {
    let raw = rawBuffers[bufferIndex] as Buffer;
    if (parsed.values.decrypt) {
      const decrypted = verifyEmailBuffer(raw, {
        decrypt: true,
        autoRetrieve: Boolean(parsed.values.autoRetrieve),
      });
      if (!decrypted.ok) throw new CliError(decrypted.output || "decryption failed");
      raw = Buffer.from(decrypted.output);
    }
    const output = await extractEmailBuffer(raw, {
      saveAttachments: Boolean(parsed.values.saveAttachments),
      saveAll: Boolean(parsed.values.saveAll),
      parts,
      targetDir: stringValue(parsed, "targetDir"),
      overwrite: Boolean(parsed.values.overwrite),
      uncooked: Boolean(parsed.values.uncooked),
      matches: pattern,
      play: Boolean(parsed.values.play),
    });
    if (output) console.log(output);
  }
  return 0;
}

async function cmdLabels(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["--labels"], key: "labels", arg: "required", multi: true },
    { names: ["-n", "--dry-run"], key: "dryRun", arg: "none" },
    { names: ["--quiet"], key: "quiet", arg: "none" },
    { names: ["--verbose"], key: "verbose", arg: "none" },
  ]);
  const sub = parsed.rest[0];
  if (!sub)
    throw new CliError(
      "usage: phi email labels <update|clear|list|restore-list|export|import> ...",
    );
  const { db } = openMailConfig(configPath);
  try {
    if (sub === "update") {
      const query = parsed.rest.slice(1).join(" ");
      if (!query) throw new CliError("labels update requires a query");
      const labels = multiValues(parsed, "labels");
      if (labels.length === 0) throw new CliError("labels update requires --labels +foo,-bar");
      const result = updateLabels(db, query, labels, { dryRun: Boolean(parsed.values.dryRun) });
      if (!parsed.values.quiet) {
        console.log(
          `labels: ${parsed.values.dryRun ? "would update" : "updated"} ${parsed.values.dryRun ? result.matched : result.updated} message(s)`,
        );
      }
      return 0;
    }
    if (sub === "clear") {
      const query = parsed.rest.slice(1).join(" ");
      if (!query) throw new CliError("labels clear requires a query");
      const result = clearLabels(db, query, { dryRun: Boolean(parsed.values.dryRun) });
      if (!parsed.values.quiet) {
        console.log(
          `labels: ${parsed.values.dryRun ? "would clear" : "cleared"} ${parsed.values.dryRun ? result.matched : result.updated} message(s)`,
        );
      }
      return 0;
    }
    if (sub === "list") {
      const labels = listLabels(db, Boolean(parsed.values.verbose));
      for (const label of labels) {
        if (parsed.values.verbose) console.log(`${label.name}\t${label.count}`);
        else console.log(label.name);
      }
      return 0;
    }
    if (sub === "restore-list") {
      if (!parsed.values.quiet) console.log("labels: restoring list from store...");
      for (const label of listLabels(db)) console.log(label.name);
      return 0;
    }
    if (sub === "export") {
      const out = exportLabels(db, parsed.rest[1]);
      if (!parsed.values.quiet) console.log(`written ${out}`);
      return 0;
    }
    if (sub === "import") {
      const file = parsed.rest[1];
      if (!file) throw new CliError("labels import requires a file");
      const result = importLabels(db, file, { dryRun: Boolean(parsed.values.dryRun) });
      if (!parsed.values.quiet) {
        console.log(
          `labels: ${parsed.values.dryRun ? "would update" : "updated"} ${result.updated} message(s), skipped ${result.skipped}`,
        );
      }
      return 0;
    }
    throw new CliError(`unknown labels command: ${sub}`);
  } finally {
    db.close();
  }
}

async function cmdCfind(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["-o", "--format"], key: "format", arg: "required" },
    { names: ["-p", "--personal"], key: "personal", arg: "none" },
    { names: ["--after"], key: "after", arg: "required" },
    { names: ["-n", "--maxnum"], key: "maxnum", arg: "required" },
  ]);
  const { db } = openMailConfig(configPath);
  try {
    const format = (stringValue(parsed, "format") ?? "plain") as CfindFormat;
    const allowed: CfindFormat[] = [
      "plain",
      "mutt-alias",
      "mutt-ab",
      "wl",
      "org-contact",
      "bbdb",
      "csv",
      "json",
    ];
    if (!allowed.includes(format)) throw new CliError(`unknown format: ${format}`);
    const result = findContacts(db, parsed.rest[0], {
      format,
      personal: Boolean(parsed.values.personal),
      after: parsed.values.after !== undefined ? intValue(parsed, "after", "--after") : undefined,
      maxnum: intValue(parsed, "maxnum"),
    });
    if (result.text) console.log(result.text);
    return 0;
  } finally {
    db.close();
  }
}

async function cmdVerify(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["-r", "--auto-retrieve"], key: "autoRetrieve", arg: "none" },
    { names: ["--decrypt"], key: "decrypt", arg: "none" },
    { names: ["--verbose"], key: "verbose", arg: "none" },
    { names: ["--quiet"], key: "quiet", arg: "none" },
  ]);
  void configPath;
  const buffers = await readInputFiles(parsed.rest);
  let ok = true;
  for (const buffer of buffers) {
    const result = verifyEmailBuffer(buffer, {
      decrypt: Boolean(parsed.values.decrypt),
      autoRetrieve: Boolean(parsed.values.autoRetrieve),
    });
    if (!result.ok) ok = false;
    if (!parsed.values.quiet && result.output) {
      if (parsed.values.verbose) console.log(result.output);
      else console.log(result.output.split("\n")[0]);
    }
  }
  return ok ? 0 : 1;
}

async function cmdInit(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["-m", "--maildir"], key: "maildir", arg: "required" },
    {
      names: ["--personal-address", "--my-address"],
      key: "personal",
      arg: "required",
      multi: true,
    },
    { names: ["--ignored-address"], key: "ignored", arg: "required", multi: true },
    { names: ["--max-message-size"], key: "maxMessageSize", arg: "required" },
    { names: ["--batch-size"], key: "batchSize", arg: "required" },
    { names: ["--support-ngrams"], key: "supportNgrams", arg: "none" },
    { names: ["--enable-extractors"], key: "enableExtractors", arg: "none" },
    { names: ["--reinit"], key: "reinit", arg: "none" },
  ]);
  const { config, db } = openMailConfig(configPath);
  try {
    const settings = initEmailStore(db, {
      maildir: stringValue(parsed, "maildir") ?? process.env.MAILDIR,
      personalAddresses: multiValues(parsed, "personal"),
      ignoredAddresses: multiValues(parsed, "ignored"),
      maxMessageSize: intValue(parsed, "maxMessageSize"),
      batchSize: intValue(parsed, "batchSize"),
      supportNgrams: parsed.values.supportNgrams ? true : undefined,
      enableExtractors: parsed.values.enableExtractors ? true : undefined,
      reinit: Boolean(parsed.values.reinit),
    });
    console.log(`Initialized email store at ${settings.maildir} (${config.mail.databasePath})`);
    return 0;
  } finally {
    db.close();
  }
}

async function cmdInfo(argv: string[], configPath: string | undefined): Promise<number> {
  const { db } = openMailConfig(configPath);
  try {
    console.log(emailInfo(db, argv[0] ?? "mu"));
    return 0;
  } finally {
    db.close();
  }
}

async function cmdIndex(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["--nocleanup"], key: "nocleanup", arg: "none" },
    { names: ["--lazy-check"], key: "lazycheck", arg: "none" },
    { names: ["--reindex"], key: "reindex", arg: "none" },
    { names: ["--quiet"], key: "quiet", arg: "none" },
  ]);
  const { db } = openMailConfig(configPath);
  try {
    const result = await emailIndex(db, {
      nocleanup: Boolean(parsed.values.nocleanup),
      lazycheck: Boolean(parsed.values.lazycheck),
      reindex: Boolean(parsed.values.reindex),
      quiet: Boolean(parsed.values.quiet),
    });
    if (!parsed.values.quiet) {
      console.log(
        `indexed ${result.indexed}, updated ${result.updated}, unchanged ${result.unchanged}, removed ${result.removed}, skipped ${result.skipped}`,
      );
      for (const error of result.errors) console.error(error);
    }
    return 0;
  } finally {
    db.close();
  }
}

async function cmdSync(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["--full"], key: "full", arg: "none" },
    { names: ["--quiet"], key: "quiet", arg: "none" },
  ]);
  if (parsed.rest.length > 1)
    throw new CliError("usage: phi email sync [ACCOUNT] [--full] [--quiet]");
  const accountName = parsed.rest[0];
  const { config, db } = openMailConfig(configPath, "accounts");
  try {
    const configured = config.mail.accounts.filter(
      (account) => !accountName || account.name === accountName,
    );
    if (configured.length === 0) {
      if (accountName) throw new CliError(`unknown IMAP account: ${accountName}`);
      throw new CliError("no IMAP accounts configured in phi.toml");
    }
    const result = await syncImapAccounts(db, configured, { full: Boolean(parsed.values.full) });
    if (!parsed.values.quiet) {
      for (const folder of result.folders) {
        console.log(
          `synced ${folder.account}/${folder.folder}: fetched ${folder.fetched}, flags ${folder.flagsUpdated}, last_uid ${folder.lastUid} (uidvalidity ${folder.uidValidity})`,
        );
      }
      if (result.index) {
        console.log(
          `email index: indexed ${result.index.indexed}, updated ${result.index.updated}, unchanged ${result.index.unchanged}, removed ${result.index.removed}, skipped ${result.index.skipped}`,
        );
      }
    }
    if (result.errors.length > 0) {
      for (const error of result.errors) process.stderr.write(`phi email: ${error}\n`);
      return 1;
    }
    return 0;
  } finally {
    db.close();
  }
}

async function cmdMkdir(argv: string[]): Promise<number> {
  const parsed = parseOptions(argv, [{ names: ["--mode"], key: "mode", arg: "required" }]);
  if (parsed.rest.length === 0) throw new CliError("usage: phi email mkdir [--mode MODE] DIR...");
  const modeValue = stringValue(parsed, "mode");
  const mode = modeValue ? Number.parseInt(modeValue, 8) : 0o755;
  if (Number.isNaN(mode)) throw new CliError(`invalid mode: ${modeValue}`);
  for (const dir of parsed.rest) {
    createMaildir(dir, mode);
    console.log(`created maildir ${path.resolve(dir)}`);
  }
  return 0;
}

async function cmdAdd(argv: string[], configPath: string | undefined): Promise<number> {
  if (argv.length === 0) throw new CliError("usage: phi email add FILE...");
  const { db } = openMailConfig(configPath);
  try {
    for (const file of argv) {
      const result = await addEmailFile(db, file);
      console.log(`${result.inserted ? "added" : "updated"} ${file} (id ${result.id})`);
    }
    return 0;
  } finally {
    db.close();
  }
}

async function cmdRemove(argv: string[], configPath: string | undefined): Promise<number> {
  if (argv.length === 0) throw new CliError("usage: phi email remove FILE...");
  const { db } = openMailConfig(configPath);
  try {
    const removed = removeEmailFiles(db, argv);
    console.log(`removed ${removed} message(s)`);
    return 0;
  } finally {
    db.close();
  }
}

async function cmdMove(argv: string[], configPath: string | undefined): Promise<number> {
  const parsed = parseOptions(argv, [
    { names: ["--flags"], key: "flags", arg: "required" },
    { names: ["--change-name"], key: "changeName", arg: "none" },
    { names: ["--update-dups"], key: "updateDups", arg: "none" },
    { names: ["-n", "--dry-run"], key: "dryRun", arg: "none" },
  ]);
  const src = parsed.rest[0];
  if (!src) throw new CliError("usage: phi email move SRC [--flags FLAGS] [TARGET]");
  const { db } = openMailConfig(configPath);
  try {
    const result = moveEmailFile(db, {
      src,
      dest: parsed.rest[1],
      flags: stringValue(parsed, "flags"),
      changeName: Boolean(parsed.values.changeName),
      updateDups: Boolean(parsed.values.updateDups),
      dryRun: Boolean(parsed.values.dryRun),
    });
    if (result.path) console.log(result.path);
    return 0;
  } finally {
    db.close();
  }
}

export async function runEmailCommand(
  argv: string[],
  configPath: string | undefined,
): Promise<number> {
  const [sub, ...rest] = argv;
  try {
    switch (sub) {
      case "init":
        return await cmdInit(rest, configPath);
      case "index":
        return await cmdIndex(rest, configPath);
      case "sync":
        return await cmdSync(rest, configPath);
      case "find":
        return await cmdFind(rest, configPath);
      case "view":
        return await cmdView(rest, configPath);
      case "extract":
        return await cmdExtract(rest, configPath);
      case "mkdir":
        return await cmdMkdir(rest);
      case "add":
        return await cmdAdd(rest, configPath);
      case "remove":
        return await cmdRemove(rest, configPath);
      case "move":
        return await cmdMove(rest, configPath);
      case "labels":
        return await cmdLabels(rest, configPath);
      case "cfind":
        return await cmdCfind(rest, configPath);
      case "info":
        return await cmdInfo(rest, configPath);
      case "verify":
        return await cmdVerify(rest, configPath);
      default:
        throw new CliError(
          "usage: phi email <init|index|sync|find|view|extract|mkdir|add|remove|move|labels|cfind|info|verify> ...",
        );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`phi email: ${message}\n`);
    return 1;
  }
}

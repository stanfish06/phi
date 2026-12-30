import { existsSync } from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import { loadConfig, type MessageListQuery, type MessageRecord, type PhiConfig } from "@phi/shared";
import { getMessage, listMessages } from "@phi/mail";
import { formatOutput } from "./format";
import {
  inferExportFormat,
  isDirectoryOutput,
  markdownTable,
  slugify,
  writeExport,
} from "./export";

type MessageFormat = "table" | "json" | "csv" | "md" | "txt";

interface MessagesArgs {
  query: MessageListQuery;
  format: MessageFormat;
  output?: string;
}

export type MessageExportFormat = "txt" | "md" | "json" | "jsonl" | "csv";

const MESSAGE_COLUMNS = ["id", "received_at", "source", "country", "from", "body"];

function parseFormat(value: string | undefined): MessageFormat {
  if (value === undefined) return "table";
  const normalized = value === "markdown" ? "md" : value === "plain" ? "txt" : value;
  if (["table", "json", "csv", "md", "txt"].includes(normalized)) {
    return normalized as MessageFormat;
  }
  throw new Error(`unknown format: ${value} (expected table, json, csv, md or txt)`);
}

function parseCommonQueryOption(
  arg: string,
  next: string | undefined,
  query: MessageListQuery,
): { consumedNext: boolean } | null {
  if (arg === "-s" || arg === "--source") {
    if (!next) throw new Error(`${arg} requires a value`);
    query.source = next;
    return { consumedNext: true };
  }
  if (arg === "--country") {
    if (!next) throw new Error("--country requires a value");
    query.country = next;
    return { consumedNext: true };
  }
  if (arg === "--from") {
    if (!next) throw new Error("--from requires a value");
    query.from = next;
    return { consumedNext: true };
  }
  if (arg === "--since") {
    if (!next) throw new Error("--since requires a value");
    query.since = next;
    return { consumedNext: true };
  }
  if (arg === "--until") {
    if (!next) throw new Error("--until requires a value");
    query.until = next;
    return { consumedNext: true };
  }
  if (arg === "--limit") {
    if (!next || !/^\d+$/.test(next)) throw new Error("--limit requires a positive integer");
    const limit = Number(next);
    if (limit < 1 || limit > 500) throw new Error("--limit must be between 1 and 500");
    query.limit = limit;
    return { consumedNext: true };
  }
  if (arg === "--offset") {
    if (!next || !/^\d+$/.test(next)) throw new Error("--offset requires a non-negative integer");
    query.offset = Number(next);
    return { consumedNext: true };
  }
  if (arg.startsWith("--source=")) {
    query.source = arg.slice("--source=".length);
    return { consumedNext: false };
  }
  if (arg.startsWith("--country=")) {
    query.country = arg.slice("--country=".length);
    return { consumedNext: false };
  }
  if (arg.startsWith("--from=")) {
    query.from = arg.slice("--from=".length);
    return { consumedNext: false };
  }
  if (arg.startsWith("--since=")) {
    query.since = arg.slice("--since=".length);
    return { consumedNext: false };
  }
  if (arg.startsWith("--until=")) {
    query.until = arg.slice("--until=".length);
    return { consumedNext: false };
  }
  if (arg.startsWith("--limit=")) {
    const value = arg.slice("--limit=".length);
    if (!/^\d+$/.test(value)) throw new Error("--limit requires a positive integer");
    const limit = Number(value);
    if (limit < 1 || limit > 500) throw new Error("--limit must be between 1 and 500");
    query.limit = limit;
    return { consumedNext: false };
  }
  if (arg.startsWith("--offset=")) {
    const value = arg.slice("--offset=".length);
    if (!/^\d+$/.test(value)) throw new Error("--offset requires a non-negative integer");
    query.offset = Number(value);
    return { consumedNext: false };
  }
  return null;
}

export function parseMessagesArgs(argv: string[]): MessagesArgs {
  const query: MessageListQuery = {};
  let format: MessageFormat = "table";
  let formatSet = false;
  let output: string | undefined;
  const terms: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    const next = argv[index + 1];
    const common = parseCommonQueryOption(arg, next, query);
    if (common) {
      if (common.consumedNext) index += 1;
      continue;
    }
    if (arg === "-o" || arg === "--format") {
      if (!next) throw new Error(`${arg} requires a value`);
      format = parseFormat(next);
      formatSet = true;
      index += 1;
    } else if (arg === "-n") {
      if (!next || !/^\d+$/.test(next)) throw new Error("-n requires a positive integer");
      const limit = Number(next);
      if (limit < 1 || limit > 500) throw new Error("--limit must be between 1 and 500");
      query.limit = limit;
      index += 1;
    } else if (arg === "--output") {
      if (!next) throw new Error("--output requires a value");
      output = next;
      index += 1;
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else if (arg.startsWith("--format=")) {
      format = parseFormat(arg.slice("--format=".length));
      formatSet = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      terms.push(arg);
    }
  }
  if (terms.length > 0) query.q = terms.join(" ");
  if (!formatSet && output) {
    const inferred = inferExportFormat(output, ["table", "json", "csv", "md", "txt"]);
    if (inferred) format = inferred as MessageFormat;
  }
  return { query, format, output };
}

function openConfig(configPath: string | undefined): { config: PhiConfig; dbPath: string } {
  const config = loadConfig({ configPath, resolveSecrets: false });
  const dbPath = config.mail.databasePath;
  if (!existsSync(dbPath)) {
    throw new Error(
      `database not found at ${dbPath}; start the service or initialize the email store first`,
    );
  }
  return { config, dbPath };
}

function openReadonly(configPath: string | undefined): { config: PhiConfig; db: Database } {
  const { config, dbPath } = openConfig(configPath);
  return { config, db: new Database(dbPath, { readonly: true }) };
}

function messageRow(item: MessageRecord): Record<string, unknown> {
  return {
    id: item.id,
    received_at: item.receivedAt,
    source: item.source,
    country: item.country,
    from: item.from ?? item.fromRaw ?? "",
    body: item.body,
  };
}

function exportRecord(item: MessageRecord): Record<string, unknown> {
  return {
    id: item.id,
    source: item.source,
    country: item.country,
    linePhone: item.linePhone,
    providerMessageId: item.providerMessageId,
    direction: item.direction,
    from: item.from,
    fromRaw: item.fromRaw,
    to: item.to,
    body: item.body,
    receivedAt: item.receivedAt,
    createdAt: item.createdAt,
  };
}

function formatTextMessage(item: MessageRecord): string {
  const from = item.from ?? item.fromRaw ?? "(unknown)";
  return [
    `From: ${from}`,
    `To: ${item.to ?? item.linePhone}`,
    `Source: ${item.source} (${item.country})`,
    `Date: ${item.receivedAt}`,
    `Message-Id: ${item.providerMessageId}`,
    "",
    item.body,
  ].join("\n");
}

function formatMarkdownMessage(item: MessageRecord): string {
  const from = item.from ?? item.fromRaw ?? "(unknown)";
  return [
    `# ${item.source} · ${item.country} · message ${item.id}`,
    "",
    `- **From:** ${from}`,
    `- **To:** ${item.to ?? item.linePhone}`,
    `- **Date:** ${item.receivedAt}`,
    `- **Message-Id:** ${item.providerMessageId}`,
    "",
    "## Body",
    "",
    item.body,
  ].join("\n");
}

function formatMessagesOutput(
  items: MessageRecord[],
  format: MessageFormat,
  response?: { limit: number; offset: number; hasMore: boolean },
): string {
  const rows = items.map(messageRow);
  if (format === "json") {
    return formatOutput(
      [],
      rows,
      "json",
      response
        ? { items, limit: response.limit, offset: response.offset, hasMore: response.hasMore }
        : items.map(exportRecord),
    );
  }
  if (format === "csv") return formatOutput(MESSAGE_COLUMNS, rows, "csv");
  if (format === "md") return markdownTable(MESSAGE_COLUMNS, rows);
  if (format === "txt") {
    return items
      .map(
        (item) =>
          `[${item.receivedAt}] ${item.source} ${item.country} ${item.from ?? item.fromRaw ?? ""}\n${item.body}`,
      )
      .join("\n\n---\n\n");
  }
  return formatOutput(MESSAGE_COLUMNS, rows, "table");
}

function runFind(argv: string[], configPath: string | undefined): number {
  const parsed = parseMessagesArgs(argv);
  const { db } = openReadonly(configPath);
  try {
    const result = listMessages(db, parsed.query);
    const text = formatMessagesOutput(result.items, parsed.format, {
      limit: result.limit,
      offset: result.offset,
      hasMore: result.hasMore,
    });
    writeExport(text, parsed.output);
    return 0;
  } finally {
    db.close();
  }
}

function parseViewArgs(argv: string[]): {
  ids: number[];
  format: "plain" | "md" | "json";
  raw: boolean;
  output?: string;
} {
  const ids: number[] = [];
  let format: "plain" | "md" | "json" = "plain";
  let raw = false;
  let output: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    const next = argv[index + 1];
    if (arg === "-f" || arg === "--format" || arg === "-o") {
      if (!next) throw new Error(`${arg} requires a value`);
      const value = next === "txt" || next === "text" ? "plain" : next;
      if (!["plain", "md", "json"].includes(value)) {
        throw new Error(`unknown format: ${next} (expected plain, md or json)`);
      }
      format = value as "plain" | "md" | "json";
      index += 1;
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length);
      const normalized = value === "txt" || value === "text" ? "plain" : value;
      if (!["plain", "md", "json"].includes(normalized)) {
        throw new Error(`unknown format: ${value} (expected plain, md or json)`);
      }
      format = normalized as "plain" | "md" | "json";
    } else if (arg === "--raw") {
      raw = true;
    } else if (arg === "--output") {
      if (!next) throw new Error("--output requires a value");
      output = next;
      index += 1;
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else if (!arg.startsWith("-") && /^\d+$/.test(arg)) {
      ids.push(Number(arg));
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (ids.length === 0)
    throw new Error("usage: phi messages view ID... [--format plain|md|json] [--raw]");
  return { ids, format, raw, output };
}

function runView(argv: string[], configPath: string | undefined): number {
  const parsed = parseViewArgs(argv);
  const { db } = openReadonly(configPath);
  try {
    const items: MessageRecord[] = [];
    const rawPayloads: string[] = [];
    for (const id of parsed.ids) {
      const item = getMessage(db, id);
      if (!item) throw new Error(`message not found: ${id}`);
      items.push(item);
      if (parsed.raw) {
        const row = db
          .query<{ raw_payload: string }, [number]>("SELECT raw_payload FROM messages WHERE id = ?")
          .get(id);
        rawPayloads.push(row?.raw_payload ?? "");
      }
    }
    let text: string;
    if (parsed.raw) {
      text = rawPayloads.join("\n");
    } else if (parsed.format === "json") {
      const records = items.map(exportRecord);
      text = JSON.stringify(records.length === 1 ? records[0] : records, null, 2);
    } else if (parsed.format === "md") {
      text = items.map(formatMarkdownMessage).join("\n\n---\n\n");
    } else {
      text = items.map(formatTextMessage).join("\n\n---\n\n");
    }
    writeExport(text, parsed.output);
    return 0;
  } finally {
    db.close();
  }
}

interface ExportArgs {
  query: MessageListQuery;
  ids: number[];
  format: MessageExportFormat;
  output?: string;
  split: boolean;
  quiet: boolean;
}

function parseExportArgs(argv: string[]): ExportArgs {
  const query: MessageListQuery = {};
  const ids: number[] = [];
  const terms: string[] = [];
  let format: string | undefined;
  let output: string | undefined;
  let split = false;
  let quiet = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    const next = argv[index + 1];
    if (arg === "-f" || arg === "--format") {
      if (!next) throw new Error(`${arg} requires a value`);
      format = next;
      index += 1;
    } else if (arg.startsWith("--format=")) {
      format = arg.slice("--format=".length);
    } else if (arg === "-o" || arg === "--output") {
      if (!next) throw new Error(`${arg} requires a value`);
      output = next;
      index += 1;
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else if (arg === "--split") {
      split = true;
    } else if (arg === "--quiet") {
      quiet = true;
    } else if (!arg.startsWith("-") && /^\d+$/.test(arg)) {
      ids.push(Number(arg));
    } else {
      const common = parseCommonQueryOption(arg, next, query);
      if (common) {
        if (common.consumedNext) index += 1;
      } else if (arg.startsWith("-")) {
        throw new Error(`unknown option: ${arg}`);
      } else {
        terms.push(arg);
      }
    }
  }
  if (terms.length > 0) query.q = terms.join(" ");
  const allowed: MessageExportFormat[] = ["txt", "md", "json", "jsonl", "csv"];
  const normalized = format === "markdown" ? "md" : format === "plain" ? "txt" : format;
  const inferred = normalized ?? inferExportFormat(output, allowed) ?? "txt";
  if (!allowed.includes(inferred as MessageExportFormat)) {
    throw new Error(`unknown format: ${format} (expected ${allowed.join(", ")})`);
  }
  return {
    query,
    ids,
    format: inferred as MessageExportFormat,
    output,
    split,
    quiet,
  };
}

function selectExportMessages(db: Database, parsed: ExportArgs): MessageRecord[] {
  if (parsed.ids.length > 0) {
    return parsed.ids.map((id) => {
      const item = getMessage(db, id);
      if (!item) throw new Error(`message not found: ${id}`);
      return item;
    });
  }
  const limit = parsed.query.limit;
  if (limit !== undefined) {
    return listMessages(db, parsed.query).items;
  }
  const items: MessageRecord[] = [];
  let offset = parsed.query.offset ?? 0;
  while (true) {
    const page = listMessages(db, { ...parsed.query, limit: 500, offset });
    items.push(...page.items);
    if (!page.hasMore) break;
    offset += page.items.length;
    if (page.items.length === 0) break;
  }
  return items;
}

function formatExportSingle(item: MessageRecord, format: MessageExportFormat): string {
  switch (format) {
    case "txt":
      return formatTextMessage(item);
    case "md":
      return formatMarkdownMessage(item);
    case "json":
      return JSON.stringify(exportRecord(item), null, 2);
    case "jsonl":
      return JSON.stringify(exportRecord(item));
    case "csv":
      return formatMessagesOutput([item], "csv");
  }
}

function formatExportBatch(items: MessageRecord[], format: MessageExportFormat): string {
  if (items.length === 1) return formatExportSingle(items[0] as MessageRecord, format);
  switch (format) {
    case "json":
      return JSON.stringify(items.map(exportRecord), null, 2);
    case "jsonl":
      return items.map((item) => JSON.stringify(exportRecord(item))).join("\n");
    case "csv":
      return formatMessagesOutput(items, "csv");
    case "md":
      return markdownTable(MESSAGE_COLUMNS, items.map(messageRow));
    case "txt":
      return formatMessagesOutput(items, "txt");
  }
}

function runExport(argv: string[], configPath: string | undefined): number {
  const parsed = parseExportArgs(argv);
  const { db } = openReadonly(configPath);
  try {
    const items = selectExportMessages(db, parsed);
    if (items.length === 0) throw new Error("no messages matched");
    const directory = isDirectoryOutput(parsed.output) || parsed.split;
    if (directory) {
      if (parsed.format === "csv" || parsed.format === "jsonl") {
        throw new Error(
          `--split does not support ${parsed.format}; use txt, md or json or write one file`,
        );
      }
      const dir = path.resolve(parsed.output ?? ".");
      for (const item of items) {
        const ext = parsed.format === "txt" ? "txt" : parsed.format;
        const name = `${String(item.id).padStart(6, "0")}-${slugify(item.source)}-${slugify(item.body.slice(0, 24) || "message")}.${ext}`;
        writeExport(formatExportSingle(item, parsed.format), path.join(dir, name), { quiet: true });
      }
      if (!parsed.quiet) console.log(`wrote ${items.length} message(s) to ${dir}`);
      return 0;
    }
    writeExport(formatExportBatch(items, parsed.format), parsed.output, { quiet: parsed.quiet });
    return 0;
  } finally {
    db.close();
  }
}

function runInfo(argv: string[], configPath: string | undefined): number {
  let topic = "store";
  let output: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--output") {
      if (!argv[index + 1]) throw new Error("--output requires a value");
      output = argv[index + 1] as string;
      index += 1;
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (!["store", "sources", "lines"].includes(arg)) {
      throw new Error(`unknown info topic: ${arg} (expected store, sources or lines)`);
    } else {
      topic = arg;
    }
  }
  const { config, db } = openReadonly(configPath);
  try {
    let text: string;
    if (topic === "store") {
      const counts = db
        .query<{ messages: number; lines: number }, []>(
          `SELECT (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM lines) AS lines`,
        )
        .get();
      text = [
        `database: ${config.mail.databasePath}`,
        `messages: ${counts?.messages ?? 0}`,
        `lines: ${counts?.lines ?? 0}`,
        `configured-sources: ${config.mail.sources.length}`,
      ].join("\n");
    } else {
      const rows = db
        .query<
          {
            id: string;
            kind: string;
            country: string;
            phone_e164: string;
            enabled: number;
            count: number;
          },
          []
        >(
          `SELECT l.id, l.kind, l.country, l.phone_e164, l.enabled, COUNT(m.id) AS count
           FROM lines l LEFT JOIN messages m ON m.line_id = l.id
           GROUP BY l.id ORDER BY l.id`,
        )
        .all();
      if (rows.length === 0) {
        text = "no lines in database; start the mail service to sync configured sources";
      } else {
        const tableRows = rows.map((row) => ({
          source: row.id,
          kind: row.kind,
          country: row.country,
          phone: row.phone_e164,
          enabled: Boolean(row.enabled),
          messages: row.count,
        }));
        text = formatOutput(
          ["source", "kind", "country", "phone", "enabled", "messages"],
          tableRows,
          topic === "sources" ? "table" : "table",
        );
      }
    }
    writeExport(text, output);
    return 0;
  } finally {
    db.close();
  }
}

function runRemove(argv: string[], configPath: string | undefined): number {
  const ids: number[] = [];
  for (const arg of argv) {
    if (!/^\d+$/.test(arg)) throw new Error(`invalid message id: ${arg}`);
    ids.push(Number(arg));
  }
  if (ids.length === 0) throw new Error("usage: phi messages remove ID...");
  const { dbPath } = openConfig(configPath);
  const db = new Database(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    let removed = 0;
    for (const id of ids) {
      removed += Number(db.query("DELETE FROM messages WHERE id = ?").run(id).changes);
    }
    console.log(`removed ${removed} message(s)`);
    return 0;
  } finally {
    db.close();
  }
}

export function runMessagesCommand(argv: string[], configPath: string | undefined): number {
  const [sub, ...rest] = argv;
  if (sub === "find") return runFind(rest, configPath);
  if (sub === "view") return runView(rest, configPath);
  if (sub === "export") return runExport(rest, configPath);
  if (sub === "info") return runInfo(rest, configPath);
  if (sub === "remove") return runRemove(rest, configPath);
  return runFind(argv, configPath);
}

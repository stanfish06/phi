import { existsSync } from "node:fs";
import { Database } from "bun:sqlite";
import { loadConfig, type PhiConfig, type MessageListQuery } from "@phi/shared";
import { listMessages } from "@phi/mail";
import { formatOutput, type OutputFormat } from "./format";

interface MessagesArgs {
  query: MessageListQuery;
  format: OutputFormat;
}

function parseFormat(value: string | undefined): OutputFormat {
  if (value === undefined) return "table";
  if (value === "table" || value === "json" || value === "csv") return value;
  throw new Error(`unknown format: ${value} (expected table, json or csv)`);
}

export function parseMessagesArgs(argv: string[]): MessagesArgs {
  const query: MessageListQuery = {};
  let format: OutputFormat = "table";
  const terms: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    const next = argv[index + 1];
    if (arg === "-s" || arg === "--source") {
      if (!next) throw new Error(`${arg} requires a value`);
      query.source = next;
      index += 1;
    } else if (arg === "--country") {
      if (!next) throw new Error("--country requires a value");
      query.country = next;
      index += 1;
    } else if (arg === "--from") {
      if (!next) throw new Error("--from requires a value");
      query.from = next;
      index += 1;
    } else if (arg === "--since") {
      if (!next) throw new Error("--since requires a value");
      query.since = next;
      index += 1;
    } else if (arg === "--until") {
      if (!next) throw new Error("--until requires a value");
      query.until = next;
      index += 1;
    } else if (arg === "-n" || arg === "--limit") {
      if (!next || !/^\d+$/.test(next)) throw new Error(`${arg} requires a positive integer`);
      const limit = Number(next);
      if (limit < 1 || limit > 500) throw new Error("--limit must be between 1 and 500");
      query.limit = limit;
      index += 1;
    } else if (arg === "--offset") {
      if (!next || !/^\d+$/.test(next)) throw new Error("--offset requires a non-negative integer");
      query.offset = Number(next);
      index += 1;
    } else if (arg === "-o" || arg === "--format") {
      if (!next) throw new Error(`${arg} requires a value`);
      format = parseFormat(next);
      index += 1;
    } else if (arg.startsWith("--format=")) {
      format = parseFormat(arg.slice("--format=".length));
    } else if (arg.startsWith("--source=")) {
      query.source = arg.slice("--source=".length);
    } else if (arg.startsWith("--country=")) {
      query.country = arg.slice("--country=".length);
    } else if (arg.startsWith("--from=")) {
      query.from = arg.slice("--from=".length);
    } else if (arg.startsWith("--since=")) {
      query.since = arg.slice("--since=".length);
    } else if (arg.startsWith("--until=")) {
      query.until = arg.slice("--until=".length);
    } else if (arg.startsWith("--limit=")) {
      const value = arg.slice("--limit=".length);
      if (!/^\d+$/.test(value)) throw new Error("--limit requires a positive integer");
      query.limit = Number(value);
    } else if (arg.startsWith("--offset=")) {
      const value = arg.slice("--offset=".length);
      if (!/^\d+$/.test(value)) throw new Error("--offset requires a non-negative integer");
      query.offset = Number(value);
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      terms.push(arg);
    }
  }
  if (terms.length > 0) query.q = terms.join(" ");
  return { query, format };
}

export function runMessagesCommand(argv: string[], configPath: string | undefined): number {
  const parsed = parseMessagesArgs(argv);
  const config: PhiConfig = loadConfig({ configPath, resolveSecrets: false });
  const dbPath = config.mail.databasePath;
  if (!existsSync(dbPath)) {
    throw new Error(
      `database not found at ${dbPath}; start the service or initialize the email store first`,
    );
  }
  const db = new Database(dbPath, { readonly: true });
  try {
    const result = listMessages(db, parsed.query);
    const rows = result.items.map((item) => ({
      id: item.id,
      received_at: item.receivedAt,
      source: item.source,
      country: item.country,
      from: item.from ?? item.fromRaw ?? "",
      body: item.body,
    }));
    if (parsed.format === "json") {
      console.log(formatOutput([], rows, "json", result));
    } else {
      console.log(
        formatOutput(
          ["id", "received_at", "source", "country", "from", "body"],
          rows,
          parsed.format,
        ),
      );
    }
    return 0;
  } finally {
    db.close();
  }
}

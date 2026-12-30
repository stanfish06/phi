import { existsSync } from "node:fs";
import { Database } from "bun:sqlite";

export type OutputFormat = "table" | "json" | "csv";

export interface QueryOutput {
  text: string;
  format: OutputFormat;
  rowCount: number;
}

interface QueryOptions {
  format?: OutputFormat;
}

function parseFormat(value: string | undefined): OutputFormat {
  if (value === undefined) return "table";
  if (value === "table" || value === "json" || value === "csv") return value;
  throw new Error(`unknown format: ${value} (expected table, json or csv)`);
}

export function extractDbQueryArgs(argv: string[]): { sql: string; format: OutputFormat } {
  let format: OutputFormat = "table";
  const sqlParts: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--format" || arg === "-f") {
      format = parseFormat(argv[index + 1]);
      index += 1;
    } else if (arg.startsWith("--format=")) {
      format = parseFormat(arg.slice("--format=".length));
    } else {
      sqlParts.push(arg);
    }
  }
  const sql = sqlParts.join(" ").trim();
  if (!sql) throw new Error("usage: phi db query <sql> [--format table|json|csv]");
  return { sql, format };
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

function formatTable(columns: string[], rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const widths = columns.map((column) => {
    let width = column.length;
    for (const row of rows) {
      const cell = formatCell(row[column]);
      const longest = Math.max(...cell.split("\n").map((line) => line.length));
      if (longest > width) width = longest;
    }
    return width;
  });
  const formatLine = (values: string[]) =>
    values
      .map((value, index) => value.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  const header = formatLine(columns);
  const separator = widths.map((width) => "-".repeat(width)).join("  ");
  const body = rows.map((row) => formatLine(columns.map((column) => formatCell(row[column]))));
  return [header, separator, ...body].join("\n");
}

function formatCsv(columns: string[], rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return [columns.map(csvEscape).join(",")].join("\n");
  const lines = [columns.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvEscape(row[column])).join(","));
  }
  return lines.join("\n");
}

function formatJson(rows: Record<string, unknown>[]): string {
  return JSON.stringify(rows, null, 2);
}

export function runReadOnlyQuery(
  databasePath: string,
  sql: string,
  options: QueryOptions = {},
): QueryOutput {
  if (!existsSync(databasePath)) {
    throw new Error(`database not found at ${databasePath}; run "phi up" first`);
  }
  const format = options.format ?? "table";
  const db = new Database(databasePath, { readonly: true });
  try {
    const trimmed = sql.trim();
    if (!/^(select|with|pragma|explain)\b/i.test(trimmed)) {
      throw new Error("only read-only queries are supported (SELECT, WITH, PRAGMA, EXPLAIN)");
    }
    let rows: Record<string, unknown>[];
    try {
      rows = db.query(sql).all() as Record<string, unknown>[];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`query failed: ${message}`);
    }
    const columns = rows.length > 0 ? Object.keys(rows[0] as Record<string, unknown>) : [];
    const text =
      format === "json"
        ? formatJson(rows)
        : format === "csv"
          ? formatCsv(columns, rows)
          : formatTable(columns, rows);
    return { text, format, rowCount: rows.length };
  } finally {
    db.close();
  }
}

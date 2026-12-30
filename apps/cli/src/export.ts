import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export function exportExtension(format: string): string {
  switch (format) {
    case "plain":
    case "txt":
      return "txt";
    case "md":
    case "markdown":
      return "md";
    case "html":
      return "html";
    case "json":
    case "json2":
      return "json";
    case "jsonl":
    case "ndjson":
      return "jsonl";
    case "eml":
      return "eml";
    case "mbox":
      return "mbox";
    case "csv":
      return "csv";
    case "xml":
      return "xml";
    case "sexp":
      return "sexp";
    case "table":
      return "txt";
    default:
      return "txt";
  }
}

export function inferExportFormat(output: string | undefined, allowed: string[]): string | null {
  if (!output || output === "-") return null;
  const extension = path.extname(output).slice(1).toLowerCase();
  const map: Record<string, string> = {
    txt: "txt",
    text: "txt",
    md: "md",
    markdown: "md",
    html: "html",
    htm: "html",
    json: "json",
    jsonl: "jsonl",
    ndjson: "jsonl",
    eml: "eml",
    mbox: "mbox",
    csv: "csv",
    xml: "xml",
    sexp: "sexp",
  };
  const format = map[extension];
  return format && allowed.includes(format) ? format : null;
}

export function writeExport(
  content: string | Buffer,
  output: string | undefined,
  options: { quiet?: boolean } = {},
): void {
  if (!output || output === "-") {
    process.stdout.write(content);
    if (typeof content === "string" && content.length > 0 && !content.endsWith("\n")) {
      process.stdout.write("\n");
    }
    return;
  }
  const resolved = path.resolve(output);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, content);
  if (!options.quiet) console.log(`wrote ${resolved}`);
}

export function isDirectoryOutput(output: string | undefined): boolean {
  if (!output || output === "-") return false;
  if (output.endsWith("/") || output.endsWith(path.sep)) return true;
  try {
    return existsSync(output) && statSync(output).isDirectory();
  } catch {
    return false;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function markdownCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

export function markdownTable(columns: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [
    `| ${columns.map(markdownCell).join(" | ")} |`,
    `| ${columns.map((column) => "-".repeat(Math.max(3, column.length))).join(" | ")} |`,
  ];
  for (const row of rows) {
    lines.push(`| ${columns.map((column) => markdownCell(row[column])).join(" | ")} |`);
  }
  return lines.join("\n");
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "message";
}

export function mboxEscape(raw: Buffer): Buffer {
  const text = raw.toString("latin1");
  const escaped = text.replace(/(^|\n)From /g, "$1>From ");
  return Buffer.from(escaped, "latin1");
}

import { mkdirSync } from "node:fs";
import path from "node:path";
import { getEmailRaw, parseRawEmail, viewEmailBuffer, type EmailDocument } from "@phi/mail";
import {
  escapeHtml,
  exportExtension,
  isDirectoryOutput,
  mboxEscape,
  slugify,
  writeExport,
} from "./export";

export type EmailExportFormat = "txt" | "md" | "html" | "json" | "jsonl" | "eml" | "mbox";

export interface EmailExportItem {
  doc: EmailDocument;
  raw: Buffer;
}

export function loadEmailExportItem(
  db: import("bun:sqlite").Database,
  doc: EmailDocument,
): EmailExportItem {
  const raw = getEmailRaw(db, doc.id);
  if (!raw) throw new Error(`message ${doc.id} has no stored content`);
  return { doc, raw };
}

export function emailExportRecord(doc: EmailDocument): Record<string, unknown> {
  return {
    id: doc.id,
    path: doc.path,
    folder: doc.maildir,
    messageId: doc.message_id,
    subject: doc.subject,
    from: doc.from_text,
    to: doc.to_text,
    cc: doc.cc_text,
    bcc: doc.bcc_text,
    date: doc.date_ms ? new Date(doc.date_ms).toISOString() : null,
    size: doc.size,
    flags: doc.maildir_flags,
    labels: doc.labels,
    parts: doc.parts.map((part) => ({
      index: part.part_index,
      mimeType: part.mime_type,
      filename: part.filename,
      disposition: part.disposition,
      size: part.size,
      attachment: Boolean(part.is_attachment),
    })),
    body: doc.body,
  };
}

function formatDate(ms: number | null): string {
  return ms ? new Date(ms).toISOString() : "";
}

async function formatEmailText(item: EmailExportItem, format: "txt" | "md"): Promise<string> {
  const { doc, raw } = item;
  if (format === "txt") return viewEmailBuffer(raw, { format: "plain" });
  const lines: string[] = [];
  lines.push(`# ${doc.subject || "(no subject)"}`);
  lines.push("");
  if (doc.from_text) lines.push(`- **From:** ${doc.from_text}`);
  if (doc.to_text) lines.push(`- **To:** ${doc.to_text}`);
  if (doc.cc_text) lines.push(`- **Cc:** ${doc.cc_text}`);
  if (doc.bcc_text) lines.push(`- **Bcc:** ${doc.bcc_text}`);
  if (doc.date_ms) lines.push(`- **Date:** ${formatDate(doc.date_ms)}`);
  lines.push(`- **Folder:** ${doc.maildir}`);
  if (doc.labels.length > 0) lines.push(`- **Labels:** ${doc.labels.join(", ")}`);
  if (doc.message_id) lines.push(`- **Message-ID:** ${doc.message_id}`);
  const attachments = doc.parts.filter((part) => part.is_attachment && part.filename);
  if (attachments.length > 0) {
    lines.push(`- **Attachments:** ${attachments.map((part) => part.filename).join(", ")}`);
  }
  lines.push("", "## Body", "", doc.body);
  return lines.join("\n");
}

async function formatEmailHtml(item: EmailExportItem): Promise<string> {
  const { doc, raw } = item;
  const parsed = await parseRawEmail(raw);
  const body = parsed.html ? parsed.html : `<pre>${escapeHtml(parsed.body)}</pre>`;
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeHtml(doc.subject || "(no subject)")}</title>`,
    "</head>",
    "<body>",
    `<h1>${escapeHtml(doc.subject || "(no subject)")}</h1>`,
    "<dl>",
    `<dt>From</dt><dd>${escapeHtml(doc.from_text)}</dd>`,
    `<dt>To</dt><dd>${escapeHtml(doc.to_text)}</dd>`,
    ...(doc.cc_text ? [`<dt>Cc</dt><dd>${escapeHtml(doc.cc_text)}</dd>`] : []),
    ...(doc.date_ms ? [`<dt>Date</dt><dd>${escapeHtml(formatDate(doc.date_ms))}</dd>`] : []),
    `<dt>Folder</dt><dd>${escapeHtml(doc.maildir)}</dd>`,
    "</dl>",
    "<hr>",
    body,
    "</body>",
    "</html>",
  ].join("\n");
}

export function formatEmailItem(
  item: EmailExportItem,
  format: EmailExportFormat,
): Promise<string | Buffer> {
  switch (format) {
    case "txt":
    case "md":
      return formatEmailText(item, format);
    case "html":
      return formatEmailHtml(item);
    case "json":
      return Promise.resolve(JSON.stringify(emailExportRecord(item.doc), null, 2));
    case "jsonl":
      return Promise.resolve(JSON.stringify(emailExportRecord(item.doc)));
    case "eml":
      return Promise.resolve(Buffer.from(item.raw));
    case "mbox":
      return Promise.resolve(formatMbox([item]));
  }
}

export function formatMbox(items: EmailExportItem[]): Buffer {
  const chunks: Buffer[] = [];
  for (const item of items) {
    const date = item.doc.date_ms
      ? new Date(item.doc.date_ms).toUTCString()
      : new Date().toUTCString();
    const header = Buffer.from(`From - ${date}\n`, "utf8");
    const escaped = mboxEscape(item.raw);
    chunks.push(header, escaped);
    if (!escaped.length || escaped[escaped.length - 1] !== 0x0a) chunks.push(Buffer.from("\n"));
    chunks.push(Buffer.from("\n"));
  }
  return Buffer.concat(chunks);
}

export async function formatEmailBatch(
  items: EmailExportItem[],
  format: EmailExportFormat,
): Promise<string | Buffer> {
  if (items.length === 1) return formatEmailItem(items[0] as EmailExportItem, format);
  switch (format) {
    case "json":
      return JSON.stringify(
        items.map((item) => emailExportRecord(item.doc)),
        null,
        2,
      );
    case "jsonl":
      return items.map((item) => JSON.stringify(emailExportRecord(item.doc))).join("\n");
    case "mbox":
      return formatMbox(items);
    case "eml":
      throw new Error(
        "cannot combine multiple eml messages into one file; use --output DIR or --format mbox",
      );
    case "txt":
    case "md":
    case "html": {
      const parts: string[] = [];
      for (const item of items) {
        const content = await formatEmailItem(item, format);
        parts.push(Buffer.isBuffer(content) ? content.toString("utf8") : content);
      }
      return parts.join(format === "html" ? "\n<hr>\n" : "\n\n---\n\n");
    }
  }
}

export function emailExportFileName(doc: EmailDocument, format: EmailExportFormat): string {
  const extension = format === "txt" ? "txt" : exportExtension(format);
  return `${String(doc.id).padStart(6, "0")}-${slugify(doc.subject || "message")}.${extension}`;
}

export async function exportEmailItems(
  items: EmailExportItem[],
  format: EmailExportFormat,
  options: { output?: string; split?: boolean; quiet?: boolean } = {},
): Promise<{ output?: string; count: number }> {
  const directory = isDirectoryOutput(options.output) || Boolean(options.split);
  if (directory) {
    const dir = path.resolve(options.output ?? ".");
    mkdirSync(dir, { recursive: true });
    let lastPath = dir;
    for (const item of items) {
      const content = await formatEmailItem(item, format);
      const target = path.join(dir, emailExportFileName(item.doc, format));
      writeExport(content, target, { quiet: true });
      lastPath = target;
    }
    if (!options.quiet) {
      console.log(`wrote ${items.length} message(s) to ${dir}`);
    }
    return { output: lastPath, count: items.length };
  }
  const content = await formatEmailBatch(items, format);
  writeExport(content, options.output, { quiet: options.quiet });
  return { output: options.output, count: items.length };
}

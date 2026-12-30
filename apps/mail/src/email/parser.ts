import { simpleParser, type AddressObject, type Attachment } from "mailparser";
import { createHash } from "node:crypto";

export interface AddressEntry {
  name: string;
  email: string;
  kind: "from" | "to" | "cc" | "bcc" | "reply-to";
}

export interface EmailPartMeta {
  partIndex: number;
  mimeType: string;
  filename: string | null;
  contentId: string | null;
  disposition: string | null;
  isAttachment: boolean;
  size: number;
}

export interface EmailAttachmentData {
  partIndex: number;
  mimeType: string;
  filename: string | null;
  contentId: string | null;
  disposition: string | null;
  size: number;
  content: Buffer;
}

export interface ParsedEmail {
  messageId: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  fromText: string;
  toText: string;
  ccText: string;
  bccText: string;
  replyToText: string;
  addresses: AddressEntry[];
  dateMs: number | null;
  priority: "low" | "normal" | "high";
  listId: string | null;
  inReplyTo: string | null;
  references: string[];
  threadKey: string | null;
  body: string;
  html: string;
  embed: string;
  parts: EmailPartMeta[];
  attachments: EmailAttachmentData[];
  attachmentsText: string;
  isSigned: boolean;
  isEncrypted: boolean;
  isCalendar: boolean;
  headers: Record<string, string>;
  contentHash: string;
  rawSize: number;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeHeaderValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map((item) => normalizeHeaderValue(item)).join(" ");
  if (typeof value === "object" && "text" in value) return normalizeHeaderValue(value.text);
  if (typeof value === "object" && "id" in value) {
    const id = (value as { id?: unknown }).id;
    if (typeof id === "object" && id !== null && "id" in id) {
      const structured = id as { id?: unknown; name?: unknown };
      return `${normalizeHeaderValue(structured.name)} <${normalizeHeaderValue(structured.id)}>`.trim();
    }
    return normalizeHeaderValue(id);
  }
  return String(value).replace(/\s+/g, " ").trim();
}

function addressesFrom(
  input: AddressObject | AddressObject[] | undefined,
  kind: AddressEntry["kind"],
): { entries: AddressEntry[]; text: string } {
  if (!input) return { entries: [], text: "" };
  const objects = Array.isArray(input) ? input : [input];
  const entries: AddressEntry[] = [];
  const chunks: string[] = [];
  for (const object of objects) {
    if (object.text) chunks.push(object.text);
    for (const address of object.value ?? []) {
      if (!address.address) continue;
      entries.push({
        name: address.name ?? "",
        email: address.address,
        kind,
      });
    }
  }
  return {
    entries,
    text: chunks.join(", "),
  };
}

function formatAddress(entry: AddressEntry): string {
  return entry.name ? `${entry.name} <${entry.email}>` : entry.email;
}

function normalizeMessageId(value: string | undefined | null): string {
  return (value ?? "").trim().replace(/^<|>$/g, "");
}

function normalizeReferences(value: string | string[] | undefined): string[] {
  if (!value) return [];
  const list = Array.isArray(value) ? value : value.split(/\s+/);
  const refs: string[] = [];
  for (const item of list) {
    for (const token of item.split(/\s+/)) {
      const normalized = normalizeMessageId(token);
      if (normalized) refs.push(normalized);
    }
  }
  return refs;
}

function getHeader(headers: Map<string, unknown>, name: string): string {
  const value = headers.get(name);
  return normalizeHeaderValue(value);
}

function priorityFromHeaders(headers: Map<string, unknown>): "low" | "normal" | "high" {
  const importance = getHeader(headers, "importance").toLowerCase();
  if (importance === "high") return "high";
  if (importance === "low") return "low";
  const priority = getHeader(headers, "priority").toLowerCase();
  if (priority.includes("high") || priority.includes("urgent")) return "high";
  if (priority.includes("low") || priority.includes("non-urgent")) return "low";
  const xPriority = getHeader(headers, "x-priority");
  const match = /^(\d)/.exec(xPriority);
  if (match) {
    const value = Number(match[1]);
    if (value <= 2) return "high";
    if (value >= 4) return "low";
  }
  return "normal";
}

export async function parseRawEmail(raw: Buffer): Promise<ParsedEmail> {
  const parsed = await simpleParser(raw);
  const headers = parsed.headers as Map<string, unknown>;
  const from = addressesFrom(parsed.from, "from");
  const to = addressesFrom(parsed.to, "to");
  const cc = addressesFrom(parsed.cc, "cc");
  const bcc = addressesFrom(parsed.bcc, "bcc");
  const replyTo = addressesFrom(parsed.replyTo, "reply-to");
  const addresses = [
    ...from.entries,
    ...to.entries,
    ...cc.entries,
    ...bcc.entries,
    ...replyTo.entries,
  ];

  const fromEntry = from.entries[0];
  const references = normalizeReferences(parsed.references);
  const messageId = normalizeMessageId(parsed.messageId);
  const inReplyTo = normalizeMessageId(parsed.inReplyTo);
  const threadKey = references[0] ?? (inReplyTo || messageId) ?? null;

  const text = parsed.text ?? "";
  const html = typeof parsed.html === "string" ? parsed.html : "";
  const body = text.trim() ? text : html ? htmlToText(html) : "";

  const attachments = (parsed.attachments ?? []).map((attachment: Attachment, index: number) => {
    const filename = attachment.filename ?? null;
    const mimeType = attachment.contentType ?? "application/octet-stream";
    const content = attachment.content ?? Buffer.alloc(0);
    return {
      partIndex: index + 1,
      mimeType,
      filename,
      contentId: attachment.contentId ?? null,
      size: attachment.size ?? content.length,
      content,
      disposition: attachment.contentDisposition ?? null,
    };
  });

  const parts: EmailPartMeta[] = [];
  let partIndex = 1;
  if (body) {
    parts.push({
      partIndex: partIndex++,
      mimeType: text.trim() ? "text/plain" : "text/html",
      filename: null,
      contentId: null,
      disposition: "inline",
      isAttachment: false,
      size: Buffer.byteLength(body),
    });
  }
  for (const attachment of attachments) {
    parts.push({
      partIndex: partIndex++,
      mimeType: attachment.mimeType,
      filename: attachment.filename,
      contentId: attachment.contentId,
      disposition: attachment.disposition,
      isAttachment: true,
      size: attachment.size,
    });
  }

  const contentType = getHeader(headers, "content-type").toLowerCase();
  const isSigned =
    contentType.startsWith("multipart/signed") ||
    attachments.some((a) => a.mimeType === "application/pgp-signature");
  const isEncrypted =
    contentType.startsWith("multipart/encrypted") ||
    attachments.some((a) => a.mimeType === "application/pgp-encrypted");
  const isCalendar =
    attachments.some((a) => a.mimeType.toLowerCase() === "text/calendar") ||
    contentType === "text/calendar";

  const attachmentsText = attachments
    .flatMap((a) => [a.filename ?? "", a.mimeType])
    .filter(Boolean)
    .join(" ");

  const listId = getHeader(headers, "list-id") || getHeader(headers, "list") || null;
  const headerRecord: Record<string, string> = {};
  for (const [key, value] of headers.entries()) {
    headerRecord[key] = normalizeHeaderValue(value);
  }

  const dateMs =
    parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime())
      ? parsed.date.getTime()
      : null;

  return {
    messageId,
    subject: parsed.subject ?? "",
    fromName: fromEntry?.name ?? "",
    fromEmail: fromEntry?.email ?? "",
    fromText: from.entries.map(formatAddress).join(", "),
    toText: to.entries.map(formatAddress).join(", "),
    ccText: cc.entries.map(formatAddress).join(", "),
    bccText: bcc.entries.map(formatAddress).join(", "),
    replyToText: replyTo.entries.map(formatAddress).join(", "),
    addresses,
    dateMs,
    priority: priorityFromHeaders(headers),
    listId,
    inReplyTo: inReplyTo || null,
    references,
    threadKey,
    body,
    html,
    embed: "",
    parts,
    attachments,
    attachmentsText,
    isSigned,
    isEncrypted,
    isCalendar,
    headers: headerRecord,
    contentHash: createHash("sha256").update(raw).digest("hex"),
    rawSize: raw.length,
  };
}

export interface EmailPartForExtract {
  partIndex: number;
  mimeType: string;
  filename: string | null;
  contentId: string | null;
  disposition: string | null;
  isAttachment: boolean;
  size: number;
  content: Buffer;
}

export async function parsePartsForExtract(raw: Buffer): Promise<{
  message: ParsedEmail;
  parts: EmailPartForExtract[];
}> {
  const message = await parseRawEmail(raw);
  const parts: EmailPartForExtract[] = [];
  let partIndex = 1;
  const text = message.body;
  if (text) {
    parts.push({
      partIndex: partIndex++,
      mimeType: "text/plain",
      filename: null,
      contentId: null,
      disposition: "inline",
      isAttachment: false,
      size: Buffer.byteLength(text),
      content: Buffer.from(text, "utf8"),
    });
  }
  for (const attachment of message.attachments) {
    parts.push({
      partIndex: partIndex++,
      mimeType: attachment.mimeType,
      filename: attachment.filename,
      contentId: attachment.contentId,
      disposition: attachment.disposition,
      isAttachment: true,
      size: attachment.size,
      content: attachment.content,
    });
  }
  return { message, parts };
}

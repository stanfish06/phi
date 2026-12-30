import { createHash, timingSafeEqual } from "node:crypto";
import { normalizePhone, type PhoneSourceConfig } from "@phi/shared";
import { parseMessageTime } from "./store";
import type { InboundMessage } from "./types";

export class PayloadError extends Error {}

const MAX_PAYLOAD_BYTES = 1024 * 1024;

export function assertPayloadSize(rawBody: string): void {
  if (Buffer.byteLength(rawBody, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new PayloadError("payload exceeds 1 MiB limit");
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function pickString(data: Record<string, unknown>, keys: string[]): string | undefined {
  const lowerKeys = new Map<string, unknown>();
  for (const [key, value] of Object.entries(data)) {
    lowerKeys.set(key.toLowerCase(), value);
  }
  for (const key of keys) {
    const value = lowerKeys.get(key.toLowerCase());
    if (typeof value === "string" && value.trim() !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function parseJsonObject(rawBody: string): Record<string, unknown> {
  if (!rawBody.trim()) throw new PayloadError("request body is empty");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new PayloadError("request body is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PayloadError("request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function parseFormObject(rawBody: string): Record<string, unknown> {
  const params = new URLSearchParams(rawBody);
  const result: Record<string, unknown> = {};
  for (const [key, value] of params.entries()) result[key] = value;
  return result;
}

export function parseBodyObject(
  rawBody: string,
  contentType: string | null,
): Record<string, unknown> {
  assertPayloadSize(rawBody);
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
  if (type === "application/x-www-form-urlencoded") {
    if (!rawBody.trim()) throw new PayloadError("request body is empty");
    return parseFormObject(rawBody);
  }
  return parseJsonObject(rawBody);
}

function parseReceivedAt(data: Record<string, unknown>, keys: string[]): number {
  const value = pickString(data, keys);
  if (!value) return Date.now();
  try {
    return parseMessageTime(value, "receivedAt");
  } catch {
    throw new PayloadError(`invalid timestamp: ${value}`);
  }
}

function resolveSender(
  source: PhoneSourceConfig,
  sender: string | undefined,
): { from: string | null; fromRaw: string | null } {
  if (!sender) return { from: null, fromRaw: null };
  return {
    from: normalizePhone(sender, source.country),
    fromRaw: sender,
  };
}

function requireBody(data: Record<string, unknown>): string {
  const body = pickString(data, [
    "body",
    "text",
    "message",
    "content",
    "textmessage",
    "text_message",
  ]);
  if (body === undefined) throw new PayloadError("message body is missing");
  return body;
}

export interface ParsedWebhook {
  body: Record<string, unknown>;
  message: InboundMessage;
}

export function parseIphoneWebhook(
  source: PhoneSourceConfig,
  rawBody: string,
  headers: Headers,
): ParsedWebhook {
  const data = parseBodyObject(rawBody, "application/json");
  const body = pickString(data, ["content", "text", "message", "body"]);
  if (body === undefined) throw new PayloadError("message body is missing");
  const sender = pickString(data, ["sender", "from", "phone", "phone_number"]);
  const receivedAt = parseReceivedAt(data, ["receivedat", "received_at", "timestamp", "date"]);
  const explicitId =
    headers.get("idempotency-key") ?? pickString(data, ["id", "messageid", "message_id", "smsid"]);
  const providerMessageId = explicitId ?? sha256(rawBody);
  return {
    body: data,
    message: {
      providerMessageId,
      ...resolveSender(source, sender),
      to: source.phoneNumber,
      body,
      receivedAt,
      raw: data,
    },
  };
}

export function parseVirtualPhoneWebhook(
  source: PhoneSourceConfig,
  rawBody: string,
  contentType: string | null,
): ParsedWebhook {
  const data = parseBodyObject(rawBody, contentType);
  const body = requireBody(data);
  const sender = pickString(data, [
    "from",
    "sender",
    "from_e164",
    "frome164",
    "phonenumber",
    "phone_number",
    "msisdn",
    "source",
  ]);
  const recipient = pickString(data, ["to", "recipient", "to_e164", "toe164", "destination"]);
  const explicitId = pickString(data, [
    "id",
    "messageid",
    "message_id",
    "messagesid",
    "smssid",
    "smsid",
    "sid",
  ]);
  const providerMessageId = explicitId ?? sha256(rawBody);
  const receivedAt = parseReceivedAt(data, [
    "receivedat",
    "received_at",
    "timestamp",
    "date",
    "datesent",
    "senttime",
    "time",
  ]);
  return {
    body: data,
    message: {
      providerMessageId,
      ...resolveSender(source, sender),
      to: recipient
        ? (normalizePhone(recipient, source.country) ?? source.phoneNumber)
        : source.phoneNumber,
      body,
      receivedAt,
      raw: data,
    },
  };
}

export function parseSourceWebhook(
  source: PhoneSourceConfig,
  rawBody: string,
  contentType: string | null,
  headers: Headers,
): ParsedWebhook {
  if (source.type === "iphone") {
    if (contentType && !contentType.toLowerCase().includes("application/json")) {
      throw new PayloadError("iphone webhook requires application/json");
    }
    return parseIphoneWebhook(source, rawBody, headers);
  }
  return parseVirtualPhoneWebhook(source, rawBody, contentType);
}

export function tokensEqual(expected: string, provided: string): boolean {
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(provided).digest();
  return timingSafeEqual(a, b) && expected === provided;
}

export function extractRequestToken(request: Request, url: URL): string | undefined {
  const header = request.headers.get("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) {
    const token = header.slice(7).trim();
    if (token) return token;
  }
  const custom = request.headers.get("x-phi-token");
  if (custom) return custom;
  return url.searchParams.get("token") ?? undefined;
}

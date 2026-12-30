import { describe, expect, test } from "bun:test";
import type { PhoneSourceConfig } from "@phi/shared";
import { extractRequestToken, parseWebhookPayload, tokensEqual } from "./adapters";

const usLine: PhoneSourceConfig = {
  name: "us-line",
  type: "webhook",
  country: "US",
  phoneNumber: "+12025550123",
  token: "secret",
};

const cnLine: PhoneSourceConfig = {
  name: "cn-line",
  type: "webhook",
  country: "CN",
  phoneNumber: "+8613800138000",
  token: "secret",
};

describe("webhook payload adapter", () => {
  test("parses iOS JSON payload with sender, content and idempotency key", () => {
    const raw = JSON.stringify({
      content: "Your code is 123456",
      text: "Your code is 123456",
      sender: "(202) 555-0100",
    });
    const parsed = parseWebhookPayload(
      usLine,
      raw,
      "application/json",
      new Headers({ "Idempotency-Key": "fwrd-1" }),
    );
    expect(parsed.message).toMatchObject({
      providerMessageId: "fwrd-1",
      from: "+12025550100",
      fromRaw: "(202) 555-0100",
      to: "+12025550123",
      body: "Your code is 123456",
      raw: JSON.parse(raw),
    });
    expect(parsed.message.receivedAt).toBeLessThanOrEqual(Date.now());
  });

  test("parses Android SMS gateway JSON payload", () => {
    const raw = JSON.stringify({
      messageId: "smsgate-1",
      message: "message body",
      sender: "(202) 555-0100",
      recipient: "(202) 555-0123",
      receivedAt: "2026-01-02T03:04:05Z",
    });
    const parsed = parseWebhookPayload(usLine, raw, "application/json", new Headers());
    expect(parsed.message).toMatchObject({
      providerMessageId: "smsgate-1",
      from: "+12025550100",
      fromRaw: "(202) 555-0100",
      to: "+12025550123",
      body: "message body",
      receivedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    });
  });

  test("handles missing sender, non-phone sender and missing id", () => {
    const noSender = parseWebhookPayload(
      usLine,
      JSON.stringify({ content: "hello" }),
      "application/json",
      new Headers(),
    );
    expect(noSender.message.from).toBeNull();
    expect(noSender.message.fromRaw).toBeNull();
    expect(noSender.message.providerMessageId).toHaveLength(64);

    const alphaSender = parseWebhookPayload(
      usLine,
      JSON.stringify({ text: "hello", sender: "Google", date: "2026-01-02T03:04:05Z" }),
      "application/json",
      new Headers(),
    );
    expect(alphaSender.message.from).toBeNull();
    expect(alphaSender.message.fromRaw).toBe("Google");
    expect(alphaSender.message.receivedAt).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
  });

  test("parses generic JSON payloads", () => {
    const raw = JSON.stringify({
      id: "virt-1",
      from: "13800138001",
      to: "+8613800138000",
      text: "dinner tomorrow?",
      timestamp: 1767323045,
    });
    const parsed = parseWebhookPayload(cnLine, raw, "application/json", new Headers());
    expect(parsed.message).toMatchObject({
      providerMessageId: "virt-1",
      from: "+8613800138001",
      fromRaw: "13800138001",
      to: "+8613800138000",
      body: "dinner tomorrow?",
      receivedAt: 1767323045000,
    });
  });

  test("parses form-encoded provider payloads", () => {
    const raw = new URLSearchParams({
      MessageSid: "SM123",
      From: "(202) 555-0100",
      To: "+12025550123",
      Body: "form message",
      DateSent: "2026-01-02T03:04:05Z",
    }).toString();
    const parsed = parseWebhookPayload(
      usLine,
      raw,
      "application/x-www-form-urlencoded; charset=utf-8",
      new Headers(),
    );
    expect(parsed.message).toMatchObject({
      providerMessageId: "SM123",
      from: "+12025550100",
      to: "+12025550123",
      body: "form message",
      receivedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    });
  });

  test("defaults recipient to the line number and rejects invalid payloads", () => {
    const parsed = parseWebhookPayload(
      cnLine,
      JSON.stringify({ from: "95588", text: "银行验证码 123456" }),
      "application/json",
      new Headers(),
    );
    expect(parsed.message.to).toBe("+8613800138000");
    expect(parsed.message.from).toBeNull();
    expect(parsed.message.fromRaw).toBe("95588");

    expect(() =>
      parseWebhookPayload(
        cnLine,
        JSON.stringify({ from: "95588" }),
        "application/json",
        new Headers(),
      ),
    ).toThrow("message body is missing");
    expect(() =>
      parseWebhookPayload(usLine, "{bad json", "application/json", new Headers()),
    ).toThrow("valid JSON");
    expect(() =>
      parseWebhookPayload(usLine, JSON.stringify([1, 2]), "application/json", new Headers()),
    ).toThrow("JSON object");
  });
});

describe("request authentication", () => {
  test("extracts bearer, custom header and query tokens", () => {
    const url = new URL("http://localhost/hook?token=query");
    expect(
      extractRequestToken(new Request(url, { headers: { Authorization: "Bearer abc" } }), url),
    ).toBe("abc");
    expect(
      extractRequestToken(new Request(url, { headers: { "X-Phi-Token": "custom" } }), url),
    ).toBe("custom");
    expect(extractRequestToken(new Request(url), url)).toBe("query");
  });

  test("compares tokens safely", () => {
    expect(tokensEqual("secret", "secret")).toBe(true);
    expect(tokensEqual("secret", "other")).toBe(false);
    expect(tokensEqual("secret", "secret-longer")).toBe(false);
  });
});

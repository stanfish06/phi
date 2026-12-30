import { describe, expect, test } from "bun:test";
import type { PhoneSourceConfig } from "@phi/shared";
import { extractRequestToken, parseSourceWebhook, tokensEqual } from "./adapters";

const iphoneSource: PhoneSourceConfig = {
  name: "iphone",
  type: "iphone",
  country: "US",
  phoneNumber: "+12025550123",
  token: "secret",
};

const virtualSource: PhoneSourceConfig = {
  name: "virtual-cn",
  type: "virtual-phone",
  country: "CN",
  phoneNumber: "+8613800138000",
  token: "secret",
};

describe("iphone webhook adapter", () => {
  test("parses Fwrd payload with sender, content and idempotency key", () => {
    const raw = JSON.stringify({
      content: "Your code is 123456",
      text: "Your code is 123456",
      sender: "(202) 555-0100",
    });
    const parsed = parseSourceWebhook(
      iphoneSource,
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

  test("handles missing sender, non-phone sender and missing id", () => {
    const noSender = parseSourceWebhook(
      iphoneSource,
      JSON.stringify({ content: "hello" }),
      "application/json",
      new Headers(),
    );
    expect(noSender.message.from).toBeNull();
    expect(noSender.message.fromRaw).toBeNull();
    expect(noSender.message.providerMessageId).toHaveLength(64);

    const alphaSender = parseSourceWebhook(
      iphoneSource,
      JSON.stringify({ text: "hello", sender: "Google", date: "2026-01-02T03:04:05Z" }),
      "application/json",
      new Headers(),
    );
    expect(alphaSender.message.from).toBeNull();
    expect(alphaSender.message.fromRaw).toBe("Google");
    expect(alphaSender.message.receivedAt).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
  });

  test("rejects missing body and non-JSON requests", () => {
    expect(() =>
      parseSourceWebhook(
        iphoneSource,
        JSON.stringify({ sender: "x" }),
        "application/json",
        new Headers(),
      ),
    ).toThrow("message body is missing");
    expect(() =>
      parseSourceWebhook(
        iphoneSource,
        "text=hello",
        "application/x-www-form-urlencoded",
        new Headers(),
      ),
    ).toThrow("application/json");
  });
});

describe("virtual-phone webhook adapter", () => {
  test("parses generic JSON payloads", () => {
    const raw = JSON.stringify({
      id: "virt-1",
      from: "13800138001",
      to: "+8613800138000",
      text: "dinner tomorrow?",
      timestamp: 1767323045,
    });
    const parsed = parseSourceWebhook(virtualSource, raw, "application/json", new Headers());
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
    const usVirtualSource: PhoneSourceConfig = {
      ...virtualSource,
      country: "US",
      phoneNumber: "+12025550123",
    };
    const raw = new URLSearchParams({
      MessageSid: "SM123",
      From: "(202) 555-0100",
      To: "+12025550123",
      Body: "form message",
      DateSent: "2026-01-02T03:04:05Z",
    }).toString();
    const parsed = parseSourceWebhook(
      usVirtualSource,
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

  test("defaults recipient to the line number and rejects missing body", () => {
    const parsed = parseSourceWebhook(
      virtualSource,
      JSON.stringify({ from: "95588", text: "银行验证码 123456" }),
      "application/json",
      new Headers(),
    );
    expect(parsed.message.to).toBe("+8613800138000");
    expect(parsed.message.from).toBeNull();
    expect(parsed.message.fromRaw).toBe("95588");

    expect(() =>
      parseSourceWebhook(
        virtualSource,
        JSON.stringify({ from: "95588" }),
        "application/json",
        new Headers(),
      ),
    ).toThrow("message body is missing");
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

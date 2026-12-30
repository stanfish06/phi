import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "@phi/shared";
import { startMailServer, type MailServer } from "./server";

const tempDirs: string[] = [];
const servers: MailServer[] = [];

afterEach(() => {
  for (const instance of servers.splice(0)) {
    try {
      instance.stop();
    } catch {
      // already stopped
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(options: { apiAuth?: boolean } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-mail-"));
  tempDirs.push(dir);
  const configPath = path.join(dir, "phi.toml");
  const authLine = options.apiAuth ? 'auth_token_env = "PHI_TEST_API_TOKEN"' : "";
  writeFileSync(
    configPath,
    `
[services.mail]
listen = "127.0.0.1:8787"
${authLine}

[mail.sources.iphone]
type = "iphone"
country = "US"
phone_number = "+12025550123"
token_env = "PHI_TEST_IPHONE_TOKEN"

[mail.sources.virtual-cn]
type = "virtual-phone"
country = "CN"
phone_number = "+8613800138000"
token_env = "PHI_TEST_VIRTUAL_TOKEN"
`,
  );
  const config = loadConfig({
    configPath,
    env: {
      HOME: dir,
      PHI_TEST_IPHONE_TOKEN: "iphone-secret",
      PHI_TEST_VIRTUAL_TOKEN: "virtual-secret",
      PHI_TEST_API_TOKEN: "api-secret",
    },
  });
  config.mail.listen.port = 0;
  const instance = startMailServer(config, { quiet: true });
  servers.push(instance);
  return { dir, config, instance };
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("mail server", () => {
  test("ingests iphone messages idempotently and exposes messages over REST", async () => {
    const { instance } = setup();
    const url = `${instance.url}/api/hooks/sms/iphone`;
    const payload = {
      content: "Your verification code is 123456",
      text: "Your verification code is 123456",
      sender: "(202) 555-0100",
      date: "2026-01-02T03:04:05Z",
    };
    const first = await postJson(url, payload, {
      Authorization: "Bearer iphone-secret",
      "Idempotency-Key": "fwrd-msg-1",
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { id: number; deduped: boolean };
    expect(firstBody.deduped).toBe(false);

    const duplicate = await postJson(url, payload, {
      Authorization: "Bearer iphone-secret",
      "Idempotency-Key": "fwrd-msg-1",
    });
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toEqual({ ok: true, id: firstBody.id, deduped: true });

    const unauthorized = await postJson(url, payload);
    expect(unauthorized.status).toBe(401);

    const queryToken = await postJson(`${url}?token=iphone-secret`, {
      content: "hello from shortcut",
      sender: "Google",
      date: "2026-01-02T03:04:05Z",
    });
    expect(queryToken.status).toBe(201);

    const health = await fetch(`${instance.url}/health`);
    expect(await health.json()).toEqual({ status: "ok", database: "ok", sources: 2 });

    const list = await fetch(`${instance.url}/messages?q=verification&source=iphone`);
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      items: { id: number; body: string; source: string; country: string; receivedAt: string }[];
      hasMore: boolean;
    };
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]).toMatchObject({
      id: firstBody.id,
      body: "Your verification code is 123456",
      source: "iphone",
      country: "US",
      receivedAt: "2026-01-02T03:04:05.000Z",
    });
    expect(listBody.hasMore).toBe(false);

    const one = await fetch(`${instance.url}/messages/${firstBody.id}`);
    expect(one.status).toBe(200);
    expect(((await one.json()) as { body: string }).body).toBe("Your verification code is 123456");
    expect((await fetch(`${instance.url}/messages/999`)).status).toBe(404);
  });

  test("ingests virtual-phone form webhooks and filters by country", async () => {
    const { instance } = setup();
    const body = new URLSearchParams({
      MessageSid: "SM-1",
      From: "13800138001",
      To: "+8613800138000",
      Body: "银行验证码 654321",
      DateSent: "2026-01-03T04:05:06Z",
    });
    const response = await fetch(`${instance.url}/api/hooks/sms/virtual-cn?token=virtual-secret`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    expect(response.status).toBe(201);

    const list = await fetch(`${instance.url}/messages?country=cn&q=验证码`);
    const listBody = (await list.json()) as {
      items: { from: string | null; fromRaw: string | null; body: string; source: string }[];
    };
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]).toMatchObject({
      from: "+8613800138001",
      fromRaw: "13800138001",
      body: "银行验证码 654321",
      source: "virtual-cn",
    });
  });

  test("enforces API auth when configured and returns request errors", async () => {
    const { instance } = setup({ apiAuth: true });
    expect((await fetch(`${instance.url}/health`)).status).toBe(401);
    const health = await fetch(`${instance.url}/health`, {
      headers: { Authorization: "Bearer api-secret" },
    });
    expect(health.status).toBe(200);

    const list = await fetch(`${instance.url}/messages?token=api-secret`);
    expect(list.status).toBe(200);

    const hook = await fetch(`${instance.url}/api/hooks/sms/iphone?token=iphone-secret`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "auth works" }),
    });
    expect(hook.status).toBe(201);

    const unknown = await postJson(`${instance.url}/api/hooks/sms/missing?token=iphone-secret`, {
      content: "x",
    });
    expect(unknown.status).toBe(404);

    const badJson = await fetch(`${instance.url}/api/hooks/sms/iphone?token=iphone-secret`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(badJson.status).toBe(400);

    const badLimit = await fetch(`${instance.url}/messages?limit=9999&token=api-secret`);
    expect(badLimit.status).toBe(400);

    const wrongMethod = await fetch(`${instance.url}/api/hooks/sms/iphone`);
    expect(wrongMethod.status).toBe(405);
  });
});

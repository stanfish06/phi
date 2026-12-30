import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PhoneSourceConfig } from "@phi/shared";
import { getMessage, insertMessage, listMessages, openDatabase, upsertLine } from "./store";

const tempDirs: string[] = [];
const openDbs: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDbPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-store-"));
  tempDirs.push(dir);
  return path.join(dir, "nested", "phi.db");
}

const iphoneLine: PhoneSourceConfig = {
  name: "iphone",
  type: "iphone",
  country: "US",
  phoneNumber: "+12025550123",
  token: "secret",
};

const virtualLine: PhoneSourceConfig = {
  name: "virtual-cn",
  type: "virtual-phone",
  country: "CN",
  phoneNumber: "+8613800138000",
  token: "secret",
};

function message(overrides: Partial<Parameters<typeof insertMessage>[2]> = {}) {
  return {
    providerMessageId: "msg-1",
    fromRaw: "(202) 555-0100",
    from: "+12025550100",
    to: "+12025550123",
    body: "Your verification code is 123456",
    receivedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    raw: { text: "Your verification code is 123456" },
    ...overrides,
  };
}

describe("message store", () => {
  test("inserts messages, dedupes by source message id, and joins line data", () => {
    const db = openDatabase(tempDbPath());
    openDbs.push(db);
    upsertLine(db, iphoneLine);
    upsertLine(db, virtualLine);

    const first = insertMessage(db, "iphone", message());
    const duplicate = insertMessage(db, "iphone", message());
    expect(first.deduped).toBe(false);
    expect(duplicate).toEqual({ id: first.id, deduped: true });

    const otherLine = insertMessage(
      db,
      "virtual-cn",
      message({ providerMessageId: "msg-1", from: null, fromRaw: "95588", to: "+8613800138000" }),
    );
    expect(otherLine.deduped).toBe(false);
    expect(otherLine.id).not.toBe(first.id);

    const record = getMessage(db, first.id);
    expect(record).not.toBeNull();
    expect(record?.source).toBe("iphone");
    expect(record?.country).toBe("US");
    expect(record?.linePhone).toBe("+12025550123");
    expect(record?.from).toBe("+12025550100");
    expect(record?.fromRaw).toBe("(202) 555-0100");
    expect(record?.receivedAt).toBe("2026-01-02T03:04:05.000Z");
  });

  test("searches with FTS5 and filters by source, country, sender and time range", () => {
    const db = openDatabase(tempDbPath());
    openDbs.push(db);
    upsertLine(db, iphoneLine);
    upsertLine(db, virtualLine);
    insertMessage(db, "iphone", message({ providerMessageId: "m1" }));
    insertMessage(
      db,
      "iphone",
      message({
        providerMessageId: "m2",
        body: "Dinner at seven?",
        from: "+12025550199",
        fromRaw: "+1 202 555 0199",
        receivedAt: Date.UTC(2026, 0, 3),
      }),
    );
    insertMessage(
      db,
      "virtual-cn",
      message({
        providerMessageId: "m3",
        body: "银行验证码 654321",
        from: null,
        fromRaw: "95588",
        receivedAt: Date.UTC(2026, 0, 4),
      }),
    );

    const fts = listMessages(db, { q: "verification" });
    expect(fts.items.map((m) => m.providerMessageId)).toEqual(["m1"]);

    const chinese = listMessages(db, { q: "验证码" });
    expect(chinese.items.map((m) => m.providerMessageId)).toEqual(["m3"]);

    const shortChinese = listMessages(db, { q: "验证" });
    expect(shortChinese.items.map((m) => m.providerMessageId)).toEqual(["m3"]);

    const bySource = listMessages(db, { source: "iphone", limit: 1 });
    expect(bySource.items.map((m) => m.providerMessageId)).toEqual(["m2"]);
    expect(bySource.hasMore).toBe(true);

    const byCountry = listMessages(db, { country: "cn" });
    expect(byCountry.items.map((m) => m.providerMessageId)).toEqual(["m3"]);

    const bySender = listMessages(db, { from: "95588" });
    expect(bySender.items.map((m) => m.providerMessageId)).toEqual(["m3"]);

    const byTime = listMessages(db, {
      since: Date.UTC(2026, 0, 3),
      until: Date.UTC(2026, 0, 3),
    });
    expect(byTime.items.map((m) => m.providerMessageId)).toEqual(["m2"]);

    const literalFallback = listMessages(db, { q: 'verification: "code"' });
    expect(literalFallback.items).toHaveLength(0);
  });
});

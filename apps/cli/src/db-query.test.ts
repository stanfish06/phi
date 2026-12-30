import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractDbQueryArgs, runReadOnlyQuery } from "./db-query";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function seededDb(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-query-"));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "phi.db");
  const db = new Database(dbPath, { create: true });
  db.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY, body TEXT, sender TEXT, meta TEXT)");
  db.exec(`INSERT INTO messages (id, body, sender, meta) VALUES
    (1, 'hello, "world"', '+12025550100', '{"a":1}'),
    (2, NULL, '95588', NULL)`);
  db.close();
  return dbPath;
}

describe("db query", () => {
  test("parses sql and format flags", () => {
    expect(extractDbQueryArgs(["SELECT 1", "--format", "json"])).toEqual({
      sql: "SELECT 1",
      format: "json",
    });
    expect(extractDbQueryArgs(["SELECT", "1", "--format=csv"])).toEqual({
      sql: "SELECT 1",
      format: "csv",
    });
    expect(() => extractDbQueryArgs([])).toThrow("usage");
    expect(() => extractDbQueryArgs(["SELECT 1", "--format", "yaml"])).toThrow("unknown format");
  });

  test("formats table, json and csv output", () => {
    const dbPath = seededDb();
    const json = runReadOnlyQuery(dbPath, "SELECT id, body, sender FROM messages ORDER BY id", {
      format: "json",
    });
    expect(JSON.parse(json.text)).toEqual([
      { id: 1, body: 'hello, "world"', sender: "+12025550100" },
      { id: 2, body: null, sender: "95588" },
    ]);
    expect(json.rowCount).toBe(2);

    const csv = runReadOnlyQuery(dbPath, "SELECT id, body FROM messages ORDER BY id", {
      format: "csv",
    });
    expect(csv.text).toBe('id,body\n1,"hello, ""world"""\n2,');

    const table = runReadOnlyQuery(dbPath, "SELECT id, sender FROM messages ORDER BY id");
    expect(table.text).toContain("id  sender");
    expect(table.text).toContain("--  ------------");
    expect(table.text).toContain("2   95588");
  });

  test("rejects writes, bad SQL and missing databases", () => {
    const dbPath = seededDb();
    expect(() => runReadOnlyQuery(dbPath, "DELETE FROM messages")).toThrow("read-only");
    expect(() => runReadOnlyQuery(dbPath, "SELECT * FROM nope")).toThrow("query failed");
    expect(() => runReadOnlyQuery(`${dbPath}.missing`, "SELECT 1")).toThrow("database not found");
  });
});

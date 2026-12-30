import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  LATEST_SCHEMA_VERSION,
  getSchemaVersion,
  migrationStatus,
  runMigrations,
} from "./migrations";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("migration runner", () => {
  test("reports pending migrations, applies them in order and is idempotent", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-migrations-"));
    dirs.push(dir);
    const db = new Database(path.join(dir, "phi.db"), { create: true });
    try {
      const initial = migrationStatus(db);
      expect(initial.currentVersion).toBe(0);
      expect(initial.latestVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(initial.pending.map((migration) => migration.version)).toEqual([1, 2, 3, 4]);

      const first = runMigrations(db);
      expect(first.fromVersion).toBe(0);
      expect(first.toVersion).toBe(4);
      expect(first.applied.map((migration) => migration.version)).toEqual([1, 2, 3, 4]);
      expect(getSchemaVersion(db)).toBe(4);
      expect(migrationStatus(db).pending).toEqual([]);

      const second = runMigrations(db);
      expect(second.applied).toEqual([]);
      expect(second.toVersion).toBe(4);
    } finally {
      db.close();
    }
  });

  test("rejects databases newer than supported", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-migrations-"));
    dirs.push(dir);
    const db = new Database(path.join(dir, "phi.db"), { create: true });
    try {
      db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`);
      expect(() => runMigrations(db)).toThrow("newer than supported");
    } finally {
      db.close();
    }
  });
});

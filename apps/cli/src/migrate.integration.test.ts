import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";

const cliEntry = path.resolve(import.meta.dir, "index.ts");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function runCli(
  args: string[],
  env: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, cliEntry, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

describe("phi CLI migrate", () => {
  test("shows status, dry-runs, snapshots and applies legacy schema migration", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-migrate-cli-"));
    tempDirs.push(dir);
    const home = path.join(dir, "home");
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(configPath, '[services.mail]\nenabled = true\n\n[backup]\ndir = "backups"\n');
    const env = {
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      NO_COLOR: "1",
    };
    const cfg = ["--config", configPath];
    const dbPath = path.join(env.XDG_DATA_HOME, "phi", "phi.db");
    const legacyFile = path.join(dir, "legacy.eml");
    const raw = Buffer.from(
      "From: Alice <alice@example.com>\r\nTo: Me <me@example.com>\r\nSubject: Legacy\r\nMessage-Id: <legacy@example.com>\r\n\r\nlegacy body\r\n",
    );
    writeFileSync(legacyFile, raw);
    mkdirSync(path.dirname(dbPath), { recursive: true });
    const legacy = new Database(dbPath, { create: true });
    legacy.exec(`
      CREATE TABLE email_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        maildir TEXT NOT NULL,
        filename TEXT NOT NULL,
        maildir_flags TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE email_imap_messages (
        account TEXT NOT NULL,
        folder TEXT NOT NULL,
        uid_validity INTEGER NOT NULL,
        uid INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        flags TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
      INSERT INTO email_messages (path, maildir, filename, maildir_flags, subject)
      VALUES ('${legacyFile.replaceAll("'", "''")}', '/imported', 'legacy.eml', 'S', 'Legacy');
      PRAGMA user_version = 3;
    `);
    legacy.close();

    const status = await runCli(["migrate", "--status", ...cfg], env);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain("current: 3");
    expect(status.stdout).toContain("latest: 4");
    expect(status.stdout).toContain("pending:");
    expect(status.stdout).toContain("4 SQLite email raw blobs");

    const dryRun = await runCli(["migrate", "--dry-run", ...cfg], env);
    expect(dryRun.code).toBe(0);
    expect(dryRun.stdout).toContain("dry-run: no migrations applied");
    const checkStillV3 = new Database(dbPath, { readonly: true });
    expect(
      (checkStillV3.query("PRAGMA user_version").get() as { user_version: number }).user_version,
    ).toBe(3);
    checkStillV3.close();

    const applied = await runCli(["migrate", "--backup", ...cfg], env);
    expect(applied.code).toBe(0);
    expect(applied.stdout).toContain("pre-migration snapshot:");
    expect(applied.stdout).toContain("migrated ");
    expect(applied.stdout).toContain("3 -> 4");
    expect(applied.stdout).toContain("applied 4 SQLite email raw blobs");
    const backupDir = path.join(dir, "backups");
    expect(existsSync(backupDir)).toBe(true);
    expect(readdirSync(backupDir).filter((name) => name.endsWith(".db"))).toHaveLength(1);

    const migrated = new Database(dbPath, { readonly: true });
    const row = migrated
      .query<{ path: string; raw: Uint8Array; imap_account: string | null }, []>(
        "SELECT path, raw, imap_account FROM email_messages",
      )
      .get();
    expect(row?.path).toBe("db://email/1");
    expect(Buffer.from(row!.raw).equals(raw)).toBe(true);
    expect(row?.imap_account).toBeNull();
    expect(
      (migrated.query("PRAGMA user_version").get() as { user_version: number }).user_version,
    ).toBe(4);
    migrated.close();

    const upToDate = await runCli(["migrate", "--status", ...cfg], env);
    expect(upToDate.stdout).toContain("current: 4");
    expect(upToDate.stdout).toContain("pending: none");

    const again = await runCli(["migrate", ...cfg], env);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("up to date");
  });

  test("errors when the database does not exist", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-migrate-missing-"));
    tempDirs.push(dir);
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(configPath, "[services.mail]\nenabled = true\n");
    const result = await runCli(["migrate", "--status", "--config", configPath], {
      HOME: dir,
      XDG_DATA_HOME: path.join(dir, "data"),
      NO_COLOR: "1",
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("database not found");
  });
});

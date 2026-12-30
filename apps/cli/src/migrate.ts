import { existsSync } from "node:fs";
import { Database } from "bun:sqlite";
import { loadConfig } from "@phi/shared";
import { migrationStatus, runMigrations } from "@phi/mail";
import { createSnapshot, uniqueSnapshotPath } from "./backup";
import { serviceStatuses } from "./supervisor";

interface MigrateArgs {
  status: boolean;
  dryRun: boolean;
  backup: boolean;
  force: boolean;
  quiet: boolean;
}

function parseMigrateArgs(argv: string[]): MigrateArgs {
  const args: MigrateArgs = {
    status: false,
    dryRun: false,
    backup: false,
    force: false,
    quiet: false,
  };
  for (const arg of argv) {
    if (arg === "--status") args.status = true;
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--backup") args.backup = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--quiet") args.quiet = true;
    else throw new Error(`unknown migrate option: ${arg}`);
  }
  return args;
}

export async function runMigrateCommand(
  argv: string[],
  configPath: string | undefined,
): Promise<number> {
  const args = parseMigrateArgs(argv);
  const config = loadConfig({ configPath, resolveSecrets: false });
  const dbPath = config.mail.databasePath;
  if (!existsSync(dbPath)) {
    throw new Error(`database not found: ${dbPath}`);
  }
  if (args.backup && !args.status && !args.dryRun) {
    const target = uniqueSnapshotPath(config.backup.dir);
    const snapshot = createSnapshot(dbPath, target);
    if (!args.quiet) {
      console.log(`pre-migration snapshot: ${snapshot.path}`);
    }
  }
  const db = new Database(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA foreign_keys = ON");
    const status = migrationStatus(db);
    if (args.status || args.dryRun) {
      console.log(`database: ${dbPath}`);
      console.log(`current: ${status.currentVersion}`);
      console.log(`latest: ${status.latestVersion}`);
      if (status.pending.length === 0) {
        console.log("pending: none");
      } else {
        console.log("pending:");
        for (const migration of status.pending) {
          console.log(`  ${migration.version} ${migration.name}`);
        }
      }
      if (args.dryRun) console.log("dry-run: no migrations applied");
      return 0;
    }
    if (status.pending.length === 0) {
      if (!args.quiet)
        console.log(`database ${dbPath} is up to date (schema ${status.currentVersion})`);
      return 0;
    }
    const running = serviceStatuses(config).filter((service) => service.state === "running");
    if (running.length > 0 && !args.force) {
      throw new Error(
        `mail services are running (${running.map((service) => service.name).join(", ")}); run 'phi down' first or pass --force`,
      );
    }
    const result = runMigrations(db);
    if (!args.quiet) {
      console.log(`migrated ${dbPath}: ${result.fromVersion} -> ${result.toVersion}`);
      for (const migration of result.applied) {
        console.log(`  applied ${migration.version} ${migration.name}`);
      }
    }
    return 0;
  } finally {
    db.close();
  }
}

import { createHash, createHmac } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  loadConfig,
  type BackupConfig,
  type BackupTargetConfig,
  type PhiConfig,
} from "@phi/shared";
import { serviceStatuses } from "./supervisor";

interface SnapshotInfo {
  name: string;
  path: string;
  size: number;
  mtime: string;
}

interface BackupContext {
  config: PhiConfig;
  backup: BackupConfig;
}

function parseArgs(
  argv: string[],
  specs: Array<{ names: string[]; key: string; value: boolean; multi?: boolean }>,
): { values: Record<string, string | boolean | string[] | undefined>; rest: string[] } {
  const byName = new Map<string, (typeof specs)[number]>();
  for (const spec of specs) for (const name of spec.names) byName.set(name, spec);
  const values: Record<string, string | boolean | string[] | undefined> = {};
  const rest: string[] = [];
  let done = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (done) {
      rest.push(arg);
      continue;
    }
    if (arg === "--") {
      done = true;
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      rest.push(arg);
      continue;
    }
    let name = arg;
    let inline: string | undefined;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      name = arg.slice(0, eq);
      inline = arg.slice(eq + 1);
    }
    const spec = byName.get(name);
    if (!spec) throw new Error(`unknown option: ${name}`);
    if (!spec.value) {
      values[spec.key] = true;
      continue;
    }
    const value = inline ?? argv[index + 1];
    if (value === undefined) throw new Error(`option ${name} requires a value`);
    if (inline === undefined) index += 1;
    if (spec.multi) {
      const current = (values[spec.key] as string[] | undefined) ?? [];
      current.push(value);
      values[spec.key] = current;
    } else {
      values[spec.key] = value;
    }
  }
  return { values, rest };
}

function stringValue(
  values: Record<string, string | boolean | string[] | undefined>,
  key: string,
): string | undefined {
  const value = values[key];
  return typeof value === "string" ? value : undefined;
}

function multiValues(
  values: Record<string, string | boolean | string[] | undefined>,
  keys: string[],
): string[] {
  const result: string[] = [];
  for (const key of keys) {
    const value = values[key];
    if (Array.isArray(value)) result.push(...value);
    else if (typeof value === "string") result.push(value);
  }
  return result
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

function sqlQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function integrityCheck(databasePath: string): void {
  const db = new Database(databasePath, { readonly: true });
  try {
    const row = db.query("PRAGMA integrity_check").get() as Record<string, unknown> | null;
    const result = row ? Object.values(row)[0] : null;
    if (result !== "ok") {
      throw new Error(`integrity check failed for ${databasePath}: ${String(result)}`);
    }
  } finally {
    db.close();
  }
}

function timestampName(date = new Date()): string {
  const iso = date.toISOString().replace(/[-:.]/g, "");
  return `phi-${iso}.db`;
}

function ensureDir(dir: string, mode = 0o700): void {
  mkdirSync(dir, { recursive: true, mode });
}

export function uniqueSnapshotPath(dir: string): string {
  ensureDir(dir);
  const base = timestampName();
  let candidate = path.join(dir, base);
  let counter = 1;
  while (existsSync(candidate)) {
    candidate = path.join(dir, base.replace(/\.db$/, `-${counter}.db`));
    counter += 1;
  }
  return candidate;
}

export function createSnapshot(dbPath: string, targetPath: string): SnapshotInfo {
  if (!existsSync(dbPath) || !statSync(dbPath).isFile()) {
    throw new Error(`database not found: ${dbPath}`);
  }
  if (existsSync(targetPath)) throw new Error(`backup target already exists: ${targetPath}`);
  ensureDir(path.dirname(targetPath));
  const source = new Database(dbPath);
  try {
    source.exec("PRAGMA busy_timeout = 5000");
    source.exec(`VACUUM INTO ${sqlQuote(targetPath)}`);
  } finally {
    source.close();
  }
  try {
    chmodSync(targetPath, 0o600);
    integrityCheck(targetPath);
  } catch (error) {
    try {
      unlinkSync(targetPath);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
  const stat = statSync(targetPath);
  return {
    name: path.basename(targetPath),
    path: targetPath,
    size: stat.size,
    mtime: stat.mtime.toISOString(),
  };
}

function listLocalSnapshots(dir: string): SnapshotInfo[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir).filter((name) => /^phi-.*\.db$/.test(name));
  return entries
    .map((name) => {
      const filePath = path.join(dir, name);
      const stat = statSync(filePath);
      return {
        name,
        path: filePath,
        size: stat.size,
        mtime: stat.mtime.toISOString(),
        mtimeMs: stat.mtimeMs,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
    .map(({ mtimeMs: _mtimeMs, ...info }) => info);
}

export function pruneLocalSnapshots(dir: string, keep: number): string[] {
  const snapshots = listLocalSnapshots(dir);
  const removed: string[] = [];
  for (const snapshot of snapshots.slice(keep)) {
    unlinkSync(snapshot.path);
    removed.push(snapshot.name);
  }
  return removed;
}

function resolveLocalSnapshot(backup: BackupConfig, file: string | undefined): string {
  if (file) {
    if (existsSync(file)) return path.resolve(file);
    const inDir = path.join(backup.dir, file);
    if (existsSync(inDir)) return inDir;
    throw new Error(`snapshot not found: ${file}`);
  }
  const latest = listLocalSnapshots(backup.dir)[0];
  if (!latest) throw new Error(`no snapshots found in ${backup.dir}`);
  return latest.path;
}

function selectedTargets(backup: BackupConfig, names: string[]): BackupTargetConfig[] {
  if (names.length === 0) return backup.targets;
  return names.map((name) => {
    const target = backup.targets.find((item) => item.name === name);
    if (!target) throw new Error(`unknown backup target: ${name}`);
    return target;
  });
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

async function runProcess(
  command: string[],
  input?: Buffer,
): Promise<{ stdout: Buffer; stderr: string }> {
  const proc = Bun.spawn(command, {
    stdin: input ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (input && proc.stdin) {
    proc.stdin.write(input);
    await proc.stdin.end();
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${command[0]} failed (${code}): ${stderr.trim()}`);
  return { stdout: Buffer.from(stdout), stderr };
}

function normalizePrefix(prefix: string | undefined): string {
  if (!prefix) return "";
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

async function sshRequest(
  target: BackupTargetConfig,
  command: string,
  input?: Buffer,
): Promise<Buffer> {
  if (!target.host) throw new Error(`backup target ${target.name}: ssh host missing`);
  return (await runProcess(["ssh", "-o", "BatchMode=yes", target.host, command], input)).stdout;
}

async function uploadToTarget(target: BackupTargetConfig, filePath: string): Promise<void> {
  const filename = path.basename(filePath);
  if (target.type === "local") {
    if (!target.path) throw new Error(`backup target ${target.name}: path missing`);
    ensureDir(target.path);
    const destination = path.join(target.path, filename);
    copyFileSync(filePath, destination);
    chmodSync(destination, 0o600);
    return;
  }
  if (target.type === "ssh") {
    if (!target.path) throw new Error(`backup target ${target.name}: path missing`);
    const remoteDir = target.path;
    const remoteFile = `${remoteDir.replace(/\/+$/, "")}/${filename}`;
    await sshRequest(
      target,
      `mkdir -p -- ${shellQuote(remoteDir)} && cat > ${shellQuote(remoteFile)}`,
      readFileSync(filePath),
    );
    return;
  }
  await s3Upload(target, filename, readFileSync(filePath));
}

async function listTarget(target: BackupTargetConfig): Promise<string[]> {
  if (target.type === "local") {
    if (!target.path || !existsSync(target.path)) return [];
    return readdirSync(target.path)
      .filter((name) => name.endsWith(".db"))
      .sort();
  }
  if (target.type === "ssh") {
    if (!target.path) throw new Error(`backup target ${target.name}: path missing`);
    const output = await sshRequest(
      target,
      `mkdir -p -- ${shellQuote(target.path)} && ls -1 -- ${shellQuote(target.path)}`,
    );
    return output
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.endsWith(".db"))
      .sort();
  }
  return s3List(target);
}

async function downloadFromTarget(target: BackupTargetConfig, filename: string): Promise<Buffer> {
  if (target.type === "local") {
    if (!target.path) throw new Error(`backup target ${target.name}: path missing`);
    return readFileSync(path.join(target.path, path.basename(filename)));
  }
  if (target.type === "ssh") {
    if (!target.path) throw new Error(`backup target ${target.name}: path missing`);
    const remoteFile = `${target.path.replace(/\/+$/, "")}/${path.basename(filename)}`;
    return sshRequest(target, `cat -- ${shellQuote(remoteFile)}`);
  }
  return s3Download(target, path.basename(filename));
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

async function s3Request(
  target: BackupTargetConfig,
  method: "GET" | "PUT" | "DELETE",
  keySuffix: string,
  options: { query?: Array<[string, string]>; body?: Buffer } = {},
): Promise<Response> {
  if (!target.endpoint || !target.bucket) {
    throw new Error(`backup target ${target.name}: s3 endpoint/bucket missing`);
  }
  if (!target.accessKeyId || !target.secretAccessKey) {
    throw new Error(`backup target ${target.name}: s3 credentials not resolved`);
  }
  const endpoint = new URL(target.endpoint);
  const basePath = endpoint.pathname.replace(/\/+$/, "");
  const encodedBucket = awsEncode(target.bucket);
  const encodedKey = keySuffix.split("/").map(awsEncode).join("/");
  const pathName = `${basePath}/${encodedBucket}${encodedKey ? `/${encodedKey}` : ""}`;
  const queryParams = [...(options.query ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = queryParams
    .map(([key, value]) => `${awsEncode(key)}=${awsEncode(value)}`)
    .join("&");
  const body = options.body ?? Buffer.alloc(0);
  const payloadHash = sha256Hex(body);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = target.region || "auto";
  const service = "s3";
  const host = endpoint.host;
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    method,
    pathName || "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${target.secretAccessKey}`, dateStamp), region), service),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${target.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const url = `${endpoint.origin}${pathName}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return fetch(url, {
    method,
    headers: {
      authorization,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(options.body ? { "content-type": "application/octet-stream" } : {}),
    },
    ...(options.body ? { body: new Blob([new Uint8Array(options.body)]) } : {}),
  });
}

function s3Key(target: BackupTargetConfig, filename: string): string {
  return `${normalizePrefix(target.prefix)}${filename}`;
}

async function s3Upload(target: BackupTargetConfig, filename: string, body: Buffer): Promise<void> {
  const response = await s3Request(target, "PUT", s3Key(target, filename), { body });
  if (!response.ok) {
    throw new Error(
      `s3 upload to ${target.name} failed: ${response.status} ${(await response.text()).slice(0, 200)}`,
    );
  }
  await response.arrayBuffer();
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

async function s3List(target: BackupTargetConfig): Promise<string[]> {
  const prefix = normalizePrefix(target.prefix);
  const query: Array<[string, string]> = [["list-type", "2"]];
  if (prefix) query.push(["prefix", prefix]);
  const response = await s3Request(target, "GET", "", { query });
  if (!response.ok) {
    throw new Error(`s3 list ${target.name} failed: ${response.status}`);
  }
  const xml = await response.text();
  const names: string[] = [];
  for (const match of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) {
    const key = decodeXml(match[1] as string);
    if (!key.startsWith(prefix)) continue;
    const suffix = key.slice(prefix.length);
    if (suffix && !suffix.includes("/") && suffix.endsWith(".db")) names.push(suffix);
  }
  return names.sort();
}

async function s3Download(target: BackupTargetConfig, filename: string): Promise<Buffer> {
  const response = await s3Request(target, "GET", s3Key(target, filename));
  if (!response.ok) {
    throw new Error(`s3 download ${target.name}/${filename} failed: ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function printSnapshot(info: SnapshotInfo): void {
  console.log(`${info.name}\t${formatBytes(info.size)}\t${info.mtime}`);
}

async function cmdCreate(ctx: BackupContext, argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, [
    { names: ["-o", "--output"], key: "output", value: true },
    { names: ["--dir"], key: "dir", value: true },
    { names: ["-t", "--target"], key: "target", value: true, multi: true },
    { names: ["--targets"], key: "targets", value: true, multi: true },
    { names: ["--no-targets", "--local-only"], key: "noTargets", value: false },
    { names: ["-k", "--keep"], key: "keep", value: true },
    { names: ["--no-prune"], key: "noPrune", value: false },
    { names: ["--quiet"], key: "quiet", value: false },
  ]);
  if (parsed.rest.length > 0) throw new Error(`unexpected argument: ${parsed.rest[0]}`);
  const quiet = Boolean(parsed.values.quiet);
  const output = stringValue(parsed.values, "output");
  const dirOverride = stringValue(parsed.values, "dir");
  const keepRaw = stringValue(parsed.values, "keep");
  const keep = keepRaw === undefined ? ctx.backup.keep : Number(keepRaw);
  if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep requires a positive integer");

  let snapshotPath: string;
  let snapshotDir: string | null = null;
  if (output) {
    snapshotPath = path.resolve(output);
  } else {
    snapshotDir = dirOverride ? path.resolve(dirOverride) : ctx.backup.dir;
    snapshotPath = uniqueSnapshotPath(snapshotDir);
  }
  const snapshot = createSnapshot(ctx.config.mail.databasePath, snapshotPath);
  if (!quiet) {
    console.log(`created ${snapshot.path} (${formatBytes(snapshot.size)})`);
  }
  if (snapshotDir && !parsed.values.noPrune && !output) {
    const removed = pruneLocalSnapshots(snapshotDir, keep);
    if (!quiet) {
      for (const name of removed) console.log(`pruned ${name}`);
    }
  }

  const targetNames = multiValues(parsed.values, ["target", "targets"]);
  const targets = parsed.values.noTargets ? [] : selectedTargets(ctx.backup, targetNames);
  let failed = false;
  for (const target of targets) {
    try {
      await uploadToTarget(target, snapshot.path);
      if (!quiet) console.log(`pushed ${snapshot.name} -> ${target.name}`);
    } catch (error) {
      failed = true;
      process.stderr.write(
        `phi backup: ${target.name}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  return failed ? 1 : 0;
}

function cmdList(ctx: BackupContext, argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, [
    { names: ["--json"], key: "json", value: false },
    { names: ["-t", "--target"], key: "target", value: true },
  ]);
  if (parsed.rest.length > 0) throw new Error(`unexpected argument: ${parsed.rest[0]}`);
  const json = Boolean(parsed.values.json);
  const targetName = stringValue(parsed.values, "target");
  if (targetName) {
    const target = selectedTargets(ctx.backup, [targetName])[0] as BackupTargetConfig;
    return listTarget(target).then((names) => {
      if (json) console.log(JSON.stringify(names, null, 2));
      else for (const name of names) console.log(name);
      return 0;
    });
  }
  const snapshots = listLocalSnapshots(ctx.backup.dir);
  if (json) console.log(JSON.stringify(snapshots, null, 2));
  else for (const snapshot of snapshots) printSnapshot(snapshot);
  return Promise.resolve(0);
}

async function cmdPush(ctx: BackupContext, argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, [
    { names: ["-t", "--target"], key: "target", value: true, multi: true },
    { names: ["--targets"], key: "targets", value: true, multi: true },
    { names: ["--quiet"], key: "quiet", value: false },
  ]);
  if (parsed.rest.length > 1) throw new Error("usage: phi backup push [FILE] [--target NAME]");
  const filePath = resolveLocalSnapshot(ctx.backup, parsed.rest[0]);
  const targets = selectedTargets(ctx.backup, multiValues(parsed.values, ["target", "targets"]));
  if (targets.length === 0) throw new Error("no backup targets configured");
  let failed = false;
  for (const target of targets) {
    try {
      await uploadToTarget(target, filePath);
      if (!parsed.values.quiet) {
        console.log(`pushed ${path.basename(filePath)} -> ${target.name}`);
      }
    } catch (error) {
      failed = true;
      process.stderr.write(
        `phi backup: ${target.name}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  return failed ? 1 : 0;
}

async function cmdPull(ctx: BackupContext, argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, [
    { names: ["-t", "--target"], key: "target", value: true },
    { names: ["-o", "--output"], key: "output", value: true },
    { names: ["--quiet"], key: "quiet", value: false },
  ]);
  const filename = parsed.rest[0];
  if (!filename || parsed.rest.length > 1) {
    throw new Error("usage: phi backup pull FILE --target NAME [--output FILE]");
  }
  const targetName = stringValue(parsed.values, "target");
  const targets = selectedTargets(ctx.backup, targetName ? [targetName] : []);
  if (targets.length === 0) throw new Error("no backup targets configured");
  if (!targetName && targets.length > 1) {
    throw new Error("multiple targets configured; pass --target NAME");
  }
  const target = targets[0] as BackupTargetConfig;
  const output = stringValue(parsed.values, "output");
  const destination = output
    ? path.resolve(output)
    : path.join(ctx.backup.dir, path.basename(filename));
  if (existsSync(destination)) throw new Error(`destination already exists: ${destination}`);
  const data = await downloadFromTarget(target, filename);
  ensureDir(path.dirname(destination));
  writeFileSync(destination, data, { mode: 0o600 });
  integrityCheck(destination);
  if (!parsed.values.quiet) console.log(`pulled ${filename} -> ${destination}`);
  return 0;
}

function cmdPrune(ctx: BackupContext, argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, [
    { names: ["-k", "--keep"], key: "keep", value: true },
    { names: ["--quiet"], key: "quiet", value: false },
  ]);
  if (parsed.rest.length > 0) throw new Error(`unexpected argument: ${parsed.rest[0]}`);
  const keepRaw = stringValue(parsed.values, "keep");
  const keep = keepRaw === undefined ? ctx.backup.keep : Number(keepRaw);
  if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep requires a positive integer");
  const removed = pruneLocalSnapshots(ctx.backup.dir, keep);
  if (!parsed.values.quiet) {
    for (const name of removed) console.log(`pruned ${name}`);
    if (removed.length === 0) console.log("no snapshots pruned");
  }
  return Promise.resolve(0);
}

function cmdRestore(ctx: BackupContext, argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, [{ names: ["--quiet"], key: "quiet", value: false }]);
  const filename = parsed.rest[0];
  if (!filename || parsed.rest.length > 1) {
    throw new Error("usage: phi backup restore FILE");
  }
  const running = serviceStatuses(ctx.config).filter((status) => status.state === "running");
  if (running.length > 0) {
    throw new Error(
      `mail services are running (${running.map((status) => status.name).join(", ")}); run 'phi down' before restore`,
    );
  }
  const snapshotPath = resolveLocalSnapshot(ctx.backup, filename);
  integrityCheck(snapshotPath);
  const dbPath = ctx.config.mail.databasePath;
  ensureDir(path.dirname(dbPath));
  const tempPath = `${dbPath}.restore-${process.pid}.tmp`;
  copyFileSync(snapshotPath, tempPath);
  chmodSync(tempPath, 0o600);
  for (const suffix of ["-wal", "-shm"]) {
    try {
      unlinkSync(`${dbPath}${suffix}`);
    } catch {
      // ignore missing sidecar files
    }
  }
  renameSync(tempPath, dbPath);
  chmodSync(dbPath, 0o600);
  if (!parsed.values.quiet) console.log(`restored ${dbPath} from ${snapshotPath}`);
  return Promise.resolve(0);
}

export async function runBackupCommand(
  argv: string[],
  configPath: string | undefined,
): Promise<number> {
  const config = loadConfig({ configPath, resolveSecrets: "backup" });
  const ctx: BackupContext = { config, backup: config.backup };
  const [sub, ...rest] = argv;
  try {
    if (!sub || sub.startsWith("-")) return await cmdCreate(ctx, argv);
    switch (sub) {
      case "create":
        return await cmdCreate(ctx, rest);
      case "list":
        return await cmdList(ctx, rest);
      case "push":
        return await cmdPush(ctx, rest);
      case "pull":
        return await cmdPull(ctx, rest);
      case "prune":
        return await cmdPrune(ctx, rest);
      case "restore":
        return await cmdRestore(ctx, rest);
      default:
        throw new Error(
          "usage: phi backup [create|list|push|pull|prune|restore] ... (run phi backup --help for options)",
        );
    }
  } catch (error) {
    process.stderr.write(`phi backup: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

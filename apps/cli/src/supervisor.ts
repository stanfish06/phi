import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { Database } from "bun:sqlite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { PhiConfig, ServiceStatus } from "@phi/shared";
import { getPhiPaths, isLoopbackHost } from "@phi/shared";

export type MailServiceName = "messages" | "email";

interface MailRuntimeState {
  pid: number;
  services: MailServiceName[];
  startedAt: string;
}

function statePaths(): ReturnType<typeof getPhiPaths> {
  return getPhiPaths();
}

function stateFilePath(): string {
  return path.join(statePaths().stateDir, "mail.state.json");
}

function readRuntimeState(): MailRuntimeState | null {
  try {
    const file = stateFilePath();
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<MailRuntimeState>;
    if (typeof parsed.pid !== "number" || !Array.isArray(parsed.services)) return null;
    const services = parsed.services.filter(
      (name): name is MailServiceName => name === "messages" || name === "email",
    );
    return {
      pid: parsed.pid,
      services,
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
    };
  } catch {
    return null;
  }
}

function writeRuntimeState(state: MailRuntimeState): void {
  ensureStateDir();
  writeFileSync(stateFilePath(), JSON.stringify(state), { mode: 0o600 });
}

function clearRuntimeState(): void {
  try {
    unlinkSync(stateFilePath());
  } catch {
    // ignore missing or already-removed state file
  }
}

export function parseServiceNames(values: string[]): MailServiceName[] {
  if (values.length === 0) return ["messages", "email"];
  const selected = new Set<MailServiceName>();
  for (const raw of values) {
    const value = raw.trim().toLowerCase();
    if (value === "mail" || value === "all") {
      selected.add("messages");
      selected.add("email");
    } else if (value === "messages" || value === "message") {
      selected.add("messages");
    } else if (value === "email" || value === "emails") {
      selected.add("email");
    } else {
      throw new Error(`unknown service: ${raw} (expected mail, messages or email)`);
    }
  }
  return [...selected];
}

function ensureStateDir(): void {
  const { stateDir } = statePaths();
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
}

function readPid(pidPath: string): number | null {
  if (!existsSync(pidPath)) return null;
  const raw = readFileSync(pidPath, "utf8").trim();
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isMailProcess(pid: number): boolean {
  if (!processAlive(pid)) return false;
  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
    return (
      cmdline.includes("apps/mail") ||
      cmdline.includes("@phi/mail") ||
      cmdline.includes("__mail-daemon")
    );
  } catch {
    return true;
  }
}

function isCompiledBinary(): boolean {
  return !/^(bun|bun-debug|bunx)(\.exe)?$/i.test(path.basename(process.execPath));
}

function resolveMailEntry(): string {
  try {
    return fileURLToPath(import.meta.resolve("@phi/mail"));
  } catch {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../mail/src/index.ts");
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function healthUrl(config: PhiConfig): string {
  const host =
    config.mail.listen.host === "0.0.0.0"
      ? "127.0.0.1"
      : config.mail.listen.host === "::"
        ? "[::1]"
        : config.mail.listen.host === "::1"
          ? "[::1]"
          : config.mail.listen.host;
  return `http://${host}:${config.mail.listen.port}/health`;
}

async function waitForHealth(
  config: PhiConfig,
  timeoutMs: number,
  child: { exited: Promise<number> } | null,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const headers: Record<string, string> = config.mail.authToken
    ? { Authorization: `Bearer ${config.mail.authToken}` }
    : {};
  let childExited = false;
  if (child) {
    void child.exited.then(() => {
      childExited = true;
    });
  }
  while (Date.now() < deadline) {
    if (childExited) return false;
    try {
      const response = await fetch(healthUrl(config), {
        headers,
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) return true;
    } catch {
      // server still starting
    }
    await wait(100);
  }
  return false;
}

export interface StartMailOptions {
  services?: MailServiceName[];
  timeoutMs?: number;
}

export async function startMail(
  config: PhiConfig,
  options: StartMailOptions = {},
): Promise<ServiceStatus[]> {
  if (!config.mail.enabled) throw new Error("mail service is disabled in config");
  const { mailPidPath, mailLogPath } = statePaths();
  const requested = options.services ?? ["messages", "email"];
  const timeoutMs = options.timeoutMs ?? 5000;
  const existingPid = readPid(mailPidPath);
  if (existingPid !== null && isMailProcess(existingPid)) {
    const existingState = readRuntimeState();
    const active = new Set<MailServiceName>(
      existingState?.pid === existingPid ? existingState.services : ["messages", "email"],
    );
    if (requested.every((service) => active.has(service))) {
      return serviceStatuses(config);
    }
    // Add newly requested components by restarting the daemon with the union.
    await stopMail(timeoutMs);
  } else if (existingPid !== null) {
    try {
      unlinkSync(mailPidPath);
    } catch {
      // ignore stale pid cleanup failure
    }
    clearRuntimeState();
  }
  ensureStateDir();

  const logFd = openSync(mailLogPath, "a", 0o600);
  const args = ["--config", config.configPath, "--services", requested.join(",")];
  const command = isCompiledBinary()
    ? [process.execPath, "__mail-daemon", ...args]
    : [process.execPath, resolveMailEntry(), ...args];
  const child = Bun.spawn(command, {
    stdin: "ignore",
    stdout: logFd,
    stderr: logFd,
    detached: true,
  });
  closeSync(logFd);
  child.unref();
  writeFileSync(mailPidPath, `${child.pid}\n`, { mode: 0o600 });
  writeRuntimeState({
    pid: child.pid,
    services: requested,
    startedAt: new Date().toISOString(),
  });
  const healthy = await waitForHealth(config, timeoutMs, child);
  if (!healthy) {
    try {
      process.kill(child.pid, "SIGTERM");
    } catch {
      // already exited
    }
    try {
      unlinkSync(mailPidPath);
    } catch {
      // ignore
    }
    clearRuntimeState();
    const logTail = readLogTail(mailLogPath);
    throw new Error(
      `mail did not become healthy at ${healthUrl(config)}${logTail ? `\n${logTail}` : ""}`,
    );
  }
  return serviceStatuses(config);
}

export function readLogTail(logPath: string, lines = 10): string {
  if (!existsSync(logPath)) return "";
  try {
    return readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function emailDetail(config: PhiConfig): string {
  const accounts = config.mail.accounts.map((account) => account.name);
  const parts: string[] = [`accounts=${accounts.join(",")}`];
  try {
    if (existsSync(config.mail.databasePath) && statSync(config.mail.databasePath).isFile()) {
      const db = new Database(config.mail.databasePath, { readonly: true });
      try {
        const rows = db
          .query<
            {
              account: string;
              folder: string;
              last_sync_at: number | null;
              last_error: string | null;
            },
            []
          >(
            `SELECT account, folder, last_sync_at, last_error
             FROM email_imap_folders ORDER BY account, folder`,
          )
          .all();
        for (const row of rows) {
          const label = `${row.account}/${row.folder}`;
          if (row.last_error) parts.push(`${label} error=${row.last_error}`);
          else if (row.last_sync_at)
            parts.push(`${label} last_sync=${new Date(row.last_sync_at).toISOString()}`);
          else parts.push(`${label} pending`);
        }
      } finally {
        db.close();
      }
    }
  } catch {
    // status remains available if the DB is missing or being migrated
  }
  return parts.join(" ");
}

export function serviceStatuses(config: PhiConfig): ServiceStatus[] {
  const { mailPidPath } = statePaths();
  const pid = readPid(mailPidPath);
  const running = pid !== null && isMailProcess(pid);
  const state = running ? readRuntimeState() : null;
  const active = new Set<MailServiceName>(
    state && state.pid === pid ? state.services : running ? ["messages", "email"] : [],
  );
  const messagesRunning = running && active.has("messages");
  const emailSelected = running && active.has("email");
  const emailConfigured = config.mail.accounts.length > 0;
  const emailRunning = emailSelected && emailConfigured;

  return [
    {
      name: "messages",
      state: messagesRunning ? "running" : "stopped",
      ...(messagesRunning && pid !== null ? { pid } : {}),
      detail: messagesRunning
        ? `${formatListenerUrl(config)} sources=${config.mail.sources.length}`
        : running
          ? "not started"
          : "",
    },
    {
      name: "email",
      state: emailRunning ? "running" : "stopped",
      ...(emailRunning && pid !== null ? { pid } : {}),
      detail: emailRunning
        ? emailDetail(config)
        : running && !emailSelected
          ? "not started"
          : !emailConfigured
            ? "no IMAP accounts configured"
            : "",
    },
  ];
}

export async function stopMail(timeoutMs = 5000): Promise<ServiceStatus> {
  const { mailPidPath } = statePaths();
  const pid = readPid(mailPidPath);
  if (pid === null) {
    clearRuntimeState();
    return { name: "mail", state: "stopped" };
  }
  if (!processAlive(pid)) {
    try {
      unlinkSync(mailPidPath);
    } catch {
      // ignore
    }
    clearRuntimeState();
    return { name: "mail", state: "stopped" };
  }
  if (!isMailProcess(pid)) {
    throw new Error(`pid ${pid} does not look like a phi mail process; refusing to stop it`);
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // process may have exited between checks
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && processAlive(pid)) {
    await wait(100);
  }
  if (processAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // exited before kill
    }
  }
  try {
    unlinkSync(mailPidPath);
  } catch {
    // ignore
  }
  clearRuntimeState();
  return { name: "mail", state: "stopped" };
}

export async function stopMailServices(
  config: PhiConfig,
  requested: MailServiceName[],
  timeoutMs = 5000,
): Promise<ServiceStatus[]> {
  const { mailPidPath } = statePaths();
  const pid = readPid(mailPidPath);
  if (pid === null || !isMailProcess(pid)) {
    clearRuntimeState();
    return serviceStatuses(config);
  }
  const state = readRuntimeState();
  const active = new Set<MailServiceName>(
    state && state.pid === pid ? state.services : ["messages", "email"],
  );
  const remaining = [...active].filter((service) => !requested.includes(service));
  if (remaining.length === active.size) {
    return serviceStatuses(config);
  }
  await stopMail(timeoutMs);
  if (remaining.length > 0) {
    await startMail(config, { services: remaining, timeoutMs });
  }
  return serviceStatuses(config);
}

export function formatListenerUrl(config: PhiConfig): string {
  const host = isLoopbackHost(config.mail.listen.host)
    ? config.mail.listen.host
    : config.mail.listen.host;
  return `http://${host}:${config.mail.listen.port}`;
}

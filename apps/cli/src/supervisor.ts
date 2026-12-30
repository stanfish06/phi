import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { PhiConfig, ServiceStatus } from "@phi/shared";
import { getPhiPaths, isLoopbackHost } from "@phi/shared";

function statePaths(): ReturnType<typeof getPhiPaths> {
  return getPhiPaths();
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
    return cmdline.includes("apps/mail") || cmdline.includes("@phi/mail");
  } catch {
    return true;
  }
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

export async function startMail(config: PhiConfig, timeoutMs = 5000): Promise<ServiceStatus> {
  if (!config.mail.enabled) throw new Error("mail service is disabled in config");
  const { mailPidPath, mailLogPath } = statePaths();
  const existingPid = readPid(mailPidPath);
  if (existingPid !== null && isMailProcess(existingPid)) {
    return { name: "mail", state: "running", pid: existingPid, detail: "already running" };
  }
  if (existingPid !== null) {
    try {
      unlinkSync(mailPidPath);
    } catch {
      // ignore stale pid cleanup failure
    }
  }
  ensureStateDir();

  const logFd = openSync(mailLogPath, "a", 0o600);
  const mailEntry = resolveMailEntry();
  const args = ["--config", config.configPath];
  const child = Bun.spawn([process.execPath, mailEntry, ...args], {
    stdin: "ignore",
    stdout: logFd,
    stderr: logFd,
    detached: true,
  });
  closeSync(logFd);
  child.unref();
  writeFileSync(mailPidPath, `${child.pid}\n`, { mode: 0o600 });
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
    const logTail = readLogTail(mailLogPath);
    throw new Error(
      `mail did not become healthy at ${healthUrl(config)}${logTail ? `\n${logTail}` : ""}`,
    );
  }
  return { name: "mail", state: "running", pid: child.pid };
}

export function readLogTail(logPath: string, lines = 10): string {
  if (!existsSync(logPath)) return "";
  try {
    return readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

export function mailStatus(): ServiceStatus {
  const { mailPidPath } = statePaths();
  const pid = readPid(mailPidPath);
  if (pid === null) return { name: "mail", state: "stopped" };
  if (!isMailProcess(pid)) return { name: "mail", state: "stopped" };
  return { name: "mail", state: "running", pid };
}

export async function stopMail(timeoutMs = 5000): Promise<ServiceStatus> {
  const { mailPidPath } = statePaths();
  const pid = readPid(mailPidPath);
  if (pid === null) return { name: "mail", state: "stopped" };
  if (!processAlive(pid)) {
    try {
      unlinkSync(mailPidPath);
    } catch {
      // ignore
    }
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
  return { name: "mail", state: "stopped" };
}

export function formatListenerUrl(config: PhiConfig): string {
  const host = isLoopbackHost(config.mail.listen.host)
    ? config.mail.listen.host
    : config.mail.listen.host;
  return `http://${host}:${config.mail.listen.port}`;
}

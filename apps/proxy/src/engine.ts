import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type {
  PhiConfig,
  ProxyEngine,
  ProxyEngineConfig,
  ProxyEngineContext,
  ProxyEngineName,
  ProxyRuntimePaths,
  ServiceStatus,
} from "@phi/shared";
import { getPhiPaths } from "@phi/shared";

export interface EngineSpec {
  name: ProxyEngineName;
  defaultBinary: string;
  configFileName: string;
  renderConfig: (context: ProxyEngineContext) => string;
  validateArgs: (context: ProxyEngineContext, configPath: string) => string[];
  runArgs: (context: ProxyEngineContext, configPath: string) => string[];
  probe?: (context: ProxyEngineContext) => Promise<{ ok: boolean; detail?: string }>;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveBinary(binary: string, engineName: ProxyEngineName): string {
  if (path.isAbsolute(binary) || binary.includes(path.sep)) {
    const resolved = path.resolve(binary);
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      throw new Error(`${engineName} binary not found: ${binary}`);
    }
    try {
      accessSync(resolved, constants.X_OK);
    } catch {
      throw new Error(`${engineName} binary is not executable: ${resolved}`);
    }
    return resolved;
  }
  const found = Bun.which(binary);
  if (!found) throw new Error(`${engineName} binary not found on PATH: ${binary}`);
  return found;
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

function looksLikeEngineProcess(pid: number, paths: ProxyRuntimePaths): boolean {
  if (!processAlive(pid)) return false;
  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
    return cmdline.includes(paths.configPath) || cmdline.includes(paths.engineDir);
  } catch {
    return true;
  }
}

function tailFile(filePath: string, lines = 12): string {
  if (!existsSync(filePath)) return "";
  try {
    return readFileSync(filePath, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function validateWithEngine(binary: string, args: string[], engineName: ProxyEngineName): void {
  const proc = Bun.spawnSync([binary, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const output = Buffer.concat([proc.stdout, proc.stderr]).toString("utf8").trim();
    throw new Error(
      `${engineName} config validation failed${output ? `: ${output}` : ` (exit ${proc.exitCode})`}`,
    );
  }
}

async function probeApi(context: ProxyEngineContext): Promise<{ ok: boolean; detail?: string }> {
  if (context.engine.apiPort === undefined) return { ok: true };
  const headers: Record<string, string> = {};
  if (context.engine.apiSecret) headers.Authorization = `Bearer ${context.engine.apiSecret}`;
  try {
    const response = await fetch(`http://127.0.0.1:${context.engine.apiPort}/version`, {
      headers,
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) {
      return { ok: false, detail: `api probe HTTP ${response.status}` };
    }
    await response.arrayBuffer();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      detail: `api probe failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function createEngine(spec: EngineSpec): ProxyEngine {
  const name = spec.name;
  const start = async (context: ProxyEngineContext): Promise<ServiceStatus> => {
    const { paths } = context;
    const existingPid = readPid(paths.pidPath);
    if (existingPid !== null && looksLikeEngineProcess(existingPid, paths)) {
      return { name, state: "running", pid: existingPid, detail: "already running" };
    }
    if (existingPid !== null) {
      try {
        unlinkSync(paths.pidPath);
      } catch {
        // stale pid cleanup
      }
    }
    mkdirSync(paths.engineDir, { recursive: true, mode: 0o700 });
    const binary = resolveBinary(context.engine.binary, name);
    const config = spec.renderConfig(context);
    const tempPath = path.join(
      paths.engineDir,
      `.${spec.configFileName}.${process.pid}.${Date.now()}.tmp`,
    );
    writeFileSync(tempPath, config, { mode: 0o600 });
    try {
      validateWithEngine(binary, spec.validateArgs(context, tempPath), name);
      renameSync(tempPath, paths.configPath);
      chmodSync(paths.configPath, 0o600);
    } catch (error) {
      try {
        unlinkSync(tempPath);
      } catch {
        // ignore cleanup failure
      }
      throw error;
    }

    const logFd = openSync(paths.logPath, "a", 0o600);
    const child = Bun.spawn([binary, ...spec.runArgs(context, paths.configPath)], {
      stdin: "ignore",
      stdout: logFd,
      stderr: logFd,
      detached: true,
    });
    closeSync(logFd);
    child.unref();
    writeFileSync(paths.pidPath, `${child.pid}\n`, { mode: 0o600 });
    await wait(150);
    if (!processAlive(child.pid)) {
      try {
        unlinkSync(paths.pidPath);
      } catch {
        // ignore
      }
      const logTail = tailFile(paths.logPath);
      throw new Error(`${name} exited during startup${logTail ? `\n${logTail}` : ""}`);
    }
    return { name, state: "running", pid: child.pid };
  };

  const stop = async (context: ProxyEngineContext): Promise<ServiceStatus> => {
    const { paths } = context;
    const pid = readPid(paths.pidPath);
    if (pid === null) return { name, state: "stopped" };
    if (!processAlive(pid)) {
      try {
        unlinkSync(paths.pidPath);
      } catch {
        // ignore
      }
      return { name, state: "stopped" };
    }
    if (!looksLikeEngineProcess(pid, paths)) {
      throw new Error(`pid ${pid} does not look like a ${name} process; refusing to stop it`);
    }
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // process may have exited
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && processAlive(pid)) {
      await wait(100);
    }
    if (processAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // exited
      }
    }
    try {
      unlinkSync(paths.pidPath);
    } catch {
      // ignore
    }
    return { name, state: "stopped" };
  };

  const check = async (context: ProxyEngineContext): Promise<ServiceStatus> => {
    const { paths } = context;
    const pid = readPid(paths.pidPath);
    if (pid === null) return { name, state: "stopped" };
    if (!looksLikeEngineProcess(pid, paths)) return { name, state: "stopped" };
    const probe = spec.probe ?? probeApi;
    const result = await probe(context);
    if (!result.ok) {
      return { name, state: "unhealthy", pid, detail: result.detail ?? "probe failed" };
    }
    return { name, state: "running", pid };
  };

  return {
    name,
    defaultBinary: spec.defaultBinary,
    configFileName: spec.configFileName,
    renderConfig: spec.renderConfig,
    start,
    stop,
    check,
  };
}

export function proxyRuntimePaths(
  engine: ProxyEngineConfig,
  configFileName: string,
): ProxyRuntimePaths {
  const paths = getPhiPaths();
  const engineDir = path.join(paths.stateDir, engine.name);
  return {
    stateDir: paths.stateDir,
    engineDir,
    configPath: path.join(engineDir, configFileName),
    pidPath: path.join(engineDir, "engine.pid"),
    logPath: path.join(engineDir, "engine.log"),
  };
}

export function buildEngineContext(
  config: PhiConfig,
  engine: ProxyEngineConfig,
  configFileName: string,
): ProxyEngineContext {
  return {
    model: config.proxy,
    engine,
    paths: proxyRuntimePaths(engine, configFileName),
  };
}

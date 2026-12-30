#!/usr/bin/env bun
import { getPhiPaths, loadConfig, type PhiConfig, type ServiceStatus } from "@phi/shared";
import { runBackupCommand } from "./backup";
import { runMigrateCommand } from "./migrate";
import { runEmailCommand } from "./email-cli";
import { runMessagesCommand } from "./messages";
import { runConfigCommand } from "./config-view";
import { printHelp } from "./help";
import { paint } from "./format";
import {
  formatListenerUrl,
  parseServiceNames,
  readLogTail,
  serviceStatuses,
  startMail,
  stopMailServices,
} from "./supervisor";

interface GlobalArgs {
  configPath?: string;
  help: boolean;
  rest: string[];
}

function parseGlobalArgs(argv: string[]): GlobalArgs {
  const rest: string[] = [];
  let configPath: string | undefined;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--config" || arg === "-c") {
      const next = argv[index + 1];
      if (!next) throw new Error("--config requires a path");
      configPath = next;
      index += 1;
    } else if (arg.startsWith("--config=")) {
      configPath = arg.slice("--config=".length);
    } else {
      rest.push(arg);
    }
  }
  return { configPath, help, rest };
}

function load(configPath: string | undefined, resolveSecrets: boolean): PhiConfig {
  return loadConfig({ configPath, resolveSecrets });
}

function printStatus(statuses: ServiceStatus[], json: boolean): void {
  if (json) {
    console.log(JSON.stringify(statuses));
    return;
  }
  const width = Math.max(...statuses.map((status) => status.name.length), 1);
  for (const status of statuses) {
    const suffix = status.pid !== undefined ? ` pid=${status.pid}` : "";
    const detail = status.detail ? ` ${status.detail}` : "";
    const color = status.state === "running" ? "32" : status.state === "stopped" ? "2" : "33";
    console.log(
      `${paint("1;32", status.name.padEnd(width))} ${paint(color, status.state)}${paint("2", suffix + detail)}`,
    );
  }
}

async function runStatus(config: PhiConfig, rest: string[]): Promise<number> {
  const json = rest.includes("--json");
  const watch = rest.includes("--watch") || rest.includes("--monitor") || rest.includes("-w");
  let intervalSeconds = 2;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === "--interval" || arg === "-n") {
      const next = rest[index + 1];
      if (!next || !/^\d+$/.test(next) || Number(next) < 1) {
        throw new Error("--interval requires a positive integer (seconds)");
      }
      intervalSeconds = Number(next);
      index += 1;
    } else if (arg.startsWith("--interval=")) {
      const value = arg.slice("--interval=".length);
      if (!/^\d+$/.test(value) || Number(value) < 1) {
        throw new Error("--interval requires a positive integer (seconds)");
      }
      intervalSeconds = Number(value);
    } else if (arg === "--json" || arg === "--watch" || arg === "--monitor" || arg === "-w") {
      // handled above
    } else {
      throw new Error(`unknown status option: ${arg}`);
    }
  }
  const render = () => {
    if (watch && !json && process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[H");
    if (watch && !json) console.log(`# ${new Date().toISOString()}`);
    printStatus(serviceStatuses(config), json);
  };
  if (!watch) {
    render();
    return 0;
  }
  let stopped = false;
  const onSigint = () => {
    stopped = true;
  };
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigint);
  try {
    while (!stopped) {
      render();
      const deadline = Date.now() + intervalSeconds * 1000;
      while (!stopped && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(200, deadline - Date.now())));
      }
    }
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigint);
  }
  return 0;
}

async function runCli(argv: string[]): Promise<number> {
  const global = parseGlobalArgs(argv);
  if (global.help) {
    printHelp(global.rest);
    return 0;
  }
  if (global.rest.length === 0) {
    printHelp([]);
    return 1;
  }
  const [command, ...rest] = global.rest;
  if (command === "email") {
    return await runEmailCommand(rest, global.configPath);
  }
  if (command === "backup") {
    return await runBackupCommand(rest, global.configPath);
  }
  if (command === "migrate") {
    return await runMigrateCommand(rest, global.configPath);
  }
  if (command === "messages") {
    return runMessagesCommand(rest, global.configPath);
  }
  if (command === "config") {
    return runConfigCommand(rest, global.configPath);
  }
  const config = load(global.configPath, command === "up");

  if (command === "up") {
    const services = parseServiceNames(rest);
    const statuses = await startMail(config, { services });
    printStatus(
      statuses.filter(
        (status) =>
          services.includes(status.name as "messages" | "email") || status.state === "running",
      ),
      false,
    );
    if (statuses.some((status) => status.name === "messages" && status.state === "running")) {
      console.log(`${paint("2", "listening")} ${formatListenerUrl(config)}`);
    }
    return 0;
  }
  if (command === "down") {
    const services = parseServiceNames(rest);
    const statuses = await stopMailServices(config, services);
    printStatus(statuses, false);
    return 0;
  }
  if (command === "status") {
    return await runStatus(config, rest);
  }
  if (command === "logs") {
    let lineCount = 50;
    const linesIndex = rest.indexOf("--lines");
    if (linesIndex >= 0) {
      const parsed = Number(rest[linesIndex + 1]);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error("--lines requires a positive integer");
      }
      lineCount = parsed;
    }
    const tail = readLogTail(getPhiPaths().mailLogPath, lineCount);
    if (tail) console.log(tail);
    return 0;
  }
  process.stderr.write(`${paint("31", "phi:")} unknown command: ${global.rest.join(" ")}\n`);
  printHelp([], process.stderr);
  return 2;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  try {
    return await runCli(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${paint("31", "phi:")} ${message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main();
}

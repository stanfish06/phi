#!/usr/bin/env bun
import { getPhiPaths, loadConfig, type PhiConfig } from "@phi/shared";
import { extractDbQueryArgs, runReadOnlyQuery } from "./db-query";
import { formatListenerUrl, mailStatus, readLogTail, startMail, stopMail } from "./supervisor";

const HELP = `phi - local message indexing and line management

Usage:
  phi up [--config PATH]                 Start enabled services in the background
  phi down [--config PATH]               Stop background services
  phi status [--config PATH] [--json]    Show local service status
  phi db query <sql> [--format table|json|csv] [--config PATH]
  phi logs [--lines N] [--config PATH]   Show recent mail daemon logs

Config: --config PATH, PHI_CONFIG, or ~/.config/phi/phi.toml
`;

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

function load(configPath?: string): PhiConfig {
  return loadConfig({ configPath });
}

function printStatus(status: { name: string; state: string; pid?: number }, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(status));
    return;
  }
  const suffix = status.pid ? ` pid=${status.pid}` : "";
  console.log(`${status.name} ${status.state}${suffix}`);
}

async function runCli(argv: string[]): Promise<number> {
  const global = parseGlobalArgs(argv);
  if (global.help || global.rest.length === 0) {
    process.stdout.write(HELP);
    return 0;
  }
  const [command, ...rest] = global.rest;
  const config = load(global.configPath);

  if (command === "up") {
    const status = await startMail(config);
    printStatus(status, false);
    console.log(`listening ${formatListenerUrl(config)}`);
    return 0;
  }
  if (command === "down") {
    const status = await stopMail();
    printStatus(status, false);
    return 0;
  }
  if (command === "status") {
    const json = rest.includes("--json");
    printStatus(mailStatus(), json);
    return 0;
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
  if (command === "db" && rest[0] === "query") {
    const { sql, format } = extractDbQueryArgs(rest.slice(1));
    const output = runReadOnlyQuery(config.mail.databasePath, sql, { format });
    if (output.text) console.log(output.text);
    return 0;
  }
  process.stderr.write(`phi: unknown command: ${global.rest.join(" ")}\n`);
  process.stderr.write(HELP);
  return 2;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  try {
    return await runCli(argv);
  } catch (error) {
    process.stderr.write(`phi: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main();
}

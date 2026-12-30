#!/usr/bin/env bun
import { getPhiPaths, loadConfig, type PhiConfig } from "@phi/shared";
import { runEmailCommand } from "./email-cli";
import { runMessagesCommand } from "./messages";
import { printHelp } from "./help";
import { paint } from "./format";
import { formatListenerUrl, mailStatus, readLogTail, startMail, stopMail } from "./supervisor";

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

function printStatus(status: { name: string; state: string; pid?: number }, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(status));
    return;
  }
  const suffix = status.pid ? ` pid=${status.pid}` : "";
  const color = status.state === "running" ? "32" : status.state === "stopped" ? "2" : "33";
  console.log(`${paint("1;32", status.name)} ${paint(color, status.state)}${paint("2", suffix)}`);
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
  if (command === "messages") {
    return runMessagesCommand(rest, global.configPath);
  }
  if (command === "db") {
    if (rest[0] !== "path") {
      throw new Error("usage: phi db path");
    }
    const config = load(global.configPath, false);
    console.log(config.mail.databasePath);
    return 0;
  }
  const config = load(global.configPath, command === "up");

  if (command === "up") {
    const status = await startMail(config);
    printStatus(status, false);
    console.log(`${paint("2", "listening")} ${formatListenerUrl(config)}`);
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

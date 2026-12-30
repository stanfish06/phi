#!/usr/bin/env bun
import { loadConfig } from "@phi/shared";
import { startMailServer } from "./server";

export * from "./adapters";
export * from "./server";
export * from "./store";
export * from "./migrations";
export * from "./types";
export * from "./email/fields";
export * from "./email/parser";
export * from "./email/store";
export * from "./email/query";
export * from "./email/labels";
export * from "./email/contacts";
export * from "./email/operations";
export * from "./imap/client";
export * from "./imap/sync";

function parseConfigArg(argv: string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--config") {
      const next = argv[index + 1];
      if (!next) throw new Error("--config requires a path");
      return next;
    }
    if (arg.startsWith("--config=")) return arg.slice("--config=".length);
  }
  return undefined;
}

function parseServicesArg(argv: string[]): string[] | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--services") {
      const next = argv[index + 1];
      if (!next) throw new Error("--services requires messages,email");
      return next
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
    }
    if (arg.startsWith("--services=")) {
      return arg
        .slice("--services=".length)
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
    }
  }
  return undefined;
}

export function main(argv = process.argv.slice(2)): void {
  const config = loadConfig({ configPath: parseConfigArg(argv) });
  const requested = parseServicesArg(argv) ?? ["messages", "email"];
  const unknown = requested.filter((name) => name !== "messages" && name !== "email");
  if (unknown.length > 0) throw new Error(`unknown --services value: ${unknown.join(", ")}`);
  const instance = startMailServer(config, {
    services: { messages: requested.includes("messages"), email: requested.includes("email") },
  });
  const shutdown = () => {
    instance.stop();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`phi mail: ${message}\n`);
    process.exit(1);
  }
}

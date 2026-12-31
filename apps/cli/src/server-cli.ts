import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateServerBundle, SERVER_TEMPLATES, type ServerTemplate } from "@phi/proxy";

function parseOptions(argv: string[]): {
  positionals: string[];
  values: Record<string, string>;
  flags: Set<string>;
} {
  const valueFlags = [
    "--server-address",
    "--domain",
    "--port",
    "--ws-port",
    "--ws-path",
    "--method",
    "--name",
    "--output",
  ];
  const booleanFlags = ["--force", "--quiet"];
  const positionals: string[] = [];
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg.startsWith("--") && arg.includes("=")) {
      const flag = arg.slice(0, arg.indexOf("="));
      if (!valueFlags.includes(flag)) throw new Error(`unknown option: ${flag}`);
      values[flag] = arg.slice(arg.indexOf("=") + 1);
      continue;
    }
    if (arg.startsWith("-")) {
      if (booleanFlags.includes(arg)) {
        flags.add(arg);
        continue;
      }
      if (!valueFlags.includes(arg)) throw new Error(`unknown option: ${arg}`);
      const next = argv[index + 1];
      if (!next) throw new Error(`${arg} requires a value`);
      values[arg] = next;
      index += 1;
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, values, flags };
}

function parsePort(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`${label} requires an integer port`);
  return Number(value);
}

export function runServerCommand(argv: string[], _configPath: string | undefined): number {
  try {
    const [action, ...rest] = argv;
    if (!action) {
      throw new Error(`usage: phi server render <${SERVER_TEMPLATES.join("|")}> [options]`);
    }
    if (action !== "render") {
      throw new Error(`unknown server command: ${action} (expected render)`);
    }
    const { positionals, values, flags } = parseOptions(rest);
    const [rawTemplate, extra] = positionals;
    if (!rawTemplate || extra) {
      throw new Error(`usage: phi server render <${SERVER_TEMPLATES.join("|")}> [options]`);
    }
    if (!(SERVER_TEMPLATES as string[]).includes(rawTemplate)) {
      throw new Error(
        `unknown server template: ${rawTemplate} (expected ${SERVER_TEMPLATES.join(", ")})`,
      );
    }
    const template = rawTemplate as ServerTemplate;
    const bundle = generateServerBundle({
      template,
      serverAddress: values["--server-address"],
      domain: values["--domain"],
      port: parsePort(values["--port"], "--port"),
      wsPort: parsePort(values["--ws-port"], "--ws-port"),
      wsPath: values["--ws-path"],
      method: values["--method"],
      name: values["--name"],
    });
    const outputDir = path.resolve(values["--output"] ?? `phi-server-${template}`);
    const existingFiles = bundle.files
      .map((file) => path.join(outputDir, file.name))
      .filter((filePath) => existsSync(filePath));
    if (existingFiles.length > 0 && !flags.has("--force")) {
      throw new Error(
        `output directory already contains ${existingFiles.length} bundle file(s); use --force to overwrite`,
      );
    }
    if (existsSync(outputDir)) {
      const entries = readdirSync(outputDir).filter((name) => !name.startsWith("."));
      if (
        entries.length > 0 &&
        bundle.files.every((file) => !entries.includes(file.name)) &&
        !flags.has("--force")
      ) {
        throw new Error("output directory is not empty; use --force to write into it");
      }
    }
    mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    for (const file of bundle.files) {
      const target = path.join(outputDir, file.name);
      writeFileSync(target, file.content, { mode: file.mode });
      chmodSync(target, file.mode);
    }
    if (!flags.has("--quiet")) {
      console.log(`wrote ${outputDir}`);
      for (const file of bundle.files) {
        console.log(`  ${file.name} (${file.mode === 0o600 ? "0600" : "0644"})`);
      }
      for (const line of bundle.summary) console.log(`next: ${line}`);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`phi server: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

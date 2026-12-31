import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { loadConfig, type ProxyEngineName } from "@phi/shared";
import { engineContext, generatePac, getProxyEngine, PROXY_ENGINE_NAMES } from "@phi/proxy";
import { writeExport } from "./export";

function parseOptions(
  argv: string[],
  valueFlags: string[],
  booleanFlags: string[] = [],
): { positionals: string[]; values: Record<string, string>; flags: Set<string> } {
  const positionals: string[] = [];
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg.startsWith("--") && arg.includes("=")) {
      const [flag, value] = [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)];
      if (!valueFlags.includes(flag)) throw new Error(`unknown option: ${flag}`);
      values[flag] = value;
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

export function runProxyPacCommand(argv: string[], configPath: string | undefined): number {
  try {
    const { positionals, values } = parseOptions(argv, ["--host", "--port", "--output"]);
    if (positionals.length > 0)
      throw new Error("usage: phi proxy pac [--host HOST] [--port PORT] [--output FILE]");
    const config = loadConfig({ configPath, resolveSecrets: false });
    let port: number | undefined;
    if (values["--port"] !== undefined) {
      if (!/^\d+$/.test(values["--port"])) throw new Error("--port requires an integer");
      port = Number(values["--port"]);
    }
    const pac = generatePac(config.proxy, { host: values["--host"], port });
    writeExport(pac, values["--output"]);
    return 0;
  } catch (error) {
    process.stderr.write(
      `phi proxy pac: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

export function runProxyLanCommand(argv: string[], configPath: string | undefined): number {
  try {
    const { positionals, flags } = parseOptions(argv, [], ["--json"]);
    if (positionals.length > 0) throw new Error("usage: phi proxy lan [--json]");
    const config = loadConfig({ configPath, resolveSecrets: false });
    const inbound = config.proxy.inbound;
    const ports = {
      mixedPort: inbound?.mixedPort ?? (inbound ? undefined : 2080),
      socksPort: inbound?.socksPort,
      httpPort: inbound?.httpPort,
    };
    const addresses: Array<{ interface: string; address: string; family: string }> = [];
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.internal) continue;
        addresses.push({ interface: name, address: entry.address, family: entry.family });
      }
    }
    const port = ports.mixedPort ?? ports.httpPort ?? ports.socksPort;
    const allowLan = inbound?.allowLan ?? false;
    const info = {
      allowLan,
      listen: inbound?.listen ?? "127.0.0.1",
      ports,
      addresses,
      proxyUrl:
        port === undefined
          ? null
          : `http://${addresses.find((item) => item.family === "IPv4")?.address ?? "127.0.0.1"}:${port}`,
      socksUrl:
        ports.socksPort !== undefined
          ? `socks5://${addresses.find((item) => item.family === "IPv4")?.address ?? "127.0.0.1"}:${ports.socksPort}`
          : null,
    };
    if (flags.has("--json")) {
      console.log(JSON.stringify(info, null, 2));
      return 0;
    }
    console.log(`allow_lan: ${allowLan ? "yes" : "no"}`);
    console.log(`listen: ${info.listen}`);
    console.log(
      `ports: mixed=${ports.mixedPort ?? "-"} socks=${ports.socksPort ?? "-"} http=${ports.httpPort ?? "-"}`,
    );
    console.log(
      `lan_addresses: ${addresses.length > 0 ? addresses.map((item) => item.address).join(", ") : "(none)"}`,
    );
    if (info.proxyUrl) console.log(`proxy_url: ${info.proxyUrl}`);
    if (info.socksUrl) console.log(`socks_url: ${info.socksUrl}`);
    if (!allowLan) {
      console.log(
        "hint: set [proxy.inbound] allow_lan = true and restart the engine to accept LAN clients",
      );
    } else {
      console.log(
        "hint: point LAN clients at the proxy URL, or use TUN/dae for gateway routing without per-app proxy settings",
      );
    }
    return 0;
  } catch (error) {
    process.stderr.write(
      `phi proxy lan: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

export function runProxyExportCommand(argv: string[], configPath: string | undefined): number {
  try {
    const { positionals, values, flags } = parseOptions(argv, ["--output"], ["--quiet"]);
    if (positionals.length > 1) {
      throw new Error("usage: phi proxy export [ENGINE] [--output FILE] [--quiet]");
    }
    const config = loadConfig({ configPath, resolveSecrets: "proxy" });
    const enabled = config.proxy.engines.filter((engine) => engine.enabled);
    if (enabled.length === 0) {
      throw new Error("no enabled proxy engines in phi.toml ([proxy.engines.<name>])");
    }
    let engineName: ProxyEngineName;
    if (positionals[0]) {
      if (!(PROXY_ENGINE_NAMES as string[]).includes(positionals[0])) {
        throw new Error(`unknown proxy engine: ${positionals[0]}`);
      }
      engineName = positionals[0] as ProxyEngineName;
    } else if (enabled.length === 1) {
      engineName = enabled[0]!.name;
    } else {
      throw new Error(
        `multiple engines enabled (${enabled.map((engine) => engine.name).join(", ")}); choose one: phi proxy export ENGINE`,
      );
    }
    const engineConfig = enabled.find((engine) => engine.name === engineName);
    if (!engineConfig) {
      throw new Error(`proxy engine not enabled: ${engineName}`);
    }
    const rendered = getProxyEngine(engineName).renderConfig(engineContext(config, engineConfig));
    const output = values["--output"];
    if (!output || output === "-") {
      process.stdout.write(rendered.endsWith("\n") ? rendered : `${rendered}\n`);
      return 0;
    }
    const resolved = path.resolve(output);
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(resolved, rendered, { mode: 0o600 });
    chmodSync(resolved, 0o600);
    if (!flags.has("--quiet")) console.log(`wrote ${resolved}`);
    return 0;
  } catch (error) {
    process.stderr.write(
      `phi proxy export: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

import { loadConfig } from "@phi/shared";
import {
  checkProxyEngine,
  engineContext,
  resolveProxyTestNodes,
  testProxyNodes,
  type ProxyTestResult,
} from "@phi/proxy";
import { formatTable } from "./format";

interface ProxyTestArgs {
  selectors: string[];
  url: string;
  timeoutMs: number;
  concurrency: number;
  engine?: string;
  json: boolean;
  tcp: boolean;
}

function parseInteger(value: string, flag: string, min: number, max: number): number {
  if (!/^\d+$/.test(value)) throw new Error(`${flag} requires an integer`);
  const parsed = Number(value);
  if (parsed < min || parsed > max) {
    throw new Error(`${flag} must be between ${min} and ${max}`);
  }
  return parsed;
}

function parseTestArgs(argv: string[]): ProxyTestArgs {
  const result: ProxyTestArgs = {
    selectors: [],
    url: "http://www.gstatic.com/generate_204",
    timeoutMs: 5000,
    concurrency: 4,
    json: false,
    tcp: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--url" || arg === "--timeout" || arg === "--concurrency" || arg === "--engine") {
      const next = argv[index + 1];
      if (!next) throw new Error(`${arg} requires a value`);
      index += 1;
      if (arg === "--url") result.url = next;
      else if (arg === "--timeout") result.timeoutMs = parseInteger(next, arg, 100, 600000);
      else if (arg === "--concurrency") result.concurrency = parseInteger(next, arg, 1, 64);
      else result.engine = next;
    } else if (arg.startsWith("--url=")) {
      result.url = arg.slice("--url=".length);
    } else if (arg.startsWith("--timeout=")) {
      result.timeoutMs = parseInteger(arg.slice("--timeout=".length), "--timeout", 100, 600000);
    } else if (arg.startsWith("--concurrency=")) {
      result.concurrency = parseInteger(arg.slice("--concurrency=".length), "--concurrency", 1, 64);
    } else if (arg.startsWith("--engine=")) {
      result.engine = arg.slice("--engine=".length);
    } else if (arg === "--json") {
      result.json = true;
    } else if (arg === "--tcp") {
      result.tcp = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      result.selectors.push(arg);
    }
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(result.url);
  } catch {
    throw new Error("--url must be a valid http(s) URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("--url must be an http(s) URL");
  }
  if (result.engine !== undefined && !result.engine) {
    throw new Error("--engine must not be empty");
  }
  return result;
}

export async function runProxyTestCommand(
  argv: string[],
  configPath: string | undefined,
): Promise<number> {
  try {
    const args = parseTestArgs(argv);
    const config = loadConfig({ configPath, resolveSecrets: "proxy" });
    if (config.proxy.engines.filter((engine) => engine.enabled).length === 0) {
      throw new Error("no enabled proxy engines in phi.toml ([proxy.engines.<name>])");
    }
    let apiPort: number | undefined;
    let apiSecret: string | undefined;
    if (!args.tcp) {
      if (args.engine) {
        const engine = config.proxy.engines.find((item) => item.name === args.engine);
        if (!engine) throw new Error(`proxy engine not enabled: ${args.engine}`);
        if (engine.apiPort === undefined) {
          throw new Error(
            `proxy engine ${args.engine} has no api_port configured for HTTP delay tests; use --tcp`,
          );
        }
        const status = await checkProxyEngine(engineContext(config, engine));
        if (status.state !== "running") {
          throw new Error(
            `proxy engine ${args.engine} is ${status.state}; start it first or use --tcp`,
          );
        }
        apiPort = engine.apiPort;
        apiSecret = engine.apiSecret;
      } else {
        for (const engine of config.proxy.engines) {
          if (!engine.enabled || engine.apiPort === undefined) continue;
          const status = await checkProxyEngine(engineContext(config, engine));
          if (status.state === "running") {
            apiPort = engine.apiPort;
            apiSecret = engine.apiSecret;
            break;
          }
        }
      }
    }
    const nodes = resolveProxyTestNodes(config.proxy, args.selectors);
    const results: ProxyTestResult[] = await testProxyNodes(nodes, {
      url: args.url,
      timeoutMs: args.timeoutMs,
      concurrency: args.concurrency,
      apiPort,
      apiSecret,
    });
    if (args.json) {
      console.log(JSON.stringify(results, null, 2));
    } else {
      const rows = results.map((result) => ({
        node: result.name,
        state: result.ok ? "ok" : "failed",
        delay: result.delayMs !== undefined ? `${result.delayMs} ms` : "-",
        detail: result.ok ? result.mode : `${result.mode}: ${result.error ?? "error"}`,
      }));
      console.log(formatTable(["node", "state", "delay", "detail"], rows));
    }
    return results.every((result) => result.ok) ? 0 : 1;
  } catch (error) {
    process.stderr.write(
      `phi proxy test: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

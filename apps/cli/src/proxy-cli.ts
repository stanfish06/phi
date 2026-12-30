import { loadConfig, type PhiConfig, type ServiceStatus } from "@phi/shared";
import {
  checkProxyEngine,
  enabledEngineConfigs,
  engineContext,
  startProxyEngine,
  stopProxyEngine,
} from "@phi/proxy";
import { printStatuses } from "./format";

function parseProxyArgs(argv: string[]): { action: string; engines: string[] } {
  const [action, ...engines] = argv;
  if (!action) {
    throw new Error("usage: phi proxy <start|stop|check> [ENGINE...]");
  }
  if (!["start", "stop", "check"].includes(action)) {
    throw new Error(`unknown proxy command: ${action} (expected start, stop or check)`);
  }
  return { action, engines };
}

export async function runProxyCommand(
  argv: string[],
  configPath: string | undefined,
): Promise<number> {
  try {
    const { action, engines } = parseProxyArgs(argv);
    const config: PhiConfig = loadConfig({ configPath, resolveSecrets: "proxy" });
    if (config.proxy.engines.filter((engine) => engine.enabled).length === 0) {
      throw new Error("no enabled proxy engines in phi.toml ([proxy.engines.<name>])");
    }
    const contexts = enabledEngineConfigs(config, engines).map((engine) =>
      engineContext(config, engine),
    );
    const statuses: ServiceStatus[] = [];
    if (action === "start") {
      for (const context of contexts) {
        try {
          statuses.push(await startProxyEngine(context));
        } catch (error) {
          printStatuses(statuses);
          process.stderr.write(
            `phi proxy: ${context.engine.name}: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          return 1;
        }
      }
      printStatuses(statuses);
      return 0;
    }
    if (action === "stop") {
      for (const context of contexts) {
        statuses.push(await stopProxyEngine(context));
      }
      printStatuses(statuses);
      return 0;
    }
    for (const context of contexts) {
      statuses.push(await checkProxyEngine(context));
    }
    printStatuses(statuses);
    return statuses.every((status) => status.state === "running") ? 0 : 1;
  } catch (error) {
    process.stderr.write(`phi proxy: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

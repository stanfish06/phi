import type {
  PhiConfig,
  ProxyEngine,
  ProxyEngineConfig,
  ProxyEngineContext,
  ProxyEngineName,
  ServiceStatus,
} from "@phi/shared";
import { buildEngineContext } from "./engine";
import { clashEngine } from "./engines/clash";
import { daeEngine } from "./engines/dae";
import { openvpnEngine } from "./engines/openvpn";
import { singboxEngine } from "./engines/singbox";
import { xrayEngine } from "./engines/xray";

const ENGINES: Record<ProxyEngineName, ProxyEngine> = {
  singbox: singboxEngine,
  clash: clashEngine,
  xray: xrayEngine,
  dae: daeEngine,
  openvpn: openvpnEngine,
};

export const PROXY_ENGINE_NAMES: ProxyEngineName[] = ["singbox", "clash", "xray", "dae", "openvpn"];

export function getProxyEngine(name: ProxyEngineName): ProxyEngine {
  return ENGINES[name];
}

export function engineContext(
  config: PhiConfig,
  engineConfig: ProxyEngineConfig,
): ProxyEngineContext {
  const engine = getProxyEngine(engineConfig.name);
  return buildEngineContext(config, engineConfig, engine.configFileName);
}

export function enabledEngineConfigs(config: PhiConfig, names?: string[]): ProxyEngineConfig[] {
  const enabled = config.proxy.engines.filter((engine) => engine.enabled);
  if (!names || names.length === 0) return enabled;
  return names.map((name) => {
    const found = enabled.find((engine) => engine.name === name);
    if (!found) {
      throw new Error(`proxy engine not enabled in phi.toml: ${name}`);
    }
    return found;
  });
}

export async function startProxyEngine(context: ProxyEngineContext): Promise<ServiceStatus> {
  return getProxyEngine(context.engine.name).start(context);
}

export async function stopProxyEngine(context: ProxyEngineContext): Promise<ServiceStatus> {
  return getProxyEngine(context.engine.name).stop(context);
}

export async function checkProxyEngine(context: ProxyEngineContext): Promise<ServiceStatus> {
  return getProxyEngine(context.engine.name).check(context);
}

export async function proxyEngineStatuses(config: PhiConfig): Promise<ServiceStatus[]> {
  const statuses: ServiceStatus[] = [];
  for (const engine of config.proxy.engines.filter((item) => item.enabled)) {
    const context = engineContext(config, engine);
    statuses.push(await checkProxyEngine(context));
  }
  return statuses;
}

export async function startProxyEngines(
  config: PhiConfig,
  names?: string[],
): Promise<ServiceStatus[]> {
  const contexts = enabledEngineConfigs(config, names).map((engine) =>
    engineContext(config, engine),
  );
  const statuses: ServiceStatus[] = [];
  for (const context of contexts) {
    statuses.push(await startProxyEngine(context));
  }
  return statuses;
}

export async function stopProxyEngines(
  config: PhiConfig,
  names?: string[],
): Promise<ServiceStatus[]> {
  const contexts = enabledEngineConfigs(config, names).map((engine) =>
    engineContext(config, engine),
  );
  const statuses: ServiceStatus[] = [];
  for (const context of contexts) {
    statuses.push(await stopProxyEngine(context));
  }
  return statuses;
}

export async function checkProxyEngines(
  config: PhiConfig,
  names?: string[],
): Promise<ServiceStatus[]> {
  const contexts = enabledEngineConfigs(config, names).map((engine) =>
    engineContext(config, engine),
  );
  const statuses: ServiceStatus[] = [];
  for (const context of contexts) {
    statuses.push(await checkProxyEngine(context));
  }
  return statuses;
}

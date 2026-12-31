import { Socket } from "node:net";
import type { ProxyConfig, ProxyNodeConfig } from "@phi/shared";

export type ProxyTestMode = "api" | "tcp";

export interface ProxyTestResult {
  name: string;
  ok: boolean;
  mode: ProxyTestMode;
  delayMs?: number;
  error?: string;
}

export interface ProxyTestOptions {
  url: string;
  timeoutMs: number;
  concurrency: number;
  apiPort?: number;
  apiSecret?: string;
}

export function resolveProxyTestNodes(model: ProxyConfig, selectors: string[]): ProxyNodeConfig[] {
  const nodeByName = new Map(model.nodes.map((node) => [node.name, node]));
  const groupByName = new Map(model.groups.map((group) => [group.name, group]));
  if (selectors.length === 0) {
    if (model.nodes.length === 0) throw new Error("no proxy nodes configured");
    return [...model.nodes];
  }
  const selected: ProxyNodeConfig[] = [];
  const selectedNames = new Set<string>();
  const visiting = new Set<string>();
  const addNode = (node: ProxyNodeConfig): void => {
    if (selectedNames.has(node.name)) return;
    selectedNames.add(node.name);
    selected.push(node);
  };
  const addSelector = (name: string): void => {
    const node = nodeByName.get(name);
    if (node) {
      addNode(node);
      return;
    }
    const group = groupByName.get(name);
    if (!group) throw new Error(`unknown proxy node or group: ${name}`);
    if (visiting.has(name)) throw new Error(`proxy group cycle detected at ${name}`);
    visiting.add(name);
    for (const member of group.proxies) {
      if (member === "direct") continue;
      addSelector(member);
    }
    visiting.delete(name);
  };
  for (const selector of selectors) addSelector(selector);
  if (selected.length === 0) throw new Error("selected proxy groups contain no proxy nodes");
  return selected;
}

async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from({ length: items.length }) as R[];
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function tcpLatency(node: ProxyNodeConfig, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    const started = performance.now();
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      if (error) reject(error);
      else resolve(Math.max(0, Math.round(performance.now() - started)));
    };
    socket.setTimeout(timeoutMs, () => finish(new Error("timeout")));
    socket.once("connect", () => finish());
    socket.once("error", (error) => finish(error));
    socket.connect({ host: node.server, port: node.port });
  });
}

async function apiDelay(
  nodeName: string,
  apiPort: number,
  apiSecret: string | undefined,
  options: { url: string; timeoutMs: number },
): Promise<number> {
  const params = new URLSearchParams({
    url: options.url,
    timeout: String(options.timeoutMs),
  });
  const headers: Record<string, string> = {};
  if (apiSecret) headers.Authorization = `Bearer ${apiSecret}`;
  let response: Response;
  try {
    response = await fetch(
      `http://127.0.0.1:${apiPort}/proxies/${encodeURIComponent(nodeName)}/delay?${params.toString()}`,
      {
        headers,
        signal: AbortSignal.timeout(options.timeoutMs + 2000),
      },
    );
  } catch (error) {
    const timeout = error instanceof Error && error.name === "TimeoutError";
    throw new Error(timeout ? "api request timed out" : "api request failed");
  }
  const text = await response.text();
  if (!response.ok) {
    let detail = text.trim();
    try {
      const parsed = JSON.parse(text) as { message?: unknown };
      if (typeof parsed.message === "string") detail = parsed.message;
    } catch {
      // keep raw response text
    }
    throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("invalid delay response");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { delay?: unknown }).delay !== "number"
  ) {
    throw new Error("invalid delay response");
  }
  return Math.max(0, Math.round((parsed as { delay: number }).delay));
}

export async function testProxyNodes(
  nodes: ProxyNodeConfig[],
  options: ProxyTestOptions,
): Promise<ProxyTestResult[]> {
  const mode: ProxyTestMode = options.apiPort !== undefined ? "api" : "tcp";
  return mapConcurrent(nodes, options.concurrency, async (node) => {
    try {
      const delayMs =
        mode === "api"
          ? await apiDelay(node.name, options.apiPort as number, options.apiSecret, options)
          : await tcpLatency(node, options.timeoutMs);
      return { name: node.name, ok: true, mode, delayMs };
    } catch (error) {
      return {
        name: node.name,
        ok: false,
        mode,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

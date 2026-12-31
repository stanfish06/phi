import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  getPhiPaths,
  parseProxySubscription,
  readSubscriptionSnapshot,
  writeSubscriptionRaw,
  writeSubscriptionSnapshot,
  type PhiConfig,
  type ProxySubscriptionConfig,
  type ProxySubscriptionSnapshot,
} from "@phi/shared";

export interface SubscriptionUpdateOptions {
  timeoutMs?: number;
  stateDir?: string;
}

export interface SubscriptionUpdateResult {
  name: string;
  ok: boolean;
  updated: boolean;
  updatedAt?: string;
  nodes: number;
  groups: number;
  rules: number;
  warnings: string[];
  error?: string;
}

async function readSource(
  url: string,
  userAgent: string,
  etag: string | undefined,
  timeoutMs: number,
): Promise<{ text?: string; notModified: boolean; etag?: string }> {
  if (url.startsWith("file://")) {
    return { text: readFileSync(fileURLToPath(url), "utf8"), notModified: false };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("invalid subscription URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`unsupported subscription URL scheme ${parsedUrl.protocol.replace(/:$/, "")}`);
  }
  const headers: Record<string, string> = { "User-Agent": userAgent };
  if (etag) headers["If-None-Match"] = etag;
  let response: Response;
  try {
    response = await fetch(parsedUrl, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(
      `fetch failed${error instanceof Error && error.name === "TimeoutError" ? ": timeout" : ""}`,
    );
  }
  if (response.status === 304) {
    await response.arrayBuffer();
    return { notModified: true, etag: response.headers.get("etag") ?? etag };
  }
  if (!response.ok) {
    await response.arrayBuffer();
    throw new Error(`HTTP ${response.status}`);
  }
  const text = await response.text();
  return {
    text,
    notModified: false,
    etag: response.headers.get("etag") ?? undefined,
  };
}

export async function updateProxySubscription(
  subscription: ProxySubscriptionConfig,
  options: SubscriptionUpdateOptions = {},
): Promise<SubscriptionUpdateResult> {
  if (!subscription.url) {
    throw new Error(`proxy.subscriptions.${subscription.name}: subscription URL is not resolved`);
  }
  const stateDir = options.stateDir ?? getPhiPaths().stateDir;
  const existing = readSubscriptionSnapshot(stateDir, subscription.name);
  const now = new Date().toISOString();
  try {
    const source = await readSource(
      subscription.url,
      subscription.userAgent,
      existing?.etag,
      options.timeoutMs ?? 30000,
    );
    if (source.notModified && existing) {
      const unchanged: ProxySubscriptionSnapshot = {
        ...existing,
        lastAttemptAt: now,
        etag: source.etag ?? existing.etag,
      };
      delete unchanged.lastError;
      writeSubscriptionSnapshot(stateDir, unchanged);
      return {
        name: subscription.name,
        ok: true,
        updated: false,
        ...(unchanged.updatedAt ? { updatedAt: unchanged.updatedAt } : {}),
        nodes: unchanged.nodes.length,
        groups: unchanged.groups.length,
        rules: unchanged.rules.length,
        warnings: unchanged.warnings,
      };
    }
    if (!source.text) throw new Error("subscription response is empty");
    const parsed = parseProxySubscription(source.text);
    const snapshot: ProxySubscriptionSnapshot = {
      version: 1,
      name: subscription.name,
      updatedAt: now,
      lastAttemptAt: now,
      ...(source.etag ? { etag: source.etag } : {}),
      nodes: parsed.nodes,
      groups: parsed.groups,
      rules: parsed.rules,
      warnings: parsed.warnings,
    };
    writeSubscriptionRaw(stateDir, subscription.name, source.text);
    writeSubscriptionSnapshot(stateDir, snapshot);
    return {
      name: subscription.name,
      ok: true,
      updated: true,
      updatedAt: now,
      nodes: parsed.nodes.length,
      groups: parsed.groups.length,
      rules: parsed.rules.length,
      warnings: parsed.warnings,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failed: ProxySubscriptionSnapshot = existing
      ? { ...existing, lastAttemptAt: now, lastError: message }
      : {
          version: 1,
          name: subscription.name,
          lastAttemptAt: now,
          lastError: message,
          nodes: [],
          groups: [],
          rules: [],
          warnings: [],
        };
    writeSubscriptionSnapshot(stateDir, failed);
    return {
      name: subscription.name,
      ok: false,
      updated: false,
      ...(failed.updatedAt ? { updatedAt: failed.updatedAt } : {}),
      nodes: failed.nodes.length,
      groups: failed.groups.length,
      rules: failed.rules.length,
      warnings: failed.warnings,
      error: message,
    };
  }
}

export function enabledSubscriptions(config: PhiConfig): ProxySubscriptionConfig[] {
  return config.proxy.subscriptions.filter((subscription) => subscription.enabled);
}

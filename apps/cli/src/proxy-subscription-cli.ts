import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  getPhiPaths,
  loadConfig,
  readSubscriptionSnapshot,
  subscriptionRawPath,
  subscriptionSnapshotPath,
} from "@phi/shared";
import { enabledSubscriptions, updateProxySubscription } from "@phi/proxy";
import { formatTable } from "./format";

const SUBSCRIPTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function removeTomlSection(content: string, name: string): string {
  const headers = new Set([`[proxy.subscriptions.${name}]`, `[proxy.subscriptions."${name}"]`]);
  const lines = content.split(/\r?\n/);
  const output: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!skipping && headers.has(trimmed)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      if (/^\s*\[/.test(line)) {
        skipping = false;
        output.push(line);
      }
      continue;
    }
    output.push(line);
  }
  return `${output.join("\n").trimEnd()}\n`;
}

function addUsage(): string {
  return "usage: phi proxy subscription add NAME URL|--url-env VAR|--url-file FILE [--refresh-interval N] [--user-agent UA] [--no-import-rules]";
}

function parseRefreshInterval(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error("--refresh-interval requires a positive integer (seconds)");
  }
  return Number(value);
}

async function addSubscription(argv: string[], configPath: string | undefined): Promise<number> {
  const positionals: string[] = [];
  let refreshInterval = 3600;
  let userAgent: string | undefined;
  let urlEnv: string | undefined;
  let urlFile: string | undefined;
  let importRules = true;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (
      arg === "--refresh-interval" ||
      arg === "--user-agent" ||
      arg === "--url-env" ||
      arg === "--url-file"
    ) {
      const next = argv[index + 1];
      if (!next) throw new Error(`${arg} requires a value`);
      index += 1;
      if (arg === "--refresh-interval") refreshInterval = parseRefreshInterval(next);
      else if (arg === "--user-agent") userAgent = next;
      else if (arg === "--url-env") urlEnv = next;
      else urlFile = next;
    } else if (arg.startsWith("--refresh-interval=")) {
      refreshInterval = parseRefreshInterval(arg.slice("--refresh-interval=".length));
    } else if (arg.startsWith("--user-agent=")) {
      userAgent = arg.slice("--user-agent=".length);
    } else if (arg.startsWith("--url-env=")) {
      urlEnv = arg.slice("--url-env=".length);
    } else if (arg.startsWith("--url-file=")) {
      urlFile = arg.slice("--url-file=".length);
    } else if (arg === "--no-import-rules") {
      importRules = false;
    } else if (arg === "--import-rules") {
      importRules = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  const [name, positionalUrl, extra] = positionals;
  if (!name) throw new Error(addUsage());
  if (extra) throw new Error(addUsage());
  if (!SUBSCRIPTION_NAME.test(name)) {
    throw new Error(
      "subscription name must start with a letter or digit and contain only letters, digits, dots, underscores or dashes",
    );
  }
  if (userAgent !== undefined && !userAgent.trim())
    throw new Error("--user-agent must not be empty");
  const urlModes = [positionalUrl, urlEnv, urlFile].filter((item) => item !== undefined);
  if (urlModes.length !== 1) throw new Error(addUsage());
  if (urlEnv !== undefined && !urlEnv.trim()) throw new Error("--url-env must not be empty");
  if (urlFile !== undefined && !urlFile.trim()) throw new Error("--url-file must not be empty");

  const config = loadConfig({ configPath, resolveSecrets: false });
  const resolvedConfigPath = config.configPath;
  if (config.proxy.subscriptions.some((subscription) => subscription.name === name)) {
    throw new Error(`subscription already configured: ${name}`);
  }
  const urlFileTarget =
    positionalUrl !== undefined
      ? path.join(path.dirname(resolvedConfigPath), "subscriptions", `${name}.url`)
      : undefined;
  if (urlFileTarget) {
    mkdirSync(path.dirname(urlFileTarget), { recursive: true, mode: 0o700 });
    writeFileSync(urlFileTarget, `${positionalUrl}\n`, { mode: 0o600 });
    chmodSync(urlFileTarget, 0o600);
  }
  const section = [
    `[proxy.subscriptions.${name}]`,
    positionalUrl !== undefined
      ? `url_file = ${tomlString(`subscriptions/${name}.url`)}`
      : urlEnv !== undefined
        ? `url_env = ${tomlString(urlEnv)}`
        : `url_file = ${tomlString(urlFile as string)}`,
    `refresh_interval = ${refreshInterval}`,
    `user_agent = ${tomlString(userAgent?.trim() || "clash.meta")}`,
    `import_rules = ${importRules}`,
  ].join("\n");
  const existed = existsSync(resolvedConfigPath);
  const original = existed ? readFileSync(resolvedConfigPath, "utf8") : "";
  const separator = original.length === 0 ? "" : original.endsWith("\n") ? "\n" : "\n\n";
  const next = `${original}${separator}${section}\n`;
  const mode = existed ? statSync(resolvedConfigPath).mode & 0o777 : 0o600;
  writeFileSync(resolvedConfigPath, next, { mode });
  try {
    loadConfig({ configPath: resolvedConfigPath, resolveSecrets: false });
  } catch (error) {
    if (existed) writeFileSync(resolvedConfigPath, original, { mode });
    else {
      try {
        unlinkSync(resolvedConfigPath);
      } catch {
        // ignore cleanup failure
      }
    }
    if (urlFileTarget) rmSync(urlFileTarget, { force: true });
    throw error;
  }
  console.log(`added subscription ${name} in ${resolvedConfigPath}`);
  return 0;
}

function removeSubscription(name: string | undefined, configPath: string | undefined): number {
  if (!name) throw new Error("usage: phi proxy subscription remove NAME");
  const config = loadConfig({ configPath, resolveSecrets: false });
  const resolvedConfigPath = config.configPath;
  const subscription = config.proxy.subscriptions.find((item) => item.name === name);
  if (!subscription) {
    throw new Error(`subscription not found: ${name}`);
  }
  const original = readFileSync(resolvedConfigPath, "utf8");
  const next = removeTomlSection(original, name);
  const mode = statSync(resolvedConfigPath).mode & 0o777;
  writeFileSync(resolvedConfigPath, next, { mode });
  try {
    loadConfig({ configPath: resolvedConfigPath, resolveSecrets: false });
  } catch (error) {
    writeFileSync(resolvedConfigPath, original, { mode });
    throw error;
  }
  const stateDir = getPhiPaths().stateDir;
  rmSync(subscriptionSnapshotPath(stateDir, name), { force: true });
  rmSync(subscriptionRawPath(stateDir, name), { force: true });
  const managedUrlFile = path.join(
    path.dirname(resolvedConfigPath),
    "subscriptions",
    `${name}.url`,
  );
  if (subscription.urlFile && subscription.urlFile === managedUrlFile) {
    rmSync(subscription.urlFile, { force: true });
  }
  console.log(`removed subscription ${name}`);
  return 0;
}

function listSubscriptions(argv: string[], configPath: string | undefined): number {
  let json = false;
  for (const arg of argv) {
    if (arg === "--json") json = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  const config = loadConfig({ configPath, resolveSecrets: false });
  const stateDir = getPhiPaths().stateDir;
  const items = config.proxy.subscriptions.map((subscription) => {
    const snapshot = readSubscriptionSnapshot(stateDir, subscription.name);
    return {
      name: subscription.name,
      enabled: subscription.enabled,
      urlConfigured: subscription.urlConfigured,
      refreshInterval: subscription.refreshInterval,
      userAgent: subscription.userAgent,
      importRules: subscription.importRules,
      nodes: snapshot?.nodes.length ?? 0,
      groups: snapshot?.groups.length ?? 0,
      rules: snapshot?.rules.length ?? 0,
      updatedAt: snapshot?.updatedAt ?? null,
      lastAttemptAt: snapshot?.lastAttemptAt ?? null,
      lastError: snapshot?.lastError ?? null,
      warnings: snapshot?.warnings.length ?? 0,
    };
  });
  if (json) {
    console.log(JSON.stringify(items, null, 2));
    return 0;
  }
  if (items.length === 0) {
    console.log("(no subscriptions)");
    return 0;
  }
  const rows = items.map((item) => ({
    name: item.name,
    enabled: item.enabled ? "yes" : "no",
    interval: `${item.refreshInterval}s`,
    nodes: item.nodes,
    groups: item.groups,
    rules: item.rules,
    updated: item.updatedAt ?? "-",
    error: item.lastError ?? "",
  }));
  console.log(
    formatTable(
      ["name", "enabled", "interval", "nodes", "groups", "rules", "updated", "error"],
      rows,
    ),
  );
  return 0;
}

async function updateSubscriptions(
  argv: string[],
  configPath: string | undefined,
): Promise<number> {
  const names: string[] = [];
  let json = false;
  for (const arg of argv) {
    if (arg === "--json") json = true;
    else if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);
    else names.push(arg);
  }
  const config = loadConfig({ configPath, resolveSecrets: "proxy" });
  const targetSubscriptions =
    names.length === 0
      ? enabledSubscriptions(config)
      : names.map((name) => {
          const found = config.proxy.subscriptions.find(
            (subscription) => subscription.name === name,
          );
          if (!found) throw new Error(`subscription not found: ${name}`);
          return found;
        });
  if (targetSubscriptions.length === 0) {
    throw new Error("no enabled subscriptions in phi.toml ([proxy.subscriptions.<name>])");
  }
  const results = [];
  for (const subscription of targetSubscriptions) {
    results.push(await updateProxySubscription(subscription));
  }
  if (json) {
    console.log(JSON.stringify(results, null, 2));
    return results.every((result) => result.ok) ? 0 : 1;
  }
  for (const result of results) {
    if (result.ok) {
      const status = result.updated ? "updated" : "unchanged";
      console.log(
        `${result.name}: ${status} nodes=${result.nodes} groups=${result.groups} rules=${result.rules}`,
      );
    } else {
      console.log(`${result.name}: failed: ${result.error ?? "unknown error"}`);
    }
    for (const warning of result.warnings.slice(0, 20)) {
      process.stderr.write(`${result.name}: warning: ${warning}\n`);
    }
    if (result.warnings.length > 20) {
      process.stderr.write(`${result.name}: ${result.warnings.length - 20} more warnings\n`);
    }
  }
  return results.every((result) => result.ok) ? 0 : 1;
}

export async function runProxySubscriptionCommand(
  argv: string[],
  configPath: string | undefined,
): Promise<number> {
  try {
    const [action, ...rest] = argv;
    if (!action) {
      throw new Error("usage: phi proxy subscription <add|list|update|remove> ...");
    }
    if (action === "add") return await addSubscription(rest, configPath);
    if (action === "remove") {
      if (rest.length !== 1) throw new Error("usage: phi proxy subscription remove NAME");
      return removeSubscription(rest[0], configPath);
    }
    if (action === "list") return listSubscriptions(rest, configPath);
    if (action === "update") return await updateSubscriptions(rest, configPath);
    throw new Error(
      `unknown subscription command: ${action} (expected add, list, update or remove)`,
    );
  } catch (error) {
    process.stderr.write(
      `phi proxy subscription: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

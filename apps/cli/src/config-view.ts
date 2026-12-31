import { loadConfig, type PhiConfig } from "@phi/shared";
import { colorEnabled, paint, type ColorStream } from "./format";
import { writeExport } from "./export";

export interface ConfigView {
  configPath: string;
  configExists: boolean;
  services: {
    mail: {
      enabled: boolean;
      listen: string;
      authToken: string | null;
    };
  };
  proxy: {
    final: string;
    inbound: {
      listen: string;
      mixedPort: number | null;
      socksPort: number | null;
      httpPort: number | null;
      allowLan: boolean;
      tun: boolean;
    } | null;
    nodes: Array<{
      name: string;
      type: string;
      server: string;
      port: number;
      method: string | null;
      network: string;
      tls: boolean;
      dialer: string | null;
      credentials: string | null;
    }>;
    groups: Array<{
      name: string;
      type: string;
      proxies: string[];
      url: string;
      interval: number;
    }>;
    rules: Array<{ type: string; values: string[]; outbound: string }>;
    ruleSets: Array<{
      name: string;
      url: string | null;
      path: string | null;
      format: string;
      behavior: string | null;
      interval: number;
      detour: string | null;
    }>;
    dns: {
      servers: string[];
      strategy: string | null;
      detour: string | null;
      leakProtection: boolean;
      fakeIp: {
        enabled: boolean;
        range: string | null;
        range6: string | null;
        filter: string[];
      } | null;
    } | null;
    subscriptions: Array<{
      name: string;
      url: string | null;
      enabled: boolean;
      refreshInterval: number;
      userAgent: string;
      importRules: boolean;
    }>;
    engines: Array<{
      name: string;
      binary: string;
      apiPort: number | null;
      apiSecret: string | null;
      configFile: string | null;
    }>;
  };
  backup: {
    dir: string;
    keep: number;
    targets: Array<{
      name: string;
      type: string;
      path: string | null;
      host: string | null;
      endpoint: string | null;
      bucket: string | null;
      region: string | null;
      prefix: string | null;
      credentials: string | null;
    }>;
  };
  mail: {
    databasePath: string;
    sources: Array<{
      name: string;
      type: string;
      country: string;
      phoneNumber: string;
      deviceId: string | null;
      simSlot: number | null;
      carrier: string | null;
      token: string;
    }>;
    accounts: Array<{
      name: string;
      type: string;
      host: string;
      port: number;
      tls: boolean;
      username: string;
      password: string;
      folderPrefix: string;
      folders: string[];
      pollIntervalSeconds: number;
    }>;
  };
}

export function configToView(config: PhiConfig): ConfigView {
  return {
    configPath: config.configPath,
    configExists: config.configExists,
    services: {
      mail: {
        enabled: config.mail.enabled,
        listen: `${config.mail.listen.host}:${config.mail.listen.port}`,
        authToken: config.mail.authTokenConfigured ? "[redacted]" : null,
      },
    },
    proxy: {
      final: config.proxy.final,
      inbound: config.proxy.inbound
        ? {
            listen: config.proxy.inbound.listen,
            mixedPort: config.proxy.inbound.mixedPort ?? null,
            socksPort: config.proxy.inbound.socksPort ?? null,
            httpPort: config.proxy.inbound.httpPort ?? null,
            allowLan: config.proxy.inbound.allowLan,
            tun: config.proxy.inbound.tun,
          }
        : null,
      nodes: config.proxy.nodes.map((node) => ({
        name: node.name,
        type: node.type,
        server: node.server,
        port: node.port,
        method: node.method ?? null,
        network: node.transport.type,
        tls: node.tls.enabled,
        dialer: node.dialer ?? null,
        credentials: node.password || node.uuid ? "[redacted]" : null,
      })),
      groups: config.proxy.groups.map((group) => ({
        name: group.name,
        type: group.type,
        proxies: group.proxies,
        url: group.url,
        interval: group.interval,
      })),
      rules: config.proxy.rules.map((rule) => ({
        type: rule.type,
        values: rule.values,
        outbound: rule.outbound,
      })),
      ruleSets: config.proxy.ruleSets.map((ruleSet) => ({
        name: ruleSet.name,
        url: ruleSet.url ?? null,
        path: ruleSet.path ?? null,
        format: ruleSet.format,
        behavior: ruleSet.behavior ?? null,
        interval: ruleSet.interval,
        detour: ruleSet.detour ?? null,
      })),
      dns: config.proxy.dns
        ? {
            servers: config.proxy.dns.servers,
            strategy: config.proxy.dns.strategy ?? null,
            detour: config.proxy.dns.detour ?? null,
            leakProtection: config.proxy.dns.leakProtection,
            fakeIp: config.proxy.dns.fakeIp
              ? {
                  enabled: config.proxy.dns.fakeIp.enabled,
                  range: config.proxy.dns.fakeIp.range ?? null,
                  range6: config.proxy.dns.fakeIp.range6 ?? null,
                  filter: config.proxy.dns.fakeIp.filter ?? [],
                }
              : null,
          }
        : null,
      subscriptions: config.proxy.subscriptions.map((subscription) => ({
        name: subscription.name,
        url: subscription.urlConfigured ? "[redacted]" : null,
        enabled: subscription.enabled,
        refreshInterval: subscription.refreshInterval,
        userAgent: subscription.userAgent,
        importRules: subscription.importRules,
      })),
      engines: config.proxy.engines.map((engine) => ({
        name: engine.name,
        binary: engine.binary,
        apiPort: engine.apiPort ?? null,
        apiSecret: engine.apiSecretConfigured ? "[redacted]" : null,
        configFile: engine.configFile ?? null,
      })),
    },
    backup: {
      dir: config.backup.dir,
      keep: config.backup.keep,
      targets: config.backup.targets.map((target) => ({
        name: target.name,
        type: target.type,
        path: target.path ?? null,
        host: target.host ?? null,
        endpoint: target.endpoint ?? null,
        bucket: target.bucket ?? null,
        region: target.region ?? null,
        prefix: target.prefix ?? null,
        credentials:
          target.type === "s3"
            ? target.accessKeyIdConfigured && target.secretAccessKeyConfigured
              ? "[redacted]"
              : null
            : null,
      })),
    },
    mail: {
      databasePath: config.mail.databasePath,
      sources: config.mail.sources.map((source) => ({
        name: source.name,
        type: source.type,
        country: source.country,
        phoneNumber: source.phoneNumber,
        deviceId: source.deviceId ?? null,
        simSlot: source.simSlot ?? null,
        carrier: source.carrier ?? null,
        token: "[redacted]",
      })),
      accounts: config.mail.accounts.map((account) => ({
        name: account.name,
        type: account.type,
        host: account.host,
        port: account.port,
        tls: account.tls,
        username: account.username,
        password: "[redacted]",
        folderPrefix: account.folderPrefix,
        folders: account.folders,
        pollIntervalSeconds: account.pollIntervalSeconds,
      })),
    },
  };
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "(not set)";
  if (Array.isArray(value)) return value.length > 0 ? value.join(", ") : "(none)";
  return String(value);
}

export function formatConfig(config: PhiConfig, color = false): string {
  const view = configToView(config);
  const heading = (text: string) => (color ? paint("1;33", text) : text);
  const key = (text: string) => (color ? paint("1;32", text) : text);
  const dim = (text: string) => (color ? paint("2", text) : text);
  const lines: string[] = [];
  const pairs = (indent: string, rows: Array<[string, unknown]>) => {
    const width = Math.max(...rows.map(([name]) => name.length), 0);
    for (const [name, value] of rows) {
      lines.push(`${indent}${key(name.padEnd(width))}  ${formatValue(value)}`);
    }
  };
  const sourceLabel = view.configExists ? dim("exists") : dim("missing");
  lines.push(`${heading("Config")} ${view.configPath} (${sourceLabel})`);
  lines.push("", heading("Services:"));
  pairs("  ", [
    ["mail.enabled", view.services.mail.enabled],
    ["mail.listen", view.services.mail.listen],
    ["mail.auth_token", view.services.mail.authToken ?? "(not configured)"],
  ]);
  lines.push("", heading("Proxy:"));
  pairs("  ", [["final", view.proxy.final]]);
  if (view.proxy.inbound) {
    pairs("  ", [
      ["listen", view.proxy.inbound.listen],
      ["mixed_port", view.proxy.inbound.mixedPort],
      ["socks_port", view.proxy.inbound.socksPort],
      ["http_port", view.proxy.inbound.httpPort],
      ["allow_lan", view.proxy.inbound.allowLan],
      ["tun", view.proxy.inbound.tun],
    ]);
  }
  if (view.proxy.nodes.length === 0) {
    lines.push(`  ${key("nodes")}  ${dim("(none)")}`);
  } else {
    lines.push(`  ${key("nodes")}:`);
    for (const node of view.proxy.nodes) {
      lines.push(`    ${key(node.name)}`);
      pairs("      ", [
        ["type", node.type],
        ["server", `${node.server}:${node.port}`],
        ["method", node.method],
        ["network", node.network],
        ["tls", node.tls],
        ...(node.dialer ? ([["dialer", node.dialer]] as Array<[string, unknown]>) : []),
        ["credentials", node.credentials],
      ]);
    }
  }
  if (view.proxy.groups.length === 0) {
    lines.push(`  ${key("groups")}  ${dim("(none)")}`);
  } else {
    lines.push(`  ${key("groups")}:`);
    for (const group of view.proxy.groups) {
      lines.push(`    ${key(group.name)}  ${group.type} proxies=${formatValue(group.proxies)}`);
    }
  }
  if (view.proxy.rules.length === 0) {
    lines.push(`  ${key("rules")}  ${dim("(none)")}`);
  } else {
    lines.push(`  ${key("rules")}:`);
    for (const rule of view.proxy.rules) {
      lines.push(`    ${rule.type}(${rule.values.join(", ")}) -> ${rule.outbound}`);
    }
  }
  if (view.proxy.dns) {
    lines.push(`  ${key("dns")}:`);
    pairs("      ", [
      ["servers", view.proxy.dns.servers],
      ["strategy", view.proxy.dns.strategy],
      ["detour", view.proxy.dns.detour],
      ["leak_protection", view.proxy.dns.leakProtection],
      ["fake_ip", view.proxy.dns.fakeIp?.enabled ?? false],
      ...(view.proxy.dns.fakeIp
        ? ([
            ["fake_ip_range", view.proxy.dns.fakeIp.range],
            ["fake_ip_range6", view.proxy.dns.fakeIp.range6],
            ["fake_ip_filter", view.proxy.dns.fakeIp.filter],
          ] as Array<[string, unknown]>)
        : []),
    ]);
  }
  if (view.proxy.ruleSets.length > 0) {
    lines.push(`  ${key("rule_sets")}:`);
    for (const ruleSet of view.proxy.ruleSets) {
      lines.push(`    ${key(ruleSet.name)}`);
      pairs("      ", [
        ["url", ruleSet.url],
        ["path", ruleSet.path],
        ["format", ruleSet.format],
        ["behavior", ruleSet.behavior],
        ["interval", ruleSet.interval],
        ["detour", ruleSet.detour],
      ]);
    }
  }
  if (view.proxy.subscriptions.length > 0) {
    lines.push(`  ${key("subscriptions")}:`);
    for (const subscription of view.proxy.subscriptions) {
      lines.push(`    ${key(subscription.name)}`);
      pairs("      ", [
        ["url", subscription.url],
        ["enabled", subscription.enabled],
        ["refresh_interval", subscription.refreshInterval],
        ["user_agent", subscription.userAgent],
        ["import_rules", subscription.importRules],
      ]);
    }
  }
  if (view.proxy.engines.length === 0) {
    lines.push(`  ${key("engines")}  ${dim("(none)")}`);
  } else {
    lines.push(`  ${key("engines")}:`);
    for (const engine of view.proxy.engines) {
      lines.push(`    ${key(engine.name)}`);
      pairs("      ", [
        ["binary", engine.binary],
        ["api_port", engine.apiPort],
        ["api_secret", engine.apiSecret],
        ...(engine.configFile
          ? ([["config_file", engine.configFile]] as Array<[string, unknown]>)
          : []),
      ]);
    }
  }
  lines.push("", heading("Backup:"));
  pairs("  ", [
    ["dir", view.backup.dir],
    ["keep", view.backup.keep],
  ]);
  if (view.backup.targets.length === 0) {
    lines.push(`  ${key("targets")}  ${dim("(none)")}`);
  } else {
    lines.push(`  ${key("targets")}:`);
    for (const target of view.backup.targets) {
      lines.push(`    ${key(target.name)}`);
      const rows: Array<[string, unknown]> = [["type", target.type]];
      if (target.path) rows.push(["path", target.path]);
      if (target.host) rows.push(["host", target.host]);
      if (target.endpoint) rows.push(["endpoint", target.endpoint]);
      if (target.bucket) rows.push(["bucket", target.bucket]);
      if (target.region) rows.push(["region", target.region]);
      if (target.prefix) rows.push(["prefix", target.prefix]);
      if (target.credentials) rows.push(["credentials", target.credentials]);
      pairs("      ", rows);
    }
  }
  lines.push("", heading("Mail:"));
  pairs("  ", [["database", view.mail.databasePath]]);
  if (view.mail.sources.length === 0) {
    lines.push(`  ${key("sources")}  ${dim("(none)")}`);
  } else {
    lines.push(`  ${key("sources")}:`);
    for (const source of view.mail.sources) {
      lines.push(`    ${key(source.name)}`);
      pairs("      ", [
        ["type", source.type],
        ["country", source.country],
        ["phone_number", source.phoneNumber],
        ["device_id", source.deviceId],
        ["sim_slot", source.simSlot],
        ["carrier", source.carrier],
        ["token", source.token],
      ]);
    }
  }
  if (view.mail.accounts.length === 0) {
    lines.push(`  ${key("accounts")}  ${dim("(none)")}`);
  } else {
    lines.push(`  ${key("accounts")}:`);
    for (const account of view.mail.accounts) {
      lines.push(`    ${key(account.name)}`);
      pairs("      ", [
        ["type", account.type],
        ["host", account.host],
        ["port", account.port],
        ["tls", account.tls],
        ["username", account.username],
        ["password", account.password],
        ["folder_prefix", account.folderPrefix],
        ["folders", account.folders],
        ["poll_interval_seconds", account.pollIntervalSeconds],
      ]);
    }
  }
  return lines.join("\n");
}

export function runConfigCommand(argv: string[], configPath: string | undefined): number {
  let json = false;
  let output: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--json") json = true;
    else if (arg === "--output") {
      const next = argv[index + 1];
      if (!next) throw new Error("--output requires a value");
      output = next;
      index += 1;
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else throw new Error(`unknown option: ${arg}`);
  }
  const config = loadConfig({ configPath, resolveSecrets: false });
  if (json || (output && output.toLowerCase().endsWith(".json"))) {
    writeExport(JSON.stringify(configToView(config), null, 2), output);
  } else {
    writeExport(formatConfig(config, colorEnabled(process.stdout as ColorStream)), output);
  }
  return 0;
}

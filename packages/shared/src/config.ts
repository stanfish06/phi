import { readFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Schema } from "effect";
import type { CountryCode } from "libphonenumber-js";
import { normalizeCountry, parseE164PhoneNumber } from "./phone";
import { loadDotEnvFile } from "./dotenv";
import type {
  ProxyConfig,
  ProxyEngineConfig,
  ProxyEngineName,
  ProxyGroupConfig,
  ProxyGroupType,
  ProxyInboundConfig,
  ProxyNodeConfig,
  ProxyNodeType,
  ProxyRuleConfig,
  ProxyRuleType,
} from "./proxy";

const SourceSchema = Schema.Struct({
  type: Schema.optional(Schema.Literals(["webhook"])),
  country: Schema.String,
  phone_number: Schema.String,
  device_id: Schema.optional(Schema.String),
  sim_slot: Schema.optional(Schema.Number),
  carrier: Schema.optional(Schema.String),
  token_env: Schema.optional(Schema.String),
  token_file: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
});

const ServicesSchema = Schema.Struct({
  mail: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean),
      listen: Schema.optional(Schema.String),
      auth_token_env: Schema.optional(Schema.String),
      auth_token_file: Schema.optional(Schema.String),
    }),
  ),
});

const ImapAccountSchema = Schema.Struct({
  type: Schema.optional(Schema.Literals(["imap"])),
  host: Schema.String,
  port: Schema.optional(Schema.Number),
  tls: Schema.optional(Schema.Boolean),
  username: Schema.String,
  password_env: Schema.optional(Schema.String),
  password_file: Schema.optional(Schema.String),
  folder_prefix: Schema.optional(Schema.String),
  maildir: Schema.optional(Schema.String),
  folders: Schema.optional(Schema.Array(Schema.String)),
  poll_interval_seconds: Schema.optional(Schema.Number),
  enabled: Schema.optional(Schema.Boolean),
});

const MailSchema = Schema.Struct({
  database: Schema.optional(Schema.String),
  sources: Schema.optional(Schema.Record(Schema.String, SourceSchema)),
  accounts: Schema.optional(Schema.Record(Schema.String, ImapAccountSchema)),
});

const BackupTargetSchema = Schema.Struct({
  type: Schema.Literals(["local", "ssh", "s3"]),
  path: Schema.optional(Schema.String),
  host: Schema.optional(Schema.String),
  endpoint: Schema.optional(Schema.String),
  bucket: Schema.optional(Schema.String),
  region: Schema.optional(Schema.String),
  prefix: Schema.optional(Schema.String),
  access_key_id_env: Schema.optional(Schema.String),
  access_key_id_file: Schema.optional(Schema.String),
  secret_access_key_env: Schema.optional(Schema.String),
  secret_access_key_file: Schema.optional(Schema.String),
});

const BackupSchema = Schema.Struct({
  dir: Schema.optional(Schema.String),
  keep: Schema.optional(Schema.Number),
  targets: Schema.optional(Schema.Record(Schema.String, BackupTargetSchema)),
});

const ProxyNodeSchema = Schema.Struct({
  type: Schema.Literals(["socks", "http", "shadowsocks", "vmess", "vless", "trojan", "wireguard"]),
  server: Schema.String,
  port: Schema.Number,
  username: Schema.optional(Schema.String),
  password_env: Schema.optional(Schema.String),
  password_file: Schema.optional(Schema.String),
  method: Schema.optional(Schema.String),
  uuid_env: Schema.optional(Schema.String),
  uuid_file: Schema.optional(Schema.String),
  alter_id: Schema.optional(Schema.Number),
  security: Schema.optional(Schema.String),
  flow: Schema.optional(Schema.String),
  sni: Schema.optional(Schema.String),
  network: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  tls: Schema.optional(Schema.Boolean),
  skip_cert_verify: Schema.optional(Schema.Boolean),
  private_key_env: Schema.optional(Schema.String),
  private_key_file: Schema.optional(Schema.String),
  peer_public_key_env: Schema.optional(Schema.String),
  peer_public_key_file: Schema.optional(Schema.String),
  pre_shared_key_env: Schema.optional(Schema.String),
  pre_shared_key_file: Schema.optional(Schema.String),
  addresses: Schema.optional(Schema.Array(Schema.String)),
  mtu: Schema.optional(Schema.Number),
  reserved: Schema.optional(Schema.Array(Schema.Number)),
});

const ProxyInboundSchema = Schema.Struct({
  listen: Schema.optional(Schema.String),
  mixed_port: Schema.optional(Schema.Number),
  socks_port: Schema.optional(Schema.Number),
  http_port: Schema.optional(Schema.Number),
  allow_lan: Schema.optional(Schema.Boolean),
  tun: Schema.optional(Schema.Boolean),
});

const ProxyGroupSchema = Schema.Struct({
  type: Schema.Literals(["select", "url-test", "fallback"]),
  proxies: Schema.Array(Schema.String),
  url: Schema.optional(Schema.String),
  interval: Schema.optional(Schema.Number),
  tolerance: Schema.optional(Schema.Number),
});

const ProxyRuleSchema = Schema.Struct({
  type: Schema.Literals(["domain", "domain_suffix", "ip_cidr"]),
  values: Schema.Array(Schema.String),
  outbound: Schema.String,
});

const ProxyEngineSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  binary: Schema.optional(Schema.String),
  api_port: Schema.optional(Schema.Number),
  api_secret_env: Schema.optional(Schema.String),
  api_secret_file: Schema.optional(Schema.String),
  config_file: Schema.optional(Schema.String),
});

const ProxySchema = Schema.Struct({
  final: Schema.optional(Schema.String),
  inbound: Schema.optional(ProxyInboundSchema),
  nodes: Schema.optional(Schema.Record(Schema.String, ProxyNodeSchema)),
  groups: Schema.optional(Schema.Record(Schema.String, ProxyGroupSchema)),
  rules: Schema.optional(Schema.Array(ProxyRuleSchema)),
  engines: Schema.optional(Schema.Record(Schema.String, ProxyEngineSchema)),
});

const RawConfigSchema = Schema.Struct({
  services: Schema.optional(ServicesSchema),
  mail: Schema.optional(MailSchema),
  backup: Schema.optional(BackupSchema),
  proxy: Schema.optional(ProxySchema),
});

export type PhoneSourceType = "webhook";

export interface PhoneSourceConfig {
  name: string;
  type: PhoneSourceType;
  country: CountryCode;
  phoneNumber: string;
  deviceId?: string;
  simSlot?: number;
  carrier?: string;
  token: string;
}

export interface MailListen {
  host: string;
  port: number;
}

export interface ImapAccountConfig {
  name: string;
  type: "imap";
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string;
  folderPrefix: string;
  folders: string[];
  pollIntervalSeconds: number;
}

export interface MailConfig {
  enabled: boolean;
  listen: MailListen;
  authToken?: string;
  authTokenConfigured: boolean;
  databasePath: string;
  sources: PhoneSourceConfig[];
  accounts: ImapAccountConfig[];
}

export interface BackupTargetConfig {
  name: string;
  type: "local" | "ssh" | "s3";
  path?: string;
  host?: string;
  endpoint?: string;
  bucket?: string;
  region?: string;
  prefix?: string;
  accessKeyId?: string;
  accessKeyIdConfigured: boolean;
  secretAccessKey?: string;
  secretAccessKeyConfigured: boolean;
}

export interface BackupConfig {
  dir: string;
  keep: number;
  targets: BackupTargetConfig[];
}

export interface PhiConfig {
  configPath: string;
  configExists: boolean;
  mail: MailConfig;
  backup: BackupConfig;
  proxy: ProxyConfig;
}

export interface PhiPaths {
  configDir: string;
  configPath: string;
  dataDir: string;
  databasePath: string;
  stateDir: string;
  mailPidPath: string;
  mailLogPath: string;
}

export interface LoadConfigOptions {
  configPath?: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
  resolveSecrets?: boolean | "accounts" | "backup" | "proxy";
}

export function getPhiPaths(env: Record<string, string | undefined> = process.env): PhiPaths {
  const home = env.HOME || homedir();
  const configRoot = env.XDG_CONFIG_HOME || path.join(home, ".config");
  const dataRoot = env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const stateRoot = env.XDG_STATE_HOME || path.join(home, ".local", "state");
  const configDir = path.join(configRoot, "phi");
  const dataDir = path.join(dataRoot, "phi");
  const stateDir = path.join(stateRoot, "phi");
  return {
    configDir,
    configPath: path.join(configDir, "phi.toml"),
    dataDir,
    databasePath: path.join(dataDir, "phi.db"),
    stateDir,
    mailPidPath: path.join(stateDir, "mail.pid"),
    mailLogPath: path.join(stateDir, "mail.log"),
  };
}

function expandHome(filePath: string): string {
  if (filePath === "~") return homedir();
  if (filePath.startsWith("~/")) return path.join(homedir(), filePath.slice(2));
  return filePath;
}

export function parseListenAddress(value: string): MailListen {
  const trimmed = value.trim();
  if (trimmed.startsWith("[")) {
    const match = /^\[([^\]]+)\]:(\d+)$/.exec(trimmed);
    if (!match) throw new Error(`invalid listen address: ${value}`);
    return { host: match[1] as string, port: parsePort(match[2] as string, value) };
  }
  const index = trimmed.lastIndexOf(":");
  if (index <= 0) throw new Error(`invalid listen address: ${value}`);
  const host = trimmed.slice(0, index);
  const port = trimmed.slice(index + 1);
  return { host, port: parsePort(port, value) };
}

function parsePort(value: string, source: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid port in listen address: ${source}`);
  }
  return port;
}

export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function resolveSecretRef(
  label: string,
  envName: string | undefined,
  fileName: string | undefined,
  env: Record<string, string | undefined>,
  baseDir: string,
  required: boolean,
): string | undefined {
  if (envName && fileName) {
    throw new Error(`${label}: set only one of ${label}_env and ${label}_file`);
  }
  if (!envName && !fileName) {
    if (required) {
      throw new Error(`${label}: set ${label}_env or ${label}_file`);
    }
    return undefined;
  }
  let value: string | undefined;
  if (envName) {
    value = env[envName];
    if (!value) {
      throw new Error(`${label}: environment variable ${envName} is empty or unset`);
    }
  } else if (fileName) {
    const filePath = path.resolve(baseDir, expandHome(fileName));
    if (!existsSync(filePath)) {
      throw new Error(`${label}: secret file ${filePath} does not exist`);
    }
    value = readFileSync(filePath, "utf8").trim();
    if (!value) {
      throw new Error(`${label}: secret file ${filePath} is empty`);
    }
  }
  return value;
}

export function decodeRawConfig(raw: unknown): Schema.Schema.Type<typeof RawConfigSchema> {
  try {
    return Schema.decodeUnknownSync(RawConfigSchema)(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`invalid phi.toml: ${message}`);
  }
}

export function loadConfig(options: LoadConfigOptions = {}): PhiConfig {
  const processEnv = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const defaults = getPhiPaths(processEnv);
  const selectedPath = options.configPath ?? processEnv.PHI_CONFIG ?? defaults.configPath;
  const configPath = path.resolve(cwd, expandHome(selectedPath));
  const configExists = existsSync(configPath) && statSync(configPath).isFile();
  const raw: unknown = configExists ? Bun.TOML.parse(readFileSync(configPath, "utf8")) : {};
  const parsed = decodeRawConfig(raw);
  const baseDir = path.dirname(configPath);
  const env: Record<string, string | undefined> = { ...loadDotEnvFile(path.join(baseDir, ".env")) };
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined) env[key] = value;
  }

  const mailService = parsed.services?.mail;
  const listen = parseListenAddress(mailService?.listen ?? "127.0.0.1:8787");
  const secretMode = options.resolveSecrets ?? true;
  const resolveAll = secretMode === true;
  const resolveAccounts = secretMode === true || secretMode === "accounts";
  const resolveBackup = secretMode === true || secretMode === "backup";
  const resolveProxy = secretMode === true || secretMode === "proxy";
  const authToken = resolveAll
    ? resolveSecretRef(
        "services.mail.auth_token",
        mailService?.auth_token_env,
        mailService?.auth_token_file,
        env,
        baseDir,
        false,
      )
    : undefined;
  if (resolveAll && !isLoopbackHost(listen.host) && !authToken) {
    throw new Error(
      "services.mail.listen is not loopback; set services.mail.auth_token_env or services.mail.auth_token_file",
    );
  }

  const rawDatabase = parsed.mail?.database;
  const databasePath = rawDatabase
    ? path.resolve(baseDir, expandHome(rawDatabase))
    : defaults.databasePath;

  const sources: PhoneSourceConfig[] = [];
  for (const [name, source] of Object.entries(parsed.mail?.sources ?? {})) {
    if (source.enabled === false) continue;
    let country: CountryCode;
    let phoneNumber: string;
    try {
      country = normalizeCountry(source.country);
    } catch (error) {
      throw new Error(
        `mail.sources.${name}.country: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      phoneNumber = parseE164PhoneNumber(source.phone_number);
    } catch (error) {
      throw new Error(
        `mail.sources.${name}.phone_number: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const token = resolveAll
      ? (resolveSecretRef(
          `mail.sources.${name}.token`,
          source.token_env,
          source.token_file,
          env,
          baseDir,
          true,
        ) as string)
      : "";
    sources.push({
      name,
      type: source.type ?? "webhook",
      country,
      phoneNumber,
      deviceId: source.device_id,
      simSlot: source.sim_slot,
      carrier: source.carrier,
      token,
    });
  }

  const accounts: ImapAccountConfig[] = [];
  for (const [name, account] of Object.entries(parsed.mail?.accounts ?? {})) {
    if (account.enabled === false) continue;
    const host = account.host.trim();
    if (!host) throw new Error(`mail.accounts.${name}.host must not be empty`);
    const username = account.username.trim();
    if (!username) throw new Error(`mail.accounts.${name}.username must not be empty`);
    const port = account.port ?? 993;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`mail.accounts.${name}.port must be an integer between 1 and 65535`);
    }
    if (!account.password_env && !account.password_file) {
      throw new Error(`mail.accounts.${name}: set password_env or password_file`);
    }
    if (account.password_env && account.password_file) {
      throw new Error(`mail.accounts.${name}: set only one of password_env and password_file`);
    }
    const password = resolveAccounts
      ? (resolveSecretRef(
          `mail.accounts.${name}.password`,
          account.password_env,
          account.password_file,
          env,
          baseDir,
          true,
        ) as string)
      : "";
    const rawPrefix = (account.folder_prefix ?? account.maildir ?? name).trim();
    if (!rawPrefix) throw new Error(`mail.accounts.${name}.folder_prefix must not be empty`);
    if (path.isAbsolute(rawPrefix) || rawPrefix.startsWith("~")) {
      throw new Error(`mail.accounts.${name}.folder_prefix must be a relative folder prefix`);
    }
    const normalizedPrefix = path.posix.normalize(rawPrefix.replaceAll("\\", "/"));
    if (
      normalizedPrefix === "." ||
      normalizedPrefix === ".." ||
      normalizedPrefix.startsWith("../")
    ) {
      throw new Error(`mail.accounts.${name}.folder_prefix must stay inside the folder namespace`);
    }
    const rawFolders = account.folders ?? ["INBOX"];
    if (rawFolders.length === 0) {
      throw new Error(`mail.accounts.${name}.folders must not be empty`);
    }
    const folders: string[] = [];
    for (const folder of rawFolders) {
      const trimmed = folder.trim();
      if (!trimmed) throw new Error(`mail.accounts.${name}.folders contains an empty folder name`);
      if (!folders.includes(trimmed)) folders.push(trimmed);
    }
    const pollIntervalSeconds = account.poll_interval_seconds ?? 60;
    if (
      !Number.isInteger(pollIntervalSeconds) ||
      pollIntervalSeconds < 5 ||
      pollIntervalSeconds > 86400
    ) {
      throw new Error(
        `mail.accounts.${name}.poll_interval_seconds must be an integer between 5 and 86400`,
      );
    }
    accounts.push({
      name,
      type: "imap",
      host,
      port,
      tls: account.tls ?? true,
      username,
      password,
      folderPrefix: normalizedPrefix,
      folders,
      pollIntervalSeconds,
    });
  }

  const defaultBackupDir = path.join(defaults.dataDir, "backups");
  const rawBackupDir = parsed.backup?.dir;
  const backupDir = rawBackupDir
    ? path.resolve(baseDir, expandHome(rawBackupDir))
    : defaultBackupDir;
  const backupKeep = parsed.backup?.keep ?? 14;
  if (!Number.isInteger(backupKeep) || backupKeep < 1) {
    throw new Error("backup.keep must be a positive integer");
  }
  const backupTargets: BackupTargetConfig[] = [];
  for (const [name, target] of Object.entries(parsed.backup?.targets ?? {})) {
    const resolveTargetSecret = (field: "access_key_id" | "secret_access_key") => {
      const envName = target[`${field}_env` as "access_key_id_env" | "secret_access_key_env"];
      const fileName = target[`${field}_file` as "access_key_id_file" | "secret_access_key_file"];
      if (envName && fileName) {
        throw new Error(`backup.targets.${name}: set only one of ${field}_env and ${field}_file`);
      }
      const configured = Boolean(envName || fileName);
      const value = resolveBackup
        ? resolveSecretRef(
            `backup.targets.${name}.${field}`,
            envName,
            fileName,
            env,
            baseDir,
            false,
          )
        : undefined;
      return { value, configured };
    };
    if (target.type === "local") {
      if (!target.path?.trim()) throw new Error(`backup.targets.${name}.path is required`);
      backupTargets.push({
        name,
        type: "local",
        path: path.resolve(baseDir, expandHome(target.path.trim())),
        accessKeyIdConfigured: false,
        secretAccessKeyConfigured: false,
      });
    } else if (target.type === "ssh") {
      if (!target.host?.trim()) throw new Error(`backup.targets.${name}.host is required`);
      if (!target.path?.trim()) throw new Error(`backup.targets.${name}.path is required`);
      backupTargets.push({
        name,
        type: "ssh",
        host: target.host.trim(),
        path: target.path.trim(),
        accessKeyIdConfigured: false,
        secretAccessKeyConfigured: false,
      });
    } else {
      if (!target.endpoint?.trim()) throw new Error(`backup.targets.${name}.endpoint is required`);
      if (!target.bucket?.trim()) throw new Error(`backup.targets.${name}.bucket is required`);
      const access = resolveTargetSecret("access_key_id");
      const secret = resolveTargetSecret("secret_access_key");
      if (!access.configured || !secret.configured) {
        throw new Error(
          `backup.targets.${name}: set access_key_id_env/file and secret_access_key_env/file`,
        );
      }
      backupTargets.push({
        name,
        type: "s3",
        endpoint: target.endpoint.trim().replace(/\/+$/, ""),
        bucket: target.bucket.trim(),
        region: target.region?.trim() || "auto",
        prefix: target.prefix?.trim() ?? "",
        accessKeyId: access.value,
        accessKeyIdConfigured: access.configured,
        secretAccessKey: secret.value,
        secretAccessKeyConfigured: secret.configured,
      });
    }
  }

  const proxyInbound: ProxyInboundConfig | undefined = parsed.proxy?.inbound
    ? {
        listen: (parsed.proxy.inbound.listen ?? "127.0.0.1").trim(),
        mixedPort: parsed.proxy.inbound.mixed_port,
        socksPort: parsed.proxy.inbound.socks_port,
        httpPort: parsed.proxy.inbound.http_port,
        allowLan: parsed.proxy.inbound.allow_lan ?? false,
        tun: parsed.proxy.inbound.tun ?? false,
      }
    : undefined;
  if (proxyInbound) {
    if (!proxyInbound.listen) throw new Error("proxy.inbound.listen must not be empty");
    for (const [key, value] of [
      ["mixed_port", proxyInbound.mixedPort],
      ["socks_port", proxyInbound.socksPort],
      ["http_port", proxyInbound.httpPort],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 65535)) {
        throw new Error(`proxy.inbound.${key} must be an integer between 1 and 65535`);
      }
    }
  }
  const resolveProxySecret = (
    label: string,
    envName: string | undefined,
    fileName: string | undefined,
    required: boolean,
  ): string | undefined => {
    if (envName && fileName) {
      throw new Error(`${label}: set only one of ${label.split(".").pop()}_env and _file`);
    }
    if (!envName && !fileName) {
      if (required) throw new Error(`${label}: set ${label}_env or ${label}_file`);
      return undefined;
    }
    return resolveProxy
      ? resolveSecretRef(label, envName, fileName, env, baseDir, required)
      : undefined;
  };
  const proxyNodes: ProxyNodeConfig[] = [];
  for (const [name, node] of Object.entries(parsed.proxy?.nodes ?? {})) {
    const type = node.type as ProxyNodeType;
    const server = node.server.trim();
    if (!server) throw new Error(`proxy.nodes.${name}.server must not be empty`);
    if (!Number.isInteger(node.port) || node.port < 1 || node.port > 65535) {
      throw new Error(`proxy.nodes.${name}.port must be an integer between 1 and 65535`);
    }
    const requiresPassword = type === "shadowsocks" || type === "trojan";
    const requiresUuid = type === "vmess" || type === "vless";
    const wireguardOnlyField =
      node.username ||
      node.password_env ||
      node.password_file ||
      node.method ||
      node.uuid_env ||
      node.uuid_file ||
      node.alter_id !== undefined ||
      node.security ||
      node.flow ||
      node.sni ||
      node.network ||
      node.path ||
      node.tls !== undefined ||
      node.skip_cert_verify !== undefined;
    if (type === "wireguard" && wireguardOnlyField) {
      throw new Error(
        `proxy.nodes.${name}: wireguard only supports server/port, keys, addresses, mtu and reserved`,
      );
    }
    if (type !== "wireguard") {
      const wireguardOnlyConfig =
        node.private_key_env ||
        node.private_key_file ||
        node.peer_public_key_env ||
        node.peer_public_key_file ||
        node.pre_shared_key_env ||
        node.pre_shared_key_file ||
        node.addresses !== undefined ||
        node.mtu !== undefined ||
        node.reserved !== undefined;
      if (wireguardOnlyConfig) {
        throw new Error(`proxy.nodes.${name}: wireguard fields are only valid for type wireguard`);
      }
    }
    if (node.uuid_env || node.uuid_file) {
      if (!requiresUuid) {
        throw new Error(`proxy.nodes.${name}.uuid is only valid for vmess/vless`);
      }
    }
    if (
      (node.method || node.password_env || node.password_file) &&
      type !== "shadowsocks" &&
      type !== "trojan" &&
      type !== "socks" &&
      type !== "http"
    ) {
      throw new Error(`proxy.nodes.${name}: unsupported node fields for type ${type}`);
    }
    if (node.method && type !== "shadowsocks") {
      throw new Error(`proxy.nodes.${name}.method is only valid for shadowsocks`);
    }
    if (type === "shadowsocks" && !node.method?.trim()) {
      throw new Error(`proxy.nodes.${name}.method is required for shadowsocks`);
    }
    if ((node.alter_id !== undefined || node.security || node.flow) && !requiresUuid) {
      throw new Error(`proxy.nodes.${name}: alter_id/security/flow are only valid for vmess/vless`);
    }
    if (node.flow && type !== "vless") {
      throw new Error(`proxy.nodes.${name}.flow is only valid for vless`);
    }
    const network = (node.network ?? "tcp").trim().toLowerCase();
    if (!["tcp", "ws", "grpc"].includes(network)) {
      throw new Error(`proxy.nodes.${name}.network must be tcp, ws or grpc`);
    }
    if (node.path && network === "tcp") {
      throw new Error(`proxy.nodes.${name}.path requires network ws or grpc`);
    }
    const password = resolveProxySecret(
      `proxy.nodes.${name}.password`,
      node.password_env,
      node.password_file,
      requiresPassword,
    );
    const uuid = resolveProxySecret(
      `proxy.nodes.${name}.uuid`,
      node.uuid_env,
      node.uuid_file,
      requiresUuid,
    );
    const privateKey = resolveProxySecret(
      `proxy.nodes.${name}.private_key`,
      node.private_key_env,
      node.private_key_file,
      type === "wireguard",
    );
    const peerPublicKey = resolveProxySecret(
      `proxy.nodes.${name}.peer_public_key`,
      node.peer_public_key_env,
      node.peer_public_key_file,
      type === "wireguard",
    );
    const preSharedKey = resolveProxySecret(
      `proxy.nodes.${name}.pre_shared_key`,
      node.pre_shared_key_env,
      node.pre_shared_key_file,
      false,
    );
    const addresses = (node.addresses ?? []).map((value) => value.trim()).filter(Boolean);
    if (type === "wireguard" && addresses.length === 0) {
      throw new Error(`proxy.nodes.${name}.addresses must contain at least one CIDR for wireguard`);
    }
    if (
      node.mtu !== undefined &&
      (!Number.isInteger(node.mtu) || node.mtu < 576 || node.mtu > 65535)
    ) {
      throw new Error(`proxy.nodes.${name}.mtu must be an integer between 576 and 65535`);
    }
    if (
      node.reserved !== undefined &&
      (node.reserved.length !== 3 ||
        node.reserved.some((value) => !Number.isInteger(value) || value < 0 || value > 255))
    ) {
      throw new Error(`proxy.nodes.${name}.reserved must contain three bytes (0..255)`);
    }
    proxyNodes.push({
      name,
      type,
      server,
      port: node.port,
      username: node.username?.trim() || undefined,
      password,
      method: node.method?.trim() || undefined,
      uuid,
      alterId: node.alter_id ?? 0,
      security: node.security ?? "auto",
      flow: node.flow?.trim() || undefined,
      sni: node.sni?.trim() || undefined,
      network,
      path: node.path?.trim() || undefined,
      tls: node.tls ?? false,
      skipCertVerify: node.skip_cert_verify ?? false,
      privateKey,
      peerPublicKey,
      preSharedKey,
      addresses,
      mtu: node.mtu,
      reserved: node.reserved ? [...node.reserved] : undefined,
    });
  }
  const proxyGroups: ProxyGroupConfig[] = [];
  for (const [name, group] of Object.entries(parsed.proxy?.groups ?? {})) {
    if (!name.trim()) throw new Error("proxy group name must not be empty");
    if (group.proxies.length === 0) {
      throw new Error(`proxy.groups.${name}.proxies must not be empty`);
    }
    const interval = group.interval ?? 300;
    if (!Number.isInteger(interval) || interval < 1) {
      throw new Error(`proxy.groups.${name}.interval must be a positive integer`);
    }
    proxyGroups.push({
      name,
      type: group.type as ProxyGroupType,
      proxies: group.proxies.map((item) => item.trim()).filter(Boolean),
      url: group.url?.trim() || "http://www.gstatic.com/generate_204",
      interval,
      tolerance: group.tolerance,
    });
  }
  const nodeNames = new Set(proxyNodes.map((node) => node.name));
  const groupNames = new Set(proxyGroups.map((group) => group.name));
  for (const name of nodeNames) {
    if (name === "direct" || name === "DIRECT") {
      throw new Error(`proxy node name ${name} is reserved`);
    }
  }
  for (const name of groupNames) {
    if (name === "direct" || name === "DIRECT" || nodeNames.has(name)) {
      throw new Error(`proxy group name ${name} conflicts with another outbound`);
    }
  }
  const outbounds = new Set([...nodeNames, ...groupNames, "direct"]);
  for (const group of proxyGroups) {
    for (const member of group.proxies) {
      if (!outbounds.has(member)) {
        throw new Error(`proxy.groups.${group.name} references unknown outbound: ${member}`);
      }
      if (member === group.name) {
        throw new Error(`proxy.groups.${group.name} cannot reference itself`);
      }
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const groupByName = new Map(proxyGroups.map((group) => [group.name, group]));
  const visitGroup = (name: string): void => {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Error(`proxy group cycle detected at ${name}`);
    visiting.add(name);
    const group = groupByName.get(name);
    if (group) {
      for (const member of group.proxies) {
        if (groupByName.has(member)) visitGroup(member);
      }
    }
    visiting.delete(name);
    visited.add(name);
  };
  for (const group of proxyGroups) visitGroup(group.name);
  const proxyRules: ProxyRuleConfig[] = [];
  for (const [index, rule] of (parsed.proxy?.rules ?? []).entries()) {
    const values = rule.values.map((value) => value.trim()).filter(Boolean);
    if (values.length === 0) {
      throw new Error(`proxy.rules[${index}].values must not be empty`);
    }
    if (!outbounds.has(rule.outbound)) {
      throw new Error(`proxy.rules[${index}] references unknown outbound: ${rule.outbound}`);
    }
    proxyRules.push({
      type: rule.type as ProxyRuleType,
      values,
      outbound: rule.outbound,
    });
  }
  const defaultFinal = proxyGroups[0]?.name ?? proxyNodes[0]?.name ?? "direct";
  const proxyFinal = parsed.proxy?.final?.trim() || defaultFinal;
  if (!outbounds.has(proxyFinal)) {
    throw new Error(`proxy.final references unknown outbound: ${proxyFinal}`);
  }
  const proxyEngines: ProxyEngineConfig[] = [];
  const defaultBinaries: Record<ProxyEngineName, string> = {
    singbox: "sing-box",
    clash: "mihomo",
    xray: "xray",
    dae: "dae",
    openvpn: "openvpn",
  };
  for (const [name, engine] of Object.entries(parsed.proxy?.engines ?? {})) {
    if (!Object.hasOwn(defaultBinaries, name)) {
      throw new Error(
        `proxy.engines.${name}: unknown engine (expected singbox, clash, xray or dae)`,
      );
    }
    if (engine.enabled === false) continue;
    const engineName = name as ProxyEngineName;
    if (engine.api_port !== undefined) {
      if (!Number.isInteger(engine.api_port) || engine.api_port < 1 || engine.api_port > 65535) {
        throw new Error(`proxy.engines.${name}.api_port must be an integer between 1 and 65535`);
      }
      if (engineName === "xray" || engineName === "dae" || engineName === "openvpn") {
        throw new Error(`proxy.engines.${name}.api_port is not supported for ${engineName}`);
      }
    }
    let proxyEngineConfigFile: string | undefined;
    if (engineName === "openvpn") {
      const rawConfigFile = engine.config_file?.trim();
      if (!rawConfigFile) {
        throw new Error(`proxy.engines.${name}.config_file is required for openvpn`);
      }
      const configFile = path.resolve(baseDir, expandHome(rawConfigFile));
      if (!existsSync(configFile) || !statSync(configFile).isFile()) {
        throw new Error(`proxy.engines.${name}.config_file not found: ${configFile}`);
      }
      proxyEngineConfigFile = configFile;
    } else if (engine.config_file !== undefined) {
      throw new Error(`proxy.engines.${name}.config_file is only valid for openvpn`);
    }
    if (engine.api_secret_env && engine.api_secret_file) {
      throw new Error(`proxy.engines.${name}: set only one of api_secret_env and api_secret_file`);
    }
    if ((engine.api_secret_env || engine.api_secret_file) && engine.api_port === undefined) {
      throw new Error(`proxy.engines.${name}.api_secret requires api_port`);
    }
    const apiSecretConfigured = Boolean(engine.api_secret_env || engine.api_secret_file);
    const apiSecret = resolveProxySecret(
      `proxy.engines.${name}.api_secret`,
      engine.api_secret_env,
      engine.api_secret_file,
      false,
    );
    const binary = engine.binary?.trim() || defaultBinaries[engineName];
    if (!binary) throw new Error(`proxy.engines.${name}.binary must not be empty`);
    proxyEngines.push({
      name: engineName,
      enabled: true,
      binary,
      apiPort: engine.api_port,
      apiSecret,
      apiSecretConfigured,
      ...(proxyEngineConfigFile ? { configFile: proxyEngineConfigFile } : {}),
    });
  }

  return {
    configPath,
    configExists,
    mail: {
      enabled: mailService?.enabled ?? true,
      listen,
      authToken,
      authTokenConfigured: Boolean(mailService?.auth_token_env || mailService?.auth_token_file),
      databasePath,
      sources,
      accounts,
    },
    backup: {
      dir: backupDir,
      keep: backupKeep,
      targets: backupTargets,
    },
    proxy: {
      inbound: proxyInbound,
      nodes: proxyNodes,
      groups: proxyGroups,
      rules: proxyRules,
      final: proxyFinal,
      engines: proxyEngines,
    },
  };
}

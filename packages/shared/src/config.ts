import { readFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Schema } from "effect";
import type { CountryCode } from "libphonenumber-js";
import { normalizeCountry, parseE164PhoneNumber } from "./phone";
import { loadDotEnvFile } from "./dotenv";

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

const RawConfigSchema = Schema.Struct({
  services: Schema.optional(ServicesSchema),
  mail: Schema.optional(MailSchema),
  backup: Schema.optional(BackupSchema),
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
  resolveSecrets?: boolean | "accounts";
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
  };
}

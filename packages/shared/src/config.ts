import { readFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Schema } from "effect";
import type { CountryCode } from "libphonenumber-js";
import { normalizeCountry, parseE164PhoneNumber } from "./phone";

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

const MailSchema = Schema.Struct({
  database: Schema.optional(Schema.String),
  sources: Schema.optional(Schema.Record(Schema.String, SourceSchema)),
});

const RawConfigSchema = Schema.Struct({
  services: Schema.optional(ServicesSchema),
  mail: Schema.optional(MailSchema),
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

export interface MailConfig {
  enabled: boolean;
  listen: MailListen;
  authToken?: string;
  databasePath: string;
  sources: PhoneSourceConfig[];
}

export interface PhiConfig {
  configPath: string;
  configExists: boolean;
  mail: MailConfig;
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
  resolveSecrets?: boolean;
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
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const defaults = getPhiPaths(env);
  const selectedPath = options.configPath ?? env.PHI_CONFIG ?? defaults.configPath;
  const configPath = path.resolve(cwd, expandHome(selectedPath));
  const configExists = existsSync(configPath) && statSync(configPath).isFile();
  const raw: unknown = configExists ? Bun.TOML.parse(readFileSync(configPath, "utf8")) : {};
  const parsed = decodeRawConfig(raw);
  const baseDir = path.dirname(configPath);

  const mailService = parsed.services?.mail;
  const listen = parseListenAddress(mailService?.listen ?? "127.0.0.1:8787");
  const resolveSecrets = options.resolveSecrets ?? true;
  const authToken = resolveSecrets
    ? resolveSecretRef(
        "services.mail.auth_token",
        mailService?.auth_token_env,
        mailService?.auth_token_file,
        env,
        baseDir,
        false,
      )
    : undefined;
  if (!isLoopbackHost(listen.host) && !authToken) {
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
    const token = resolveSecrets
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

  return {
    configPath,
    configExists,
    mail: {
      enabled: mailService?.enabled ?? true,
      listen,
      authToken,
      databasePath,
      sources,
    },
  };
}

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  ProxyGroupConfig,
  ProxyGroupType,
  ProxyNodeConfig,
  ProxyNodeType,
  ProxyRuleConfig,
  ProxyRuleType,
  ProxyTlsConfig,
  ProxyTransportConfig,
} from "./proxy";

export type ProxySubscriptionFormat = "clash" | "uri-list";

export interface ParsedProxySubscription {
  format: ProxySubscriptionFormat;
  nodes: ProxyNodeConfig[];
  groups: ProxyGroupConfig[];
  rules: ProxyRuleConfig[];
  warnings: string[];
}

export interface ProxySubscriptionSnapshot {
  version: 1;
  name: string;
  updatedAt?: string;
  lastAttemptAt?: string;
  lastError?: string;
  etag?: string;
  nodes: ProxyNodeConfig[];
  groups: ProxyGroupConfig[];
  rules: ProxyRuleConfig[];
  warnings: string[];
}

export function subscriptionStateDir(stateDir: string): string {
  return path.join(stateDir, "subscriptions");
}

export function subscriptionSnapshotPath(stateDir: string, name: string): string {
  return path.join(subscriptionStateDir(stateDir), `${name}.json`);
}

export function subscriptionRawPath(stateDir: string, name: string): string {
  return path.join(subscriptionStateDir(stateDir), `${name}.raw`);
}

export function readSubscriptionSnapshot(
  stateDir: string,
  name: string,
): ProxySubscriptionSnapshot | null {
  const filePath = subscriptionSnapshotPath(stateDir, name);
  if (!existsSync(filePath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error(
      `proxy.subscriptions.${name}: cannot parse snapshot ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed) || parsed.version !== 1) {
    throw new Error(`proxy.subscriptions.${name}: unsupported snapshot format in ${filePath}`);
  }
  if (
    !Array.isArray(parsed.nodes) ||
    !Array.isArray(parsed.groups) ||
    !Array.isArray(parsed.rules) ||
    !Array.isArray(parsed.warnings)
  ) {
    throw new Error(`proxy.subscriptions.${name}: invalid snapshot structure in ${filePath}`);
  }
  for (const [index, node] of parsed.nodes.entries()) {
    if (
      !isRecord(node) ||
      typeof node.name !== "string" ||
      ![
        "socks",
        "http",
        "shadowsocks",
        "vmess",
        "vless",
        "trojan",
        "anytls",
        "hysteria2",
        "tuic",
        "wireguard",
      ].includes(String(node.type)) ||
      typeof node.server !== "string" ||
      !Number.isInteger(node.port) ||
      !isRecord(node.transport) ||
      !["tcp", "ws", "grpc"].includes(String(node.transport.type)) ||
      !isRecord(node.tls) ||
      typeof node.tls.enabled !== "boolean" ||
      typeof node.tls.insecure !== "boolean" ||
      !Array.isArray(node.addresses) ||
      (node.dialer !== undefined && typeof node.dialer !== "string")
    ) {
      throw new Error(
        `proxy.subscriptions.${name}: invalid snapshot node at index ${index} in ${filePath}`,
      );
    }
  }
  for (const [index, group] of parsed.groups.entries()) {
    if (
      !isRecord(group) ||
      typeof group.name !== "string" ||
      !["select", "url-test", "fallback"].includes(String(group.type)) ||
      !Array.isArray(group.proxies) ||
      group.proxies.some((item) => typeof item !== "string") ||
      typeof group.url !== "string" ||
      !Number.isInteger(group.interval)
    ) {
      throw new Error(
        `proxy.subscriptions.${name}: invalid snapshot group at index ${index} in ${filePath}`,
      );
    }
  }
  for (const [index, rule] of parsed.rules.entries()) {
    if (
      !isRecord(rule) ||
      ![
        "domain",
        "domain_suffix",
        "domain_keyword",
        "domain_regex",
        "ip_cidr",
        "geosite",
        "geoip",
        "asn",
        "rule_set",
        "process_name",
        "process_path",
      ].includes(String(rule.type)) ||
      !Array.isArray(rule.values) ||
      rule.values.some((item) => typeof item !== "string") ||
      typeof rule.outbound !== "string"
    ) {
      throw new Error(
        `proxy.subscriptions.${name}: invalid snapshot rule at index ${index} in ${filePath}`,
      );
    }
  }
  if (parsed.warnings.some((item) => typeof item !== "string")) {
    throw new Error(`proxy.subscriptions.${name}: invalid snapshot warnings in ${filePath}`);
  }
  return parsed as unknown as ProxySubscriptionSnapshot;
}

export function writeSubscriptionSnapshot(
  stateDir: string,
  snapshot: ProxySubscriptionSnapshot,
): void {
  const dir = subscriptionStateDir(stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = subscriptionSnapshotPath(stateDir, snapshot.name);
  const temp = path.join(dir, `.${snapshot.name}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(temp, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, target);
}

export function writeSubscriptionRaw(stateDir: string, name: string, raw: string): void {
  const dir = subscriptionStateDir(stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = subscriptionRawPath(stateDir, name);
  const temp = path.join(dir, `.${name}.${process.pid}.${Date.now()}.raw.tmp`);
  writeFileSync(temp, raw, { mode: 0o600 });
  renameSync(temp, target);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return undefined;
}

function parseHostPort(value: string): { host: string; port: number } {
  const trimmed = value.trim().replace(/\/+$/, "");
  let host: string;
  let portText: string;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1 || trimmed[end + 1] !== ":") throw new Error(`invalid host:port: ${value}`);
    host = trimmed.slice(1, end);
    portText = trimmed.slice(end + 2);
  } else {
    const index = trimmed.lastIndexOf(":");
    if (index <= 0) throw new Error(`invalid host:port: ${value}`);
    host = trimmed.slice(0, index);
    portText = trimmed.slice(index + 1);
  }
  const port = Number(portText);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid host:port: ${value}`);
  }
  return { host, port };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function decodeBase64Text(value: string): string | null {
  const compact = value.replace(/\s+/g, "");
  if (!compact || !/^[A-Za-z0-9+/=_-]+$/.test(compact)) return null;
  const normalized = compact.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  try {
    const buffer = Buffer.from(padded, "base64");
    if (buffer.length === 0) return null;
    const text = buffer.toString("utf8");
    if (text.includes("\uFFFD")) return null;
    return text;
  } catch {
    return null;
  }
}

function defaultTls(): ProxyTlsConfig {
  return { enabled: false, insecure: false };
}

function defaultTransport(): ProxyTransportConfig {
  return { type: "tcp" };
}

function nodeName(value: string | undefined, host: string, port: number): string {
  const trimmed = value?.trim();
  return trimmed || `${host}:${port}`;
}

function splitAlpn(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const entries = value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
    return entries.length > 0 ? entries : undefined;
  }
  if (typeof value === "string") {
    const entries = value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return entries.length > 0 ? entries : undefined;
  }
  return undefined;
}

function parseBool(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return undefined;
}

function parseClashProxy(raw: unknown, warnings: string[]): ProxyNodeConfig | null {
  if (!isRecord(raw)) {
    warnings.push("skipped a non-object proxy entry");
    return null;
  }
  const rawName = asString(raw.name)?.trim();
  const rawType = asString(raw.type)?.trim().toLowerCase();
  if (!rawName) throw new Error("proxy entry is missing name");
  if (!rawType) throw new Error(`proxy ${rawName} is missing type`);
  const typeMap: Record<string, ProxyNodeType> = {
    ss: "shadowsocks",
    shadowsocks: "shadowsocks",
    vmess: "vmess",
    vless: "vless",
    trojan: "trojan",
    socks: "socks",
    socks5: "socks",
    http: "http",
    anytls: "anytls",
    hysteria2: "hysteria2",
    tuic: "tuic",
    wireguard: "wireguard",
  };
  const type = typeMap[rawType];
  if (!type) throw new Error(`unsupported proxy type ${rawType}`);
  if (rawName === "direct" || rawName === "DIRECT") {
    throw new Error(`proxy name ${rawName} is reserved`);
  }
  const server = asString(raw.server)?.trim();
  if (!server) throw new Error(`proxy ${rawName} is missing server`);
  const port = asNumber(raw.port);
  if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`proxy ${rawName} has invalid port`);
  }
  const consumed = new Set<string>(["name", "type", "server", "port"]);
  let dialer: string | undefined;
  const tls: ProxyTlsConfig = defaultTls();
  let transport: ProxyTransportConfig = defaultTransport();
  let plugin: string | undefined;
  let pluginOpts: string | undefined;
  let username: string | undefined;
  let password: string | undefined;
  let method: string | undefined;
  let uuid: string | undefined;
  let alterId = 0;
  let security = "auto";
  let flow: string | undefined;
  let upMbps: number | undefined;
  let downMbps: number | undefined;
  let obfs: string | undefined;
  let obfsPassword: string | undefined;
  let congestionControl: "cubic" | "new_reno" | "bbr" | undefined;
  let udpRelayMode: "native" | "quic" | undefined;
  let privateKey: string | undefined;
  let peerPublicKey: string | undefined;
  let preSharedKey: string | undefined;
  let addresses: string[] = [];
  let mtu: number | undefined;
  let reserved: number[] | undefined;

  const take = (key: string): unknown => {
    consumed.add(key);
    return raw[key];
  };
  const rawDialer = asString(take("dialer-proxy"))?.trim();
  if (rawDialer) {
    if (rawDialer === "DIRECT" || rawDialer === "direct" || rawDialer === "REJECT") {
      throw new Error(`proxy ${rawName} has unsupported dialer-proxy ${rawDialer}`);
    }
    dialer = rawDialer;
  }

  if (type === "shadowsocks") {
    method = asString(take("cipher"))?.trim() ?? asString(take("method"))?.trim();
    if (!method) throw new Error(`proxy ${rawName} is missing cipher`);
    password = asString(take("password"));
    if (!password) throw new Error(`proxy ${rawName} is missing password`);
    const rawPlugin = asString(take("plugin"))?.trim();
    if (rawPlugin) {
      plugin = rawPlugin === "obfs" ? "obfs-local" : rawPlugin;
      const rawOptions = take("plugin-opts");
      if (isRecord(rawOptions)) {
        const parts: string[] = [];
        for (const [key, value] of Object.entries(rawOptions)) {
          if (typeof value === "boolean") {
            if (value) parts.push(key);
          } else if (typeof value === "string" || typeof value === "number") {
            parts.push(`${key}=${String(value)}`);
          } else {
            warnings.push(`proxy ${rawName}: ignored plugin-opts.${key}`);
          }
        }
        if (parts.length > 0) pluginOpts = parts.join(";");
      } else if (typeof rawOptions === "string" && rawOptions.trim()) {
        pluginOpts = rawOptions.trim();
      }
    }
  } else if (type === "vmess" || type === "vless") {
    uuid = asString(take("uuid"))?.trim();
    if (!uuid) throw new Error(`proxy ${rawName} is missing uuid`);
    if (type === "vmess") {
      alterId = asNumber(take("alterId") ?? raw["alter-id"]) ?? 0;
      consumed.add("alter-id");
      security = asString(take("cipher"))?.trim() || asString(take("security"))?.trim() || "auto";
    } else {
      consumed.add("alterId");
      consumed.add("alter-id");
      consumed.add("cipher");
      flow = asString(take("flow"))?.trim() || undefined;
    }
    const tlsEnabled = parseBool(take("tls")) ?? false;
    const serverName = asString(take("servername"))?.trim() || asString(take("sni"))?.trim();
    consumed.add("sni");
    const insecure = parseBool(take("skip-cert-verify")) ?? false;
    const alpn = splitAlpn(take("alpn"));
    const fingerprint =
      asString(take("client-fingerprint"))?.trim()?.toLowerCase() ||
      asString(take("fingerprint"))?.trim()?.toLowerCase() ||
      undefined;
    consumed.add("fingerprint");
    const realityRaw = take("reality-opts");
    let reality: ProxyTlsConfig["reality"];
    if (realityRaw !== undefined) {
      if (!isRecord(realityRaw)) throw new Error(`proxy ${rawName} has invalid reality-opts`);
      const publicKey =
        asString(realityRaw["public-key"])?.trim() ?? asString(realityRaw.publicKey)?.trim();
      if (!publicKey) throw new Error(`proxy ${rawName} reality-opts is missing public-key`);
      const shortId =
        asString(realityRaw["short-id"])?.trim() ?? asString(realityRaw.shortId)?.trim();
      reality = {
        publicKey,
        ...(shortId ? { shortId } : {}),
      };
    }
    const enabled = tlsEnabled || Boolean(reality);
    tls.enabled = enabled;
    tls.insecure = insecure;
    if (serverName) tls.serverName = serverName;
    if (alpn) tls.alpn = alpn;
    if (fingerprint) tls.fingerprint = fingerprint;
    if (reality) tls.reality = reality;
    transport = parseClashTransport(rawName, take, consumed, warnings);
  } else if (type === "trojan") {
    password = asString(take("password"));
    if (!password) throw new Error(`proxy ${rawName} is missing password`);
    const serverName = asString(take("sni"))?.trim() || asString(take("servername"))?.trim();
    consumed.add("servername");
    const insecure = parseBool(take("skip-cert-verify")) ?? false;
    const alpn = splitAlpn(take("alpn"));
    const fingerprint =
      asString(take("client-fingerprint"))?.trim()?.toLowerCase() ||
      asString(take("fingerprint"))?.trim()?.toLowerCase() ||
      undefined;
    consumed.add("fingerprint");
    tls.enabled = true;
    tls.insecure = insecure;
    if (serverName) tls.serverName = serverName;
    if (alpn) tls.alpn = alpn;
    if (fingerprint) tls.fingerprint = fingerprint;
    transport = parseClashTransport(rawName, take, consumed, warnings);
  } else if (type === "anytls") {
    password = asString(take("password"));
    if (!password) throw new Error(`proxy ${rawName} is missing password`);
    const serverName = asString(take("sni"))?.trim() || asString(take("servername"))?.trim();
    consumed.add("servername");
    const insecure = parseBool(take("skip-cert-verify")) ?? false;
    const alpn = splitAlpn(take("alpn"));
    const fingerprint =
      asString(take("client-fingerprint"))?.trim()?.toLowerCase() ||
      asString(take("fingerprint"))?.trim()?.toLowerCase() ||
      undefined;
    consumed.add("fingerprint");
    tls.enabled = true;
    tls.insecure = insecure;
    if (serverName) tls.serverName = serverName;
    if (alpn) tls.alpn = alpn;
    if (fingerprint) tls.fingerprint = fingerprint;
  } else if (type === "hysteria2") {
    password = asString(take("password"));
    if (!password) throw new Error(`proxy ${rawName} is missing password`);
    const parseRate = (key: string): number | undefined => {
      const value = take(key);
      if (value === undefined) return undefined;
      if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
      if (typeof value === "string") {
        const match = /^(\d+(?:\.\d+)?)\s*(?:mbps)?$/i.exec(value.trim());
        if (match) return Number(match[1]);
      }
      throw new Error(`proxy ${rawName} has invalid ${key}`);
    };
    upMbps = parseRate("up");
    downMbps = parseRate("down");
    const obfsRaw = asString(take("obfs"))?.trim().toLowerCase() || undefined;
    const obfsPasswordRaw = asString(take("obfs-password")) || undefined;
    if (obfsRaw && !obfsPasswordRaw) {
      throw new Error(`proxy ${rawName} obfs requires obfs-password`);
    }
    if (!obfsRaw && obfsPasswordRaw) {
      throw new Error(`proxy ${rawName} obfs-password requires obfs`);
    }
    if (obfsRaw && obfsRaw !== "salamander" && obfsRaw !== "gecko") {
      throw new Error(`proxy ${rawName} has unsupported obfs ${obfsRaw}`);
    }
    obfs = obfsRaw;
    obfsPassword = obfsPasswordRaw;
    const serverName = asString(take("sni"))?.trim() || asString(take("servername"))?.trim();
    consumed.add("servername");
    const insecure = parseBool(take("skip-cert-verify")) ?? false;
    const alpn = splitAlpn(take("alpn"));
    tls.enabled = true;
    tls.insecure = insecure;
    if (serverName) tls.serverName = serverName;
    if (alpn) tls.alpn = alpn;
  } else if (type === "tuic") {
    const token = asString(take("token"))?.trim();
    uuid = asString(take("uuid"))?.trim();
    password = asString(take("password")) || undefined;
    if (token) throw new Error(`proxy ${rawName} uses unsupported TUIC v4 token auth`);
    if (!uuid) throw new Error(`proxy ${rawName} is missing uuid`);
    if (!password) throw new Error(`proxy ${rawName} is missing password`);
    const congestion = asString(take("congestion-controller"))?.trim().toLowerCase();
    if (congestion) {
      if (!["cubic", "new_reno", "bbr"].includes(congestion)) {
        throw new Error(`proxy ${rawName} has unsupported congestion-controller ${congestion}`);
      }
      congestionControl = congestion as "cubic" | "new_reno" | "bbr";
    }
    const relayMode = asString(take("udp-relay-mode"))?.trim().toLowerCase();
    if (relayMode) {
      if (relayMode !== "native" && relayMode !== "quic") {
        throw new Error(`proxy ${rawName} has unsupported udp-relay-mode ${relayMode}`);
      }
      udpRelayMode = relayMode;
    }
    const serverName = asString(take("sni"))?.trim() || asString(take("servername"))?.trim();
    consumed.add("servername");
    const insecure = parseBool(take("skip-cert-verify")) ?? false;
    const alpn = splitAlpn(take("alpn"));
    tls.enabled = true;
    tls.insecure = insecure;
    if (serverName) tls.serverName = serverName;
    if (alpn) tls.alpn = alpn;
  } else if (type === "socks" || type === "http") {
    username = asString(take("username"))?.trim() || undefined;
    password = asString(take("password")) || undefined;
    consumed.add("tls");
    consumed.add("network");
    consumed.add("ws-opts");
    consumed.add("grpc-opts");
    consumed.add("skip-cert-verify");
    consumed.add("sni");
  } else if (type === "wireguard") {
    privateKey = asString(take("private-key"))?.trim();
    peerPublicKey = asString(take("public-key"))?.trim();
    preSharedKey = asString(take("pre-shared-key"))?.trim() || undefined;
    if (!privateKey) throw new Error(`proxy ${rawName} is missing private-key`);
    if (!peerPublicKey) throw new Error(`proxy ${rawName} is missing public-key`);
    const ip = asString(take("ip"))?.trim();
    const ipv6 = asString(take("ipv6"))?.trim();
    const rawAddresses = take("addresses");
    if (Array.isArray(rawAddresses)) {
      addresses = rawAddresses
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean);
    }
    if (ip && !addresses.some((item) => !item.includes(":"))) {
      addresses.push(ip.includes("/") ? ip : `${ip}/32`);
    }
    if (ipv6 && !addresses.some((item) => item.includes(":"))) {
      addresses.push(ipv6.includes("/") ? ipv6 : `${ipv6}/128`);
    }
    if (addresses.length === 0) throw new Error(`proxy ${rawName} is missing ip/ipv6`);
    const mtuValue = asNumber(take("mtu"));
    if (mtuValue !== undefined) mtu = mtuValue;
    const rawReserved = take("reserved");
    if (rawReserved !== undefined) {
      if (
        !Array.isArray(rawReserved) ||
        rawReserved.length !== 3 ||
        rawReserved.some(
          (item) => typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 255,
        )
      ) {
        throw new Error(`proxy ${rawName} has invalid reserved bytes`);
      }
      reserved = [...(rawReserved as number[])];
    }
  }

  const ignoredKeys = Object.keys(raw).filter((key) => !consumed.has(key));
  if (ignoredKeys.length > 0) {
    warnings.push(`proxy ${rawName}: ignored field(s) ${ignoredKeys.join(", ")}`);
  }

  return {
    name: rawName,
    type,
    server,
    port,
    username,
    password,
    method,
    uuid,
    alterId,
    security,
    flow,
    transport,
    tls,
    ...(plugin ? { plugin } : {}),
    ...(pluginOpts ? { pluginOpts } : {}),
    ...(dialer ? { dialer } : {}),
    ...(upMbps !== undefined ? { upMbps } : {}),
    ...(downMbps !== undefined ? { downMbps } : {}),
    ...(obfs ? { obfs } : {}),
    ...(obfsPassword ? { obfsPassword } : {}),
    ...(congestionControl ? { congestionControl } : {}),
    ...(udpRelayMode ? { udpRelayMode } : {}),
    privateKey,
    peerPublicKey,
    preSharedKey,
    addresses,
    ...(mtu !== undefined ? { mtu } : {}),
    ...(reserved ? { reserved } : {}),
  };
}

function parseClashTransport(
  name: string,
  take: (key: string) => unknown,
  consumed: Set<string>,
  warnings: string[],
): ProxyTransportConfig {
  const network = (asString(take("network"))?.trim().toLowerCase() || "tcp") as string;
  if (network === "tcp") {
    consumed.add("ws-opts");
    consumed.add("grpc-opts");
    return { type: "tcp" };
  }
  if (network === "ws") {
    consumed.add("grpc-opts");
    const wsOptsRaw = take("ws-opts");
    const wsOpts = isRecord(wsOptsRaw) ? wsOptsRaw : {};
    const wsPath = asString(wsOpts.path)?.trim() || "/";
    const headersRaw = isRecord(wsOpts.headers) ? wsOpts.headers : undefined;
    const headers: Record<string, string> = {};
    let host: string | undefined;
    if (headersRaw) {
      for (const [key, value] of Object.entries(headersRaw)) {
        if (typeof value !== "string") continue;
        if (key.toLowerCase() === "host") host = value.trim() || undefined;
        else if (value.trim()) headers[key] = value.trim();
      }
    }
    if (!host) host = asString(wsOpts.host)?.trim() || undefined;
    if (
      isRecord(wsOpts) &&
      Object.keys(wsOpts).some((key) => !["path", "headers", "host"].includes(key))
    ) {
      const ignored = Object.keys(wsOpts).filter(
        (key) => !["path", "headers", "host"].includes(key),
      );
      warnings.push(`proxy ${name}: ignored ws-opts field(s) ${ignored.join(", ")}`);
    }
    return {
      type: "ws",
      path: wsPath,
      ...(host ? { host } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
  }
  if (network === "grpc") {
    consumed.add("ws-opts");
    const grpcOptsRaw = take("grpc-opts");
    const grpcOpts = isRecord(grpcOptsRaw) ? grpcOptsRaw : {};
    const serviceName =
      asString(grpcOpts["grpc-service-name"])?.trim() ||
      asString(grpcOpts.serviceName)?.trim() ||
      "";
    return { type: "grpc", ...(serviceName ? { serviceName } : {}) };
  }
  throw new Error(`proxy ${name} uses unsupported network ${network}`);
}

function parseClashYaml(content: string): ParsedProxySubscription {
  const yaml = (Bun as unknown as { YAML?: { parse(input: string): unknown } }).YAML;
  if (!yaml) throw new Error("Bun.YAML is required to parse Clash YAML subscriptions");
  let doc: unknown;
  try {
    doc = yaml.parse(content);
  } catch (error) {
    throw new Error(
      `invalid Clash YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(doc)) throw new Error("Clash subscription root must be a mapping");
  const warnings: string[] = [];
  if (doc["proxy-providers"] !== undefined) {
    warnings.push(
      "proxy-providers are not imported; add each provider URL as a separate subscription",
    );
  }
  if (doc["rule-providers"] !== undefined) {
    warnings.push("rule-providers are not imported");
  }
  const rawProxies = Array.isArray(doc.proxies) ? doc.proxies : [];
  const nodes: ProxyNodeConfig[] = [];
  const nodeNames = new Set<string>();
  for (const raw of rawProxies) {
    try {
      const parsed = parseClashProxy(raw, warnings);
      if (!parsed) continue;
      if (nodeNames.has(parsed.name)) {
        warnings.push(`skipped duplicate proxy name ${parsed.name}`);
        continue;
      }
      nodeNames.add(parsed.name);
      nodes.push(parsed);
    } catch (error) {
      const rawName = isRecord(raw) && typeof raw.name === "string" ? raw.name : "unknown";
      warnings.push(
        `skipped proxy ${rawName}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (nodes.length === 0) {
    throw new Error(
      `no supported proxy nodes found in Clash subscription${warnings.length > 0 ? `: ${warnings[0]}` : ""}`,
    );
  }

  const rawGroups = Array.isArray(doc["proxy-groups"]) ? doc["proxy-groups"] : [];
  const allGroupNames = new Set<string>();
  for (const raw of rawGroups) {
    if (!isRecord(raw)) continue;
    const name = asString(raw.name)?.trim();
    if (!name) continue;
    allGroupNames.add(name);
  }
  const groups: ProxyGroupConfig[] = [];
  const groupNames = new Set<string>();
  for (const raw of rawGroups) {
    if (!isRecord(raw)) {
      warnings.push("skipped a non-object proxy group");
      continue;
    }
    const name = asString(raw.name)?.trim();
    const rawType = asString(raw.type)?.trim().toLowerCase();
    if (!name) {
      warnings.push("skipped proxy group without name");
      continue;
    }
    if (name === "direct" || name === "DIRECT" || nodeNames.has(name)) {
      warnings.push(`skipped proxy group ${name}: name conflicts with another outbound`);
      continue;
    }
    if (groupNames.has(name)) {
      warnings.push(`skipped duplicate proxy group ${name}`);
      continue;
    }
    const groupTypeMap: Record<string, ProxyGroupType> = {
      select: "select",
      "url-test": "url-test",
      fallback: "fallback",
    };
    const groupType = rawType ? groupTypeMap[rawType] : undefined;
    if (!groupType) {
      warnings.push(`skipped proxy group ${name}: unsupported type ${rawType ?? "unknown"}`);
      continue;
    }
    const rawProxyList = Array.isArray(raw.proxies) ? raw.proxies : [];
    const proxies: string[] = [];
    for (const item of rawProxyList) {
      if (typeof item !== "string") continue;
      const target = item.trim();
      if (!target) continue;
      const upperTarget = target.toUpperCase();
      const mapped =
        upperTarget === "DIRECT"
          ? "direct"
          : upperTarget === "REJECT" || upperTarget === "REJECT-DROP"
            ? "reject"
            : target;
      if (mapped === "PASS") {
        warnings.push(`proxy group ${name}: skipped unsupported member ${mapped}`);
        continue;
      }
      if (
        !nodeNames.has(mapped) &&
        !allGroupNames.has(mapped) &&
        mapped !== "direct" &&
        mapped !== "reject"
      ) {
        warnings.push(`proxy group ${name}: skipped unknown member ${mapped}`);
        continue;
      }
      if (!proxies.includes(mapped)) proxies.push(mapped);
    }
    if (proxies.length === 0) {
      warnings.push(`skipped empty proxy group ${name}`);
      continue;
    }
    const interval = asNumber(raw.interval);
    if (interval !== undefined && (!Number.isInteger(interval) || interval < 1)) {
      warnings.push(`proxy group ${name}: ignored invalid interval`);
    }
    const tolerance = asNumber(raw.tolerance);
    groups.push({
      name,
      type: groupType,
      proxies,
      url: asString(raw.url)?.trim() || "http://www.gstatic.com/generate_204",
      interval: interval && interval >= 1 ? interval : 300,
      ...(tolerance !== undefined ? { tolerance } : {}),
    });
    groupNames.add(name);
  }

  const rules: ProxyRuleConfig[] = [];
  const knownOutbounds = new Set<string>([...nodeNames, ...groupNames, "direct", "reject"]);
  for (const rawRule of Array.isArray(doc.rules) ? doc.rules : []) {
    if (typeof rawRule !== "string") {
      warnings.push("skipped non-string rule entry");
      continue;
    }
    const parts = rawRule.split(",").map((part) => part.trim());
    const kind = parts[0]?.toUpperCase();
    const payload = parts[1];
    const targetRaw = parts[2];
    if (!kind || !payload || !targetRaw) {
      warnings.push(`skipped malformed rule ${rawRule}`);
      continue;
    }
    if (kind === "MATCH") {
      warnings.push("skipped MATCH rule; use [proxy] final to select the fallback outbound");
      continue;
    }
    const targetUpper = targetRaw.toUpperCase();
    const target =
      targetUpper === "DIRECT"
        ? "direct"
        : targetUpper === "REJECT" || targetUpper === "REJECT-DROP"
          ? "reject"
          : targetRaw;
    if (!knownOutbounds.has(target)) {
      warnings.push(`skipped rule ${rawRule}: unsupported outbound ${targetRaw}`);
      continue;
    }
    const ruleTypeMap: Record<string, ProxyRuleType> = {
      DOMAIN: "domain",
      "DOMAIN-SUFFIX": "domain_suffix",
      "DOMAIN-KEYWORD": "domain_keyword",
      "DOMAIN-REGEX": "domain_regex",
      "IP-CIDR": "ip_cidr",
      "IP-CIDR6": "ip_cidr",
      GEOSITE: "geosite",
      GEOIP: "geoip",
      "IP-ASN": "asn",
      "PROCESS-NAME": "process_name",
      "PROCESS-PATH": "process_path",
    };
    const ruleType = ruleTypeMap[kind];
    if (!ruleType) {
      warnings.push(`skipped rule ${rawRule}: unsupported rule type ${kind}`);
      continue;
    }
    rules.push({ type: ruleType, values: [payload], outbound: target });
  }

  return { format: "clash", nodes, groups, rules, warnings };
}

function parseVmecUri(uri: string): ProxyNodeConfig {
  const payload = decodeBase64Text(uri.slice("vmess://".length));
  if (!payload) throw new Error("invalid vmess base64 payload");
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new Error("invalid vmess JSON payload");
  }
  if (!isRecord(data)) throw new Error("vmess payload must be an object");
  const server = asString(data.add)?.trim();
  const port = asNumber(data.port);
  const uuid = asString(data.id)?.trim();
  if (!server || !port || !uuid) throw new Error("vmess payload is missing add/port/id");
  const transport = parseUriTransport(
    (asString(data.net) ?? "tcp").toLowerCase(),
    asString(data.path),
    asString(data.host),
    asString(data.serviceName),
  );
  const tlsRaw = data.tls;
  const tlsEnabled =
    tlsRaw === true ||
    (typeof tlsRaw === "string" && ["tls", "true", "1"].includes(tlsRaw.toLowerCase()));
  if (typeof tlsRaw === "string" && tlsRaw.toLowerCase() === "reality") {
    throw new Error("vmess reality transport is not supported");
  }
  const alpn = splitAlpn(data.alpn);
  const fingerprint = asString(data.fp)?.trim()?.toLowerCase() || undefined;
  const sni = asString(data.sni)?.trim() || undefined;
  const name = nodeName(asString(data.ps), server, port);
  return {
    name,
    type: "vmess",
    server,
    port,
    uuid,
    alterId: asNumber(data.aid) ?? 0,
    security: asString(data.scy)?.trim() || asString(data.security)?.trim() || "auto",
    transport,
    tls: {
      enabled: tlsEnabled,
      insecure: parseBool(data["allowInsecure"]) ?? false,
      ...(sni ? { serverName: sni } : {}),
      ...(alpn ? { alpn } : {}),
      ...(fingerprint ? { fingerprint } : {}),
    },
    addresses: [],
  };
}

function parseUriTransport(
  network: string,
  rawPath: string | undefined,
  rawHost: string | undefined,
  rawServiceName: string | undefined,
): ProxyTransportConfig {
  if (!network || network === "tcp") return { type: "tcp" };
  if (network === "ws") {
    const pathValue = rawPath?.trim() || "/";
    const host = rawHost?.trim() || undefined;
    return { type: "ws", path: pathValue, ...(host ? { host } : {}) };
  }
  if (network === "grpc") {
    const serviceName = rawServiceName?.trim() || rawPath?.trim() || "";
    return { type: "grpc", ...(serviceName ? { serviceName } : {}) };
  }
  throw new Error(`unsupported transport ${network}`);
}

function parseSharedTls(type: "vless" | "trojan", query: URLSearchParams): ProxyTlsConfig {
  const security = query.get("security")?.trim().toLowerCase();
  const sni =
    query.get("sni")?.trim() ||
    query.get("peer")?.trim() ||
    query.get("servername")?.trim() ||
    undefined;
  const insecure = ["1", "true"].includes(
    (query.get("allowInsecure") ?? query.get("insecure") ?? "").trim().toLowerCase(),
  );
  const alpn = splitAlpn(query.get("alpn"));
  const fingerprint =
    (query.get("fp") ?? query.get("fingerprint"))?.trim().toLowerCase() || undefined;
  const realityPublicKey = (query.get("pbk") ?? query.get("publicKey"))?.trim();
  const realityShortId = (query.get("sid") ?? query.get("shortId"))?.trim();
  const realitySpiderX = (query.get("spx") ?? query.get("spiderX"))?.trim();
  const realityEnabled = security === "reality";
  if (realityEnabled && !realityPublicKey) {
    throw new Error("vless reality URI is missing pbk");
  }
  if (realityEnabled && type !== "vless") throw new Error("reality is only supported for vless");
  const tlsEnabled =
    type === "trojan" ||
    security === "tls" ||
    security === "reality" ||
    parseBool(query.get("tls")) === true;
  return {
    enabled: tlsEnabled,
    insecure,
    ...(sni ? { serverName: sni } : {}),
    ...(alpn ? { alpn } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    ...(realityEnabled && realityPublicKey
      ? {
          reality: {
            publicKey: realityPublicKey,
            ...(realityShortId ? { shortId: realityShortId } : {}),
            ...(realitySpiderX ? { spiderX: realitySpiderX } : {}),
          },
        }
      : {}),
  };
}

function parseVlessUri(uri: string): ProxyNodeConfig {
  const url = new URL(uri);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("vless URI is missing host or port");
  }
  const uuid = safeDecode(url.username);
  if (!uuid) throw new Error("vless URI is missing uuid");
  const query = url.searchParams;
  const network = (query.get("type") ?? "tcp").trim().toLowerCase();
  const transport = parseUriTransport(
    network,
    query.get("path") ?? undefined,
    query.get("host") ?? undefined,
    query.get("serviceName") ?? undefined,
  );
  const tls = parseSharedTls("vless", query);
  const flow = query.get("flow")?.trim() || undefined;
  const name = nodeName(url.hash ? safeDecode(url.hash.slice(1)) : undefined, host, port);
  return {
    name,
    type: "vless",
    server: host,
    port,
    uuid,
    alterId: 0,
    security: "auto",
    ...(flow ? { flow } : {}),
    transport,
    tls,
    addresses: [],
  };
}

function parseTrojanUri(uri: string): ProxyNodeConfig {
  const url = new URL(uri);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("trojan URI is missing host or port");
  }
  const password = safeDecode(url.username || url.password);
  if (!password) throw new Error("trojan URI is missing password");
  const query = url.searchParams;
  const network = (query.get("type") ?? "tcp").trim().toLowerCase();
  const transport = parseUriTransport(
    network,
    query.get("path") ?? undefined,
    query.get("host") ?? undefined,
    query.get("serviceName") ?? undefined,
  );
  const tls = parseSharedTls("trojan", query);
  const name = nodeName(url.hash ? safeDecode(url.hash.slice(1)) : undefined, host, port);
  return {
    name,
    type: "trojan",
    server: host,
    port,
    password,
    alterId: 0,
    security: "auto",
    transport,
    tls,
    addresses: [],
  };
}

function parseSocksOrHttpUri(uri: string, type: "socks" | "http"): ProxyNodeConfig {
  const url = new URL(uri);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${type} URI is missing host or port`);
  }
  let username = safeDecode(url.username) || undefined;
  let password = safeDecode(url.password) || undefined;
  if (username && !password && !username.includes(":")) {
    const decoded = decodeBase64Text(username);
    if (decoded?.includes(":")) {
      const index = decoded.indexOf(":");
      username = decoded.slice(0, index) || undefined;
      password = decoded.slice(index + 1) || undefined;
    }
  }
  const name = nodeName(url.hash ? safeDecode(url.hash.slice(1)) : undefined, host, port);
  return {
    name,
    type,
    server: host,
    port,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    alterId: 0,
    security: "auto",
    transport: defaultTransport(),
    tls: defaultTls(),
    addresses: [],
  };
}

function parseShadowsocksUri(uri: string): ProxyNodeConfig {
  const original = uri.slice("ss://".length);
  const hashIndex = original.indexOf("#");
  const hashPart = hashIndex >= 0 ? original.slice(hashIndex + 1) : undefined;
  const withoutHash = hashIndex >= 0 ? original.slice(0, hashIndex) : original;
  const queryIndex = withoutHash.indexOf("?");
  const queryPart = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : undefined;
  const main = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  let credentials: string;
  let hostPort: string;
  if (main.includes("@")) {
    const at = main.lastIndexOf("@");
    const rawUser = main.slice(0, at);
    hostPort = main.slice(at + 1);
    const user = safeDecode(rawUser);
    credentials = user.includes(":") ? user : (decodeBase64Text(user) ?? "");
    if (!credentials.includes(":")) throw new Error("shadowsocks URI has invalid userinfo");
  } else {
    const decoded = decodeBase64Text(safeDecode(main));
    if (!decoded) throw new Error("shadowsocks URI has invalid payload");
    const at = decoded.lastIndexOf("@");
    if (at <= 0) throw new Error("shadowsocks URI is missing host");
    credentials = decoded.slice(0, at);
    hostPort = decoded.slice(at + 1);
  }
  const colonIndex = credentials.indexOf(":");
  if (colonIndex <= 0) throw new Error("shadowsocks URI is missing method or password");
  const method = credentials.slice(0, colonIndex);
  const password = credentials.slice(colonIndex + 1);
  if (!password) throw new Error("shadowsocks URI is missing password");
  const { host, port } = parseHostPort(hostPort);
  const query = new URLSearchParams(queryPart ?? "");
  const pluginRaw = query.get("plugin")?.trim();
  let plugin: string | undefined;
  let pluginOpts: string | undefined;
  if (pluginRaw) {
    const pluginParts = pluginRaw.split(";");
    const rawName = pluginParts[0]?.trim();
    if (rawName) {
      plugin = rawName;
      const rawOptions = pluginParts.slice(1).join(";").trim();
      if (rawOptions) pluginOpts = rawOptions;
    }
  }
  const name = nodeName(hashPart ? safeDecode(hashPart) : undefined, host, port);
  return {
    name,
    type: "shadowsocks",
    server: host,
    port,
    method,
    password,
    alterId: 0,
    security: "auto",
    transport: defaultTransport(),
    tls: defaultTls(),
    ...(plugin ? { plugin } : {}),
    ...(pluginOpts ? { pluginOpts } : {}),
    addresses: [],
  };
}

function parseWireguardUri(uri: string): ProxyNodeConfig {
  const url = new URL(uri);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("wireguard URI is missing host or port");
  }
  const privateKey = safeDecode(url.username);
  const query = url.searchParams;
  const peerPublicKey = (
    query.get("publicKey") ??
    query.get("public-key") ??
    query.get("peer")
  )?.trim();
  const rawAddresses = query.getAll("address");
  const addresses = rawAddresses.filter(Boolean);
  if (!privateKey) throw new Error("wireguard URI is missing private key");
  if (!peerPublicKey) throw new Error("wireguard URI is missing publicKey");
  if (addresses.length === 0) throw new Error("wireguard URI is missing address");
  const preSharedKey =
    query.get("preSharedKey")?.trim() || query.get("pre-shared-key")?.trim() || undefined;
  const mtu = asNumber(query.get("mtu"));
  const reservedRaw = query.get("reserved");
  let reserved: number[] | undefined;
  if (reservedRaw) {
    const values = reservedRaw.split(",").map((item) => Number(item.trim()));
    if (
      values.length !== 3 ||
      values.some((value) => !Number.isInteger(value) || value < 0 || value > 255)
    ) {
      throw new Error("wireguard URI has invalid reserved bytes");
    }
    reserved = values;
  }
  const name = nodeName(url.hash ? safeDecode(url.hash.slice(1)) : undefined, host, port);
  return {
    name,
    type: "wireguard",
    server: host,
    port,
    alterId: 0,
    security: "auto",
    transport: defaultTransport(),
    tls: defaultTls(),
    privateKey,
    peerPublicKey,
    ...(preSharedKey ? { preSharedKey } : {}),
    addresses,
    ...(mtu !== undefined ? { mtu } : {}),
    ...(reserved ? { reserved } : {}),
  };
}

function parseNoTransportTls(
  query: URLSearchParams,
  type: "anytls" | "hysteria2" | "tuic",
): ProxyTlsConfig {
  const sni =
    query.get("sni")?.trim() ||
    query.get("peer")?.trim() ||
    query.get("servername")?.trim() ||
    undefined;
  const insecure = ["1", "true"].includes(
    (query.get("insecure") ?? query.get("allowInsecure") ?? query.get("allow_insecure") ?? "")
      .trim()
      .toLowerCase(),
  );
  const alpn = splitAlpn(query.get("alpn"));
  const fingerprint =
    (query.get("fp") ?? query.get("fingerprint"))?.trim().toLowerCase() || undefined;
  if (fingerprint && type !== "anytls") {
    throw new Error(`${type} URI tls fingerprint is not supported`);
  }
  return {
    enabled: true,
    insecure,
    ...(sni ? { serverName: sni } : {}),
    ...(alpn ? { alpn } : {}),
    ...(fingerprint ? { fingerprint } : {}),
  };
}

function parseAnyTlsUri(uri: string): ProxyNodeConfig {
  const url = new URL(uri);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("anytls URI is missing host or port");
  }
  const password = safeDecode(url.username || url.password);
  if (!password) throw new Error("anytls URI is missing password");
  const query = url.searchParams;
  const name = nodeName(url.hash ? safeDecode(url.hash.slice(1)) : undefined, host, port);
  return {
    name,
    type: "anytls",
    server: host,
    port,
    password,
    alterId: 0,
    security: "auto",
    transport: defaultTransport(),
    tls: parseNoTransportTls(query, "anytls"),
    addresses: [],
  };
}

function parseHysteria2Uri(uri: string): ProxyNodeConfig {
  const url = new URL(uri);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port || "443");
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("hysteria2 URI is missing host or port");
  }
  const password = safeDecode(url.username || url.password);
  if (!password) throw new Error("hysteria2 URI is missing password");
  const query = url.searchParams;
  const obfs = query.get("obfs")?.trim().toLowerCase() || undefined;
  const obfsPassword = query.get("obfs-password")?.trim() || undefined;
  if (obfs && !obfsPassword) throw new Error("hysteria2 URI obfs requires obfs-password");
  if (!obfs && obfsPassword) throw new Error("hysteria2 URI obfs-password requires obfs");
  if (obfs && obfs !== "salamander" && obfs !== "gecko") {
    throw new Error(`hysteria2 URI has unsupported obfs ${obfs}`);
  }
  const upRaw = query.get("upmbps") ?? query.get("up");
  const downRaw = query.get("downmbps") ?? query.get("down");
  const parseMbps = (name: string, raw: string | null): number | undefined => {
    if (!raw) return undefined;
    const match = /^(\d+(?:\.\d+)?)$/.exec(raw.trim());
    if (!match) throw new Error(`hysteria2 URI has invalid ${name}`);
    return Number(match[1]);
  };
  const upMbps = parseMbps("up", upRaw);
  const downMbps = parseMbps("down", downRaw);
  const name = nodeName(url.hash ? safeDecode(url.hash.slice(1)) : undefined, host, port);
  return {
    name,
    type: "hysteria2",
    server: host,
    port,
    password,
    alterId: 0,
    security: "auto",
    transport: defaultTransport(),
    tls: parseNoTransportTls(query, "hysteria2"),
    ...(upMbps !== undefined ? { upMbps } : {}),
    ...(downMbps !== undefined ? { downMbps } : {}),
    ...(obfs ? { obfs } : {}),
    ...(obfsPassword ? { obfsPassword } : {}),
    addresses: [],
  };
}

function parseTuicUri(uri: string): ProxyNodeConfig {
  const url = new URL(uri);
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("tuic URI is missing host or port");
  }
  const query = url.searchParams;
  if (query.get("token")) throw new Error("tuic URI uses unsupported v4 token auth");
  const uuid = safeDecode(url.username);
  const password = safeDecode(url.password);
  if (!uuid) throw new Error("tuic URI is missing uuid");
  if (!password) throw new Error("tuic URI is missing password");
  const congestionRaw = (
    query.get("congestion_control") ??
    query.get("congestion-controller") ??
    ""
  )
    .trim()
    .toLowerCase();
  if (congestionRaw && !["cubic", "new_reno", "bbr"].includes(congestionRaw)) {
    throw new Error(`tuic URI has unsupported congestion control ${congestionRaw}`);
  }
  const relayRaw = (query.get("udp_relay_mode") ?? query.get("udp-relay-mode") ?? "")
    .trim()
    .toLowerCase();
  if (relayRaw && relayRaw !== "native" && relayRaw !== "quic") {
    throw new Error(`tuic URI has unsupported udp relay mode ${relayRaw}`);
  }
  const name = nodeName(url.hash ? safeDecode(url.hash.slice(1)) : undefined, host, port);
  return {
    name,
    type: "tuic",
    server: host,
    port,
    uuid,
    password,
    alterId: 0,
    security: "auto",
    transport: defaultTransport(),
    tls: parseNoTransportTls(query, "tuic"),
    ...(congestionRaw ? { congestionControl: congestionRaw as "cubic" | "new_reno" | "bbr" } : {}),
    ...(relayRaw ? { udpRelayMode: relayRaw as "native" | "quic" } : {}),
    addresses: [],
  };
}

function parseProxyUri(uri: string): ProxyNodeConfig {
  const scheme = /^([a-z0-9+.-]+):\/\//i.exec(uri)?.[1]?.toLowerCase();
  if (!scheme) throw new Error("URI is missing scheme");
  switch (scheme) {
    case "ss":
      return parseShadowsocksUri(uri);
    case "vmess":
      return parseVmecUri(uri);
    case "vless":
      return parseVlessUri(uri);
    case "trojan":
      return parseTrojanUri(uri);
    case "anytls":
      return parseAnyTlsUri(uri);
    case "hysteria2":
    case "hy2":
      return parseHysteria2Uri(uri);
    case "tuic":
      return parseTuicUri(uri);
    case "socks":
    case "socks5":
      return parseSocksOrHttpUri(uri, "socks");
    case "http":
      return parseSocksOrHttpUri(uri, "http");
    case "wireguard":
      return parseWireguardUri(uri);
    default:
      throw new Error(`unsupported URI scheme ${scheme}`);
  }
}

function parseUriList(content: string): ParsedProxySubscription {
  const warnings: string[] = [];
  const nodes: ProxyNodeConfig[] = [];
  const nodeNames = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    try {
      const parsed = parseProxyUri(trimmed);
      if (nodeNames.has(parsed.name)) {
        warnings.push(`skipped duplicate proxy name ${parsed.name}`);
        continue;
      }
      nodeNames.add(parsed.name);
      nodes.push(parsed);
    } catch (error) {
      warnings.push(`skipped URI: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (nodes.length === 0) {
    throw new Error(
      `no supported proxy nodes found in URI list${warnings.length > 0 ? `: ${warnings[0]}` : ""}`,
    );
  }
  return { format: "uri-list", nodes, groups: [], rules: [], warnings };
}

function looksLikeClashYaml(content: string): boolean {
  return (
    /^\s*(proxies|proxy-groups|proxy-providers|rules|mixed-port|port|socks-port|allow-lan)\s*:/m.test(
      content,
    ) || content.startsWith("---")
  );
}

function containsUriScheme(content: string): boolean {
  return content.split(/\r?\n/).some((line) => /^\s*[a-z0-9+.-]+:\/\//i.test(line));
}

export function parseProxySubscription(input: string): ParsedProxySubscription {
  const content = input.replace(/^\uFEFF/, "").trim();
  if (!content) throw new Error("subscription response is empty");
  if (looksLikeClashYaml(content)) return parseClashYaml(content);
  if (containsUriScheme(content)) return parseUriList(content);
  const decoded = decodeBase64Text(content);
  if (decoded) {
    const nested = decoded.replace(/^\uFEFF/, "").trim();
    if (nested !== content && (looksLikeClashYaml(nested) || containsUriScheme(nested))) {
      return parseProxySubscription(nested);
    }
  }
  throw new Error("unrecognized subscription format (expected Clash YAML or base64 URI list)");
}

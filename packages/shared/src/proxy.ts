import type { ServiceStatus } from "./status";

export type ProxyEngineName = "singbox" | "clash" | "xray" | "dae" | "openvpn";
export type ProxyNodeType =
  | "socks"
  | "http"
  | "shadowsocks"
  | "vmess"
  | "vless"
  | "trojan"
  | "anytls"
  | "hysteria2"
  | "tuic"
  | "wireguard";
export type ProxyGroupType = "select" | "url-test" | "fallback";
export type ProxyRuleType =
  | "domain"
  | "domain_suffix"
  | "domain_keyword"
  | "domain_regex"
  | "ip_cidr"
  | "geosite"
  | "geoip"
  | "asn"
  | "rule_set"
  | "process_name"
  | "process_path";
export type ProxyTransportType = "tcp" | "ws" | "grpc";

export interface ProxyRealityConfig {
  publicKey: string;
  shortId?: string;
  spiderX?: string;
}

export interface ProxyTlsConfig {
  enabled: boolean;
  serverName?: string;
  insecure: boolean;
  alpn?: string[];
  fingerprint?: string;
  reality?: ProxyRealityConfig;
}

export interface ProxyTransportConfig {
  type: ProxyTransportType;
  path?: string;
  host?: string;
  serviceName?: string;
  headers?: Record<string, string>;
}

export interface ProxyInboundConfig {
  listen: string;
  mixedPort?: number;
  socksPort?: number;
  httpPort?: number;
  allowLan: boolean;
  tun: boolean;
}

export interface ProxyNodeConfig {
  name: string;
  type: ProxyNodeType;
  server: string;
  port: number;
  username?: string;
  password?: string;
  method?: string;
  uuid?: string;
  alterId: number;
  security: string;
  flow?: string;
  transport: ProxyTransportConfig;
  tls: ProxyTlsConfig;
  plugin?: string;
  pluginOpts?: string;
  dialer?: string;
  upMbps?: number;
  downMbps?: number;
  obfs?: string;
  obfsPassword?: string;
  congestionControl?: "cubic" | "new_reno" | "bbr";
  udpRelayMode?: "native" | "quic";
  privateKey?: string;
  peerPublicKey?: string;
  preSharedKey?: string;
  addresses: string[];
  mtu?: number;
  reserved?: number[];
}

export interface ProxyGroupConfig {
  name: string;
  type: ProxyGroupType;
  proxies: string[];
  url: string;
  interval: number;
  tolerance?: number;
}

export interface ProxyRuleConfig {
  type: ProxyRuleType;
  values: string[];
  outbound: string;
}

export interface ProxySubscriptionConfig {
  name: string;
  url?: string;
  urlFile?: string;
  urlConfigured: boolean;
  refreshInterval: number;
  userAgent: string;
  enabled: boolean;
  importRules: boolean;
}

export interface ProxyDnsFakeIpConfig {
  enabled: boolean;
  range?: string;
  range6?: string;
  filter?: string[];
}

export interface ProxyDnsConfig {
  servers: string[];
  strategy?: "prefer_ipv4" | "prefer_ipv6" | "ipv4_only" | "ipv6_only";
  detour?: string;
  fakeIp?: ProxyDnsFakeIpConfig;
  leakProtection: boolean;
}

export interface ProxyRuleSetConfig {
  name: string;
  url?: string;
  path?: string;
  format: string;
  behavior?: string;
  interval: number;
  detour?: string;
}

export interface ProxyEngineConfig {
  name: ProxyEngineName;
  enabled: boolean;
  binary: string;
  apiPort?: number;
  apiSecret?: string;
  apiSecretConfigured: boolean;
  configFile?: string;
}

export interface ProxyConfig {
  inbound?: ProxyInboundConfig;
  nodes: ProxyNodeConfig[];
  groups: ProxyGroupConfig[];
  rules: ProxyRuleConfig[];
  ruleSets: ProxyRuleSetConfig[];
  dns?: ProxyDnsConfig;
  final: string;
  subscriptions: ProxySubscriptionConfig[];
  engines: ProxyEngineConfig[];
}

export interface ProxyRuntimePaths {
  stateDir: string;
  engineDir: string;
  configPath: string;
  pidPath: string;
  logPath: string;
}

export interface ProxyEngineContext {
  model: ProxyConfig;
  engine: ProxyEngineConfig;
  paths: ProxyRuntimePaths;
}

export interface ProxyEngine {
  name: ProxyEngineName;
  defaultBinary: string;
  configFileName: string;
  renderConfig(context: ProxyEngineContext): string;
  start(context: ProxyEngineContext): Promise<ServiceStatus>;
  stop(context: ProxyEngineContext): Promise<ServiceStatus>;
  check(context: ProxyEngineContext): Promise<ServiceStatus>;
}

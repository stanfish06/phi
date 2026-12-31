import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";

export type ServerTemplate = "shadowsocks" | "vless-reality" | "vmess-ws-cdn" | "vless-ws-cdn";

export const SERVER_TEMPLATES: ServerTemplate[] = [
  "shadowsocks",
  "vless-reality",
  "vmess-ws-cdn",
  "vless-ws-cdn",
];

export interface ServerBundleOptions {
  template: ServerTemplate;
  serverAddress?: string;
  domain?: string;
  port?: number;
  wsPort?: number;
  wsPath?: string;
  method?: string;
  name?: string;
  uuid?: string;
  password?: string;
  privateKey?: string;
  publicKey?: string;
  shortId?: string;
}

export interface ServerBundleFile {
  name: string;
  content: string;
  mode: number;
}

export interface ServerBundle {
  template: ServerTemplate;
  files: ServerBundleFile[];
  summary: string[];
}

function validatePort(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${label} must be an integer between 1 and 65535`);
  }
  return value;
}

function validateHost(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || /[\s/\\]/.test(trimmed)) {
    throw new Error(`${label} must be a non-empty hostname or IP without whitespace or slashes`);
  }
  return trimmed;
}

function validateName(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error(
      "node name must start with a letter or digit and contain only letters, digits, dots, underscores or dashes",
    );
  }
  return value;
}

function validateUuid(value: string): string {
  if (
    !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value)
  ) {
    throw new Error("uuid must be a standard hyphenated UUID");
  }
  return value;
}

function validatePath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || /[\s;"']/.test(trimmed)) {
    throw new Error("ws path must start with / and contain no whitespace or quotes");
  }
  return trimmed;
}

function envPrefix(name: string, suffix: string): string {
  return `PHI_${name.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}_${suffix}`;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function realityKeyPair(): { privateKey: string; publicKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const publicDer = publicKey.export({ format: "der", type: "spki" });
  const privateDer = privateKey.export({ format: "der", type: "pkcs8" });
  return {
    privateKey: privateDer.subarray(-32).toString("base64url"),
    publicKey: publicDer.subarray(-32).toString("base64url"),
  };
}

function systemdUnit(description: string, binary: string, configPath: string): string {
  return `[Unit]
Description=${description}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${binary} run -c ${configPath}
Restart=on-failure
RestartSec=3
LimitNOFILE=1048576
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`;
}

function xrayUnit(configPath: string): string {
  return `[Unit]
Description=phi xray server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/xray run -config ${configPath}
Restart=on-failure
RestartSec=3
LimitNOFILE=1048576
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`;
}

const BBR_SYSCTL = `net.core.default_qdisc = cake
net.ipv4.tcp_congestion_control = bbr
net.ipv4.tcp_fastopen = 3
`;

function clientConfig(lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

export function generateServerBundle(options: ServerBundleOptions): ServerBundle {
  const template = options.template;
  if (!SERVER_TEMPLATES.includes(template)) {
    throw new Error(`unknown server template ${String(template)}`);
  }
  if (template === "shadowsocks") {
    const name = validateName(options.name ?? "ss-server");
    const serverAddress = validateHost(options.serverAddress ?? "", "server-address");
    const port = validatePort(options.port ?? 8388, "port");
    const method = options.method?.trim() || "aes-256-gcm";
    if (!/^[A-Za-z0-9._-]+$/.test(method)) throw new Error("method contains invalid characters");
    const password = options.password ?? randomBytes(24).toString("base64url");
    if (!password) throw new Error("password must not be empty");
    const passwordEnv = envPrefix(name, "PASSWORD");
    const config = {
      log: { level: "info", timestamp: true },
      inbounds: [
        {
          type: "shadowsocks",
          tag: "ss-in",
          listen: "::",
          listen_port: port,
          method,
          password,
          network: "tcp,udp",
        },
      ],
      outbounds: [{ type: "direct", tag: "direct" }],
    };
    const clientToml = clientConfig([
      `# Merge this node into ~/.config/phi/phi.toml and copy client.env next to it.`,
      `[proxy.nodes.${name}]`,
      `type = "shadowsocks"`,
      `server = ${tomlString(serverAddress)}`,
      `port = ${port}`,
      `method = ${tomlString(method)}`,
      `password_env = ${tomlString(passwordEnv)}`,
    ]);
    return {
      template,
      files: [
        { name: "config.json", content: `${JSON.stringify(config, null, 2)}\n`, mode: 0o600 },
        {
          name: "sing-box.service",
          content: systemdUnit(
            "phi sing-box server",
            "/usr/local/bin/sing-box",
            "/etc/phi/server/config.json",
          ),
          mode: 0o644,
        },
        { name: "phi-client.toml", content: clientToml, mode: 0o644 },
        { name: "client.env", content: `${passwordEnv}=${password}\n`, mode: 0o600 },
        { name: "sysctl-bbr.conf", content: BBR_SYSCTL, mode: 0o644 },
      ],
      summary: [
        `copy config.json to /etc/phi/server/config.json and sing-box.service to /etc/systemd/system/phi-server.service`,
        `install sing-box at /usr/local/bin/sing-box, run systemctl daemon-reload && systemctl enable --now phi-server`,
        `apply sysctl-bbr.conf under /etc/sysctl.d/ and run sysctl --system`,
      ],
    };
  }

  const domain = validateHost(options.domain ?? "", "domain");
  const uuid = validateUuid(options.uuid ?? randomUUID());
  if (template === "vless-reality") {
    const name = validateName(options.name ?? "vless-reality");
    const serverAddress = validateHost(options.serverAddress ?? "", "server-address");
    const port = validatePort(options.port ?? 443, "port");
    const generatedKeys = options.privateKey || options.publicKey ? undefined : realityKeyPair();
    const privateKey = options.privateKey ?? generatedKeys?.privateKey;
    const publicKey = options.publicKey ?? generatedKeys?.publicKey;
    if (!privateKey || !publicKey) {
      throw new Error("privateKey and publicKey must both be provided or both generated");
    }
    const shortId = options.shortId ?? randomBytes(8).toString("hex");
    if (!/^[0-9a-fA-F]{0,16}$/.test(shortId) || shortId.length % 2 !== 0) {
      throw new Error("shortId must be even-length hex up to 16 characters");
    }
    const config = {
      log: { loglevel: "warning" },
      inbounds: [
        {
          listen: "0.0.0.0",
          port,
          protocol: "vless",
          settings: {
            clients: [{ id: uuid, flow: "xtls-rprx-vision" }],
            decryption: "none",
          },
          streamSettings: {
            network: "tcp",
            security: "reality",
            realitySettings: {
              show: false,
              dest: `${domain}:443`,
              xver: 0,
              serverNames: [domain],
              privateKey,
              shortIds: [shortId],
            },
            sniffing: { enabled: true, destOverride: ["http", "tls", "quic"] },
          },
        },
      ],
      outbounds: [
        { protocol: "freedom", tag: "direct" },
        { protocol: "blackhole", tag: "block" },
      ],
    };
    const uuidEnv = envPrefix(name, "UUID");
    const clientToml = clientConfig([
      `# Merge this node into ~/.config/phi/phi.toml and copy client.env next to it.`,
      `[proxy.nodes.${name}]`,
      `type = "vless"`,
      `server = ${tomlString(serverAddress)}`,
      `port = ${port}`,
      `uuid_env = ${tomlString(uuidEnv)}`,
      `flow = "xtls-rprx-vision"`,
      `tls = { enabled = true, server_name = ${tomlString(domain)}, fingerprint = "chrome", reality = { public_key = ${tomlString(publicKey)}, short_id = ${tomlString(shortId)}, spider_x = "/" } }`,
    ]);
    return {
      template,
      files: [
        { name: "config.json", content: `${JSON.stringify(config, null, 2)}\n`, mode: 0o600 },
        {
          name: "xray.service",
          content: xrayUnit("/etc/phi/server/config.json"),
          mode: 0o644,
        },
        { name: "phi-client.toml", content: clientToml, mode: 0o644 },
        { name: "client.env", content: `${uuidEnv}=${uuid}\n`, mode: 0o600 },
        { name: "sysctl-bbr.conf", content: BBR_SYSCTL, mode: 0o644 },
      ],
      summary: [
        `copy config.json to /etc/phi/server/config.json and xray.service to /etc/systemd/system/phi-server.service`,
        `install xray at /usr/local/bin/xray, run systemctl daemon-reload && systemctl enable --now phi-server`,
        `point the client node at ${serverAddress}:${port} with SNI ${domain}; apply sysctl-bbr.conf with sysctl --system`,
      ],
    };
  }

  const protocol = template === "vless-ws-cdn" ? "vless" : "vmess";
  const name = validateName(options.name ?? template);
  const serverAddress = validateHost(options.serverAddress ?? domain, "server-address");
  const port = validatePort(options.port ?? 443, "port");
  const wsPort = validatePort(options.wsPort ?? 10000, "ws-port");
  const wsPath = validatePath(options.wsPath ?? "/ws");
  const settings =
    protocol === "vless"
      ? { clients: [{ id: uuid }], decryption: "none" }
      : { clients: [{ id: uuid, alterId: 0 }] };
  const config = {
    log: { loglevel: "warning" },
    inbounds: [
      {
        listen: "127.0.0.1",
        port: wsPort,
        protocol,
        settings,
        streamSettings: {
          network: "ws",
          security: "none",
          wsSettings: { path: wsPath },
        },
      },
    ],
    outbounds: [
      { protocol: "freedom", tag: "direct" },
      { protocol: "blackhole", tag: "block" },
    ],
  };
  const nginx = `server {
    listen 443 ssl http2;
    server_name ${domain};

    ssl_certificate /etc/letsencrypt/live/${domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${domain}/privkey.pem;

    location ${wsPath} {
        if ($http_upgrade != "websocket") {
            return 404;
        }
        proxy_pass http://127.0.0.1:${wsPort};
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 3600s;
    }

    location / {
        return 404;
    }
}
`;
  const uuidEnv = envPrefix(name, "UUID");
  const clientLines = [
    `# Merge this node into ~/.config/phi/phi.toml and copy client.env next to it.`,
    `[proxy.nodes.${name}]`,
    `type = ${protocol === "vless" ? '"vless"' : '"vmess"'}`,
    `server = ${tomlString(serverAddress)}`,
    `port = ${port}`,
    `uuid_env = ${tomlString(uuidEnv)}`,
    `transport = { type = "ws", path = ${tomlString(wsPath)}, host = ${tomlString(domain)} }`,
    `tls = { enabled = true, server_name = ${tomlString(domain)}, insecure = false }`,
  ];
  return {
    template,
    files: [
      { name: "config.json", content: `${JSON.stringify(config, null, 2)}\n`, mode: 0o600 },
      { name: "nginx.conf", content: nginx, mode: 0o600 },
      {
        name: "xray.service",
        content: xrayUnit("/etc/phi/server/config.json"),
        mode: 0o644,
      },
      { name: "phi-client.toml", content: clientConfig(clientLines), mode: 0o644 },
      { name: "client.env", content: `${uuidEnv}=${uuid}\n`, mode: 0o600 },
      { name: "sysctl-bbr.conf", content: BBR_SYSCTL, mode: 0o644 },
    ],
    summary: [
      `copy config.json to /etc/phi/server/config.json, nginx.conf under /etc/nginx/conf.d/, and xray.service to /etc/systemd/system/phi-server.service`,
      `install xray at /usr/local/bin/xray, obtain a certificate for ${domain}, then reload nginx and start phi-server`,
      `route ${serverAddress}:${port} via the CDN to ${domain}; client SNI/host is ${domain} and WebSocket path is ${wsPath}`,
    ],
  };
}

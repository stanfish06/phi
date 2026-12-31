import type { ProxyEngineContext, ProxyNodeConfig } from "@phi/shared";

export function outboundTag(name: string): string {
  return name === "direct" ? "direct" : name;
}

export function requireSecret(value: string | undefined, label: string): string {
  if (!value) {
    throw new Error(
      `${label} is missing; resolve proxy secrets with 'phi proxy' or configure *_env/*_file`,
    );
  }
  return value;
}

export function effectiveListen(context: ProxyEngineContext): string {
  const inbound = context.model.inbound;
  if (!inbound) return "127.0.0.1";
  return inbound.allowLan ? "0.0.0.0" : inbound.listen;
}

export function effectiveFingerprint(node: ProxyNodeConfig): string | undefined {
  if (node.tls.fingerprint) return node.tls.fingerprint;
  if (node.tls.reality) return "chrome";
  return undefined;
}

export function nodeTls(node: ProxyNodeConfig): Record<string, unknown> | undefined {
  const { tls } = node;
  if (!tls.enabled && !tls.insecure && !tls.reality) return undefined;
  const fingerprint = effectiveFingerprint(node);
  return {
    enabled: true,
    server_name: tls.serverName ?? node.server,
    insecure: tls.insecure,
    ...(tls.alpn ? { alpn: tls.alpn } : {}),
    ...(fingerprint ? { utls: { enabled: true, fingerprint } } : {}),
    ...(tls.reality
      ? {
          reality: {
            enabled: true,
            public_key: tls.reality.publicKey,
            ...(tls.reality.shortId ? { short_id: tls.reality.shortId } : {}),
          },
        }
      : {}),
  };
}

export function mandatoryTls(node: ProxyNodeConfig): Record<string, unknown> {
  return (
    nodeTls(node) ?? {
      enabled: true,
      server_name: node.tls.serverName ?? node.server,
      insecure: node.tls.insecure,
    }
  );
}

export function wsHeaders(node: ProxyNodeConfig): Record<string, string> | undefined {
  const headers: Record<string, string> = { ...node.transport.headers };
  if (node.transport.host) {
    const existing = Object.keys(headers).find((key) => key.toLowerCase() === "host");
    if (existing) headers[existing] = node.transport.host;
    else headers.Host = node.transport.host;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function nodeTransport(node: ProxyNodeConfig): Record<string, unknown> | undefined {
  if (node.transport.type === "ws") {
    const headers = wsHeaders(node);
    return {
      type: "ws",
      path: node.transport.path ?? "/",
      ...(headers ? { headers } : {}),
    };
  }
  if (node.transport.type === "grpc") {
    return { type: "grpc", service_name: node.transport.serviceName ?? "" };
  }
  return undefined;
}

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

export function nodeTls(node: ProxyNodeConfig): Record<string, unknown> | undefined {
  if (!node.tls && !node.skipCertVerify) return undefined;
  return {
    enabled: true,
    server_name: node.sni ?? node.server,
    insecure: node.skipCertVerify,
  };
}

export function nodeTransport(node: ProxyNodeConfig): Record<string, unknown> | undefined {
  if (node.network === "ws") {
    return { type: "ws", path: node.path ?? "/" };
  }
  if (node.network === "grpc") {
    return { type: "grpc", service_name: node.path ?? "" };
  }
  return undefined;
}

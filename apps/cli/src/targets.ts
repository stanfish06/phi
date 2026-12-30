import type { PhiConfig, ProxyEngineName } from "@phi/shared";
import { PROXY_ENGINE_NAMES } from "@phi/proxy";
import type { MailServiceName } from "./supervisor";

export interface ServiceTargets {
  mail: MailServiceName[];
  engines: ProxyEngineName[];
}

export function parseServiceTargets(values: string[], config: PhiConfig): ServiceTargets {
  const enabledEngines = config.proxy.engines
    .filter((engine) => engine.enabled)
    .map((engine) => engine.name);
  const mail = new Set<MailServiceName>();
  const engines = new Set<ProxyEngineName>();
  const addAll = () => {
    mail.add("messages");
    mail.add("email");
    for (const name of enabledEngines) engines.add(name);
  };
  const addMail = () => {
    mail.add("messages");
    mail.add("email");
  };
  const addProxy = () => {
    if (enabledEngines.length === 0) {
      throw new Error("no enabled proxy engines in phi.toml ([proxy.engines.<name>])");
    }
    for (const name of enabledEngines) engines.add(name);
  };
  if (values.length === 0) {
    addAll();
  } else {
    for (const raw of values) {
      const value = raw.trim().toLowerCase();
      if (value === "all") addAll();
      else if (value === "mail") addMail();
      else if (value === "messages" || value === "message") mail.add("messages");
      else if (value === "email" || value === "emails") mail.add("email");
      else if (value === "proxy") addProxy();
      else if ((PROXY_ENGINE_NAMES as string[]).includes(value)) {
        if (!enabledEngines.includes(value as ProxyEngineName)) {
          throw new Error(`proxy engine is not enabled in phi.toml: ${value}`);
        }
        engines.add(value as ProxyEngineName);
      } else {
        throw new Error(
          `unknown service: ${raw} (expected all, mail, messages, email, proxy, singbox, clash, xray, dae or openvpn)`,
        );
      }
    }
  }
  return { mail: [...mail], engines: [...engines] };
}

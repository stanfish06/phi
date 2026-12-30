import { readFileSync } from "node:fs";
import { createEngine } from "../engine";

export const openvpnEngine = createEngine({
  name: "openvpn",
  defaultBinary: "openvpn",
  configFileName: "config.ovpn",
  renderConfig(context) {
    const model = context.model;
    if (
      model.nodes.length > 0 ||
      model.groups.length > 0 ||
      model.rules.length > 0 ||
      model.inbound !== undefined
    ) {
      throw new Error(
        "openvpn engine uses a provider .ovpn profile system-wide and does not support [proxy.nodes]/[proxy.groups]/[[proxy.rules]]/[proxy.inbound]; configure openvpn alone",
      );
    }
    if (!context.engine.configFile) {
      throw new Error("proxy.engines.openvpn.config_file is required");
    }
    return readFileSync(context.engine.configFile, "utf8");
  },
  validateArgs(_context, configPath) {
    return ["--config", configPath, "--test-crypto"];
  },
  runArgs(_context, configPath) {
    return ["--config", configPath];
  },
  probe() {
    return Promise.resolve({ ok: true });
  },
});

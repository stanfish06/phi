import { existsSync, readFileSync } from "node:fs";

function unescapeDoubleQuoted(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] as string;
    if (char !== "\\") {
      output += char;
      continue;
    }
    index += 1;
    const next = value[index];
    if (next === undefined) {
      output += "\\";
      break;
    }
    switch (next) {
      case "n":
        output += "\n";
        break;
      case "r":
        output += "\r";
        break;
      case "t":
        output += "\t";
        break;
      case "\\":
        output += "\\";
        break;
      case '"':
        output += '"';
        break;
      default:
        output += next;
        break;
    }
  }
  return output;
}

export function parseDotEnv(content: string, source = ".env"): Record<string, string> {
  const values: Record<string, string> = {};
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = (lines[index] as string).trim();
    if (!raw || raw.startsWith("#")) continue;
    let line = raw;
    if (/^export\s+/.test(line)) line = line.replace(/^export\s+/, "");
    const equals = line.indexOf("=");
    if (equals <= 0) {
      throw new Error(`${source}:${index + 1}: expected KEY=VALUE`);
    }
    const key = line.slice(0, equals).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`${source}:${index + 1}: invalid variable name ${JSON.stringify(key)}`);
    }
    let value = line.slice(equals + 1).trim();
    if (value.startsWith("'")) {
      let end = 1;
      while (end < value.length && value[end] !== "'") end += 1;
      if (end >= value.length) {
        throw new Error(`${source}:${index + 1}: unterminated single-quoted value`);
      }
      const rest = value.slice(end + 1).trim();
      if (rest && !rest.startsWith("#")) {
        throw new Error(`${source}:${index + 1}: unexpected characters after value`);
      }
      value = value.slice(1, end);
    } else if (value.startsWith('"')) {
      let end = 1;
      let escaped = false;
      for (; end < value.length; end += 1) {
        const char = value[end];
        if (escaped) {
          escaped = false;
        } else if (char === "\\") {
          escaped = true;
        } else if (char === '"') {
          break;
        }
      }
      if (end >= value.length) {
        throw new Error(`${source}:${index + 1}: unterminated double-quoted value`);
      }
      const rest = value.slice(end + 1).trim();
      if (rest && !rest.startsWith("#")) {
        throw new Error(`${source}:${index + 1}: unexpected characters after value`);
      }
      value = unescapeDoubleQuoted(value.slice(1, end));
    } else {
      const comment = value.search(/\s#/);
      if (comment >= 0) value = value.slice(0, comment).trim();
    }
    values[key] = value;
  }
  return values;
}

export function loadDotEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  return parseDotEnv(readFileSync(filePath, "utf8"), filePath);
}

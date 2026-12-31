import { describe, expect, test } from "bun:test";
import { formatOutput, formatTable } from "./format";
import { formatHelp } from "./help";
import { parseMessagesArgs } from "./messages";
import { configToView, formatConfig } from "./config-view";
import type { PhiConfig } from "@phi/shared";

describe("CLI formatting and help", () => {
  test("formats table, csv and json", () => {
    const rows = [
      { id: 1, body: 'hello, "world"' },
      { id: 2, body: null },
    ];
    expect(formatTable(["id", "body"], rows)).toContain("hello");
    expect(formatOutput(["id", "body"], rows, "csv")).toBe('id,body\n1,"hello, ""world"""\n2,');
    expect(JSON.parse(formatOutput(["id", "body"], rows, "json", { items: rows }))).toEqual({
      items: rows,
    });
  });

  test("pretty prints effective config with secrets redacted", () => {
    const config: PhiConfig = {
      configPath: "/tmp/phi.toml",
      configExists: true,
      backup: { dir: "/tmp/backups", keep: 14, targets: [] },
      proxy: {
        nodes: [],
        groups: [],
        rules: [],
        ruleSets: [],
        final: "direct",
        subscriptions: [],
        engines: [],
      },
      mail: {
        enabled: true,
        listen: { host: "127.0.0.1", port: 8787 },
        authTokenConfigured: true,
        databasePath: "/tmp/data/phi.db",
        sources: [
          {
            name: "us-line",
            type: "webhook",
            country: "US",
            phoneNumber: "+12025550123",
            token: "secret-token",
          },
        ],
        accounts: [
          {
            name: "gmail",
            type: "imap",
            host: "imap.gmail.com",
            port: 993,
            tls: true,
            username: "me@example.com",
            password: "secret-password",
            folderPrefix: "gmail",
            folders: ["INBOX"],
            pollIntervalSeconds: 60,
          },
        ],
      },
    };
    const text = formatConfig(config, false);
    expect(text).toContain("/tmp/data/phi.db");
    expect(text).toContain("imap.gmail.com");
    expect(text).toContain("[redacted]");
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("secret-password");
    expect(text).toContain("INBOX");
    expect(configToView(config).mail.databasePath).toBe("/tmp/data/phi.db");
    expect(configToView(config).mail.accounts[0]?.password).toBe("[redacted]");
  });
  test("parses structured message query options", () => {
    expect(
      parseMessagesArgs([
        "verification",
        "code",
        "--source",
        "twilio-us",
        "--country",
        "US",
        "--limit",
        "20",
        "--offset=5",
        "--format",
        "json",
      ]),
    ).toEqual({
      query: {
        q: "verification code",
        source: "twilio-us",
        country: "US",
        limit: 20,
        offset: 5,
      },
      format: "json",
      output: undefined,
    });
    expect(() => parseMessagesArgs(["--limit", "9999"])).toThrow("limit");
    expect(() => parseMessagesArgs(["--nope"])).toThrow("unknown option");
  });

  test("help is grouped and colorized when requested", () => {
    const plain = formatHelp([], 80, false);
    expect(plain).toContain("Services:");
    expect(plain).toContain("Messages:");
    expect(plain).toContain("Email:");
    expect(plain).toContain("Config:");
    expect(plain).toContain("messages find [QUERY]");
    expect(plain).toContain("email find [QUERY]");
    expect(plain).toContain("email sync [ACCOUNT]");
    expect(plain).toContain("config");
    expect(plain).not.toContain("\x1b[");

    const colored = formatHelp([], 80, true);
    expect(colored).toContain("\x1b[1;33mServices:\x1b[0m");

    const emailHelp = formatHelp(["email"], 80, false);
    expect(emailHelp).toContain("Email commands:");
    expect(emailHelp).not.toContain("Services:");

    const findHelp = formatHelp(["email", "find"], 80, false);
    expect(findHelp).toContain("Usage: phi");
    expect(findHelp).toContain("mu's query language");
    expect(findHelp).toContain("--format");
  });
});

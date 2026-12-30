import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const cliEntry = path.resolve(import.meta.dir, "index.ts");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function runCli(
  args: string[],
  env: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, cliEntry, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function fixture(dir: string): { file: string; second: string } {
  const raw = [
    "From: Alice <alice@example.com>",
    "To: Me <me@example.com>",
    "Subject: Hello CLI",
    "Date: Mon, 01 Jan 2024 10:00:00 +0000",
    "Message-Id: <cli-m1@example.com>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "cli body capybara",
    "--b",
    'Content-Type: text/plain; name="notes.txt"',
    'Content-Disposition: attachment; filename="notes.txt"',
    "",
    "attached notes",
    "--b--",
    "",
  ].join("\n");
  const file = path.join(dir, "hello.eml");
  writeFileSync(file, raw);
  const second = path.join(dir, "second.eml");
  writeFileSync(
    second,
    [
      "From: Bob <bob@example.com>",
      "To: Me <me@example.com>",
      "Subject: Second message",
      "Date: Tue, 02 Jan 2024 11:00:00 +0000",
      "Message-Id: <cli-m2@example.com>",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "second body",
      "",
    ].join("\r\n"),
  );
  return { file, second };
}

describe("phi CLI email workflow", () => {
  test("imports, searches, views, exports, extracts, labels, cfind, moves and removes messages", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "phi-email-cli-"));
    tempDirs.push(dir);
    const { file, second } = fixture(dir);
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const configPath = path.join(dir, "phi.toml");
    writeFileSync(configPath, '[services.mail]\nenabled = true\nlisten = "127.0.0.1:8787"\n');
    const env = {
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      NO_COLOR: "1",
    };
    const cfg = ["--config", configPath];

    const init = await runCli(
      ["email", "init", "--personal-address", "me@example.com", ...cfg],
      env,
    );
    expect(init.code).toBe(0);
    expect(init.stdout).toContain("Initialized email store");
    expect(init.stdout).not.toContain("Maildir");

    const add = await runCli(["email", "add", file, second, ...cfg], env);
    expect(add.code).toBe(0);
    expect(add.stdout).toContain("imported");
    expect(add.stdout).toContain("id ");
    expect(existsSync(path.join(home, "Maildir"))).toBe(false);

    const index = await runCli(["email", "index", ...cfg], env);
    expect(index.code).toBe(0);
    expect(index.stdout).toContain("reparsed 2/2");

    const info = await runCli(["email", "info", "store", ...cfg], env);
    expect(info.stdout).toContain("messages: 2");
    expect(info.stdout).not.toContain("maildir:");
    const fields = await runCli(["email", "info", "fields", ...cfg], env);
    expect(fields.stdout).toContain("flag");
    const folders = await runCli(["email", "info", "maildirs", ...cfg], env);
    expect(folders.stdout).toContain("/imported\t2");

    const found = await runCli(["email", "find", "from:alice", "--format", "json2", ...cfg], env);
    expect(found.code).toBe(0);
    const parsed = JSON.parse(found.stdout) as Array<Record<string, unknown>>;
    expect(parsed[0]?.subject).toBe("Hello CLI");
    expect(parsed[0]?.maildir).toBe("/imported");
    expect(String(parsed[0]?.path)).toMatch(/^db:\/\/email\/\d+$/);

    const plain = await runCli(["email", "find", "subject:Hello", "--fields", "d s", ...cfg], env);
    expect(plain.stdout).toContain("Hello CLI");

    const analyze = await runCli(["email", "find", "from:alice", "--analyze", ...cfg], env);
    expect(analyze.stdout).toContain("parsed query");
    expect(analyze.stdout).toContain("SQL:");

    const labels = await runCli(
      ["email", "labels", "update", "from:alice", "--labels", "+work,+important", ...cfg],
      env,
    );
    expect(labels.code).toBe(0);
    const labelList = await runCli(["email", "labels", "list", ...cfg], env);
    expect(labelList.stdout).toContain("important");
    expect(labelList.stdout).toContain("work");
    const labeled = await runCli(["email", "find", "label:work", ...cfg], env);
    expect(labeled.stdout).toContain("Hello CLI");

    const exportLabelsFile = path.join(dir, "labels.txt");
    const exportedLabels = await runCli(
      ["email", "labels", "export", exportLabelsFile, ...cfg],
      env,
    );
    expect(exportedLabels.code).toBe(0);
    expect(readFileSync(exportLabelsFile, "utf8")).toContain("labels:important,work");
    await runCli(["email", "labels", "clear", "from:alice", ...cfg], env);
    const clearCheck = await runCli(["email", "find", "label:work", ...cfg], env);
    expect(clearCheck.stdout).toBe("");
    const importedLabels = await runCli(
      ["email", "labels", "import", exportLabelsFile, ...cfg],
      env,
    );
    expect(importedLabels.code).toBe(0);
    expect(importedLabels.stdout).toContain("updated 1");
    await runCli(["email", "labels", "clear", "from:alice", ...cfg], env);

    const contacts = await runCli(["email", "cfind", "alice", "--format", "json", ...cfg], env);
    expect(contacts.code).toBe(0);
    const contactList = JSON.parse(contacts.stdout) as Array<{ email: string }>;
    expect(contactList[0]?.email).toBe("alice@example.com");
    const contactsFile = path.join(dir, "contacts.json");
    const contactsOut = await runCli(
      ["email", "cfind", "alice", "--format", "json", "--output", contactsFile, ...cfg],
      env,
    );
    expect(contactsOut.code).toBe(0);
    expect(JSON.parse(readFileSync(contactsFile, "utf8"))[0].email).toBe("alice@example.com");

    const latestPath = await runCli(
      ["email", "find", "maildir:/imported", "-z", "-n", "1", "-f", "l", ...cfg],
      env,
    );
    const ref = latestPath.stdout.trim();
    expect(ref).toMatch(/^db:\/\/email\/\d+$/);
    const view = await runCli(["email", "view", ref, ...cfg], env);
    expect(view.code).toBe(0);
    expect(view.stdout).toContain("Subject: Second message");
    expect(view.stdout).toContain("second body");

    const viewFile = path.join(dir, "view.txt");
    const viewOut = await runCli(["email", "view", ref, "--output", viewFile, ...cfg], env);
    expect(viewOut.code).toBe(0);
    expect(readFileSync(viewFile, "utf8")).toContain("second body");

    const singleMd = path.join(dir, "hello.md");
    const exportMd = await runCli(
      ["email", "export", "subject:Hello", "--format", "md", "--output", singleMd, ...cfg],
      env,
    );
    expect(exportMd.code).toBe(0);
    expect(readFileSync(singleMd, "utf8")).toContain("# Hello CLI");
    expect(readFileSync(singleMd, "utf8")).toContain("cli body capybara");

    const batchJson = path.join(dir, "all.json");
    const exportJson = await runCli(
      ["email", "export", "maildir:/imported", "--format", "json", "--output", batchJson, ...cfg],
      env,
    );
    expect(exportJson.code).toBe(0);
    const exportedMessages = JSON.parse(readFileSync(batchJson, "utf8")) as Array<{
      subject: string;
      body: string;
    }>;
    expect(exportedMessages).toHaveLength(2);
    expect(exportedMessages.map((item) => item.subject).sort()).toEqual([
      "Hello CLI",
      "Second message",
    ]);

    const batchDir = path.join(dir, "eml-out");
    const exportMbox = await runCli(
      [
        "email",
        "export",
        "maildir:/imported",
        "--format",
        "eml",
        "--output",
        `${batchDir}/`,
        ...cfg,
      ],
      env,
    );
    expect(exportMbox.code).toBe(0);
    const emlFiles = readFileSync(path.join(dir, "eml-out", "000001-hello-cli.eml"), "utf8");
    expect(emlFiles).toContain("Subject: Hello CLI");
    expect(existsSync(path.join(batchDir, "000002-second-message.eml"))).toBe(true);

    const mboxFile = path.join(dir, "all.mbox");
    const exportMboxFile = await runCli(
      ["email", "export", "from:alice", "--format", "mbox", "--output", mboxFile, ...cfg],
      env,
    );
    expect(exportMboxFile.code).toBe(0);
    expect(readFileSync(mboxFile, "utf8")).toContain("Subject: Hello CLI");

    const findJsonFile = path.join(dir, "find.json");
    const findOut = await runCli(
      ["email", "find", "from:alice", "--format", "json2", "--output", findJsonFile, ...cfg],
      env,
    );
    expect(findOut.code).toBe(0);
    expect(JSON.parse(readFileSync(findJsonFile, "utf8"))[0].subject).toBe("Hello CLI");

    const extractList = await runCli(["email", "extract", ref, ...cfg], env);
    expect(extractList.stdout).toContain("MIME-parts in this message");

    const helloRef = (
      await runCli(["email", "find", "subject:Hello", "-f", "l", ...cfg], env)
    ).stdout.trim();
    const outDir = path.join(dir, "out");
    const extract = await runCli(
      ["email", "extract", "-a", helloRef, "--target-dir", outDir, ...cfg],
      env,
    );
    expect(extract.code).toBe(0);
    expect(existsSync(path.join(outDir, "notes.txt"))).toBe(true);

    const moved = await runCli(
      ["email", "move", helloRef, "/archive", "--flags", "+F", ...cfg],
      env,
    );
    expect(moved.code).toBe(0);
    expect(moved.stdout).toContain("folder=/archive flags=F");
    const archiveFind = await runCli(["email", "find", "maildir:/archive", ...cfg], env);
    expect(archiveFind.stdout).toContain("Hello CLI");

    const removed = await runCli(["email", "remove", helloRef, ...cfg], env);
    expect(removed.code).toBe(0);
    expect(removed.stdout).toContain("removed 1");
    const afterRemove = await runCli(["email", "find", "subject:Hello", ...cfg], env);
    expect(afterRemove.stdout).toBe("");

    const configJson = await runCli(["config", "--json", ...cfg], env);
    expect(configJson.code).toBe(0);
    const configView = JSON.parse(configJson.stdout) as {
      configPath: string;
      mail: { databasePath: string };
    };
    expect(configView.mail.databasePath).toBe(path.join(env.XDG_DATA_HOME, "phi", "phi.db"));
    expect(configView.configPath).toBe(configPath);
    const configText = await runCli(["config", ...cfg], env);
    expect(configText.code).toBe(0);
    expect(configText.stdout).toContain("database");
    expect(configText.stdout).toContain(path.join(env.XDG_DATA_HOME, "phi", "phi.db"));
    const configFile = path.join(dir, "config.json");
    const configOut = await runCli(["config", "--output", configFile, ...cfg], env);
    expect(configOut.code).toBe(0);
    expect(JSON.parse(readFileSync(configFile, "utf8")).mail.databasePath).toContain("phi.db");

    const verify = await runCli(["email", "verify", ref, ...cfg], env);
    expect(verify.code).toBe(1);

    const emptyView = await runCli(["email", "view", "", ...cfg], env);
    expect(emptyView.code).toBe(1);
    expect(emptyView.stderr).toContain("message reference is empty");

    const help = await runCli(["--help"], env);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Email:");
    expect(help.stdout).toContain("messages find [QUERY]");
    expect(help.stdout).toContain("Config:");
    const helpFind = await runCli(["email", "find", "--help"], env);
    expect(helpFind.code).toBe(0);
    expect(helpFind.stdout).toContain("mu's query language");
    const helpExport = await runCli(["email", "export", "--help"], env);
    expect(helpExport.code).toBe(0);
    expect(helpExport.stdout).toContain("--output");
  }, 20000);
});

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

function fixtureMaildir(): { dir: string; maildir: string; file: string; attachmentFile: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "phi-email-cli-"));
  tempDirs.push(dir);
  const maildir = path.join(dir, "Maildir");
  const inbox = path.join(maildir, "inbox");
  for (const sub of ["cur", "new", "tmp"]) mkdirSync(path.join(inbox, sub), { recursive: true });
  mkdirSync(path.join(maildir, "archive", "cur"), { recursive: true });
  mkdirSync(path.join(maildir, "archive", "new"), { recursive: true });
  mkdirSync(path.join(maildir, "archive", "tmp"), { recursive: true });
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
  const file = path.join(inbox, "cur", "cli-m1:2,S");
  writeFileSync(file, raw);
  return { dir, maildir, file, attachmentFile: path.join(dir, "notes.txt") };
}

describe("phi CLI email workflow", () => {
  test("initializes, indexes, finds, views, extracts, labels, cfind and moves", async () => {
    const { dir, maildir, file } = fixtureMaildir();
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
      ["email", "init", "--maildir", maildir, "--personal-address", "me@example.com", ...cfg],
      env,
    );
    expect(init.code).toBe(0);
    expect(init.stdout).toContain("Initialized email store");

    const index = await runCli(["email", "index", ...cfg], env);
    expect(index.code).toBe(0);
    expect(index.stdout).toContain("indexed 1");

    const info = await runCli(["email", "info", "store", ...cfg], env);
    expect(info.stdout).toContain("messages: 1");
    const fields = await runCli(["email", "info", "fields", ...cfg], env);
    expect(fields.stdout).toContain("flag");

    const found = await runCli(["email", "find", "from:alice", "--format", "json2", ...cfg], env);
    expect(found.code).toBe(0);
    const parsed = JSON.parse(found.stdout) as Array<Record<string, unknown>>;
    expect(parsed[0]?.subject).toBe("Hello CLI");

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

    const exportFile = path.join(dir, "labels.txt");
    const exported = await runCli(["email", "labels", "export", exportFile, ...cfg], env);
    expect(exported.code).toBe(0);
    expect(readFileSync(exportFile, "utf8")).toContain("labels:important,work");
    await runCli(["email", "labels", "clear", "from:alice", ...cfg], env);
    const clearCheck = await runCli(["email", "find", "label:work", ...cfg], env);
    expect(clearCheck.stdout).toBe("");
    const imported = await runCli(["email", "labels", "import", exportFile, ...cfg], env);
    expect(imported.code).toBe(0);
    expect(imported.stdout).toContain("updated 1");

    const contacts = await runCli(["email", "cfind", "alice", "--format", "json", ...cfg], env);
    expect(contacts.code).toBe(0);
    const contactList = JSON.parse(contacts.stdout) as Array<{ email: string }>;
    expect(contactList[0]?.email).toBe("alice@example.com");

    const view = await runCli(["email", "view", file, ...cfg], env);
    expect(view.code).toBe(0);
    expect(view.stdout).toContain("Subject: Hello CLI");
    expect(view.stdout).toContain("cli body capybara");

    const extractList = await runCli(["email", "extract", file, ...cfg], env);
    expect(extractList.stdout).toContain("MIME-parts in this message");
    const outDir = path.join(dir, "out");
    const extract = await runCli(
      ["email", "extract", "-a", file, "--target-dir", outDir, ...cfg],
      env,
    );
    expect(extract.code).toBe(0);
    expect(existsSync(path.join(outDir, "notes.txt"))).toBe(true);

    const moved = await runCli(["email", "move", file, "--flags", "+F", ...cfg], env);
    expect(moved.code).toBe(0);
    expect(moved.stdout).toContain(":2,FS");
    expect(existsSync(file)).toBe(false);

    const newMaildir = path.join(dir, "new-maildir");
    const mkdir = await runCli(["email", "mkdir", newMaildir], env);
    expect(mkdir.code).toBe(0);
    expect(existsSync(path.join(newMaildir, "cur"))).toBe(true);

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

    const verify = await runCli(["email", "verify", file, ...cfg], env);
    expect(verify.code).toBe(1);

    const help = await runCli(["--help"], env);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Email:");
    expect(help.stdout).toContain("messages [QUERY]");
    expect(help.stdout).toContain("Config:");
    const helpFind = await runCli(["email", "find", "--help"], env);
    expect(helpFind.code).toBe(0);
    expect(helpFind.stdout).toContain("mu's query language");
  }, 15000);
});

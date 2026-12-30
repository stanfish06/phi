import type { ColorStream } from "./format";
import { colorEnabled } from "./format";

type Row = readonly [string, string];

const GROUPS: Array<{ title: string; commands: Row[] }> = [
  {
    title: "Services",
    commands: [
      ["up", "Validate config and start enabled services in the background"],
      ["down", "Stop background services"],
      ["status", "Show local service state"],
      ["logs", "Show recent mail daemon logs"],
    ],
  },
  {
    title: "Messages",
    commands: [["messages [QUERY]", "Search and list stored phone messages"]],
  },
  {
    title: "Email",
    commands: [
      ["email init", "Initialize the email store and Maildir root"],
      ["email index", "Scan Maildirs and index messages"],
      ["email sync [ACCOUNT]", "Pull configured IMAP accounts into Maildirs and index"],
      ["email find [QUERY]", "Search email with the mu query language"],
      ["email view [FILE...]", "Render message files or stdin"],
      ["email extract [FILE]", "List or save MIME parts and attachments"],
      ["email mkdir DIR...", "Create Maildir directories"],
      ["email add FILE...", "Add specific Maildir message files"],
      ["email remove FILE...", "Remove messages from the email store"],
      ["email move SRC [TARGET]", "Move messages or change Maildir flags"],
      ["email labels <cmd>", "Update, clear, list, export or import labels"],
      ["email cfind [PATTERN]", "Search the contacts cache"],
      ["email info [TOPIC]", "Show store, fields or maildir information"],
      ["email verify [FILE...]", "Verify PGP/MIME signatures"],
    ],
  },
  {
    title: "Config",
    commands: [["config", "Pretty-print the effective config, including the database path"]],
  },
];

interface CommandHelp {
  usage: string;
  description: string;
  flags: Row[];
  examples: string[];
}

const HELP: Record<string, CommandHelp> = {
  up: {
    usage: "[--config PATH]",
    description: "Load phi.toml, start the mail daemon in the background and wait for /health.",
    flags: [["--config PATH", "Select the config file"]],
    examples: ["up"],
  },
  down: {
    usage: "[--config PATH]",
    description: "Stop the running mail daemon and clean stale pid files.",
    flags: [["--config PATH", "Select the config file"]],
    examples: ["down"],
  },
  status: {
    usage: "[--json] [--config PATH]",
    description: "Report mail service state from local pid files without network calls.",
    flags: [["--json", "Print one JSON object"]],
    examples: ["status", "status --json"],
  },
  logs: {
    usage: "[--lines N] [--config PATH]",
    description: "Print the tail of the mail daemon log.",
    flags: [["--lines N", "Number of lines (default 50)"]],
    examples: ["logs --lines 100"],
  },
  messages: {
    usage: "[QUERY] [OPTIONS]",
    description:
      "Query stored phone messages with structured filters, full-text search and output formats.",
    flags: [
      ["-s, --source NAME", "Filter by configured line source"],
      ["--country CC", "Filter by ISO country code"],
      ["--from NUMBER", "Filter by sender number or raw sender"],
      ["--since TIME", "Lower bound (ISO date or epoch milliseconds)"],
      ["--until TIME", "Upper bound (ISO date or epoch milliseconds)"],
      ["-n, --limit N", "Page size (default 50, max 500)"],
      ["--offset N", "Page offset"],
      ["-o, --format FORMAT", "table (default), json or csv"],
    ],
    examples: ['messages "verification code"', "messages --source twilio-us --format json"],
  },
  "email init": {
    usage: "[--maildir PATH] [--personal-address ADDR]... [--ignored-address ADDR]... [--reinit]",
    description: "Initialize the email store, Maildir root, address filters and index settings.",
    flags: [
      ["-m, --maildir PATH", "Maildir root (default MAILDIR or ~/Maildir)"],
      ["--personal-address ADDR", "Personal email/regex; repeatable"],
      ["--ignored-address ADDR", "Ignored contact regex; repeatable"],
      ["--max-message-size N", "Skip files larger than N bytes"],
      ["--support-ngrams", "Enable ngram indexing"],
      ["--enable-extractors", "Enable attachment text extractors"],
      ["--reinit", "Clear indexed email data, keep settings"],
    ],
    examples: ["email init --maildir ~/Maildir --personal-address me@example.com"],
  },
  "email index": {
    usage: "[--nocleanup] [--lazy-check] [--reindex] [--quiet]",
    description: "Scan the configured Maildirs and index messages, contacts and threads.",
    flags: [
      ["--lazy-check", "Skip unchanged Maildir folders"],
      ["--nocleanup", "Keep database rows whose files disappeared"],
      ["--reindex", "Reindex every message"],
      ["--quiet", "Suppress the summary line"],
    ],
    examples: ["email index", "email index --reindex"],
  },
  "email sync": {
    usage: "[ACCOUNT] [--full] [--quiet]",
    description:
      "Connect to configured [mail.accounts.<name>] IMAP servers, fetch new messages into Maildir and index changes. Runs without the mail daemon; the daemon polls enabled accounts too.",
    flags: [
      ["--full", "Reset folder state and refetch from UID 1"],
      ["--quiet", "Suppress summary lines"],
    ],
    examples: ["email sync gmail", "email sync --full"],
  },
  "email find": {
    usage: "[OPTIONS] [QUERY...]",
    description:
      "Search indexed email using mu's query language (fields, AND/OR/NOT, ranges, regex).",
    flags: [
      ["-f, --fields CHARS", 'Output field codes (default "d f s")'],
      ["-s, --sortfield FIELD", "Sort field (date, from, subject, size...)"],
      ["-z, --reverse", "Reverse sort order"],
      ["-n, --maxnum N", "Maximum results"],
      ["-o, --format FORMAT", "plain, links, xml, sexp, json or json2"],
      ["-t, --threads", "Threaded plain output"],
      ["-r, --include-related", "Include other messages in matching threads"],
      ["-u, --skip-dups", "Hide duplicate message-ids"],
      ["--analyze", "Print parsed query and SQL"],
      ["-b, --bookmark NAME", "Prepend a bookmark from ~/.config/phi/bookmarks"],
    ],
    examples: [
      'email find "from:alice subject:invoice"',
      'email find "flag:unread" --format json2',
    ],
  },
  "email view": {
    usage: "[--format plain|html|sexp] [FILE...]",
    description: "Display message headers and body from files or stdin.",
    flags: [
      ["-o, --format FORMAT", "plain (default), html or sexp"],
      ["--summary-len N", "Show only the first N body lines"],
      ["--decrypt", "Decrypt message first"],
    ],
    examples: ["email view ~/Maildir/inbox/cur/msg:2,S"],
  },
  "email extract": {
    usage: "[OPTIONS] [FILE] [PATTERN]",
    description: "List MIME parts or save attachments/parts from a message.",
    flags: [
      ["-a, --save-attachments", "Save attachment parts"],
      ["--save-all", "Save all leaf MIME parts"],
      ["--parts 1,2", "Save numbered parts"],
      ["--target-dir DIR", "Destination directory"],
      ["--overwrite", "Overwrite existing files"],
      ["--play", "Open saved files with the default application"],
    ],
    examples: ["email extract msgfile", "email extract -a msgfile --target-dir ./out"],
  },
  "email labels": {
    usage: "<update|clear|list|restore-list|export|import> ...",
    description: "Manage message labels stored outside the message files.",
    flags: [
      ["--labels +foo,-bar", "Labels to add/remove"],
      ["-n, --dry-run", "Print changes without applying"],
    ],
    examples: [
      'email labels update "subject:project" --labels +project',
      "email labels list",
      "email labels export",
    ],
  },
  "email cfind": {
    usage: "[OPTIONS] [PATTERN]",
    description: "Search the contacts cache built while indexing messages.",
    flags: [
      ["-o, --format FORMAT", "plain, mutt-alias, mutt-ab, wl, org-contact, bbdb, csv or json"],
      ["-p, --personal", "Only contacts from personal messages"],
      ["--after T", "Last seen after epoch seconds"],
      ["-n, --maxnum N", "Maximum contacts"],
    ],
    examples: ["email cfind alice --format json"],
  },
  "email info": {
    usage: "[mu|store|fields|maildirs]",
    description: "Show version, store settings/counts, query fields or maildirs.",
    flags: [],
    examples: ["email info store", "email info fields"],
  },
  "email move": {
    usage: "SRC [--flags FLAGS] [TARGET]",
    description:
      "Move a message between Maildirs or change its flags in both filesystem and store.",
    flags: [
      ["--flags FLAGS", "Absolute flags (e.g. SF) or relative (+S-D)"],
      ["--change-name", "Assign a new basename"],
      ["--update-dups", "Apply flag changes to duplicates"],
      ["-n, --dry-run", "Print target path only"],
    ],
    examples: [
      "email move /Maildir/inbox/cur/msg --flags +S",
      "email move /Maildir/inbox/cur/msg /archive",
    ],
  },
  "email verify": {
    usage: "[OPTIONS] [FILE...]",
    description:
      "Verify PGP/MIME signed messages with gpg; exits non-zero when verification fails.",
    flags: [
      ["--decrypt", "Decrypt encrypted messages"],
      ["-r, --auto-retrieve", "Ask gpg to retrieve missing keys"],
      ["--verbose", "Show full gpg output"],
    ],
    examples: ["email verify signed.eml"],
  },
  config: {
    usage: "[--json] [--config PATH]",
    description:
      "Pretty-print the resolved phi config: service settings, database path, phone sources and IMAP accounts. Secrets are shown as redacted.",
    flags: [["--json", "Print machine-readable JSON"]],
    examples: ["config", "config --json"],
  },
};

function findCommandHelp(args: string[]): CommandHelp | undefined {
  const key = args.join(" ");
  if (HELP[key]) return HELP[key];
  // allow `phi email --help` and `phi messages --help` while flags are stripped
  const joined = args.filter((part) => !part.startsWith("-")).join(" ");
  if (HELP[joined]) return HELP[joined];
  if (args.length === 2 && ["email", "messages", "config"].includes(args[0] as string))
    return HELP[args[0] as string];
  return undefined;
}

export function formatHelp(args: string[], columns: number, color: boolean): string {
  const paint = (code: string, text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const heading = (text: string) => paint("1;33", text);
  const label = (text: string) => paint("1;32", text);
  const syntax = (text: string) => paint("35", text);
  const width = Math.min(columns || 80, 100);
  const out: string[] = [];
  const section = (title: string, rows: readonly Row[]) => {
    if (rows.length === 0) return;
    out.push("", heading(`${title}:`));
    const pad = Math.max(...rows.map(([key]) => key.length)) + 4;
    for (const [key, description] of rows) {
      const indent = width - pad < 22 ? 4 : pad;
      let line = `  ${label(key)}`;
      let length = key.length + 2;
      if (indent < pad) {
        out.push(line);
        line = "";
        length = 0;
      }
      for (const word of description.split(" ")) {
        if (length > indent && length + 1 + word.length > width) {
          out.push(line);
          line = "";
          length = 0;
        }
        const gap = Math.max(1, indent - length);
        line += `${" ".repeat(gap)}${word}`;
        length += gap + word.length;
      }
      out.push(line);
    }
  };
  const command = findCommandHelp(args);
  if (command) {
    out.push(heading(command.description));
    out.push(`${heading("Usage:")} ${label("phi")} ${syntax(command.usage)}`);
    if (command.flags.length) section("Flags", command.flags);
    if (command.examples.length) {
      out.push("", heading("Examples:"));
      for (const example of command.examples) {
        out.push(`  ${paint("36", "$")} phi ${example}`);
      }
    }
    return out.join("\n");
  }

  out.push(
    heading("phi") + "  " + paint("2", "Local message indexing and phone/proxy line management"),
  );
  out.push("", `${heading("Usage:")} ${label("phi")} ${syntax("<command> [arguments] [flags]")}`);
  for (const group of GROUPS) {
    if (args.length === 1 && args[0] === "email") {
      const email = group.commands.filter(([name]) => name.startsWith("email "));
      if (email.length > 0) section("Email commands", email);
      continue;
    }
    section(group.title, group.commands);
  }
  if (args.length === 0 || args[0] !== "email")
    section("Global flags", [
      ["-h, --help", "Show help"],
      ["--config PATH", "Config file (default $PHI_CONFIG or ~/.config/phi/phi.toml)"],
      ["NO_COLOR", "Disable ANSI colors"],
    ]);
  out.push("", heading("Examples:"));
  for (const example of [
    "up",
    'messages "verification code" --format json',
    'email find "from:alice" --format json2',
  ]) {
    out.push(`  ${paint("36", "$")} phi ${example}`);
  }
  out.push(
    "",
    paint("2", "Run phi <command> --help or phi email <command> --help for command details."),
  );
  return out.join("\n");
}

export function printHelp(args: string[], stream: NodeJS.WriteStream = process.stdout): void {
  const color = colorEnabled(stream as ColorStream);
  stream.write(`${formatHelp(args, stream.columns ?? 80, color)}\n`);
}

import type { ColorStream } from "./format";
import { colorEnabled } from "./format";

type Row = readonly [string, string];

const GROUPS: Array<{ title: string; commands: Row[] }> = [
  {
    title: "Services",
    commands: [
      [
        "up [TARGET...]",
        "Start services: all (default), mail, messages, email, proxy or an engine",
      ],
      [
        "down [TARGET...]",
        "Stop services: all (default), mail, messages, email, proxy or an engine",
      ],
      ["status [--watch]", "Show per-service state or monitor continuously"],
      ["logs", "Show recent mail daemon logs"],
    ],
  },
  {
    title: "Messages",
    commands: [
      ["messages find [QUERY]", "Search and list stored phone messages"],
      ["messages view ID...", "Render stored phone messages"],
      ["messages export [ID|QUERY]", "Export phone messages as txt, md, json, jsonl or csv"],
      ["messages info [TOPIC]", "Show message store or source/line counts"],
      ["messages remove ID...", "Delete stored phone messages"],
    ],
  },
  {
    title: "Email",
    commands: [
      ["email init", "Initialize the email store and address filters"],
      ["email index", "Reparse stored messages and rebuild search and contacts"],
      ["email sync [ACCOUNT]", "Pull configured IMAP accounts into SQLite"],
      ["email find [QUERY]", "Search stored email with the mu query language"],
      ["email view [REF...]", "Render stored messages, files or stdin"],
      ["email export [ID|QUERY]", "Export messages as txt, md, json, eml, mbox..."],
      ["email extract [REF]", "List or save MIME parts and attachments"],
      ["email add FILE...", "Import .eml files into SQLite"],
      ["email remove ID...", "Delete stored messages by id"],
      ["email move ID [FOLDER]", "Move messages between folders or change flags"],
      ["email labels <cmd>", "Update, clear, list, export or import labels"],
      ["email cfind [PATTERN]", "Search the contacts cache"],
      ["email info [TOPIC]", "Show store, fields or maildir information"],
      ["email verify [FILE...]", "Verify PGP/MIME signatures"],
    ],
  },
  {
    title: "Proxy",
    commands: [
      ["proxy start [ENGINE...]", "Validate, render and start enabled proxy engines"],
      ["proxy stop [ENGINE...]", "Stop proxy engines"],
      ["proxy check [ENGINE...]", "Check engine process/API status without changing state"],
      ["proxy test [NODE...]", "Test node latency via engine API or TCP fallback"],
      ["proxy pac [--host H] [--port P]", "Generate a PAC file for browser/app proxy routing"],
      ["proxy lan [--json]", "Show LAN addresses, proxy ports and gateway hints"],
      ["proxy export [ENGINE]", "Render an engine profile to stdout or a 0600 file"],
      ["proxy subscription <cmd>", "Add, list, refresh or remove Clash/URI proxy subscriptions"],
    ],
  },
  {
    title: "Server",
    commands: [
      [
        "server render <template>",
        "Generate self-hosted server configs, systemd unit, client node and env",
      ],
    ],
  },
  {
    title: "Backup",
    commands: [
      ["backup [create]", "Create an online SQLite snapshot and push to targets"],
      ["backup list", "List local or target snapshots"],
      ["backup push [FILE]", "Upload a snapshot to configured targets"],
      ["backup pull FILE", "Download a snapshot from a target"],
      ["backup prune", "Delete old local snapshots"],
      ["backup restore FILE", "Restore the database from a snapshot"],
    ],
  },
  {
    title: "Config",
    commands: [
      ["migrate", "Show or apply pending SQLite schema migrations"],
      ["config", "Pretty-print the effective config, including the database path"],
    ],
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
    usage: "[all|mail|messages|email|proxy|ENGINE]... [--config PATH]",
    description:
      "Start selected targets. No argument or all starts messages (HTTP/webhooks), email (IMAP sync) and all enabled proxy engines; mail starts messages+email; proxy or an engine name (singbox/clash/xray/dae/openvpn) starts only proxy engines. Adding a mail component to a running daemon restarts it with the union; proxy engines validate config before spawning and stop at the first failed engine.",
    flags: [["--config PATH", "Select the config file"]],
    examples: ["up", "up all", "up messages", "up email", "up proxy", "up singbox"],
  },
  down: {
    usage: "[all|mail|messages|email|proxy|ENGINE]... [--config PATH]",
    description:
      "Stop selected targets; no argument or all stops mail daemon and enabled proxy engines. Stopping one mail component restarts the daemon with the remaining components; proxy/engine names stop only those engines.",
    flags: [["--config PATH", "Select the config file"]],
    examples: ["down", "down all", "down messages", "down proxy", "down clash"],
  },
  status: {
    usage: "[--json] [--watch|--monitor [--interval N]] [--config PATH]",
    description:
      "Report each service (messages and email) separately from local state: pid, listen URL/sources, IMAP accounts and last sync/error. --watch/--monitor refreshes continuously until Ctrl-C.",
    flags: [
      ["--json", "Print service statuses as a JSON array"],
      ["-w, --watch, --monitor", "Print status continuously"],
      ["--interval N", "Refresh interval in seconds (default 2)"],
      ["--config PATH", "Select the config file"],
    ],
    examples: ["status", "status --json", "status --watch --interval 5"],
  },
  logs: {
    usage: "[--lines N] [--config PATH]",
    description: "Print the tail of the mail daemon log.",
    flags: [["--lines N", "Number of lines (default 50)"]],
    examples: ["logs --lines 100"],
  },
  messages: {
    usage: "<find|view|export|info|remove> ... [--config PATH]",
    description:
      "Phone message commands. Bare `phi messages [QUERY] [options]` is a compatibility alias for `phi messages find`.",
    flags: [],
    examples: [
      'messages find "verification code"',
      "messages view 42",
      "messages export --source us-line --format md --output messages.md",
      "messages info sources",
    ],
  },
  "messages find": {
    usage: "[QUERY] [OPTIONS]",
    description:
      "Query stored phone messages with structured filters, full-text search and output formats. Bare `phi messages [QUERY]` calls this.",
    flags: [
      ["-s, --source NAME", "Filter by configured line source"],
      ["--country CC", "Filter by ISO country code"],
      ["--from NUMBER", "Filter by sender number or raw sender"],
      ["--since TIME", "Lower bound (ISO date or epoch milliseconds)"],
      ["--until TIME", "Upper bound (ISO date or epoch milliseconds)"],
      ["-n, --limit N", "Page size (default 50, max 500)"],
      ["--offset N", "Page offset"],
      ["-o, --format FORMAT", "table (default), json, csv, md or txt"],
      ["--output FILE", "Write the result to a file"],
    ],
    examples: [
      'messages find "verification code"',
      "messages find --source twilio-us --format json",
    ],
  },
  "messages view": {
    usage: "ID... [--format plain|md|json] [--raw] [--output FILE]",
    description:
      "Render one or more stored phone messages by id; --raw prints the stored webhook payload JSON.",
    flags: [
      ["-f, --format FORMAT", "plain (default), md or json"],
      ["--raw", "Print raw webhook payload JSON"],
      ["--output FILE", "Write rendered output to a file"],
    ],
    examples: ["messages view 1", "messages view 1 2 --format json"],
  },
  "messages export": {
    usage: "[ID|QUERY]... [OPTIONS]",
    description:
      "Export selected ids or all messages matching a query. Formats: txt, md, json, jsonl, csv. --output DIR/ or --split writes one file per message (txt/md/json).",
    flags: [
      ["-f, --format FORMAT", "txt (default), md, json, jsonl or csv"],
      ["-o, --output PATH", "Output file, directory ending /, or - for stdout"],
      ["--split", "Write one file per message into output directory"],
      ["-s, --source NAME", "Filter by source"],
      ["--country CC", "Filter by country"],
      ["--from NUMBER", "Filter by sender"],
      ["--since TIME", "Lower time bound"],
      ["--until TIME", "Upper time bound"],
      ["--limit N", "Maximum messages (default all pages)"],
      ["--offset N", "Page offset"],
      ["--quiet", "Suppress wrote summary"],
    ],
    examples: [
      "messages export 42 --format txt --output message.txt",
      "messages export --source us-line --format md --output ./out/",
    ],
  },
  "messages info": {
    usage: "[store|sources|lines] [--output FILE]",
    description: "Show database path, message/line counts, or per-source line counts.",
    flags: [["--output FILE", "Write the info output to a file"]],
    examples: ["messages info store", "messages info sources"],
  },
  "messages remove": {
    usage: "ID...",
    description: "Delete stored phone messages by numeric id (FTS triggers update automatically).",
    flags: [],
    examples: ["messages remove 42"],
  },
  "email init": {
    usage: "[--personal-address ADDR]... [--ignored-address ADDR]... [--reinit]",
    description: "Initialize the SQLite email store, address filters and parser settings.",
    flags: [
      ["--personal-address ADDR", "Personal email/regex; repeatable"],
      ["--ignored-address ADDR", "Ignored contact regex; repeatable"],
      ["--max-message-size N", "Skip files larger than N bytes"],
      ["--support-ngrams", "Enable ngram indexing"],
      ["--enable-extractors", "Enable attachment text extractors"],
      ["--reinit", "Clear indexed email data, keep settings"],
    ],
    examples: ["email init --personal-address me@example.com"],
  },
  "email index": {
    usage: "[--quiet]",
    description:
      "Reparse all stored raw messages and rebuild search fields, parts, threads and contacts.",
    flags: [["--quiet", "Suppress the summary line"]],
    examples: ["email index"],
  },
  "email sync": {
    usage: "[ACCOUNT] [--full] [--quiet]",
    description:
      "Connect to configured [mail.accounts.<name>] IMAP servers and store/update messages directly in SQLite. Runs without the mail daemon; the daemon polls enabled accounts too.",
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
      ["-o, --format FORMAT", "plain, txt, md, xml, sexp, json, json2 or jsonl"],
      ["--output FILE", "Write the result to a file"],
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
    usage: "[--format plain|html|sexp] [--output FILE] [REF...]",
    description: "Display a stored message by id or db://email/<id>, a .eml file, or stdin.",
    flags: [
      ["-o, --format FORMAT", "plain (default), txt, html or sexp"],
      ["--output FILE", "Write rendered output to a file"],
      ["--summary-len N", "Show only the first N body lines"],
      ["--decrypt", "Decrypt message first"],
    ],
    examples: [`email view "$(phi email find 'from:alice' -f l -n 1)"`, "email view db://email/42"],
  },
  "email export": {
    usage: "[ID|QUERY]... [OPTIONS]",
    description:
      "Export one stored message or every matching message to txt, md, html, json, jsonl, eml or mbox. --output DIR or --split writes one file per message.",
    flags: [
      [
        "-f, --format FORMAT",
        "txt, md, html, json, jsonl, eml or mbox (inferred from output extension else txt)",
      ],
      ["-o, --output PATH", "Output file, directory (ending /), or - for stdout"],
      ["--split", "Write one file per message into the output directory"],
      ["-n, --maxnum N", "Maximum messages for query export"],
      ["-z, --reverse", "Newest-first for query export"],
      ["--quiet", "Suppress the wrote path summary"],
    ],
    examples: [
      "email export 42 --format md --output message.md",
      'email export "from:alice" --format eml --output ./out/',
      'email export "subject:invoice" --format json --output invoices.json',
    ],
  },
  "email extract": {
    usage: "[OPTIONS] [REF] [PATTERN]",
    description: "List MIME parts or save attachments/parts from a stored message or file.",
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
    description: "Search the contacts cache built from stored messages.",
    flags: [
      ["-o, --format FORMAT", "plain, mutt-alias, mutt-ab, wl, org-contact, bbdb, csv or json"],
      ["--output FILE", "Write the exported contacts to a file"],
      ["-p, --personal", "Only contacts from personal messages"],
      ["--after T", "Last seen after epoch seconds"],
      ["-n, --maxnum N", "Maximum contacts"],
    ],
    examples: ["email cfind alice --format json"],
  },
  "email info": {
    usage: "[mu|store|fields|maildirs|folders]",
    description: "Show version, store settings/counts, query fields or logical folders.",
    flags: [],
    examples: ["email info store", "email info fields"],
  },
  "email move": {
    usage: "ID [--flags FLAGS] [FOLDER]",
    description: "Update a stored message's logical folder and flags in SQLite.",
    flags: [
      ["--flags FLAGS", "Absolute flags (e.g. SF) or relative (+S-D)"],
      ["--update-dups", "Apply flag changes to duplicate message-ids"],
      ["-n, --dry-run", "Print the planned change without updating"],
    ],
    examples: ["email move 42 --flags +S", "email move 42 /archive --flags +F"],
  },
  "email verify": {
    usage: "[OPTIONS] [REF...]",
    description:
      "Verify PGP/MIME signed stored messages or files with gpg; exits non-zero on failure.",
    flags: [
      ["--decrypt", "Decrypt encrypted messages"],
      ["-r, --auto-retrieve", "Ask gpg to retrieve missing keys"],
      ["--verbose", "Show full gpg output"],
    ],
    examples: ["email verify signed.eml"],
  },
  proxy: {
    usage: "<start|stop|check|test|pac|lan|export|subscription> [ENGINE...]",
    description:
      "Proxy engine lifecycle for enabled [proxy.engines.<name>] entries (singbox, clash, xray, dae, openvpn), node latency tests, PAC/LAN/profile helpers and subscription management. start renders config, validates with the engine binary, stages config under the state directory and spawns detached; check combines pid liveness with the API probe when api_port is set.",
    flags: [],
    examples: ["proxy start", "proxy check clash", "proxy test", "proxy subscription update"],
  },
  "proxy test": {
    usage:
      "[NODE|GROUP...] [--url URL] [--timeout MS] [--concurrency N] [--engine ENGINE] [--tcp] [--json]",
    description:
      "Measure proxy latency for selected nodes/groups (default all). Uses a running sing-box/clash Clash-API /proxies/<name>/delay endpoint when an engine with api_port is running (or --engine names one); otherwise falls back to TCP connect latency to each node server:port, or force TCP with --tcp. Errors on any failed node return non-zero; --json prints per-node results.",
    flags: [
      ["--url URL", "Delay test URL (default http://www.gstatic.com/generate_204)"],
      ["--timeout MS", "Per-node timeout in milliseconds (default 5000)"],
      ["--concurrency N", "Parallel tests (default 4, max 64)"],
      ["--engine NAME", "Require a specific engine with api_port running"],
      ["--tcp", "Skip engine API and test TCP connect latency"],
      ["--json", "Print results as JSON"],
    ],
    examples: [
      "proxy test",
      "proxy test hk jp --concurrency 8",
      "proxy test proxy --engine clash",
      "proxy test --tcp --timeout 2000",
    ],
  },
  "proxy pac": {
    usage: "[--host HOST] [--port PORT] [--output FILE]",
    description:
      "Generate an ES5-compatible FindProxyForURL PAC file from phi rules: domain, domain_suffix, domain_keyword, domain_regex and IPv4 ip_cidr, with DIRECT, reject (blackhole) and proxy targets. Uses an HTTP proxy for mixed_port/http_port or SOCKS5 for socks_port; geosite/geoip/ASN/process/rule_set rules and IPv6 CIDR fail instead of being dropped.",
    flags: [
      ["--host HOST", "Proxy host written into PAC (default 127.0.0.1)"],
      ["--port PORT", "Override proxy port (forces PROXY directive)"],
      ["-o, --output FILE", "Write PAC to a file instead of stdout"],
    ],
    examples: [
      "proxy pac > proxy.pac",
      "proxy pac --host 192.168.1.10 --port 2080 --output /etc/pac/phi.pac",
    ],
  },
  "proxy lan": {
    usage: "[--json]",
    description:
      "Report allow_lan, listen address, configured local ports, non-loopback interface addresses and client proxy URLs, with setup hints for LAN devices and gateway/TUN routing.",
    flags: [["--json", "Print machine-readable JSON"]],
    examples: ["proxy lan", "proxy lan --json"],
  },
  "proxy export": {
    usage: "[ENGINE] [--output FILE] [--quiet]",
    description:
      "Render the effective shared proxy model into a chosen enabled engine's native config (defaults to the only enabled engine) without starting it. Writes stdout or a mode 0600 file; node secrets are resolved, so treat the output as sensitive and validate it with the engine before use.",
    flags: [
      ["-o, --output FILE", "Write profile to a mode 0600 file"],
      ["--quiet", "Suppress wrote path summary"],
    ],
    examples: [
      "proxy export clash --output clash.yaml",
      "proxy export singbox --output singbox.json",
      "proxy export",
    ],
  },
  "proxy subscription": {
    usage: "<add|list|update|remove> ... [--config PATH]",
    description:
      "Manage [proxy.subscriptions.<name>] sources: add writes the URL to subscriptions/<name>.url (0600) and appends config, update fetches Clash YAML or base64/plain URI lists into cached snapshots under the phi state directory, list shows counts and lastError without revealing URLs, remove deletes config and cache.",
    flags: [],
    examples: [
      "proxy subscription add airport https://example.com/sub --refresh-interval 3600",
      "proxy subscription update",
      "proxy subscription list --json",
      "proxy subscription remove airport",
    ],
  },
  "proxy subscription add": {
    usage:
      "NAME URL|--url-env VAR|--url-file FILE [--refresh-interval N] [--user-agent UA] [--no-import-rules]",
    description:
      "Append a [proxy.subscriptions.<name>] table. A positional URL is written to subscriptions/<name>.url with mode 0600 next to phi.toml; url_env/url_file reference existing secrets. Validates config after writing and rolls back on error.",
    flags: [
      ["--refresh-interval N", "Refresh interval in seconds (default 3600)"],
      ["--user-agent UA", "Subscription User-Agent (default clash.meta)"],
      ["--no-import-rules", "Keep imported nodes/groups but skip subscription rules"],
    ],
    examples: ["proxy subscription add airport https://example.com/sub"],
  },
  "proxy subscription list": {
    usage: "[--json] [--config PATH]",
    description:
      "List configured subscriptions with enabled state, interval, snapshot node/group/rule counts, update time and lastError. URLs are never printed.",
    flags: [["--json", "Print machine-readable JSON"]],
    examples: ["proxy subscription list"],
  },
  "proxy subscription update": {
    usage: "[NAME...] [--json] [--config PATH]",
    description:
      "Fetch enabled subscriptions (or named ones), parse Clash YAML or URI lists, write raw body and parsed snapshot with mode 0600, and print counts and warnings. Failed refreshes keep the previous snapshot and record lastError; exits non-zero if any update fails.",
    flags: [["--json", "Print per-subscription results as JSON"]],
    examples: ["proxy subscription update", "proxy subscription update airport"],
  },
  "proxy subscription remove": {
    usage: "NAME [--config PATH]",
    description:
      "Remove a subscription table from phi.toml, delete its cached snapshot/raw body and the managed subscriptions/<name>.url secret file when present.",
    flags: [],
    examples: ["proxy subscription remove airport"],
  },
  "proxy start": {
    usage: "[ENGINE...] [--config PATH]",
    description:
      "Render/validate/start enabled proxy engines (or named engines). Validation failure leaves no process and no partial config; an already running engine is idempotent.",
    flags: [["--config PATH", "Select the config file"]],
    examples: ["proxy start", "proxy start singbox"],
  },
  "proxy stop": {
    usage: "[ENGINE...] [--config PATH]",
    description:
      "Stop enabled engines (or named engines) with SIGTERM then SIGKILL after 5s; idempotent.",
    flags: [["--config PATH", "Select the config file"]],
    examples: ["proxy stop", "proxy stop clash"],
  },
  "proxy check": {
    usage: "[ENGINE...] [--config PATH]",
    description:
      "Read-only engine status: stopped when pid is absent/dead, unhealthy when the API probe fails, running otherwise. Exits non-zero unless every checked engine is running.",
    flags: [["--config PATH", "Select the config file"]],
    examples: ["proxy check", "proxy check singbox"],
  },
  server: {
    usage: "render <shadowsocks|vless-reality|vless-ws-cdn|vmess-ws-cdn> [options]",
    description:
      "Generate a self-hosted server bundle directory (server config, systemd unit, Nginx config for CDN templates, BBR sysctl file, phi client node TOML and matching env file). Generates fresh UUID/password/X25519 keys unless deterministic values are not exposed; does not SSH or modify a remote host.",
    flags: [],
    examples: [
      "server render shadowsocks --server-address 203.0.113.10 --output ./ss-server",
      "server render vless-reality --server-address 203.0.113.10 --domain www.example.com --output ./reality",
      "server render vless-ws-cdn --domain cdn.example.com --output ./ws-cdn",
    ],
  },
  "server render": {
    usage:
      "<shadowsocks|vless-reality|vless-ws-cdn|vmess-ws-cdn> [--server-address HOST] [--domain DOMAIN] [--port N] [--ws-port N] [--ws-path PATH] [--method METHOD] [--name NAME] [--output DIR] [--force] [--quiet]",
    description:
      "Render the bundle into DIR (default ./phi-server-<template>). Writes config files for sing-box/xray, a hardened systemd unit, Nginx WebSocket TLS proxy config for CDN templates, sysctl-bbr.conf, phi-client.toml and a 0600 client.env with generated credentials. Refuses to overwrite existing bundle files or non-empty unrelated directories without --force. server-address is required for shadowsocks/vless-reality and defaults to domain for CDN templates; domain is required for vless-reality and CDN templates.",
    flags: [
      ["--server-address HOST", "Client-facing server IP/hostname"],
      ["--domain DOMAIN", "TLS/Reality SNI or CDN hostname"],
      ["--port N", "Public server port (default 8388 shadowsocks, 443 others)"],
      ["--ws-port N", "Local Xray WebSocket port for CDN templates (default 10000)"],
      ["--ws-path PATH", "WebSocket path for CDN templates (default /ws)"],
      ["--method METHOD", "Shadowsocks cipher (default aes-256-gcm)"],
      ["--name NAME", "Client node/config section name"],
      ["-o, --output DIR", "Bundle directory (default ./phi-server-<template>)"],
      ["--force", "Overwrite existing files or write into a non-empty directory"],
      ["--quiet", "Suppress file list and next-step summary"],
    ],
    examples: [
      "server render shadowsocks --server-address 203.0.113.10",
      "server render vless-reality --server-address 203.0.113.10 --domain www.example.com --name vps",
      "server render vmess-ws-cdn --domain cdn.example.com --ws-path /ws --output ./vmess",
    ],
  },
  backup: {
    usage:
      "[create] [--output FILE] [--dir DIR] [--target NAME]... [--no-targets] [--keep N] [--no-prune] [--quiet]",
    description:
      "Backup commands. Bare 'phi backup' or 'phi backup create' creates an online consistent snapshot (SQLite VACUUM INTO) in the configured backup.dir, prunes to backup.keep, and pushes to all configured targets. Flags override config for one-off backups: --output FILE writes an exact snapshot without pruning, --dir DIR changes location, --target/--targets selects targets, --no-targets/--local-only keeps it local, --keep N/--no-prune adjust retention.",
    flags: [
      ["-o, --output FILE", "Write a one-off snapshot to this exact path"],
      ["--dir DIR", "Override local backup directory for this run"],
      ["-t, --target NAME", "Push only to this target (repeatable)"],
      ["--targets A,B", "Comma-separated target override"],
      ["--no-targets, --local-only", "Skip remote uploads"],
      ["-k, --keep N", "Override retention count"],
      ["--no-prune", "Skip local pruning"],
      ["--quiet", "Suppress created/pushed output"],
    ],
    examples: [
      "backup",
      "backup create",
      "backup create --output /tmp/one-off.db --no-targets",
      "backup create --target r2 --keep 7",
    ],
  },
  "backup create": {
    usage:
      "[--output FILE] [--dir DIR] [--target NAME]... [--no-targets] [--keep N] [--no-prune] [--quiet]",
    description:
      "Create an online snapshot with VACUUM INTO, prune configured local snapshots and push to targets. Any flag overrides config for a one-off backup.",
    flags: [
      ["-o, --output FILE", "Exact snapshot path instead of backup.dir; skips local prune"],
      ["--dir DIR", "Override backup.dir for this run"],
      ["-t, --target NAME", "Push only to named target(s); repeatable"],
      ["--no-targets", "Do not push anywhere"],
      ["-k, --keep N", "Keep N newest snapshots in the target directory"],
      ["--no-prune", "Do not delete old snapshots"],
    ],
    examples: ["backup", "backup create --output /tmp/phi-one-off.db --no-targets"],
  },
  "backup list": {
    usage: "[--json] [--target NAME]",
    description: "List local snapshots in backup.dir, or snapshots on a configured target.",
    flags: [
      ["--json", "Print JSON"],
      ["-t, --target NAME", "List remote/target snapshots"],
    ],
    examples: ["backup list", "backup list --target r2"],
  },
  "backup push": {
    usage: "[FILE] [--target NAME]... [--quiet]",
    description:
      "Upload a local snapshot (default: newest in backup.dir) to targets; default target is all configured.",
    flags: [
      ["-t, --target NAME", "Target override; repeatable"],
      ["--quiet", "Suppress pushed lines"],
    ],
    examples: ["backup push", "backup push phi-20261230T143000Z.db --target disk"],
  },
  "backup pull": {
    usage: "FILE --target NAME [--output FILE] [--quiet]",
    description:
      "Download a snapshot from a target into backup.dir or an exact file and verify integrity.",
    flags: [
      ["-t, --target NAME", "Target to pull from"],
      ["-o, --output FILE", "Destination file (default backup.dir/FILE)"],
    ],
    examples: ["backup pull phi-20261230T143000Z.db --target r2"],
  },
  "backup prune": {
    usage: "[--keep N] [--quiet]",
    description: "Delete local snapshots beyond the newest N in backup.dir.",
    flags: [["-k, --keep N", "Override backup.keep"]],
    examples: ["backup prune", "backup prune --keep 3"],
  },
  "backup restore": {
    usage: "FILE [--quiet]",
    description:
      "Restore the database from a snapshot after checking integrity; refuses while mail services are running.",
    flags: [["--quiet", "Suppress restored line"]],
    examples: ["backup restore phi-20261230T143000Z.db"],
  },
  migrate: {
    usage: "[--status|--dry-run] [--backup] [--force] [--quiet] [--config PATH]",
    description:
      "Migration runner for phi.db. Automatic on open, but for explicit upgrades: phi down; phi backup create --output pre-migrate.db --no-targets; phi migrate --status; phi migrate [--backup]; phi up. --backup takes a local snapshot before applying pending migrations; refuses while services run unless --force.",
    flags: [
      ["--status", "Show current/latest schema and pending migrations without applying"],
      ["--dry-run", "Show pending migrations without applying"],
      ["--backup", "Create a local snapshot before applying pending migrations"],
      ["--force", "Apply even if mail services are running"],
      ["--quiet", "Suppress applied/snapshot lines"],
    ],
    examples: ["migrate --status", "migrate --backup", "migrate --dry-run"],
  },
  config: {
    usage: "[--json] [--output FILE] [--config PATH]",
    description:
      "Pretty-print the resolved phi config: service settings, database path, phone sources and IMAP accounts. Secrets are shown as redacted.",
    flags: [
      ["--json", "Print machine-readable JSON"],
      ["--output FILE", "Write the config view to a file"],
    ],
    examples: ["config", "config --json", "config --output phi-config.json"],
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

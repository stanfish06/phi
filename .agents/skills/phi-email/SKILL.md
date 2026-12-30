---
name: phi-email
description: Use phi's mu-compatible email CLI to index Maildirs, sync IMAP accounts, search with mu query syntax, view/extract MIME, move messages and flags, manage labels/contacts and verify PGP/MIME. Use when configuring or running email indexing or IMAP sync, editing apps/mail/src/email or apps/mail/src/imap, or changing apps/cli/src/email-cli.ts.
---

# Email indexing

`apps/mail/src/email/` ports GNU mu's CLI behavior onto SQLite FTS5; `apps/mail/src/imap/` is phi's built-in IMAP client/sync loop; `phi email` is the command surface. Detailed config, tables, flags and query fields are in `docs/mail-email.md`; design rationale is D7/D9 in `docs/design.md`. Local email commands use `loadConfig({resolveSecrets:false})`; `email sync` uses `resolveSecrets:"accounts"` to resolve only account passwords. The mail daemon does not need to run for CLI commands.

## Workflow

```bash
bun run phi -- email init --maildir ~/Maildir --personal-address me@example.com --ignored-address "no-?reply"
bun run phi -- email index
# after adding [mail.accounts.gmail] to phi.toml and exporting the app password env/file:
bun run phi -- email sync gmail
bun run phi -- email find "from:alice subject:invoice" --format plain
bun run phi -- email find "flag:unread and size:1M.." --format json2
bun run phi -- email info fields
```

All commands take `--config PATH`; `PHI_CONFIG` or `~/.config/phi/phi.toml` supplies the database path. `phi email init` stores maildir and address settings in `email_settings`; `--reinit` clears indexed email rows but keeps settings.

## Commands

| Command | Purpose |
| --- | --- |
| `email init` | Set maildir root (`--maildir`, `$MAILDIR`, `~/Maildir`), `--personal-address`/`--my-address`, `--ignored-address`, `--max-message-size`, `--batch-size`, `--support-ngrams`, `--enable-extractors`, `--reinit` |
| `email index` | Walk Maildirs (skip `.noindex`, `tmp`), parse new/changed files, remove deleted rows; `--lazy-check`, `--nocleanup`, `--reindex`, `--quiet` |
| `email sync` | Pull configured `[mail.accounts.<name>]` IMAP accounts into Maildir + index; `[ACCOUNT]`, `--full`, `--quiet`; daemon polls enabled accounts |
| `email find` | mu query language; `-f/--fields` (default `d f s`), `-s/--sortfield`, `-z/--reverse`, `-n/--maxnum`, `--summary-len`, `-o/--format plain|links|xml|sexp|json|json2`, `-t/--threads`, `-r/--include-related`, `-u/--skip-dups`, `--after`, `--exec`, `--analyze`, `-b/--bookmark`; links need `--linksdir` and optional `--clearlinks` |
| `email view` | Render files/stdin as `plain` (default), `html` or `sexp`; `--summary-len`, `--decrypt` |
| `email extract` | List MIME parts or save with `-a/--save-attachments`, `--save-all`, `--parts`, `--target-dir`, `--overwrite`, `--uncooked`, `--play`, optional pattern |
| `email mkdir` | Create Maildir trees (`--mode`) |
| `email add` / `remove` | Index or unindex specific files |
| `email move` | Move file to another Maildir or apply flags (`--flags SF` absolute or `+S-D` relative), `--change-name`, `--update-dups`, `-n/--dry-run` |
| `email labels` | `update QUERY --labels +foo,-bar`, `clear QUERY`, `list [--verbose]`, `export [FILE]`, `import FILE`, `restore-list`, `--dry-run`, `--quiet` |
| `email cfind` | Contact cache search; `-o/--format plain|mutt-alias|mutt-ab|wl|org-contact|bbdb|csv|json`, `-p/--personal`, `--after`, `-n/--maxnum` |
| `email info` | `mu`, `store`, `fields` or `maildirs` |
| `email verify` | PGP/MIME verification with `gpg`; `--decrypt`, `-r/--auto-retrieve`, `--verbose`, `--quiet`; non-zero exit on failure |

## Query language

Fields and short aliases: `bcc`/h, `body`/b, `cc`/c, `changed`/k, `date`/d, `embed`/e, `file`/j, `flags`/flag/g, `from`/f, `language`/lang/a, `maildir`/m, `list`/v, `message-id`/msgid/i, `mime`/y, `path`/l, `priority`/prio/p, `references`/ref/r, `size`/z, `subject`/s, `tags`/tag/x, `thread`/w, `to`/t, `labels`/label/q.

- Bare terms match subject, addresses, body and embedded PDF text (`embed`); quoted strings keep spaces; `/pattern/` is a case-insensitive regex; `..` ranges work on numeric/date/size fields; implicit AND, `OR`, `NOT`/`-` and parentheses are supported.
- Flags: `draft`, `flagged`, `passed`, `replied`, `seen`, `trashed`, `new`, `signed`, `encrypted`, `attach`, `unread`, `list`, `personal`, `calendar` (letters `D F P R S T N z x a u l q c`). `flag:unseen` means not seen; `N` is a new file in `new/` without flags.
- `file:` and `mime:` match attachment parts only; `label:`/`tag:` match labels stored in `email_message_labels`.
- Bookmarks are read from `${XDG_CONFIG_HOME:-~/.config}/phi/bookmarks` or `~/.config/mu/bookmarks` under a `[mu]` section (`name = query`).
- `--analyze` prints the parsed query and compiled SQL; use it when a query returns unexpected rows.

## IMAP sync

Config in `phi.toml`:

```toml
[mail.accounts.gmail]
host = "imap.gmail.com"       # port = 993, tls = true defaults
username = "you@gmail.com"
password_env = "PHI_GMAIL_APP_PASSWORD" # or password_file = "gmail.pass" (0600)
maildir = "gmail"             # relative to email maildir root; default account name
folders = ["INBOX"]           # default ["INBOX"]; Gmail labels/All Mail duplicate messages
poll_interval_seconds = 60    # daemon poll interval, 5..86400
```

- Gmail needs IMAP enabled and a 2-Step Verification App Password; use the 16 characters without spaces. OAuth2 is not implemented yet.
- `apps/mail/src/imap/client.ts`: `node:tls`/`node:net` connection, tagged commands, literal parser, `LOGIN`, `SELECT`, `UID FETCH` (`BODY.PEEK[]` and `UID FLAGS`), `LOGOUT`; `ImapClient.connect` serializes commands and rejects on server NO/BAD.
- `apps/mail/src/imap/sync.ts`: folder directories are `<maildir>/<account.maildir>/<folder with / -> .>`; files are `cur/imap-<uid>:2,<Maildir flags>`. State lives in `email_imap_folders` (`uid_validity`, `uid_next`, `last_uid`, `last_sync_at`, `last_error`) and `email_imap_messages` (UID mapping/file path/flags). Changed flags rename the file and update `email_messages.path` directly, preserving row ids/labels. UIDVALIDITY changes or `--full` remove tracked local files/rows and refetch from UID 1. Remote expunges and local-to-server changes are not synced yet.
- `phi up` starts one poll loop per enabled account; `phi email sync` runs one pass without the daemon. Errors are per-folder/account and CLI exits 1 if any occurred. Index only runs when a folder fetched or updated flags.
- For protocol parser tests use an in-process fake IMAP server (see `apps/mail/src/imap/imap.test.ts` and `apps/cli/src/imap.integration.test.ts`); no real Gmail access in CI.

## Storage and adaptation notes

- Tables: `email_settings`, `email_messages`, `email_parts`, `email_contacts`, `email_labels`, `email_message_labels`, `email_folders`, `email_fts` (trigram FTS5 over subject, addresses, body, embed), `email_imap_folders`, `email_imap_messages`. Schema migration is `PRAGMA user_version = 3`.
- Files are the source of truth; `email_index` cleans rows whose files disappeared unless `--nocleanup`, and computes thread ids from `Message-Id`/`References`/`In-Reply-To`.
- Labels live in SQLite, not Maildir filenames; `labels export` writes a `;; mu-labels-export v1` header followed by blank-line-separated blocks with `path:`, `message-id:` and `labels:` fields; `import` resolves path first, then message-id.
- `mu server`, `scm` and `script` are intentionally not implemented (mu4e/Guile integration).
- IMAP sync is built in-house instead of depending on `isync`/`mbsync`; local Maildirs from other tools still index normally.
- `--enable-extractors` runs optional `pdftotext - -` on PDF attachments into `embed`; missing `pdftotext` or `gpg` degrades gracefully with explicit errors where applicable.

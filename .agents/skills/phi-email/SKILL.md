---
name: phi-email
description: Use phi's mu-compatible email CLI to index Maildirs, sync IMAP accounts, search with mu query syntax, view/extract MIME, move messages and flags, manage labels/contacts and verify PGP/MIME. Use when configuring or running email indexing or IMAP sync, editing apps/mail/src/email or apps/mail/src/imap, or changing apps/cli/src/email-cli.ts.
---

# Email indexing and IMAP sync

`apps/mail/src/email/` ports GNU mu's CLI behavior onto SQLite FTS5; `apps/mail/src/imap/` is phi's built-in IMAP client and sync loop. `phi email` is the command surface. Config, full flag lists, query fields and tables are in `docs/mail-email.md`; decisions D7/D9 in `docs/design.md`. Local commands load config with `resolveSecrets:false`; `email sync` uses `"accounts"`. The daemon need not run for CLI commands.

## Workflow

```bash
bun run phi -- email init --maildir ~/Maildir --personal-address me@example.com
bun run phi -- email index
bun run phi -- email sync gmail
bun run phi -- email find "from:alice subject:invoice" --format plain
bun run phi -- email info fields
```

`email init` stores maildir root, `--personal-address`/`--ignored-address`, size/batch settings, extractor/ngram flags in `email_settings`; `--reinit` clears indexed rows but keeps settings and creates the maildir root if missing. `email sync [ACCOUNT] [--full] [--quiet]` pulls all enabled `[mail.accounts.<name>]` accounts or one account.

## IMAP account config

```toml
[mail.accounts.gmail]
host = "imap.gmail.com"        # port = 993, tls = true defaults
username = "you@gmail.com"
password_env = "PHI_GMAIL_APP_PASSWORD" # or password_file = "gmail.pass" (0600)
maildir = "gmail"              # relative to email maildir root; default account name
folders = ["INBOX"]            # default ["INBOX"]; Gmail labels/All Mail duplicate messages
poll_interval_seconds = 60     # 5..86400
```

Gmail requires IMAP enabled, 2-Step Verification and an App Password (16 characters, spaces removed). OAuth2/XOAUTH2 is not implemented. The daemon polls enabled accounts; `phi email sync` runs one pass and exits 1 on any error.

## Behavior and storage

- `client.ts` uses `node:tls`/`node:net`, tagged commands, a literal parser, `LOGIN`, `SELECT`, `UID FETCH BODY.PEEK[]` (does not mark read), `UID FETCH FLAGS`, `LOGOUT`. `sync.ts` writes `<maildir>/<account>/<folder with / -> .>/cur/imap-<uid>:2,<flags>` atomically, then runs the Maildir indexer.
- State: `email_imap_folders` (`uid_validity`, `uid_next`, `last_uid`, `last_sync_at`, `last_error`) and `email_imap_messages` (UID/file/flag mapping). Flag changes rename the file and update `email_messages.path` in place, preserving row ids/labels. UIDVALIDITY change or `--full` removes tracked local files/rows and refetches from UID 1.
- Sync is one-way server-to-local: remote expunges are not deleted locally, local flag/move changes are not pushed. Connection/folder errors are reported per account/folder without stopping the daemon; passwords are never logged.
- Maildir tables: `email_settings`, `email_messages`, `email_parts`, `email_contacts`, `email_labels`, `email_message_labels`, `email_folders`, `email_fts`; schema version 3. Labels live in SQLite, not filenames. Files are the source of truth for indexing (`email_index` cleans rows for missing files unless `--nocleanup`).
- Query: bare terms search subject, addresses, body and PDF `embed`; quoted strings, `/regex/`, `..` ranges, `AND`/`OR`/`NOT`/`-`, parentheses; `file:`/`mime:` match attachment parts; `flag:` uses names/short letters; bookmarks read from `~/.config/phi/bookmarks` or `~/.config/mu/bookmarks` `[mu]` section. Use `--analyze` to inspect parsed query and SQL. Commands available: `init index sync find view extract mkdir add remove move labels cfind info verify`.
- `mu server`, `scm` and `script` are omitted. `--enable-extractors` uses optional `pdftotext`; `verify` needs `gpg`. No external sync binary or IMAP library is used.

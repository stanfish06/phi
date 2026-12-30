---
name: phi-email
description: Use phi's SQLite email store and CLI to import/sync messages, search with mu query syntax, export txt/md/json/eml/mbox, view/extract MIME, move messages/flags, manage labels/contacts and verify PGP/MIME. Use when configuring/running email sync, editing apps/mail/src/email or apps/mail/src/imap, or changing apps/cli/src/email-cli.ts.
---

# Email storage and IMAP sync

Email lives only in SQLite: `email_messages.raw` holds raw RFC 822 bytes, parsed fields/flags/folder/IMAP identity are columns, labels/contacts/parts/FTS are in the same `phi.db`. No Maildir files are read or written (D10). `apps/mail/src/imap/` is phi's IMAP client/sync loop (D9). `phi email` exposes query/operations/export. Full reference: `docs/mail-email.md`; decisions D7, D9, D10, D11.

Local commands use `resolveSecrets:false`; `email sync` uses `"accounts"`.

## Workflow

```bash
bun run phi -- email init --personal-address me@example.com
bun run phi -- email add message.eml            # import .eml into SQLite
bun run phi -- email sync gmail                 # IMAP -> SQLite (no Maildir)
bun run phi -- email find "from:alice" -f "d f s l"
bun run phi -- email view "$(bun run phi -- email find 'from:alice' -z -n 1 -f l)"
bun run phi -- email export "from:alice" --format md --output ./out/
bun run phi -- email index                      # reparse stored raw blobs
```

`phi up email` enables daemon polling; `phi down email` stops it. `email init` sets personal/ignored addresses, size/batch, ngram/extractor flags; `--reinit` clears rows+sync state. `email init`/`add`/`index` never require `--maildir`; `email mkdir`, `links` formats and file-path move removed. `db://email/<id>` is the stable message ref (`path` field / `-f l`); `maildir` field and `maildir:` queries are logical folder paths (`/gmail/INBOX`, `/imported`). `email add` stores under `/imported`; `email remove` takes ids/refs; `email move ID [FOLDER] --flags ...` updates DB columns; `email export` accepts ids or a query.

## Export

- `email export [ID|QUERY] --format txt|md|html|json|jsonl|eml|mbox --output PATH`: format inferred from extension (default txt). `--output FILE` combines batch as JSON array/JSONL/mbox/concatenated text; `--output DIR/` or `--split` writes `<padded-id>-<slug>.<ext>` per message; `eml` batch requires directory or `mbox`.
Also: `messages --format json|csv|md|txt|table --output FILE`; `email find/view/cfind --output FILE`; `labels export FILE`; `config [--json] --output FILE`. JSON excludes raw bytes; `eml`/`mbox` write raw.

## IMAP account config

```toml
[mail.accounts.gmail]
host = "imap.gmail.com"        # port = 993, tls = true defaults
username = "you@gmail.com"
password_env = "PHI_GMAIL_APP_PASSWORD" # or password_file = "gmail.pass" (0600)
folder_prefix = "gmail"        # logical folder prefix; legacy maildir alias accepted
folders = ["INBOX"]            # Gmail labels/All Mail duplicate messages
poll_interval_seconds = 60     # 5..86400
```

Gmail needs IMAP, 2FA and an app password; OAuth2 absent. Sync authenticates over TLS with `LOGIN`, selects folders, fetches `UID FETCH 1:* (UID FLAGS)` metadata, compares with existing `email_messages` IMAP rows, then fetches only missing UIDs with batched `BODY.PEEK[]` (default 50), commits parsed rows+raw blobs+state per batch, updates flags in SQLite, and deletes/refetches folder rows on UIDVALIDITY change or `--full`. Interrupted runs resume from DB rows, no files to clean. Remote expunges/local flag push/OAuth2/IDLE/QRESYNC are not implemented. Use fake IMAP tests; never run live Gmail sync for testing without permission.

## Query and operations

Bare terms search subject/addresses/body/PDF embed; quoted strings, `/regex/`, `..` ranges, `AND`/`OR`/`NOT`/`-`, parentheses; `file:`/`mime:` match attachment parts; `flag:` names/letters; `path:db://email/<id>`; `maildir:/folder`; bookmarks read `~/.config/phi/bookmarks` or `~/.config/mu/bookmarks` `[mu]`. `--analyze` prints parsed query/SQL. `find` formats: plain/txt/md/xml/sexp/json/json2/jsonl; `--exec CMD` writes a temp `.eml` per result; `view` accepts refs, `.eml` paths or stdin; `extract` uses parts from stored raw; `labels` stored in `email_labels`/`email_message_labels` with `path:`/`message-id:`/`labels:` export blocks; `verify` needs `gpg`; PDF embed extraction uses optional `pdftotext`. Schema v4 migration imports legacy files into `raw`, drops missing-file rows, copies IMAP identity and drops `email_imap_messages`. No external sync binary or IMAP library.

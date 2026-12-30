# Email indexing

`apps/mail/src/email/` stores email in SQLite: every message keeps its raw RFC 822 bytes in `email_messages.raw` alongside parsed fields, parts metadata, labels, contacts, threads and FTS5 index rows in the same `phi.db`. There is no Maildir storage or filesystem source of truth (D10). `apps/mail/src/imap/` is phi's built-in IMAP client that writes directly into SQLite (D9). `phi email` exposes the mu-style query and operations.

## Workflow

```mermaid
flowchart LR
    init["phi email init"] --> store[("SQLite email_* tables + raw BLOBs + FTS5")]
    imap["IMAP account (phi.toml)"] --> sync["phi email sync / daemon poll"]
    add["phi email add FILE"] --> store
    sync --> store
    store --> find["find / view / export / extract / verify"]
    store --> labels["labels"]
    store --> contacts["cfind"]
    move["move / remove"] --> store
```

`email` commands load `phi.toml` with `resolveSecrets: false` so missing webhook tokens do not block local work. `email sync` uses `resolveSecrets: "accounts"` to resolve only IMAP account passwords. `email init` sets address filters and parser settings; it does not create or require a Maildir directory.

## Commands

| Command | Behavior |
| --- | --- |
| `phi email init` | Initialize or update the email settings: repeatable `--personal-address`/`--my-address`, repeatable `--ignored-address`, `--max-message-size N`, `--batch-size N`, `--support-ngrams`, `--enable-extractors`. `--reinit` clears stored email rows and sync state, keeping settings. |
| `phi email index` | Reparse every stored raw message and rebuild search fields, MIME parts, thread ids and contacts. Flags: `--quiet`. |
| `phi email sync [ACCOUNT]` | Connect to all enabled `[mail.accounts.<name>]` entries or one account, store new raw messages directly in SQLite, update flags and rebuild contacts. `--full` deletes that account/folder's stored messages and refetches from UID 1; `--quiet` suppresses summaries and progress. |
| `phi email find [QUERY...]` | Parse a mu query and print matching messages. `-f/--fields CHARS` (default `d f s`), `-s/--sortfield FIELD`, `-z/--reverse`, `-n/--maxnum N`, `--summary-len N`, `-o/--format plain|txt|md|xml|sexp|json|json2|jsonl`, `--output FILE`, `-t/--threads`, `-r/--include-related`, `-u/--skip-dups`, `--after T`, `--exec CMD`, `--analyze`, `-b/--bookmark NAME`. Field `l` (`path`) prints the `db://email/<id>` reference accepted by `view`/`export`/`extract`/`move`/`verify`. |
| `phi email view [REF...]` | Render stored messages by id or `db://email/<id>`, `.eml` files, or stdin as `plain`/`txt` (default), `html` or `sexp`; `--summary-len N`, `--decrypt`, `--output FILE`. |
| `phi email export [ID\|QUERY]...` | Export one stored message or a batch matching a query. `-f/--format txt|md|html|json|jsonl|eml|mbox` (inferred from output extension, default `txt`), `-o/--output PATH` (file, directory ending `/`, or `-`), `--split` (one file per message in a directory), `-n/--maxnum N`, `-z/--reverse`, `--quiet`. |
| `phi email extract [OPTIONS] [REF] [PATTERN]` | List MIME parts from a stored message or file, or save with `-a/--save-attachments`, `--save-all`, `--parts LIST`, `--target-dir DIR`, `--overwrite`, `--uncooked`, `--play`, `--matches`. |
| `phi email add FILE...` | Import `.eml` files into SQLite under the logical folder `/imported`. |
| `phi email remove ID...` | Delete stored messages by numeric id or `db://email/<id>` (labels/parts cascade); rebuild contacts. |
| `phi email move ID [FOLDER]` | Update a message's logical folder and/or flags in SQLite. `--flags` accepts absolute letters (`SF`) or relative changes (`+S-D`); `--update-dups`, `-n/--dry-run`. Prints `db://email/<id> folder=... flags=...`. |
| `phi email labels update QUERY --labels +foo,-bar` | Add/remove labels on matching messages; `clear QUERY`; `list [--verbose]`; `export [FILE]`; `import FILE`; `dry-run`, `quiet`. Export blocks contain `path:`, `message-id:`, `labels:`. |
| `phi email cfind [PATTERN]` | Search contacts cached from stored messages. `-o/--format plain|mutt-alias|mutt-ab|wl|org-contact|bbdb|csv|json`, `--output FILE`, `-p/--personal`, `--after EPOCH`, `-n/--maxnum N`. |
| `phi email info [TOPIC]` | `mu`, `store` (settings/counts, no maildir path), `fields`, `maildirs` or `folders` (logical folder counts). |
| `phi email verify [REF...]` | Verify PGP/MIME signed messages/files with `gpg`; `--decrypt`, `-r/--auto-retrieve`, `--verbose`, `--quiet`; non-zero on failure or missing `gpg`. |

Maildir-only commands `email mkdir`, `--format links/--linksdir/--clearlinks` and filesystem move semantics are removed.

## Export

`phi email export` is the batch and single-message export path:

```bash
bun run phi -- email export 42 --format md --output message.md
bun run phi -- email export db://email/42 --format eml --output message.eml
bun run phi -- email export "from:alice subject:invoice" --format json --output invoices.json
bun run phi -- email export "from:alice" --format eml --output ./exported/
bun run phi -- email export "maildir:/imported" --format mbox --output all.mbox
```

- Single message: any of `txt`, `md`, `html`, `json`, `eml`, `mbox`.
- Multiple messages to one file/stdout: `json` array, `jsonl` lines, `mbox`, or combined `txt`/`md`/`html` separated by rules; `eml` requires a directory or `--format mbox`.
- `--output DIR/` (or existing directory) or `--split` writes one file per message named `<padded-id>-<subject-slug>.<ext>`.
- Other data exports: `phi messages [QUERY] --format json|csv|md|txt|table --output FILE`, `phi email find ... --output FILE`, `phi email view REF --output FILE`, `phi email cfind ... --output FILE`, `phi email labels export FILE`, `phi config [--json] --output FILE`.

## Query language

Bare terms search `subject`, sender/recipient headers, `body` and embedded PDF text (`embed`). Prefix `field:` narrows a term; quoted values keep spaces; `/pattern/` is case-insensitive regex; `..` ranges match numeric/date/size fields; terms combine with implicit AND, `OR`, `NOT`/`-` and parentheses; `flag:` accepts names or short letters.

Fields: `bcc`/`h`, `body`/`b`, `cc`/`c`, `changed`/`k`, `date`/`d`, `embed`/`e`, `file`/`j`, `flags`/`flag`/`g`, `from`/`f`, `language`/`lang`/`a`, `maildir`/`m` (logical folder path), `list`/`v`, `message-id`/`msgid`/`i`, `mime`/`mime-type`/`y`, `path`/`l` (`db://email/<id>`), `priority`/`prio`/`p`, `references`/`ref`/`r`, `size`/`z`, `subject`/`s`, `tags`/`tag`/`x`, `thread`/`w`, `to`/`t`, `labels`/`label`/`q`.

Threads are computed from `Message-Id`, `References` and `In-Reply-To`; `find --threads` groups plain output, `--include-related` widens a match to its thread.

## IMAP sync

Configure accounts in `phi.toml`:

```toml
[mail.accounts.gmail]
host = "imap.gmail.com"
# port = 993
# tls = true
username = "you@gmail.com"
password_env = "PHI_GMAIL_APP_PASSWORD" # or password_file = "gmail.pass" (0600)
folder_prefix = "gmail"                # logical folder prefix, default account name
folders = ["INBOX"]                    # default ["INBOX"]
poll_interval_seconds = 60             # daemon poll interval, 5..86400
```

`maildir` is accepted as a legacy alias for `folder_prefix`; it is a logical label prefix, not a filesystem directory. `password_env` and `password_file` are mutually exclusive and secret files resolve relative to the config directory; `password_env` can be set in `~/.config/phi/.env` when not exported in the process environment. Gmail requires IMAP enabled, 2-Step Verification and an App Password (16 characters without spaces); OAuth2/XOAUTH2 is not implemented.

Gmail setup:

```bash
printf '%s' 'your16charapppassword' > ~/.config/phi/gmail.pass
chmod 600 ~/.config/phi/gmail.pass
bun run phi -- email init --personal-address you@gmail.com
bun run phi -- email sync gmail
bun run phi -- email find "maildir:/gmail/INBOX" -z -n 10
```

Sync behavior:

- `GET`/`SELECT` each folder; fetch `UID FETCH 1:* (UID FLAGS)` metadata, compare against existing IMAP rows in `email_messages`, and fetch only missing UIDs with `BODY.PEEK[]` in batches (default 50). `BODY.PEEK[]` does not mark messages read.
- Each batch parses raw messages and inserts raw BLOBs + parsed fields + parts in one SQLite transaction, then updates `email_imap_folders` state and progress. Because rows and raw data are committed together, an interrupted sync resumes by fetching only missing UIDs on the next run.
- Flag changes update `maildir_flags`/`ctime_ms` directly in SQLite; no files are renamed, and labels/row ids are preserved.
- A changed `UIDVALIDITY` (or `--full`) deletes that account/folder's stored rows and refetches them. Remote expunges are not deleted locally, local flag/move changes are not pushed, and IMAP is polled (no `IDLE`/QRESYNC).
- `phi email sync` works without the daemon; `phi up` starts one poll loop per enabled account using `poll_interval_seconds`. `/health` and `phi status` remain unchanged. Errors are reported per folder/account; passwords are never logged.

## Storage

Email data shares `phi.db` (schema version 4) with phone tables:

- `email_settings`: singleton row (`id = 1`) with personal/ignored address lists, max message size, batch size, ngram/extractor flags. The legacy `maildir` column is unused.
- `email_messages`: raw RFC 822 `raw BLOB`, parsed headers/body/embed/attachment summary, `content_hash`, `raw_size`, flags (`maildir_flags` letters, `is_new`, signed/encrypted/list/personal/calendar), logical folder (`maildir` column, e.g. `/gmail/INBOX`), synthetic `path` (`db://email/<id>`), `source` (`local`/`file`/`imap`), IMAP identity columns (`imap_account`, `imap_folder`, `imap_uid_validity`, `imap_uid`) with a partial unique index for sync upserts.
- `email_parts`: MIME part metadata per message (`part_index`, `mime_type`, `filename`, `content_id`, `disposition`, `is_attachment`, `size`). Attachment bytes remain in `email_messages.raw` and are parsed on `view`/`extract`.
- `email_contacts`, `email_labels`, `email_message_labels`: contact cache and database-backed labels.
- `email_imap_folders`: per-account/folder sync state (`uid_validity`, `uid_next`, `last_uid`, `last_sync_at`, `last_error`).
- `email_fts`: external-content FTS5 table (`subject`, `from_text`, `to_text`, `cc_text`, `bcc_text`, `body`, `embed`, `attachments_text`) with trigram tokenizer and triggers.

Schema version 4 migration from version 3 reads existing `email_messages.path` files into `raw`, drops rows whose files are missing, copies IMAP identity from the old `email_imap_messages` table, rewrites paths to `db://email/<id>`, and drops `email_imap_messages`. Maildir files can then be deleted; nothing reads them anymore. Migration runner/upgrade/rollback instructions are in `docs/migrations.md`.

## Compatibility notes

- `server`, `scm` and `script` mu subcommands are intentionally not replicated; no external sync binary or IMAP library is used.
- Xapian-specific options are stored as settings; SQLite FTS5 trigram handles substring and CJK search.
- `--enable-extractors` runs optional `pdftotext - -` on PDF attachments and stores text in `embed`.
- `phi email verify` needs `gpg`; missing `gpg` reports `gpg is not installed or not on PATH`.
- Raw SQL is not exposed through `phi`; use `phi email find`, `phi messages`, the REST API, or open the database path printed by `phi config` directly with `sqlite3`.

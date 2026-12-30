# Email indexing

`apps/mail/src/email/` indexes Maildir email into the same SQLite database as phone messages and exposes a CLI with the same command surface as `mu` (`init`, `index`, `find`, `view`, `extract`, `mkdir`, `add`, `remove`, `move`, `labels`, `cfind`, `info`, `verify`) plus `sync` for configured IMAP accounts. `apps/mail/src/imap/` is phi's own IMAP client and sync loop; no external sync binary is required (D7, D8, D9). Xapian is replaced by SQLite FTS5 with the trigram tokenizer.

## Workflow

```mermaid
flowchart LR
    init["phi email init"] --> index["phi email index"]
    imap["IMAP account (phi.toml)"] --> sync["phi email sync / daemon poll"]
    sync --> maildir["Maildir account/folder"]
    maildir --> index
    index --> store[("SQLite email_* tables + FTS5")]
    store --> find["phi email find"]
    store --> view["view / extract / verify"]
    store --> labels["labels"]
    store --> contacts["cfind"]
    move["move / add / remove"] --> store
```

All commands use the same `phi.toml` as the mail daemon. `email` commands load the config with `resolveSecrets: false`, so missing webhook tokens do not block local email work; `email sync` uses `resolveSecrets: "accounts"` to resolve only IMAP account passwords. The mail daemon does not need to be running for CLI commands, but `phi up` also polls enabled `[mail.accounts.<name>]` entries in the background.

## Commands

| Command | Behavior |
| --- | --- |
| `phi email init` | Create or update the singleton email settings: `--maildir PATH` (default `$MAILDIR` or `~/Maildir`), repeatable `--personal-address ADDR`/`--my-address`, repeatable `--ignored-address REGEX`, `--max-message-size N`, `--batch-size N`, `--support-ngrams`, `--enable-extractors`. `--reinit` clears indexed email rows but keeps settings. |
| `phi email index` | Walk Maildirs under the configured root, skip `.noindex` directories and `tmp`, parse new/changed files, remove rows for deleted files. Flags: `--lazy-check`, `--nocleanup`, `--reindex`, `--quiet`. Prints `indexed N, updated N, unchanged N, removed N, skipped N`. |
| `phi email sync [ACCOUNT]` | Connect to configured IMAP accounts (all enabled unless `ACCOUNT` names one), fetch new messages into Maildir, reconcile flags and index changes. `--full` resets folder state and refetches from UID 1; `--quiet` suppresses summary lines. Exits non-zero if any account or folder reports an error. |
| `phi email find [QUERY...]` | Parse a mu query and return matching messages. Flags: `-f/--fields CHARS` (default `d f s`), `-s/--sortfield FIELD`, `-z/--reverse`, `-n/--maxnum N`, `--summary-len N`, `-o/--format plain|links|xml|sexp|json|json2`, `-t/--threads`, `-r/--include-related`, `-u/--skip-dups`, `--after T`, `--exec CMD`, `--analyze`, `-b/--bookmark NAME`. `--format links` requires `--linksdir DIR` and creates symlinks; `--clearlinks` refreshes a links Maildir. |
| `phi email view [FILE...]` | Render files or stdin as `plain` (default), `html` or `sexp`; `--summary-len N` limits body lines, `--decrypt` decrypts first. |
| `phi email extract [FILE] [PATTERN]` | List MIME parts for the message (or stdin). `-a/--save-attachments`, `--save-all`, `--parts LIST`, `--target-dir DIR`, `--overwrite`, `--uncooked`, `--play` save or open parts. A bare pattern filters parts. |
| `phi email mkdir [--mode MODE] DIR...` | Create Maildir directories with `cur`, `new` and `tmp` subdirectories. |
| `phi email add FILE...` | Index specific Maildir message files without a full scan. |
| `phi email remove FILE...` | Remove specific files from the email store. |
| `phi email move SRC [TARGET]` | Move a message to another Maildir or change its flags. `--flags` accepts absolute Maildir flags (`SF`) or relative changes (`+S-D`); `--change-name`, `--update-dups`, `-n/--dry-run`. File and database are updated together. |
| `phi email labels update QUERY --labels +foo,-bar` | Add or remove labels on matching messages; `clear QUERY` removes all labels; `list` prints label names (or `--verbose` name/count); `export [FILE]` writes mu's label export format; `import FILE` reads it; `dry-run`, `quiet`. |
| `phi email cfind [PATTERN]` | Search indexed contacts. `-o/--format plain|mutt-alias|mutt-ab|wl|org-contact|bbdb|csv|json`, `-p/--personal`, `--after EPOCH`, `-n/--maxnum N`. |
| `phi email info [TOPIC]` | `mu` (version), `store` (settings and counts), `fields` (query fields) or `maildirs` (indexed folders). |
| `phi email verify [FILE...]` | Verify PGP/MIME signatures with `gpg`; `--decrypt`, `-r/--auto-retrieve`, `--verbose`, `--quiet`. Exits non-zero on failure or missing `gpg`. |


## IMAP sync

Enable Gmail or any IMAP4rev1 server by adding an account to `phi.toml`:

```toml
[mail.accounts.gmail]
host = "imap.gmail.com"
# port = 993
# tls = true
username = "you@gmail.com"
password_env = "PHI_GMAIL_APP_PASSWORD" # or password_file = "gmail.pass"
maildir = "gmail"                      # relative to the email maildir root
folders = ["INBOX"]                    # default ["INBOX"]
poll_interval_seconds = 60             # daemon poll interval, 5..86400
```

`password_env` and `password_file` are mutually exclusive; secret files resolve relative to the config directory and should be mode `0600`. `maildir` must stay inside the configured email maildir root; folder names with `/` map to directories with `.` (for example `[Gmail]/All Mail` becomes `[Gmail].All Mail`). Multiple folders are supported; start with `INBOX` because Gmail exposes labels and `[Gmail]/All Mail` as folders with duplicate copies of the same message.

Gmail setup:

1. Enable IMAP in Gmail settings (Forwarding and POP/IMAP) and turn on 2-Step Verification.
2. Create an App Password under Google Account security. Use the 16 characters without spaces if login fails.
3. Export the password without passing it on the command line:
   ```bash
   export PHI_GMAIL_APP_PASSWORD='abcdefghijklmnop'
   ```
   Or write it to a `0600` file and use `password_file`.
4. Initialize the email store and pull the first batch:
   ```bash
   bun run phi -- email init --maildir ~/Maildir --personal-address you@gmail.com
   bun run phi -- email sync gmail
   bun run phi -- email find "from:alice" --format plain
   ```

`email sync` works without a running daemon. With `phi up`, the mail daemon starts one poll loop per enabled account using `poll_interval_seconds`; logs record folder fetch counts and errors. `/health` and `phi status` stay unchanged; the email store must be initialized first.

Sync behavior:

- The client connects with implicit TLS (default port 993; `tls = false` is for local test servers), authenticates with `LOGIN`, selects each folder, and records `UIDVALIDITY`, `UIDNEXT` and `last_uid` in `email_imap_folders`.
- New messages are fetched with `UID FETCH <start>:* (UID FLAGS INTERNALDATE BODY.PEEK[])`; `BODY.PEEK[]` does not mark messages read on the server. Raw messages are written atomically through `tmp` into `<maildir>/<account>/<folder>/cur` as `imap-<uid>:2,<flags>` and then indexed by the existing Maildir indexer.
- Each sync also fetches `UID FLAGS` for the folder; flag changes rename the Maildir file and update the indexed row path, flags and mapping while preserving labels.
- A changed `UIDVALIDITY` (or `--full`) deletes tracked local copies and indexed rows for that folder, resets `last_uid`, and refetches from UID 1.
- The sync is one-way (server to local). Local `email move`/flag edits are not pushed to the server, remote expunges are not deleted locally yet, and OAuth2/XOAUTH2 is not implemented; Gmail uses an app password. `IDLE` push, QRESYNC/CONDSTORE and Gmail label sync are future work.
- Connection/login/folder errors are reported per account/folder without stopping the daemon; the CLI exits `1` when any error occurred. Passwords are never logged.

## Query language

Bare terms search `subject`, sender/recipient headers, `body` and `embed` (attachment/PDF text). Prefix `field:` narrows a term; quoted values keep spaces; `/pattern/` is a case-insensitive regular expression; `..` ranges match numeric, date or size fields; terms combine with implicit AND, `OR` and `NOT`/`-` and parentheses; `flag:` accepts flag names or short letters.

Fields: `bcc`/`h`, `body`/`b`, `cc`/`c`, `changed`/`k`, `date`/`d`, `embed`/`e`, `file`/`j`, `flags`/`flag`/`g`, `from`/`f`, `language`/`lang`/`a`, `maildir`/`m`, `list`/`v`, `message-id`/`msgid`/`i`, `mime`/`mime-type`/`y`, `path`/`l`, `priority`/`prio`/`p`, `references`/`ref`/`r`, `size`/`z`, `subject`/`s`, `tags`/`tag`/`x`, `thread`/`w`, `to`/`t`, `labels`/`label`/`q`.

Messages are threaded by `Message-Id`, `References` and `In-Reply-To` during indexing. `find --threads` groups plain output by thread; `--include-related` widens matches to every message in a matching thread (D7).

## Storage

Email rows share `phi.db` (schema version 3) alongside phone tables:

- `email_settings`: singleton row (`id = 1`) with maildir root, personal/ignored address lists, max message size, batch size, ngram and extractor flags.
- `email_messages`: one row per indexed file (unique `path`), including headers, body, `embed`, attachment summary, flags, content hash, file size/mtime/ctime, thread id, and personality/list/attachment booleans.
- `email_parts`: MIME parts per message (`part_index`, `mime_type`, `filename`, `content_id`, `disposition`, `is_attachment`, `size`).
- `email_contacts`: cached sender/recipient contacts (name, email, personal flag, last seen, counts).
- `email_labels` and `email_message_labels`: labels stored outside the Maildir files, applied by query.
- `email_folders`: indexed Maildir folders with message counts and last index time.
- `email_fts`: external-content FTS5 table (`subject`, `from_text`, `to_text`, `cc_text`, `bcc_text`, `body`, `embed`) with trigram tokenizer and triggers.
- `email_imap_folders`: per-account/folder sync state (`uid_validity`, `uid_next`, `last_uid`, `last_sync_at`, `last_error`).
- `email_imap_messages`: UID-to-file mapping per account/folder/UIDVALIDITY with current Maildir flag letters; used for incremental fetch and flag renames.

`email_parts` attachment predicates back `file:` and `mime:`. Labels are intentionally not written into Maildir filenames, mirroring mu's database-backed labels.

## Compatibility notes

- `server`, `scm` and `script` mu subcommands are not replicated: they exist for mu4e/Guile integration and phi has no mu4e server; `phi email find --format sexp` covers structured output.
- Xapian-specific index options (`--support-ngrams`) are stored as settings; SQLite FTS5 trigram handles substring and CJK search directly.
- Attachment text extraction (`--enable-extractors`) runs optional `pdftotext - -` on PDF attachments and stores the result in `embed`; when `pdftotext` is unavailable the message still indexes without embedded text.
- `phi email verify` needs a `gpg` binary on `PATH`; when missing it reports `gpg is not installed or not on PATH`.
- Raw SQL is not exposed through `phi`; use `phi email find`, `phi messages`, the REST API, or open the database path printed by `phi config` directly with `sqlite3`.
- `isync`/`mbsync` is not required for IMAP accounts; `email sync` and the daemon poll loop use the built-in client. Local maildirs populated by other tools still work with `phi email index`.

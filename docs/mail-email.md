# Email indexing

`apps/mail/src/email/` indexes Maildir email into the same SQLite database as phone messages and exposes a CLI with the same command surface as `mu` (`init`, `index`, `find`, `view`, `extract`, `mkdir`, `add`, `remove`, `move`, `labels`, `cfind`, `info`, `verify`). Xapian is replaced by SQLite FTS5 with the trigram tokenizer; the command line and operations stay compatible (D7, D8).

## Workflow

```mermaid
flowchart LR
    init["phi email init"] --> index["phi email index"]
    index --> store[("SQLite email_* tables + FTS5")]
    store --> find["phi email find"]
    store --> view["view / extract / verify"]
    store --> labels["labels"]
    store --> contacts["cfind"]
    move["move / add / remove"] --> store
```

All commands use the same `phi.toml` as the mail daemon; `email` commands load the config with `resolveSecrets: false`, so missing webhook tokens do not block local email work. The mail daemon does not need to be running.

## Commands

| Command | Behavior |
| --- | --- |
| `phi email init` | Create or update the singleton email settings: `--maildir PATH` (default `$MAILDIR` or `~/Maildir`), repeatable `--personal-address ADDR`/`--my-address`, repeatable `--ignored-address REGEX`, `--max-message-size N`, `--batch-size N`, `--support-ngrams`, `--enable-extractors`. `--reinit` clears indexed email rows but keeps settings. |
| `phi email index` | Walk Maildirs under the configured root, skip `.noindex` directories and `tmp`, parse new/changed files, remove rows for deleted files. Flags: `--lazy-check`, `--nocleanup`, `--reindex`, `--quiet`. Prints `indexed N, updated N, unchanged N, removed N, skipped N`. |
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

## Query language

Bare terms search `subject`, sender/recipient headers, `body` and `embed` (attachment/PDF text). Prefix `field:` narrows a term; quoted values keep spaces; `/pattern/` is a case-insensitive regular expression; `..` ranges match numeric, date or size fields; terms combine with implicit AND, `OR` and `NOT`/`-` and parentheses; `flag:` accepts flag names or short letters.

Fields: `bcc`/`h`, `body`/`b`, `cc`/`c`, `changed`/`k`, `date`/`d`, `embed`/`e`, `file`/`j`, `flags`/`flag`/`g`, `from`/`f`, `language`/`lang`/`a`, `maildir`/`m`, `list`/`v`, `message-id`/`msgid`/`i`, `mime`/`mime-type`/`y`, `path`/`l`, `priority`/`prio`/`p`, `references`/`ref`/`r`, `size`/`z`, `subject`/`s`, `tags`/`tag`/`x`, `thread`/`w`, `to`/`t`, `labels`/`label`/`q`.

Messages are threaded by `Message-Id`, `References` and `In-Reply-To` during indexing. `find --threads` groups plain output by thread; `--include-related` widens matches to every message in a matching thread (D7).

## Storage

Email rows share `phi.db` (schema version 2) alongside phone tables:

- `email_settings`: singleton row (`id = 1`) with maildir root, personal/ignored address lists, max message size, batch size, ngram and extractor flags.
- `email_messages`: one row per indexed file (unique `path`), including headers, body, `embed`, attachment summary, flags, content hash, file size/mtime/ctime, thread id, and personality/list/attachment booleans.
- `email_parts`: MIME parts per message (`part_index`, `mime_type`, `filename`, `content_id`, `disposition`, `is_attachment`, `size`).
- `email_contacts`: cached sender/recipient contacts (name, email, personal flag, last seen, counts).
- `email_labels` and `email_message_labels`: labels stored outside the Maildir files, applied by query.
- `email_folders`: indexed Maildir folders with message counts and last index time.
- `email_fts`: external-content FTS5 table (`subject`, `from_text`, `to_text`, `cc_text`, `bcc_text`, `body`, `embed`) with trigram tokenizer and triggers.

`email_parts` attachment predicates back `file:` and `mime:`. Labels are intentionally not written into Maildir filenames, mirroring mu's database-backed labels.

## Compatibility notes

- `server`, `scm` and `script` mu subcommands are not replicated: they exist for mu4e/Guile integration and phi has no mu4e server; `phi email find --format sexp` covers structured output.
- Xapian-specific index options (`--support-ngrams`) are stored as settings; SQLite FTS5 trigram handles substring and CJK search directly.
- Attachment text extraction (`--enable-extractors`) runs optional `pdftotext - -` on PDF attachments and stores the result in `embed`; when `pdftotext` is unavailable the message still indexes without embedded text.
- `phi email verify` needs a `gpg` binary on `PATH`; when missing it reports `gpg is not installed or not on PATH`.
- Raw SQL is not exposed through `phi`; use `phi email find`, `phi messages`, the REST API, or open the database printed by `phi db path` directly with `sqlite3`.

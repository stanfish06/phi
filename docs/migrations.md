# Database migrations

`phi.db` schema changes are applied in order by the migration runner in `apps/mail/src/migrations.ts`. Migrations use `PRAGMA user_version`; each migration runs inside one transaction (all pending migrations roll back on failure). Migrations:

| Version | Name | Change |
| --- | --- | --- |
| 1 | phone messages and FTS | `lines`, `messages`, `messages_fts` |
| 2 | email storage and FTS | `email_settings`, `email_messages`, parts, contacts, labels, folders and `email_fts` |
| 3 | IMAP sync state | `email_imap_folders`, old `email_imap_messages` mapping |
| 4 | SQLite email raw blobs | adds `raw`/`source`/IMAP identity columns, imports existing Maildir files into `raw`, drops rows whose files are gone, rewrites paths to `db://email/<id>`, drops `email_imap_messages` |

## Automatic and explicit runs

`openDatabase` runs pending migrations automatically before any CLI or daemon command opens the database. That keeps daily commands working after an upgrade.

For controlled upgrades (recommended when a migration is large or touches files), run it explicitly after stopping services and taking a backup:

```bash
phi down
phi backup create --output pre-migrate.db --no-targets
phi migrate --status      # current/latest versions and pending migrations
phi migrate --dry-run     # same plan, no changes
phi migrate --backup      # snapshot to backup.dir, then apply pending migrations
phi up
```

`phi migrate` refuses to apply pending migrations while `messages` or `email` services are running; use `phi down` first (or `--force` if you know the daemon is already stopped/compatible). `--status` and `--dry-run` never change the database. `--backup` writes a local snapshot into `backup.dir` using the offline/online snapshot code before applying.

## Rollback

Restore the pre-migration snapshot with services stopped:

```bash
phi down
phi backup restore pre-migrate.db
phi up
```

`backup restore` runs `PRAGMA integrity_check` on the snapshot before replacing the database and refuses while services are running. Migration failures roll back automatically; the pre-migration snapshot is the fallback when a migration succeeds but data needs to be revisited.

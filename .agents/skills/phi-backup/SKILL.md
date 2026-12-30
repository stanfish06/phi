---
name: phi-backup
description: Configure and run phi SQLite backups (online snapshots, one-off overrides, local/SSH/S3 targets) and schema migrations. Use when setting up backup targets, adding backup commands, restoring database snapshots, or changing migrations.
---

# Backup and migration

`phi backup` snapshots `phi.db` online with SQLite `VACUUM INTO` (safe while services run), prunes local snapshots, pushes to configured targets, and restores offline. `phi migrate` runs/checks the schema migration runner. Full details: `docs/migrations.md`, decisions D12/D13 in `docs/design.md`, config example in `.agents/skills/phi-config/SKILL.md`. Run backup/migrate commands on the host that owns the database.

## Configuration (`~/.config/phi/phi.toml`)

```toml
[backup]
dir = "~/.local/share/phi/backups" # default ${XDG_DATA_HOME}/phi/backups
keep = 14                          # local snapshots retained

[backup.targets.disk]              # local dir, another disk/mount/NAS
type = "local"
path = "/mnt/backup/phi"

[backup.targets.server]            # remote over OpenSSH (BatchMode=yes)
type = "ssh"
host = "user@backup-host"
path = "/srv/backups/phi"

[backup.targets.r2]                # S3-compatible (R2/S3/MinIO), path-style
type = "s3"
endpoint = "https://<account>.r2.cloudflarestorage.com"
bucket = "phi-backups"
region = "auto"                    # default auto
prefix = "phi"                     # key prefix; normalized with trailing /
access_key_id_env = "PHI_R2_ACCESS_KEY_ID"
secret_access_key_env = "PHI_R2_SECRET_ACCESS_KEY" # or *_file; .env works
```

S3 credentials must be provided via `*_env`/`*_file` (resolved in `resolveSecrets:"backup"` mode; `.env` fallback applies). SSH uses system `ssh` and agent/key auth. S3 key is `prefix/filename`; remote objects keep snapshot basename.

## CLI

- Trigger full backup: `phi backup` or `phi backup create` — online snapshot into `backup.dir`, prune to `keep`, push to all targets.
- One-off overrides:
  - `phi backup create --output /tmp/one-off.db --no-targets` — exact path, no prune/upload.
  - `phi backup create --dir /mnt/tmp --keep 1 --no-targets` — alternate directory/retention.
  - `phi backup create --target r2 --keep 7` — named target only; `--targets a,b`; `--no-prune`.
  - `--quiet` suppresses created/pushed lines.
- `phi backup list [--json]` local; `--target NAME` remote listing.
- `phi backup push [FILE] [--target NAME]...` uploads snapshot (default newest local).
- `phi backup pull FILE --target NAME [--output FILE]` downloads and integrity-checks.
- `phi backup prune [--keep N]`; `phi backup restore FILE` refuses while services run, verifies `PRAGMA integrity_check`, replaces DB atomically and clears `-wal`/`-shm`.
- `phi migrate [--status|--dry-run] [--backup] [--force] [--quiet]`; explicit flow: `phi down`, `phi backup create --output pre-migrate.db --no-targets`, `phi migrate --status`, `phi migrate`, `phi up`. Automatic on open; `--backup` snapshots first; refuses applying while services run unless `--force`.

## Rules

- Snapshots use `VACUUM INTO`; file mode `0600`, dir `0700`; never copy WAL files directly.
- Backup failures leave local snapshot intact and exit 1; restore errors never overwrite the DB.
- Tests: `apps/cli/src/backup.integration.test.ts` (local/online/one-off/prune/push/pull/restore + fake S3), `apps/cli/src/migrate.integration.test.ts`, `apps/mail/src/migrations.test.ts`; no live cloud credentials. Use `.env`/env for test S3 credentials.

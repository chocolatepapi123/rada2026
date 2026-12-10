# radaa-backup-enc (NOT deployed, NOT scheduled)

Separate Worker. Writes only under `enc/` (code-enforced). Never touches `backups/`, the old Worker, its cron, or old plaintext backups.

## Plan and CPU limit (checked against Cloudflare docs, Dec 2026)
- **Workers Free cannot run this**: 10 ms CPU and 50 subrequests per invocation. The job needs about 0.3 s CPU and 200+ subrequests (>=2 REST calls per table x 100 tables).
- **Minimum viable plan: Workers Paid (USD 5/month).** Paid allows 30 s CPU by default (up to 5 min), 10,000 subrequests, 15 min wall for cron.
- **Configured limit: `cpu_ms = 60000`** in `wrangler.toml`. Local benchmark: ~0.23 s CPU per 10 MB of table data; your public tables are ~10 MB, so >100x headroom. Revisit if the data grows past ~1 GB. Max allowed is 300000.
- R2 free tier and the alert options below cost nothing.

## What is in a backup
100 public tables (`src/tables.js`, real schema, primary-key ordering). Excluded on purpose: `internal_secrets`, `auth.*` (incl. `auth.users`), and two PK-less scratch tables (`unclaimedspots_audit_20261105`, `unclaimedspots_relabel_20261030`: cannot be paged deterministically). New tables are not added automatically: run `scripts/list-public-tables.sql` now and then and compare. No Storage files.

## 1. Generate the key (offline machine, OpenSSL)
    ./scripts/keygen.sh k2026-12-a
Keep `private.pem` + passphrase in two separate offline places. Only `public.spki.b64` and the fingerprint go to Cloudflare.

## 2. Configure (when you decide to deploy)
Edit `wrangler.toml`: bucket name (same as old Worker), `ENC_KEY_ID`, `ENC_PUBLIC_KEY_SHA256`.
    npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
    npx wrangler secret put BACKUP_RUN_SECRET        # openssl rand -hex 32
    npx wrangler secret put ENC_PUBLIC_KEY_SPKI_B64  # contents of public.spki.b64
    npx wrangler secret put ALERT_WEBHOOK_URL        # optional, see Alerts
    npx wrangler secret put HC_PING_URL              # optional, see Alerts

## Integrity (SHA-256)
The Worker hashes the exact bytes of the finished encrypted file while uploading, stages it under `enc/pending/`, then copies it to its final name with R2's `sha256` check (R2 rejects the write if the stored bytes hash differently). The final object is only accepted after size + metadata are re-read. The digest is stored in:
- R2 custom metadata `sha256` (visible via S3-API `head-object`), and
- a sidecar `enc/<name>.rbk.sha256` in `sha256sum -c` format.
Offline: `node scripts/decrypt-backup.mjs` hashes the file first and aborts on any mismatch with the sidecar (auto, if next to the file) or `--expect-sha256 <hex>`. Note the digest detects corruption; tamper-evidence comes from the GCM tags bound to the header.

## Alerts (free, no personal data)
- `ALERT_WEBHOOK_URL` (+ `ALERT_FORMAT`): posts on any failed run. Text is fixed words + run id + error code + table name + HTTP status only.
- `HC_PING_URL` (healthchecks.io free tier): pinged on success, `/fail` on failure. Set the check period to your schedule + grace so a Worker that never runs, or is killed by a limit, also alerts. This is the one that matters most.

## 3. Verify
    npm install && npm test          # Worker + restore tests (local, mocked)
After deploying: one manual run, then restore it into a throw-away DB (below):
    curl -X POST -H "Authorization: Bearer $SECRET" --max-time 900 https://<worker>/run
    RADAA_KEY_PASSPHRASE=... node scripts/decrypt-backup.mjs backup.rbk private.pem out.ndjson

## 4. Restore into a disposable database
Prepare an EMPTY database with the app schema (e.g. local Supabase: `supabase start`, apply your migrations). Then:
    node scripts/restore-to-db.mjs --input out.ndjson --dry-run        # validates file vs manifest, no DB
    RESTORE_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
      node scripts/restore-to-db.mjs --input out.ndjson
- No default target; only localhost unless `--confirm-disposable <exact host>`; the production project ref is always refused.
- Refuses non-empty tables. One transaction: any error or row-count mismatch rolls everything back.
- Identity columns: `OVERRIDING SYSTEM VALUE` + sequences reset. Tables load in FK order. `auth.users` is not restored: with a superuser the script uses `session_replication_role=replica`, otherwise it inserts data-free placeholder `auth.users` rows (disposable DB only).
- Prints per-table expected / inserted / actual counts and dangling-reference warnings.

## Activation (later, separately)
Add `[triggers] crons = [...]` only after a verified restore test; then retire the old schedule yourself.

## Rotation
New keypair + new key id; update ENC_KEY_ID, ENC_PUBLIC_KEY_SHA256, ENC_PUBLIC_KEY_SPKI_B64 together. Keep old private keys until the files that need them are pruned.

## Known limits
- Paged REST reads, not a point-in-time snapshot; `auth.users` and Storage files not included.
- R2 bindings cannot be prefix-scoped; `enc/` isolation is code-enforced (a separate bucket would be a hard boundary).
- Not run against a real Postgres or real R2/workerd here: the restore script was tested with a fake DB client, and the R2 staged-copy + `sha256` put and `crypto.DigestStream` are exercised only by mocks. The first manual run fails closed if any of that behaves differently.
- A compromised Worker still exposes live data through the service-role key.

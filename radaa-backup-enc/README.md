# radaa-backup-enc (NOT deployed, NOT scheduled)

Separate Worker. Writes only `enc/radaa-<UTC stamp>-<id>.rbk` (code-enforced prefix guard). Never touches `backups/`, the old Worker or its cron.

## Plan limit (read first)
Workers Free = 10 ms CPU and 50 subrequests per invocation. Gzip + AES + paginated reads of a real database will exceed that, so a Free-plan run is expected to fail. You need Workers Paid (USD 5/month) for this Worker, with `limits.cpu_ms` raised in wrangler.toml. I did not weaken the design to fit Free (e.g. no skipping compression/encryption).

## 1. Generate the key (offline machine, OpenSSL)
    ./scripts/keygen.sh k2026-12-a
Copy `private.pem` + passphrase to 2 separate offline places. Upload nothing but the public values below.

## 2. Configure (only when you decide to deploy)
Edit `wrangler.toml`: bucket name (same bucket as old Worker), SUPABASE_URL, ENC_KEY_ID, ENC_PUBLIC_KEY_SHA256, BACKUP_TABLES_JSON (public tables, `order` = unique/primary key). Tables come from your inspection findings, which I did not have in this chat.

Secrets:
    npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
    npx wrangler secret put BACKUP_RUN_SECRET        # e.g. openssl rand -hex 32
    npx wrangler secret put ENC_PUBLIC_KEY_SPKI_B64  # contents of public.spki.b64

Bindings: R2 `BACKUP_BUCKET`. Vars: SUPABASE_URL, ENC_KEY_ID, ENC_PUBLIC_KEY_SHA256, BACKUP_TABLES_JSON.

## 3. Verify before trusting
    npm test                       # local mock round trip (already passing)
After deploying: one manual run, then decrypt it offline:
    curl -X POST -H "Authorization: Bearer $SECRET" --max-time 900 https://<worker>/run
    RADAA_KEY_PASSPHRASE=... node scripts/decrypt-backup.mjs backup.rbk private.pem out.ndjson

## Activation (later, separately)
Add `[triggers] crons = [...]` here only after a verified restore test; then retire the old schedule. Old plaintext backups stay until you delete them.

## Rotation
New keypair + new key id, update the 3 key settings together (fingerprint check catches mismatches). Old files carry their key id in the header/metadata; keep old private keys until those files are gone.

## Known limits
- Not a point-in-time snapshot (paged REST reads); `order` must be unique.
- DB rows only: no Storage bucket files, no `auth.users` (excluded until a restore design exists).
- R2 bindings cannot be prefix-scoped; `enc/` isolation is code-enforced. A separate bucket would give a hard boundary.
- The Worker holds the service-role key, so a Worker compromise exposes live data regardless of backup encryption.

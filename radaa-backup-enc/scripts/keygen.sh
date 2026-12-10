#!/usr/bin/env bash
# Run on an OFFLINE, trusted machine (needs OpenSSL). The private key must never touch
# Cloudflare, Supabase, GitHub, chat tools or any cloud-synced folder.
set -euo pipefail
KID="${1:-}"
if ! [[ "$KID" =~ ^[A-Za-z0-9._-]{1,64}$ ]]; then
  echo "usage: keygen.sh <key-id>   e.g. keygen.sh k2026-12-a" >&2; exit 1
fi
umask 077
OUT="./radaa-backup-keys/$KID"
[ -e "$OUT" ] && { echo "refusing to overwrite $OUT" >&2; exit 1; }
mkdir -p "$OUT"

# 4096-bit RSA; you will be prompted for a passphrase that protects the private key file.
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -aes-256-cbc -out "$OUT/private.pem"
openssl pkey -in "$OUT/private.pem" -pubout -out "$OUT/public.pem"
openssl pkey -pubin -in "$OUT/public.pem" -outform DER -out "$OUT/public.der"
base64 < "$OUT/public.der" | tr -d '\n' > "$OUT/public.spki.b64"
FP="$(openssl dgst -sha256 -hex "$OUT/public.der" | awk '{print $NF}')"
echo "$FP" > "$OUT/public.sha256"

cat <<MSG

Key ID:               $KID
Public key SHA-256:   $FP      -> wrangler var ENC_PUBLIC_KEY_SHA256
Public key (base64):  $OUT/public.spki.b64   -> wrangler secret ENC_PUBLIC_KEY_SPKI_B64
Private key:          $OUT/private.pem   (passphrase-protected)

NEXT: 1) copy private.pem + passphrase to at least two separate offline locations
      2) never upload private.pem anywhere; only public.spki.b64 and the fingerprint go to Cloudflare
      3) before relying on any backup, do a test decrypt with scripts/decrypt-backup.mjs
MSG

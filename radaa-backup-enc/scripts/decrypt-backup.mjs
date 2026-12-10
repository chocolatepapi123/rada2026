#!/usr/bin/env node
// OFFLINE restore helper. Usage:
//   RADAA_KEY_PASSPHRASE=... node decrypt-backup.mjs <backup.rbk> <private.pem> <out.ndjson> [--expect-sha256 <hex>]
// Before decrypting it computes SHA-256 of the encrypted file and checks it against
//   (a) <backup.rbk>.sha256 if that sidecar sits next to the file ("sha256sum -c" format), and/or
//   (b) --expect-sha256 <hex> (e.g. the sha256 value in the R2 object's custom metadata).
// A mismatch aborts before any decryption.
// Verifies every chunk's GCM tag, header binding and truncation flag, gunzips, then checks
// row counts against the manifest line stored inside the encrypted payload.
import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import readline from "node:readline";
import { once } from "node:events";

const args = process.argv.slice(2);
let expectHex = null;
const ei = args.indexOf("--expect-sha256");
if (ei >= 0) { expectHex = (args[ei + 1] || "").trim().toLowerCase(); args.splice(ei, 2); }
const [inPath, keyPath, outPath] = args;
const die = (m) => { console.error("ERROR: " + m); try { if (outPath) fs.rmSync(outPath, { force: true }); } catch {} process.exit(1); };
if (!inPath || !keyPath || !outPath) die("usage: decrypt-backup.mjs <backup.rbk> <private.pem> <out.ndjson>");

// ---- integrity of the stored (encrypted) bytes ----
const fileHash = await new Promise((res, rej) => {
  const h = crypto.createHash("sha256");
  fs.createReadStream(inPath).on("data", (c) => h.update(c)).on("end", () => res(h.digest("hex"))).on("error", rej);
});
console.log(`sha256: ${fileHash}`);
if (expectHex && expectHex !== fileHash) die("SHA-256 does not match --expect-sha256 (file corrupted or replaced)");
if (fs.existsSync(inPath + ".sha256")) {
  const side = fs.readFileSync(inPath + ".sha256", "utf8").trim().split(/\s+/)[0].toLowerCase();
  if (side !== fileHash) die("SHA-256 does not match sidecar .sha256 file (file corrupted or replaced)");
  console.log("sidecar digest verified");
}
if (expectHex) console.log("expected digest verified");

const fd = fs.openSync(inPath, "r");
const size = fs.fstatSync(fd).size;
const readAt = (pos, len) => {
  const b = Buffer.alloc(len);
  if (fs.readSync(fd, b, 0, len, pos) !== len) die("file truncated or corrupt");
  return b;
};
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

if (!readAt(0, 8).equals(Buffer.from("RADAENC1"))) die("not a radaa-enc-v1 file");
const hlen = readAt(8, 4).readUInt32BE(0);
if (hlen > 65536) die("bad header");
const headerBytes = readAt(0, 12 + hlen);
const header = JSON.parse(headerBytes.subarray(12).toString("utf8"));
if (header.v !== 1 || header.format !== "radaa-enc-v1" || header.cipher !== "AES-256-GCM" || header.comp !== "gzip") die("unsupported format");
console.log(`key id: ${header.kid}  created: ${header.created}`);

let priv;
try {
  priv = crypto.createPrivateKey({ key: fs.readFileSync(keyPath), passphrase: process.env.RADAA_KEY_PASSPHRASE });
} catch { die("cannot load private key (set RADAA_KEY_PASSPHRASE?)"); }
let dek;
try {
  dek = crypto.privateDecrypt({ key: priv, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(header.wdek, "base64"));
} catch { die(`this private key cannot unwrap the data key (file needs key id ${header.kid})`); }

const aadBase = crypto.createHash("sha256").update(headerBytes).digest();
const ivp = Buffer.from(header.ivp, "base64");
const gunzip = zlib.createGunzip();
const out = fs.createWriteStream(outPath);
gunzip.pipe(out);
let gzErr = null;
gunzip.on("error", (e) => { gzErr = e; });

let pos = 12 + hlen, counter = 0;
if (pos >= size) die("no data frames");
while (pos < size) {
  const len = readAt(pos, 4).readUInt32BE(0); pos += 4;
  if (len < 16 || len > header.chunk + 16) die("bad frame length");
  const ct = readAt(pos, len); pos += len;
  const final = pos === size;
  const d = crypto.createDecipheriv("aes-256-gcm", dek, Buffer.concat([ivp, u32(counter)]));
  d.setAAD(Buffer.concat([aadBase, u32(counter), Buffer.from([final ? 1 : 0])]));
  d.setAuthTag(ct.subarray(len - 16));
  let plain;
  try { plain = Buffer.concat([d.update(ct.subarray(0, len - 16)), d.final()]); }
  catch { die(`authentication failed at chunk ${counter} (tampered, reordered or truncated)`); }
  if (!gunzip.write(plain)) await once(gunzip, "drain");
  counter++;
}
gunzip.end();
await once(out, "finish").catch(() => {});
if (gzErr) die("gzip stream invalid");

// Verify row counts against the manifest inside the payload.
const counts = {}; let manifest = null;
for await (const line of readline.createInterface({ input: fs.createReadStream(outPath), crlfDelay: Infinity })) {
  if (!line) continue;
  const o = JSON.parse(line);
  if (o.t === "row") counts[o.table] = (counts[o.table] || 0) + 1;
  else if (o.t === "manifest") manifest = o;
}
if (!manifest) die("manifest missing (incomplete backup)");
for (const [t, n] of Object.entries(manifest.tables)) if ((counts[t] || 0) !== n) die(`row count mismatch in table ${t}`);
console.log(`OK: ${counter} chunks verified, ${manifest.rows} rows across ${Object.keys(manifest.tables).length} tables -> ${outPath}`);

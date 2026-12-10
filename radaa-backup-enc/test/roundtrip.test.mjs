// Local test only: mocked R2 + mocked Supabase REST. No network, no live data.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import worker, { runBackup } from "../src/index.js";

if (!crypto.webcrypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.webcrypto.subtle, "timingSafeEqual", { value: (a, b) => crypto.timingSafeEqual(a, b) });
}

const SERVICE_KEY = "SERVICE_ROLE_KEY_SENTINEL";
const RUN_SECRET = "RUN_SECRET_SENTINEL";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "radaa-"));

// keys (offline side)
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 3072 });
const spki = publicKey.export({ type: "spki", format: "der" });
const privPath = path.join(tmp, "private.pem");
fs.writeFileSync(privPath, privateKey.export({ type: "pkcs8", format: "pem" }));

class MockBucket {
  objs = new Map();
  async createMultipartUpload(key, opts) {
    const parts = new Map();
    return {
      uploadPart: async (n, data) => { parts.set(n, data); return { partNumber: n, etag: "e" + n }; },
      complete: async (ps) => {
        const sorted = [...ps].sort((a, b) => a.partNumber - b.partNumber).map((p) => parts.get(p.partNumber));
        for (const p of sorted.slice(0, -1)) assert.equal(p.length, sorted[0].length, "all parts but last must be equal size");
        const bytes = Buffer.concat(sorted);
        const o = { key, size: bytes.length, customMetadata: opts.customMetadata, bytes };
        this.objs.set(key, o);
        return o;
      },
      abort: async () => {},
    };
  }
  async list({ prefix }) { return { objects: [...this.objs.values()].filter((o) => o.key.startsWith(prefix)), truncated: false }; }
  async delete(keys) { for (const k of [].concat(keys)) this.objs.delete(k); }
}

const bucket = new MockBucket();
const baseEnv = () => ({
  BACKUP_BUCKET: bucket, SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  BACKUP_RUN_SECRET: RUN_SECRET, ENC_KEY_ID: "k-test-a",
  ENC_PUBLIC_KEY_SPKI_B64: spki.toString("base64"),
  ENC_PUBLIC_KEY_SHA256: crypto.createHash("sha256").update(spki).digest("hex"),
  BACKUP_TABLES_JSON: JSON.stringify([{ name: "alpha", order: "id" }, { name: "beta", order: ["id"] }]),
});

// fake data (random hex so it does not compress away); server caps pages at 500 to mimic max-rows
const DATA = { alpha: [], beta: [] };
for (let i = 0; i < 2600; i++) DATA.alpha.push({ id: i, note: "PII_SENTINEL_" + crypto.randomBytes(60).toString("hex") });
for (let i = 0; i < 40; i++) DATA.beta.push({ id: i, v: crypto.randomBytes(8).toString("hex") });
let failMode = false;
globalThis.fetch = async (url, init) => {
  assert.equal(init.headers["Accept-Profile"], "public");
  assert.ok(!init.method || init.method === "GET");
  if (failMode) return new Response("DB_ERROR_DETAIL_SENTINEL secret stuff", { status: 500 });
  const u = new URL(url);
  const table = u.pathname.split("/").pop();
  const off = +u.searchParams.get("offset"), lim = Math.min(+u.searchParams.get("limit"), 500);
  return new Response(JSON.stringify(DATA[table].slice(off, off + lim)), { status: 200 });
};

const logs = [];
const origLog = console.log;
console.log = (...a) => logs.push(a.join(" "));

const decrypt = (file, out) => spawnSync("node", ["scripts/decrypt-backup.mjs", file, privPath, out], { encoding: "utf8" });

// 1. successful run + offline decrypt
const r1 = await runBackup(baseEnv(), "test", { partSize: 64 * 1024 });
assert.ok(r1.ok, JSON.stringify(r1));
assert.match(r1.key, /^enc\//);
const obj = bucket.objs.get(r1.key);
assert.ok(obj.size > 64 * 1024 * 2, "should span several parts");
assert.equal(obj.customMetadata.key_id, "k-test-a");
assert.ok(!obj.bytes.includes("PII_SENTINEL"), "plaintext must not appear in object");
assert.ok(!obj.bytes.includes(SERVICE_KEY));
const f = path.join(tmp, "b.rbk"); fs.writeFileSync(f, obj.bytes);
const d1 = decrypt(f, path.join(tmp, "out.ndjson"));
assert.equal(d1.status, 0, d1.stderr + d1.stdout);
const out = fs.readFileSync(path.join(tmp, "out.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
assert.equal(out.filter((o) => o.t === "row").length, 2640);
assert.equal(out.at(-1).rows, 2640);

// 2. tamper / truncation / wrong header all fail
const flip = Buffer.from(obj.bytes); flip[Math.floor(flip.length / 2)] ^= 1;
fs.writeFileSync(f, flip); assert.notEqual(decrypt(f, path.join(tmp, "x1")).status, 0);
let p = 12 + obj.bytes.readUInt32BE(8), prev = p;
while (p < obj.bytes.length) { prev = p; p += 4 + obj.bytes.readUInt32BE(p); }
fs.writeFileSync(f, obj.bytes.subarray(0, prev)); assert.notEqual(decrypt(f, path.join(tmp, "x2")).status, 0, "truncation at frame boundary must fail");
const hdr = Buffer.from(obj.bytes); hdr[20] ^= 1;
fs.writeFileSync(f, hdr); assert.notEqual(decrypt(f, path.join(tmp, "x3")).status, 0);

// 3. retention: preload old plaintext + enc objects, failure never prunes, success keeps exactly 7
bucket.objs.set("backups/old-plain.json", { key: "backups/old-plain.json", size: 1, bytes: Buffer.from("x") });
bucket.objs.set("enc/unrelated-note.txt", { key: "enc/unrelated-note.txt", size: 1, customMetadata: {}, bytes: Buffer.from("x") });
for (let i = 1; i <= 8; i++) {
  const key = `enc/radaa-2026010${i}T000000Z-0000000${i}.rbk`;
  bucket.objs.set(key, { key, size: 1, customMetadata: { format: "radaa-enc-v1" }, bytes: Buffer.from("x") });
}
const countEnc = () => [...bucket.objs.keys()].filter((k) => /^enc\/radaa-/.test(k)).length;
assert.equal(countEnc(), 9);
failMode = true;
const rf = await runBackup(baseEnv(), "test", { partSize: 64 * 1024 });
failMode = false;
assert.equal(rf.ok, false); assert.equal(rf.code, "db_fetch_failed");
assert.equal(countEnc(), 9, "failed run must not prune or add objects");
const r2 = await runBackup(baseEnv(), "test", { partSize: 64 * 1024 });
assert.ok(r2.ok);
assert.equal(countEnc(), 7, "keep exactly 7 newest");
assert.ok(bucket.objs.has(r2.key) && bucket.objs.has(r1.key));
assert.ok(bucket.objs.has("backups/old-plain.json"), "old backups/ untouched");
assert.ok(bucket.objs.has("enc/unrelated-note.txt"), "unrecognised enc/ objects never pruned");

// 4. config failures fail closed and never write
const before = bucket.objs.size;
for (const patch of [{ BACKUP_TABLES_JSON: "[]" }, { BACKUP_TABLES_JSON: '[{"name":"auth.users","order":"id"}]' }, { ENC_PUBLIC_KEY_SHA256: "00" }, { ENC_KEY_ID: "bad id" }]) {
  const r = await runBackup({ ...baseEnv(), ...patch }, "test");
  assert.equal(r.ok, false);
}
assert.equal(bucket.objs.size, before);

// 5. HTTP surface
const call = (method, url, headers = {}) => worker.fetch(new Request(url, { method, headers }), { ...baseEnv() });
assert.equal((await call("GET", "https://w.example/?run")).status, 404);
assert.equal((await call("GET", "https://w.example/run")).status, 404);
assert.equal((await call("POST", "https://w.example/?run")).status, 404);
assert.equal((await call("POST", "https://w.example/run")).status, 401);
assert.equal((await call("POST", "https://w.example/run", { Authorization: "Bearer wrong" })).status, 401);
assert.equal((await call("POST", `https://w.example/run?token=${RUN_SECRET}`)).status, 401, "secret in query is not accepted");
const ok = await call("POST", "https://w.example/run", { Authorization: `Bearer ${RUN_SECRET}` });
assert.equal(ok.status, 200);
failMode = true;
const bad = await call("POST", "https://w.example/run", { Authorization: `Bearer ${RUN_SECRET}` });
failMode = false;
const badBody = await bad.text();
assert.equal(bad.status, 500);
for (const s of ["DB_ERROR_DETAIL_SENTINEL", SERVICE_KEY, RUN_SECRET]) assert.ok(!badBody.includes(s));

// 6. logs contain no secrets, data or DB error text
console.log = origLog;
const allLogs = logs.join("\n");
for (const s of ["DB_ERROR_DETAIL_SENTINEL", SERVICE_KEY, RUN_SECRET, "PII_SENTINEL", spki.toString("base64").slice(0, 40)]) {
  assert.ok(!allLogs.includes(s), "leak in logs: " + s);
}
console.log(`all tests passed (${logs.length} log lines checked)`);
fs.rmSync(tmp, { recursive: true, force: true });

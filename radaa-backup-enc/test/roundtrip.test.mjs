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

// workerd provides crypto.DigestStream; Node does not, so shim it here (the Worker code path is identical).
if (!crypto.webcrypto.DigestStream) {
  crypto.webcrypto.DigestStream = class {
    constructor() {
      this.h = crypto.createHash("sha256");
      let resolve; this.digest = new Promise((r) => (resolve = r));
      this.ws = new WritableStream({ write: (c) => { this.h.update(c); }, close: () => resolve(new Uint8Array(this.h.digest()).buffer) });
    }
    getWriter() { return this.ws.getWriter(); }
  };
}
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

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
  corruptOnGet = false;
  async createMultipartUpload(key, opts) {
    const parts = new Map();
    return {
      uploadPart: async (n, data) => { parts.set(n, data); return { partNumber: n, etag: "e" + n }; },
      complete: async (ps) => {
        const sorted = [...ps].sort((a, b) => a.partNumber - b.partNumber).map((p) => parts.get(p.partNumber));
        for (const p of sorted.slice(0, -1)) assert.equal(p.length, sorted[0].length, "all parts but last must be equal size");
        const bytes = Buffer.concat(sorted);
        const o = { key, size: bytes.length, customMetadata: opts?.customMetadata, bytes, uploaded: new Date() };
        this.objs.set(key, o);
        return o;
      },
      abort: async () => {},
    };
  }
  async get(key) {
    const o = this.objs.get(key); if (!o) return null;
    let bytes = Buffer.from(o.bytes);
    if (this.corruptOnGet) bytes[bytes.length >> 1] ^= 1;
    return { ...o, body: new Blob([bytes]).stream() };
  }
  async put(key, body, opts = {}) {
    const bytes = typeof body === "string" ? Buffer.from(body) : Buffer.from(await new Response(body).arrayBuffer());
    if (opts.sha256 && sha(bytes) !== opts.sha256) throw new Error("R2 put: sha256 mismatch");
    const o = { key, size: bytes.length, customMetadata: opts.customMetadata, bytes, uploaded: new Date() };
    this.objs.set(key, o); return o;
  }
  async head(key) { const o = this.objs.get(key); return o ? { key, size: o.size, customMetadata: o.customMetadata } : null; }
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
  ALERT_WEBHOOK_URL: "https://alerts.example.test/hook/SECRETPATH", ALERT_FORMAT: "discord", HC_PING_URL: "https://hc.example.test/ping-uuid",
});

// fake data (random hex so it does not compress away); server caps pages at 500 to mimic max-rows
const DATA = { alpha: [], beta: [] };
for (let i = 0; i < 2600; i++) DATA.alpha.push({ id: i, note: "PII_SENTINEL_" + crypto.randomBytes(60).toString("hex") });
for (let i = 0; i < 40; i++) DATA.beta.push({ id: i, v: crypto.randomBytes(8).toString("hex") });
let failMode = false;
const hooks = [];
let alertStatus = 200;
globalThis.fetch = async (url, init) => {
  const host = new URL(url).host;
  if (host === "alerts.example.test" || host === "hc.example.test") {
    hooks.push({ host, path: new URL(url).pathname, body: init.body, method: init.method });
    return new Response("ok", { status: alertStatus });
  }
  assert.equal(init.headers["Accept-Profile"], "public");
  assert.ok(!init.method || init.method === "GET");
  if (failMode) return new Response("DB_ERROR_DETAIL_SENTINEL secret stuff", { status: 500 });
  const u = new URL(url);
  const table = u.pathname.split("/").pop();
  const off = +u.searchParams.get("offset"), lim = Math.min(+u.searchParams.get("limit"), 500);
  return new Response(JSON.stringify((DATA[table] ?? []).slice(off, off + lim)), { status: 200 });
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
assert.equal(r1.sha256, sha(obj.bytes), "digest returned = sha256 of stored encrypted bytes");
assert.equal(obj.customMetadata.sha256, r1.sha256, "digest stored in object metadata");
assert.equal(bucket.objs.get(r1.key + ".sha256").bytes.toString(), `${r1.sha256}  ${r1.key.slice(4)}\n`, "sha256sum-format sidecar");
assert.ok(![...bucket.objs.keys()].some((k) => k.startsWith("enc/pending/")), "staging object removed");
assert.deepEqual(hooks.map((h) => h.path), ["/ping-uuid"], "success ping only, no alert");
hooks.length = 0;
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

// 1b. offline digest verification: sidecar + --expect-sha256 + corrupted file
const fs2 = path.join(tmp, "s.rbk"); fs.writeFileSync(fs2, obj.bytes); fs.writeFileSync(fs2 + ".sha256", bucket.objs.get(r1.key + ".sha256").bytes);
const dSide = decrypt(fs2, path.join(tmp, "o2.ndjson")); assert.equal(dSide.status, 0); assert.match(dSide.stdout, /sidecar digest verified/);
const dExp = spawnSync("node", ["scripts/decrypt-backup.mjs", fs2, privPath, path.join(tmp, "o3.ndjson"), "--expect-sha256", r1.sha256], { encoding: "utf8" });
assert.equal(dExp.status, 0); assert.match(dExp.stdout, /expected digest verified/);
const dBad = spawnSync("node", ["scripts/decrypt-backup.mjs", fs2, privPath, path.join(tmp, "o4.ndjson"), "--expect-sha256", "0".repeat(64)], { encoding: "utf8" });
assert.notEqual(dBad.status, 0); assert.match(dBad.stderr, /SHA-256 does not match/);
const fsBad = path.join(tmp, "c.rbk"); const cb = Buffer.from(obj.bytes); cb[cb.length - 5] ^= 1; fs.writeFileSync(fsBad, cb); fs.writeFileSync(fsBad + ".sha256", bucket.objs.get(r1.key + ".sha256").bytes);
assert.match(decrypt(fsBad, path.join(tmp, "o5")).stderr, /does not match sidecar/);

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
for (let i = 1; i <= 8; i++) { const k = `enc/radaa-2026010${i}T000000Z-0000000${i}.rbk.sha256`; bucket.objs.set(k, { key: k, size: 1, bytes: Buffer.from("x") }); }
bucket.objs.set("enc/pending/stale.tmp", { key: "enc/pending/stale.tmp", size: 1, bytes: Buffer.from("x"), uploaded: new Date(Date.now() - 3 * 24 * 3600 * 1000) });
const countEnc = () => [...bucket.objs.keys()].filter((k) => /^enc\/radaa-.*\.rbk$/.test(k)).length;
assert.equal(countEnc(), 9);
failMode = true;
const rf = await runBackup(baseEnv(), "test", { partSize: 64 * 1024 });
failMode = false;
assert.equal(rf.ok, false); assert.equal(rf.code, "db_fetch_failed");
assert.equal(countEnc(), 9, "failed run must not prune or add objects");
assert.ok(bucket.objs.has("enc/pending/stale.tmp"), "failed run does not prune anything, including stale staging");
assert.ok(![...bucket.objs.keys()].some((k) => k.startsWith("enc/pending/") && k !== "enc/pending/stale.tmp"), "failed run leaves no staging object");
const r2 = await runBackup(baseEnv(), "test", { partSize: 64 * 1024 });
assert.ok(r2.ok);
assert.equal(countEnc(), 7, "keep exactly 7 newest");
assert.ok(!bucket.objs.has("enc/radaa-20260101T000000Z-00000001.rbk.sha256"), "sidecar of pruned backup removed");
assert.ok(bucket.objs.has(r1.key + ".sha256"), "sidecar of kept backup kept");
assert.ok(!bucket.objs.has("enc/pending/stale.tmp"), "stale staging swept after a successful run");
assert.ok(bucket.objs.has(r2.key) && bucket.objs.has(r1.key));
assert.ok(bucket.objs.has("backups/old-plain.json"), "old backups/ untouched");
assert.ok(bucket.objs.has("enc/unrelated-note.txt"), "unrecognised enc/ objects never pruned");

// 3b. alerts: failure alert + /fail ping, free of secrets/data/DB error text; alert outage never breaks the run
hooks.length = 0;
const failures = hooks;
assert.equal(failures.length, 0);
failMode = true; await runBackup(baseEnv(), "cron", { partSize: 64 * 1024 }); failMode = false;
const alert = hooks.find((h) => h.host === "alerts.example.test");
assert.ok(alert, "failure alert sent");
const msg = JSON.parse(alert.body).content;
assert.match(msg, /FAILED \| run [0-9a-f]{8} \| cron \| code db_fetch_failed \| table alpha \| http 500/);
for (const bad of ["DB_ERROR_DETAIL_SENTINEL", SERVICE_KEY, RUN_SECRET, "PII_SENTINEL", "SECRETPATH", "ping-uuid"]) assert.ok(!msg.includes(bad), "alert leak: " + bad);
assert.ok(hooks.some((h) => h.host === "hc.example.test" && h.path === "/ping-uuid/fail"), "dead-man's-switch /fail ping");
hooks.length = 0; alertStatus = 500;
failMode = true; const rAlertDown = await runBackup(baseEnv(), "cron", { partSize: 64 * 1024 }); failMode = false; alertStatus = 200;
assert.equal(rAlertDown.ok, false); assert.equal(rAlertDown.code, "db_fetch_failed");

// 3c. digest verification failure: R2 sees different bytes than were hashed -> no final object, no prune, alert
const encBefore = countEnc();
bucket.corruptOnGet = true; hooks.length = 0;
const rCorrupt = await runBackup(baseEnv(), "test", { partSize: 64 * 1024 });
bucket.corruptOnGet = false;
assert.equal(rCorrupt.ok, false);
assert.equal(countEnc(), encBefore, "no new final object and nothing pruned");
assert.ok(![...bucket.objs.keys()].some((k) => k.startsWith("enc/pending/")), "staging cleaned after failure");
assert.ok(hooks.some((h) => h.host === "alerts.example.test"));
hooks.length = 0;

// 4. config failures fail closed and never write
const before = bucket.objs.size;
for (const patch of [{ BACKUP_TABLES_JSON: "[]" }, { BACKUP_TABLES_JSON: '[{"name":"auth.users","order":"id"}]' }, { ENC_PUBLIC_KEY_SHA256: "00" }, { ENC_KEY_ID: "bad id" }, { BACKUP_TABLES_JSON: '[{"name":"x","order":"id"},{"name":"x","order":"id"}]' }]) {
  const r = await runBackup({ ...baseEnv(), ...patch }, "test");
  assert.equal(r.ok, false);
}
assert.equal(bucket.objs.size, before);

// 4b. built-in table list: real schema, no internal_secrets, no auth.*, valid + unique identifiers
const { DEFAULT_TABLES } = await import("../src/tables.js");
assert.equal(DEFAULT_TABLES.length, 100);
const names = DEFAULT_TABLES.map((t) => t.name);
assert.equal(new Set(names).size, 100);
assert.ok(!names.includes("internal_secrets") && !names.some((n) => n.startsWith("auth.") || n === "users"));
const envDefault = baseEnv(); delete envDefault.BACKUP_TABLES_JSON;
const rDef = await runBackup(envDefault, "test", { partSize: 64 * 1024 });
assert.ok(rDef.ok && rDef.tables === 100, "default list used when no override is set");
hooks.length = 0;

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

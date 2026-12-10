// radaa-backup-enc: encrypted backups to R2 under "enc/" only.
//
// Pipeline (streaming, bounded memory):
//   Supabase REST pages -> NDJSON -> gzip -> AES-256-GCM chunks -> R2 multipart upload
//
// Key design (hybrid / envelope):
//   * Each backup gets a fresh random AES-256 data key (DEK).
//   * The DEK is wrapped with an RSA-OAEP (SHA-256) PUBLIC key and stored in the file header.
//   * The Worker only ever holds the public key, so it can encrypt but cannot decrypt.
//   * The private key is generated and kept offline (see scripts/keygen.sh).
//
// File format "radaa-enc-v1":
//   "RADAENC1" | u32be headerLen | header JSON (utf8) | frame*
//   frame = u32be ctLen | ciphertext||tag (AES-256-GCM, 128-bit tag)
//   nonce  = ivPrefix(8 bytes, in header) | u32be chunkCounter
//   AAD    = SHA-256(everything before the first frame) | u32be chunkCounter | finalFlag(1 byte)
//   The AAD binds every chunk to the header (key id, wrapped DEK, ...), its position, and
//   whether it is the last chunk, so reordering, truncation and header edits fail authentication.

const PREFIX = "enc/";
const FORMAT = "radaa-enc-v1";
const MAGIC = new TextEncoder().encode("RADAENC1");
const PLAIN_CHUNK = 64 * 1024;
const PART_SIZE = 8 * 1024 * 1024; // R2 multipart: all parts equal size except the last (min 5 MiB)
const PAGE_SIZE = 1000;
const KEEP_NEWEST = 7;
const MIN_RSA_BITS = 3072;
const NAME_RE = /^enc\/radaa-\d{8}T\d{6}Z-[0-9a-f]{8}\.rbk$/;
const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const KID_RE = /^[A-Za-z0-9._-]{1,64}$/;

const enc = new TextEncoder();

class BackupError extends Error {
  constructor(code, detail = {}) {
    super(code); // message is only ever a short fixed code, never upstream error text
    this.code = code;
    this.detail = detail;
  }
}

// ---------- logging: allowlist only, so nothing else can ever reach the logs ----------
const LOG_KEYS = ["run_id", "code", "table", "status", "tables", "rows", "bytes", "parts", "kept", "pruned", "trigger", "key_id", "err_name"];
function log(event, fields = {}) {
  const safe = {};
  for (const k of LOG_KEYS) {
    const v = fields[k];
    if (typeof v === "number" || typeof v === "string") safe[k] = v;
  }
  console.log(JSON.stringify({ event, ...safe }));
}

// ---------- small byte helpers ----------
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, false); return b; };
function concat(...arrs) {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}
function b64(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (u8) => [...u8].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));

class ByteQueue {
  constructor() { this.parts = []; this.i = 0; this.length = 0; }
  push(u8) { if (u8.length) { this.parts.push(u8); this.length += u8.length; } }
  take(n) {
    n = Math.min(n, this.length);
    const out = new Uint8Array(n);
    let off = 0;
    while (off < n) {
      const p = this.parts[this.i];
      const need = n - off;
      if (p.length <= need) { out.set(p, off); off += p.length; this.i++; }
      else { out.set(p.subarray(0, need), off); this.parts[this.i] = p.subarray(need); off += need; }
    }
    this.length -= n;
    if (this.i > 512) { this.parts = this.parts.slice(this.i); this.i = 0; }
    return out;
  }
}

class PartSink {
  constructor(upload, partSize) { this.upload = upload; this.size = partSize; this.q = new ByteQueue(); this.parts = []; this.total = 0; }
  async write(u8) {
    this.total += u8.length;
    this.q.push(u8);
    while (this.q.length >= this.size) await this.flush(this.q.take(this.size));
  }
  async flush(bytes) { this.parts.push(await this.upload.uploadPart(this.parts.length + 1, bytes)); }
  async finish() { if (this.q.length > 0 || this.parts.length === 0) await this.flush(this.q.take(this.q.length)); }
}

// ---------- hard guard: this Worker may only write/delete under enc/ ----------
function assertEncKey(key) {
  if (typeof key !== "string" || !key.startsWith(PREFIX) || key.includes("..")) throw new BackupError("prefix_violation");
  return key;
}

// ---------- configuration ----------
function parseTables(env) {
  let list;
  try { list = JSON.parse(env.BACKUP_TABLES_JSON); } catch { throw new BackupError("config_tables"); }
  if (!Array.isArray(list) || list.length === 0 || list.length > 200) throw new BackupError("config_tables");
  const seen = new Set();
  return list.map((t) => {
    const order = Array.isArray(t?.order) ? t.order : [t?.order];
    // Bare identifiers only: no schema qualifier, so auth.* (and any non-public schema) is unreachable.
    if (typeof t?.name !== "string" || !IDENT_RE.test(t.name) || seen.has(t.name) ||
        order.length === 0 || !order.every((c) => typeof c === "string" && IDENT_RE.test(c))) {
      throw new BackupError("config_tables");
    }
    seen.add(t.name);
    return { name: t.name, order };
  });
}

async function loadPublicKey(env) {
  const kid = env.ENC_KEY_ID;
  if (typeof kid !== "string" || !KID_RE.test(kid)) throw new BackupError("config_key_id");
  if (!env.ENC_PUBLIC_KEY_SPKI_B64 || !env.ENC_PUBLIC_KEY_SHA256) throw new BackupError("config_key");
  let spki;
  try { spki = fromB64(env.ENC_PUBLIC_KEY_SPKI_B64.trim()); } catch { throw new BackupError("config_key"); }
  const fp = hex(await sha256(spki));
  if (fp !== env.ENC_PUBLIC_KEY_SHA256.trim().toLowerCase()) throw new BackupError("config_key_fingerprint");
  let pub;
  try {
    pub = await crypto.subtle.importKey("spki", spki, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["wrapKey"]);
  } catch { throw new BackupError("config_key"); }
  if (!(pub.algorithm.modulusLength >= MIN_RSA_BITS)) throw new BackupError("config_key_weak");
  return { kid, pub, fp };
}

// ---------- data source: Supabase REST, public schema only, read-only GETs ----------
function ndjsonStream(env, tables, stats, runId, createdIso, holder) {
  const base = env.SUPABASE_URL.replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  async function* gen() {
    yield enc.encode(JSON.stringify({ t: "header", format: FORMAT, run_id: runId, created: createdIso, tables: tables.map((t) => t.name) }) + "\n");
    for (const t of tables) {
      let offset = 0;
      let count = 0;
      for (;;) {
        const url = `${base}/rest/v1/${t.name}?select=*&order=${t.order.join(",")}&limit=${PAGE_SIZE}&offset=${offset}`;
        let res;
        try {
          res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}`, "Accept-Profile": "public", Accept: "application/json" } });
        } catch { throw new BackupError("db_unreachable", { table: t.name }); }
        if (!res.ok) {
          try { await res.body?.cancel(); } catch { /* ignore */ }
          throw new BackupError("db_fetch_failed", { table: t.name, status: res.status }); // body is never read or logged
        }
        let rows;
        try { rows = await res.json(); } catch { throw new BackupError("db_bad_response", { table: t.name }); }
        if (!Array.isArray(rows)) throw new BackupError("db_bad_response", { table: t.name });
        // Stop only on an EMPTY page, so a server-side max-rows below PAGE_SIZE can never truncate silently.
        if (rows.length === 0) break;
        let s = "";
        for (const r of rows) s += JSON.stringify({ t: "row", table: t.name, data: r }) + "\n";
        yield enc.encode(s);
        count += rows.length;
        offset += rows.length;
      }
      stats.tables[t.name] = count;
      stats.rows += count;
    }
    yield enc.encode(JSON.stringify({ t: "manifest", tables: stats.tables, rows: stats.rows, ended: new Date().toISOString() }) + "\n");
  }
  const it = gen();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await it.next();
        if (done) controller.close(); else controller.enqueue(value);
      } catch (e) { holder.err = e; controller.error(e); }
    },
    async cancel() { try { await it.return(); } catch { /* ignore */ } },
  });
}

async function sealChunk(dek, ivPrefix, aadBase, plain, counter, final) {
  const iv = concat(ivPrefix, u32(counter));
  const additionalData = concat(aadBase, u32(counter), Uint8Array.of(final ? 1 : 0));
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, dek, plain));
}

// ---------- retention ----------
async function listEnc(bucket) {
  const out = [];
  let cursor;
  do {
    const r = await bucket.list({ prefix: PREFIX, cursor, limit: 1000, include: ["customMetadata"] });
    out.push(...r.objects);
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return out;
}

// Called ONLY after a run has completed, verified (size match) and returned ok.
async function pruneAfterSuccess(env, newKey, runId) {
  const all = await listEnc(env.BACKUP_BUCKET);
  // Only objects this Worker produced (name pattern + format marker) are ever candidates.
  const valid = all.filter((o) => NAME_RE.test(o.key) && o.customMetadata?.format === FORMAT).map((o) => o.key).sort().reverse();
  if (!valid.includes(newKey)) { log("prune_skipped", { run_id: runId, code: "new_object_not_listed" }); return 0; }
  const doomed = valid.slice(KEEP_NEWEST).map(assertEncKey);
  for (let i = 0; i < doomed.length; i += 1000) await env.BACKUP_BUCKET.delete(doomed.slice(i, i + 1000));
  return doomed.length;
}

// ---------- the backup run ----------
export async function runBackup(env, trigger, opts = {}) {
  const runId = hex(crypto.getRandomValues(new Uint8Array(4)));
  const partSize = opts.partSize ?? PART_SIZE;
  const stats = { tables: {}, rows: 0 };
  const holder = { err: null };
  let upload = null;
  let reader = null;
  let objectKey = null;
  log("backup_start", { run_id: runId, trigger });
  try {
    if (!env.BACKUP_BUCKET || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new BackupError("config_missing");
    const tables = parseTables(env);
    const k = await loadPublicKey(env);

    const created = new Date();
    const stamp = created.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    objectKey = assertEncKey(`${PREFIX}radaa-${stamp}-${runId}.rbk`);

    const dek = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
    const wrapped = new Uint8Array(await crypto.subtle.wrapKey("raw", dek, k.pub, { name: "RSA-OAEP" }));
    const ivPrefix = crypto.getRandomValues(new Uint8Array(8));
    const headerJson = enc.encode(JSON.stringify({
      v: 1, format: FORMAT, kid: k.kid, kek: "RSA-OAEP-SHA256", kfp: k.fp, wdek: b64(wrapped), ivp: b64(ivPrefix),
      cipher: "AES-256-GCM", chunk: PLAIN_CHUNK, comp: "gzip", inner: "ndjson", created: created.toISOString(), run_id: runId,
    }));
    const headerBytes = concat(MAGIC, u32(headerJson.length), headerJson);
    const aadBase = await sha256(headerBytes);

    upload = await env.BACKUP_BUCKET.createMultipartUpload(objectKey, {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { format: FORMAT, key_id: k.kid, key_fp: k.fp.slice(0, 16), run_id: runId, created: created.toISOString() },
    });
    const sink = new PartSink(upload, partSize);
    await sink.write(headerBytes);

    const gz = ndjsonStream(env, tables, stats, runId, created.toISOString(), holder).pipeThrough(new CompressionStream("gzip"));
    reader = gz.getReader();
    const acc = new ByteQueue();
    let held = null;
    let counter = 0;
    const seal = async (plain, final) => {
      if (counter >= 0xffffffff) throw new BackupError("too_large");
      const ct = await sealChunk(dek, ivPrefix, aadBase, plain, counter, final);
      counter++;
      await sink.write(concat(u32(ct.length), ct));
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      acc.push(value);
      while (acc.length >= PLAIN_CHUNK) {
        const c = acc.take(PLAIN_CHUNK);
        if (held) await seal(held, false);
        held = c;
      }
    }
    if (acc.length > 0) {
      const c = acc.take(acc.length);
      if (held) await seal(held, false);
      held = c;
    }
    await seal(held ?? new Uint8Array(0), true); // last frame is flagged final (truncation protection)
    await sink.finish();

    const obj = await upload.complete(sink.parts);
    upload = null;
    if (!obj || obj.size !== sink.total) {
      // Our own just-created object failed verification: remove it so it can never count as a good backup.
      try { await env.BACKUP_BUCKET.delete(objectKey); } catch { /* ignore */ }
      throw new BackupError("verify_failed");
    }
    log("backup_ok", { run_id: runId, tables: Object.keys(stats.tables).length, rows: stats.rows, bytes: sink.total, parts: sink.parts.length, key_id: k.kid });

    let pruned = 0;
    try {
      pruned = await pruneAfterSuccess(env, objectKey, runId);
      log("prune_done", { run_id: runId, kept: KEEP_NEWEST, pruned });
    } catch (e) {
      log("prune_failed", { run_id: runId, err_name: e?.name }); // backup itself is still good
    }
    return { ok: true, run_id: runId, key: objectKey, bytes: sink.total, tables: Object.keys(stats.tables).length, rows: stats.rows, pruned };
  } catch (e) {
    const err = holder.err ?? e;
    if (reader) { try { await reader.cancel(); } catch { /* ignore */ } }
    if (upload) { try { await upload.abort(); } catch { /* ignore */ } } // aborted uploads never appear as objects
    const code = err instanceof BackupError ? err.code : "internal_error";
    log("backup_failed", { run_id: runId, code, table: err?.detail?.table, status: err?.detail?.status, err_name: err instanceof BackupError ? undefined : err?.name });
    return { ok: false, run_id: runId, code };
  }
}

// ---------- manual trigger auth ----------
async function isAuthorized(request, env) {
  if (!env.BACKUP_RUN_SECRET) return false;
  const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
  if (!m) return false;
  const [a, b] = await Promise.all([sha256(enc.encode(m[1])), sha256(enc.encode(env.BACKUP_RUN_SECRET))]);
  return crypto.subtle.timingSafeEqual(a, b); // equal-length digests, constant time
}

const json = (obj, status) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Only POST /run exists. GET /?run, GET /run, anything else: indistinguishable 404, nothing executed.
    if (request.method !== "POST" || url.pathname !== "/run") return new Response("Not found", { status: 404 });
    if (!(await isAuthorized(request, env))) return json({ ok: false, error: "unauthorized" }, 401);
    const r = await runBackup(env, "manual");
    return r.ok
      ? json({ ok: true, run_id: r.run_id, key: r.key, bytes: r.bytes, tables: r.tables, rows: r.rows, pruned: r.pruned }, 200)
      : json({ ok: false, run_id: r.run_id, error: "backup_failed", code: r.code }, 500);
  },
  // Inert until a [triggers] cron is added to wrangler.toml (deliberately not present).
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runBackup(env, "cron"));
  },
};

export const __test = { PREFIX, FORMAT, KEEP_NEWEST, NAME_RE };

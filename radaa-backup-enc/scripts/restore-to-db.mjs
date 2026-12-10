#!/usr/bin/env node
// Restore a DECRYPTED backup (NDJSON from decrypt-backup.mjs) into a DISPOSABLE Postgres/Supabase database.
//
//   node scripts/restore-to-db.mjs --input out.ndjson --dry-run          # validate only, no DB needed
//   RESTORE_DATABASE_URL=postgresql://... node scripts/restore-to-db.mjs --input out.ndjson \
//        [--confirm-disposable <exact host>] [--mode auto|replica|stub] [--verbose]
//
// Safety model
//   * No default target. The URL comes only from RESTORE_DATABASE_URL (never argv, so it stays out of shell history).
//   * Hosts containing the production project ref are ALWAYS refused (no override).
//   * Only localhost is accepted by default. Any other host needs --confirm-disposable <that exact host>.
//   * The target schema must already exist and every target table must be EMPTY, or nothing is written.
//   * Everything runs in ONE transaction: any error or row-count mismatch rolls the whole restore back.
//   * Errors print table name + SQLSTATE only (messages can echo row values); --verbose prints messages.
//   * auth.users is not in the backup. FK columns pointing at it are satisfied either by
//     session_replication_role=replica (needs superuser) or by inserting data-free placeholder auth.users rows
//     (id + synthetic @restore.invalid email) in the disposable DB only.
import fs from "node:fs";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const BATCH_ROWS = 500;
const BATCH_CHARS = 2_000_000;
const DEFAULT_PROD_REFS = ["pvgfazctvxwlapalugdr"]; // production Supabase project ref: always refused
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal"]);
const q = (id) => {
  if (!IDENT_RE.test(id)) throw new Error("unsafe identifier");
  return `"${id}"`;
};
const arr = (v) => (Array.isArray(v) ? v : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : []);

// ---------------------------------------------------------------- target safety
export function checkTarget(urlString, { confirmDisposable = null, extraProdRefs = [] } = {}) {
  let u;
  try { u = new URL(urlString); } catch { throw new Error("RESTORE_DATABASE_URL is not a valid URL"); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("target must be a postgres:// URL");
  const host = decodeURIComponent(u.hostname).toLowerCase();
  const user = decodeURIComponent(u.username).toLowerCase();
  const refs = [...DEFAULT_PROD_REFS, ...extraProdRefs].map((r) => r.toLowerCase()).filter(Boolean);
  for (const ref of refs) {
    if (host.includes(ref) || user.includes(ref)) throw new Error("REFUSED: target looks like the PRODUCTION project (no override exists)");
  }
  const local = LOCAL_HOSTS.has(host);
  if (!local && confirmDisposable !== host) {
    throw new Error(`REFUSED: non-local target. If "${host}" is a throw-away database, re-run with --confirm-disposable ${host}`);
  }
  return { host, database: u.pathname.slice(1), local };
}

// ---------------------------------------------------------------- NDJSON index (byte ranges per table)
export async function indexNdjson(file) {
  const ranges = {}; // table -> [[start, endExclusive], ...]
  const counts = {};
  let manifestRange = null;
  let pos = 0, lineStart = 0, head = Buffer.alloc(0);
  const handle = (start, end) => {
    const s = head.toString("utf8");
    const m = /^\{"t":"row","table":"([a-z_][a-z0-9_]*)"/.exec(s);
    if (m) {
      const t = m[1];
      const list = (ranges[t] ||= []);
      const last = list[list.length - 1];
      if (last && last[1] === start) last[1] = end; else list.push([start, end]);
      counts[t] = (counts[t] || 0) + 1;
    } else if (s.startsWith('{"t":"manifest"')) manifestRange = [start, end];
  };
  for await (const chunk of fs.createReadStream(file)) {
    let i = 0;
    while (i < chunk.length) {
      const nl = chunk.indexOf(10, i);
      const end = nl === -1 ? chunk.length : nl;
      if (head.length < 96) head = Buffer.concat([head, chunk.subarray(i, Math.min(end, i + 96 - head.length))]);
      if (nl === -1) break;
      const lineEnd = pos + nl + 1;
      handle(lineStart, lineEnd);
      lineStart = lineEnd; head = Buffer.alloc(0);
      i = nl + 1;
    }
    pos += chunk.length;
  }
  if (lineStart < pos) handle(lineStart, pos);
  if (!manifestRange) throw new Error("manifest line missing: backup is incomplete");
  let manifest;
  for await (const line of readRange(file, manifestRange)) manifest = JSON.parse(line);
  for (const [t, n] of Object.entries(manifest.tables)) {
    if ((counts[t] || 0) !== n) throw new Error(`file/manifest mismatch for table ${t}`);
  }
  for (const t of Object.keys(counts)) if (!(t in manifest.tables)) throw new Error(`rows for table ${t} not in manifest`);
  return { ranges, counts, manifest };
}

async function* readRange(file, [start, end]) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { start, end: end - 1 }), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield line;
}

// ---------------------------------------------------------------- dependency ordering
export function orderTables(names, fks) {
  const set = new Set(names);
  const parents = new Map(names.map((n) => [n, new Set()]));
  for (const f of fks) {
    if (f.parent_schema === "public" && f.parent !== f.child && set.has(f.parent) && set.has(f.child)) parents.get(f.child).add(f.parent);
  }
  const done = new Set(), order = [];
  let progressed = true;
  while (order.length < names.length && progressed) {
    progressed = false;
    for (const n of [...names].sort()) {
      if (done.has(n)) continue;
      if ([...parents.get(n)].every((p) => done.has(p))) { done.add(n); order.push(n); progressed = true; }
    }
  }
  const cyclic = names.filter((n) => !done.has(n)).sort();
  return { order: [...order, ...cyclic], cyclic };
}

// ---------------------------------------------------------------- catalog
async function loadCatalog(client, names) {
  const cols = await client.query(
    `/*cols*/ select c.relname::text as tbl, a.attname::text as col, a.attidentity::text as ident, a.attgenerated::text as gen
       from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind in ('r','p') and c.relname = any($1::text[]) and a.attnum>0 and not a.attisdropped
      order by c.relname, a.attnum`, [names]);
  const cat = {};
  for (const r of cols.rows) {
    const t = (cat[r.tbl] ||= { cols: [], allCols: [], identity: [] });
    t.allCols.push(r.col);
    if (!r.gen) t.cols.push(r.col);
    if (r.ident) t.identity.push(r.col);
  }
  const fk = await client.query(
    `/*fks*/ select cc.relname::text as child, pn.nspname::text as parent_schema, pc.relname::text as parent,
        (select array_agg(a.attname::text order by k.ord) from unnest(f.conkey) with ordinality k(attnum,ord) join pg_attribute a on a.attrelid=f.conrelid and a.attnum=k.attnum) as child_cols,
        (select array_agg(a.attname::text order by k.ord) from unnest(f.confkey) with ordinality k(attnum,ord) join pg_attribute a on a.attrelid=f.confrelid and a.attnum=k.attnum) as parent_cols
       from pg_constraint f join pg_class cc on cc.oid=f.conrelid join pg_namespace cn on cn.oid=cc.relnamespace
       join pg_class pc on pc.oid=f.confrelid join pg_namespace pn on pn.oid=pc.relnamespace
      where f.contype='f' and cn.nspname='public' and cc.relname = any($1::text[])`, [names]);
  const fks = fk.rows.map((r) => ({ ...r, child_cols: arr(r.child_cols), parent_cols: arr(r.parent_cols) }));
  return { cat, fks };
}

// ---------------------------------------------------------------- restore
export async function restore(client, { file, index, mode = "auto", verbose = false, log = console.log }) {
  const { ranges, manifest } = index;
  const names = Object.keys(manifest.tables).sort();
  for (const t of names) q(t); // identifier validation
  const { cat, fks } = await loadCatalog(client, names);
  const missing = names.filter((t) => !cat[t]);
  if (missing.length) throw new Error(`target schema is missing tables: ${missing.join(", ")} (create the schema first)`);

  // 1) target must be empty
  const nonEmpty = [];
  for (const t of names) {
    const r = await client.query(`/*empty*/ select 1 from public.${q(t)} limit 1`);
    if (r.rows.length) nonEmpty.push(t);
  }
  if (nonEmpty.length) throw new Error(`target is not empty (${nonEmpty.length} tables have rows, e.g. ${nonEmpty[0]}); use a fresh database`);

  const { order, cyclic } = orderTables(names, fks);
  const authFks = fks.filter((f) => f.parent_schema === "auth" && f.parent === "users" && f.child_cols.length === 1);

  const results = {};
  const warnings = [];
  let replica = false, ok = false;
  await client.query("BEGIN");
  try {
    if (mode === "auto" || mode === "replica") {
      await client.query("SAVEPOINT sp_replica");
      try { await client.query("SET LOCAL session_replication_role = replica"); replica = true; }
      catch (e) {
        await client.query("ROLLBACK TO SAVEPOINT sp_replica");
        if (mode === "replica") throw new Error("mode=replica needs superuser (session_replication_role)");
      }
    }
    log(`mode: ${replica ? "replica (FK checks and triggers off)" : "stub (FK order + placeholder auth.users)"}`);
    if (!replica && cyclic.length) throw new Error(`circular FK dependency among: ${cyclic.join(", ")}; needs replica mode (superuser)`);

    const reenable = [];
    if (!replica) {
      for (const t of names) {
        await client.query("SAVEPOINT sp_trg");
        try { await client.query(`ALTER TABLE public.${q(t)} DISABLE TRIGGER USER`); reenable.push(`public.${q(t)}`); await client.query("RELEASE SAVEPOINT sp_trg"); }
        catch { await client.query("ROLLBACK TO SAVEPOINT sp_trg"); warnings.push(`could not disable triggers on ${t}`); }
      }
      if (authFks.length) {
        const ids = new Set();
        for (const f of authFks) {
          if (!ranges[f.child]) continue;
          for (const rg of ranges[f.child]) for await (const line of readRange(file, rg)) {
            const v = JSON.parse(line).data[f.child_cols[0]];
            if (v != null) ids.add(v);
          }
        }
        if (ids.size) {
          await client.query("SAVEPOINT sp_auth");
          try {
            await client.query("ALTER TABLE auth.users DISABLE TRIGGER USER");
            reenable.push("auth.users");
            await client.query(
              `/*authstub*/ insert into auth.users (id, aud, role, email, created_at, updated_at)
               select x, 'authenticated', 'authenticated', x::text || '@restore.invalid', now(), now() from unnest($1::uuid[]) x on conflict (id) do nothing`, [[...ids]]);
            await client.query("RELEASE SAVEPOINT sp_auth");
            log(`placeholder auth.users rows created: ${ids.size} (no personal data)`);
          } catch {
            await client.query("ROLLBACK TO SAVEPOINT sp_auth");
            throw new Error("could not create placeholder auth.users rows; use --mode replica with a superuser, or a local Supabase stack");
          }
        }
      }
    }

    for (const t of order) {
      const c = cat[t];
      const colList = c.cols.map(q).join(", ");
      const sql = `/*insert*/ INSERT INTO public.${q(t)} (${colList})${c.identity.length ? " OVERRIDING SYSTEM VALUE" : ""} ` +
        `SELECT ${colList} FROM jsonb_populate_recordset(NULL::public.${q(t)}, $1::jsonb)`;
      const known = new Set(c.allCols);
      let batch = [], chars = 0, inserted = 0;
      const flush = async () => {
        if (!batch.length) return;
        const r = await client.query(sql, [JSON.stringify(batch)]);
        inserted += r.rowCount ?? batch.length;
        batch = []; chars = 0;
      };
      try {
        for (const rg of ranges[t] || []) for await (const line of readRange(file, rg)) {
          const data = JSON.parse(line).data;
          for (const k of Object.keys(data)) if (!known.has(k)) throw Object.assign(new Error("column drift"), { code: "DRIFT" });
          batch.push(data); chars += line.length;
          if (batch.length >= BATCH_ROWS || chars >= BATCH_CHARS) await flush();
        }
        await flush();
      } catch (e) {
        throw new Error(`failed on table ${t} (${e.code || "error"})${verbose ? ": " + e.message : ""}`);
      }
      for (const col of c.identity) {
        await client.query(
          `/*seq*/ select setval(pg_get_serial_sequence($1, $2), coalesce((select max(${q(col)}) from public.${q(t)}), 1), (select max(${q(col)}) from public.${q(t)}) is not null)`,
          [`public.${q(t)}`, col]);
      }
      results[t] = { expected: manifest.tables[t], inserted };
    }

    // verification: counts per table
    let bad = 0;
    for (const t of names) {
      const r = await client.query(`/*count*/ select count(*)::int as n from public.${q(t)}`);
      results[t].actual = r.rows[0].n;
      results[t].ok = results[t].actual === results[t].expected && results[t].inserted === results[t].expected;
      if (!results[t].ok) bad++;
    }
    // verification: dangling references between restored public tables (informational in replica mode)
    const orphans = [];
    for (const f of fks) {
      if (f.parent_schema !== "public" || !cat[f.parent] || !cat[f.child]) continue;
      const cond = f.child_cols.map((c, i) => `ch.${q(c)} = pa.${q(f.parent_cols[i])}`).join(" and ");
      const notNull = f.child_cols.map((c) => `ch.${q(c)} is not null`).join(" and ");
      const r = await client.query(`/*orphans*/ select count(*)::int as n from public.${q(f.child)} ch where ${notNull} and not exists (select 1 from public.${q(f.parent)} pa where ${cond})`);
      if (r.rows[0].n > 0) orphans.push({ child: f.child, parent: f.parent, n: r.rows[0].n });
    }
    for (const t of reenable) await client.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);

    log("\ntable                              expected  inserted    actual");
    for (const t of names) {
      const r = results[t];
      log(`${t.padEnd(34)} ${String(r.expected).padStart(8)} ${String(r.inserted).padStart(9)} ${String(r.actual).padStart(9)}  ${r.ok ? "ok" : "MISMATCH"}`);
    }
    for (const o of orphans) warnings.push(`${o.n} rows in ${o.child} reference a missing ${o.parent} row`);
    for (const w of warnings) log("warning: " + w);
    if (bad) throw new Error(`${bad} table(s) with row-count mismatch`);
    await client.query("COMMIT");
    ok = true;
    log(`\nRESTORE OK: ${names.length} tables, ${manifest.rows} rows`);
    return { ok: true, results, warnings };
  } finally {
    if (!ok) { try { await client.query("ROLLBACK"); } catch { /* ignore */ } log("\nRESTORE FAILED: transaction rolled back, nothing was written"); }
  }
}

// ---------------------------------------------------------------- CLI
async function main() {
  const argv = process.argv.slice(2);
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const flag = (n) => argv.includes(n);
  const file = opt("--input");
  if (!file) { console.error("usage: restore-to-db.mjs --input out.ndjson [--dry-run] [--confirm-disposable <host>] [--mode auto|replica|stub] [--verbose]"); process.exit(1); }
  const index = await indexNdjson(file);
  console.log(`backup ok: ${Object.keys(index.manifest.tables).length} tables, ${index.manifest.rows} rows (file matches manifest)`);
  if (flag("--dry-run")) {
    for (const [t, n] of Object.entries(index.manifest.tables)) console.log(`${t.padEnd(34)} ${String(n).padStart(8)}`);
    return;
  }
  const url = process.env.RESTORE_DATABASE_URL;
  if (!url) { console.error("RESTORE_DATABASE_URL is not set (there is intentionally no default target)"); process.exit(1); }
  const target = checkTarget(url, { confirmDisposable: opt("--confirm-disposable"), extraProdRefs: (process.env.RADAA_PRODUCTION_REFS || "").split(",") });
  console.log(`target: ${target.host}/${target.database} (${target.local ? "local" : "confirmed disposable"})`);
  let pg;
  try { pg = (await import("pg")).default; } catch { console.error("missing dependency: run `npm install` in this folder (installs pg)"); process.exit(1); }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await restore(client, { file, index, mode: opt("--mode") || "auto", verbose: flag("--verbose") });
  } catch (e) {
    console.error("ERROR: " + e.message);
    process.exitCode = 1;
  } finally { await client.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error("ERROR: " + e.message); process.exit(1); });
}

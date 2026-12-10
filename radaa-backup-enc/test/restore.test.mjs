// Restore script tests with a FAKE pg client (no real Postgres is available in this sandbox).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkTarget, indexNdjson, orderTables, restore } from "../scripts/restore-to-db.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "radaa-restore-"));
const U1 = "11111111-1111-1111-1111-111111111111", U2 = "22222222-2222-2222-2222-222222222222";
const rows = {
  children: [{ id: 1, parent_id: "p1", owner_id: U1, note: 'back\\slash "quote" é' }, { id: 2, parent_id: "p1", owner_id: U2, note: "x" }, { id: 3, parent_id: "p2", owner_id: U1, note: null }],
  events: [{ id: 10, name: "a" }, { id: 11, name: "b" }],
  parents: [{ id: "p1" }, { id: "p2" }],
};
const manifest = { t: "manifest", tables: { children: 3, events: 2, parents: 2 }, rows: 7, ended: "x" };
const lines = [JSON.stringify({ t: "header", format: "radaa-enc-v1", run_id: "t", created: "x", tables: Object.keys(rows) })];
for (const [t, rs] of Object.entries(rows)) for (const r of rs) lines.push(JSON.stringify({ t: "row", table: t, data: r }));
lines.push(JSON.stringify(manifest));
const file = path.join(tmp, "b.ndjson");
fs.writeFileSync(file, lines.join("\n") + "\n");

// ---- fake catalog: children -> parents (public FK) and -> auth.users; events has an identity column
const colRows = [
  ...["id", "parent_id", "owner_id", "note"].map((c) => ({ tbl: "children", col: c, ident: "", gen: "" })),
  { tbl: "events", col: "id", ident: "d", gen: "" }, { tbl: "events", col: "name", ident: "", gen: "" },
  { tbl: "parents", col: "id", ident: "", gen: "" },
];
const fkRows = [
  { child: "children", parent_schema: "public", parent: "parents", child_cols: ["parent_id"], parent_cols: ["id"] },
  { child: "children", parent_schema: "auth", parent: "users", child_cols: ["owner_id"], parent_cols: ["id"] },
];
function fake({ superuser = true, nonEmpty = [], countOverride = {}, cols = colRows, insertError = null } = {}) {
  const log = [], store = {};
  return {
    log, store,
    async query(sql, params) {
      log.push({ sql: sql.replace(/\s+/g, " ").trim(), params });
      const s = sql.trim();
      if (/^SET LOCAL session_replication_role/.test(s) && !superuser) throw Object.assign(new Error("denied"), { code: "42501" });
      if (s.startsWith("/*cols*/")) return { rows: cols.filter((r) => params[0].includes(r.tbl)) };
      if (s.startsWith("/*fks*/")) return { rows: fkRows };
      if (s.startsWith("/*empty*/")) return { rows: nonEmpty.includes(/public\."(\w+)"/.exec(s)[1]) ? [{ x: 1 }] : [] };
      if (s.startsWith("/*insert*/")) {
        if (insertError) throw insertError;
        const t = /INTO public\."(\w+)"/.exec(s)[1]; const n = JSON.parse(params[0]).length;
        store[t] = (store[t] || 0) + n; return { rowCount: n, rows: [] };
      }
      if (s.startsWith("/*count*/")) { const t = /public\."(\w+)"/.exec(s)[1]; return { rows: [{ n: countOverride[t] ?? store[t] ?? 0 }] }; }
      if (s.startsWith("/*orphans*/")) return { rows: [{ n: 0 }] };
      return { rows: [], rowCount: 0 };
    },
  };
}
const quiet = { log: () => {} };
const idx = await indexNdjson(file);
const sqls = (c, re) => c.log.filter((l) => re.test(l.sql));

// 1. target safety
assert.equal(checkTarget("postgresql://postgres:pw@localhost:54322/postgres").local, true);
assert.throws(() => checkTarget("postgresql://postgres:pw@db.pvgfazctvxwlapalugdr.supabase.co:5432/postgres", { confirmDisposable: "db.pvgfazctvxwlapalugdr.supabase.co" }), /PRODUCTION/);
assert.throws(() => checkTarget("postgresql://postgres.pvgfazctvxwlapalugdr:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres", { confirmDisposable: "aws-0-eu-central-1.pooler.supabase.com" }), /PRODUCTION/);
assert.throws(() => checkTarget("postgresql://u:p@db.otherref.supabase.co/postgres"), /non-local/);
assert.equal(checkTarget("postgresql://u:p@db.otherref.supabase.co/postgres", { confirmDisposable: "db.otherref.supabase.co" }).local, false);
assert.throws(() => checkTarget("postgresql://u:p@db.otherref.supabase.co/postgres", { confirmDisposable: "something.else" }), /non-local/);
assert.throws(() => checkTarget("postgresql://u:p@x.example.com/db", { extraProdRefs: ["x.example"] , confirmDisposable: "x.example.com" }), /PRODUCTION/);
assert.throws(() => checkTarget("mysql://u@localhost/db"), /postgres/);

// 2. index/manifest validation
assert.deepEqual(idx.counts, { children: 3, events: 2, parents: 2 });
const broken = path.join(tmp, "broken.ndjson");
fs.writeFileSync(broken, lines.filter((l) => !l.includes('"id":2,"parent_id"')).join("\n") + "\n");
await assert.rejects(indexNdjson(broken), /mismatch/);
fs.writeFileSync(broken, lines.slice(0, -1).join("\n") + "\n");
await assert.rejects(indexNdjson(broken), /manifest/);

// 3. ordering: parents before children regardless of file order
assert.deepEqual(orderTables(["children", "events", "parents"], fkRows).order, ["events", "parents", "children"]);
assert.deepEqual(orderTables(["a", "b"], [{ child: "a", parent_schema: "public", parent: "b" }, { child: "b", parent_schema: "public", parent: "a" }]).cyclic, ["a", "b"]);

// 4. replica mode (superuser): triggers/FKs off, no placeholder users, identity handled, counts reported
let c = fake({ superuser: true });
const out = [];
const res = await restore(c, { file, index: idx, log: (m) => out.push(m) });
assert.ok(res.ok);
assert.ok(sqls(c, /SET LOCAL session_replication_role = replica/).length === 1);
assert.equal(sqls(c, /authstub/).length, 0);
const insertOrder = sqls(c, /^\/\*insert\*\//).map((l) => /INTO public\."(\w+)"/.exec(l.sql)[1]);
assert.deepEqual(insertOrder, ["events", "parents", "children"]);
assert.ok(sqls(c, /INTO public\."events"/)[0].sql.includes("OVERRIDING SYSTEM VALUE"));
assert.ok(!sqls(c, /INTO public\."parents"/)[0].sql.includes("OVERRIDING"));
assert.equal(sqls(c, /\/\*seq\*\//).length, 1, "identity sequence reset once");
assert.equal(c.log.at(-1).sql, "COMMIT");
const sent = JSON.parse(sqls(c, /INTO public\."children"/)[0].params[0]);
assert.equal(sent[0].note, 'back\\slash "quote" é', "values survive the JSON round trip");
assert.ok(out.join("\n").match(/children\s+3\s+3\s+3\s+ok/), "per-table report");

// 5. stub mode (no superuser): FK order, placeholder auth.users before children, triggers re-enabled
c = fake({ superuser: false });
await restore(c, { file, index: idx, ...quiet });
const stubIdx = c.log.findIndex((l) => l.sql.startsWith("/*authstub*/"));
const firstChild = c.log.findIndex((l) => /INTO public\."children"/.test(l.sql));
assert.ok(stubIdx > -1 && stubIdx < firstChild);
assert.deepEqual([...c.log[stubIdx].params[0]].sort(), [U1, U2]);
assert.ok(c.log[stubIdx].sql.includes("@restore.invalid"));
assert.ok(sqls(c, /DISABLE TRIGGER USER/).length >= 4 && sqls(c, /ENABLE TRIGGER USER/).length >= 4);
assert.ok(!sqls(c, /SET LOCAL/).some((l) => !l.sql.includes("replica")));
assert.equal(c.log.at(-1).sql, "COMMIT");

// 6. refuses a non-empty target: nothing written, no transaction opened
c = fake({ nonEmpty: ["parents"] });
await assert.rejects(restore(c, { file, index: idx, ...quiet }), /not empty/);
assert.equal(sqls(c, /^\/\*insert\*\//).length, 0); assert.equal(sqls(c, /^BEGIN/).length, 0);

// 7. row-count mismatch => rollback, never commit
c = fake({ countOverride: { parents: 1 } });
await assert.rejects(restore(c, { file, index: idx, ...quiet }), /mismatch/);
assert.ok(sqls(c, /^ROLLBACK$/).length >= 1); assert.equal(sqls(c, /^COMMIT/).length, 0);

// 8. schema drift (backup has a column the target lacks) => rollback, no silent loss
c = fake({ cols: colRows.filter((r) => r.col !== "note") });
await assert.rejects(restore(c, { file, index: idx, ...quiet }), /failed on table children \(DRIFT\)/);
assert.equal(sqls(c, /^COMMIT/).length, 0);

// 9. error text never echoes row values unless --verbose
const dup = Object.assign(new Error('duplicate key value violates unique constraint (secret@example.com)'), { code: "23505" });
c = fake({ insertError: dup });
await assert.rejects(restore(c, { file, index: idx, ...quiet }), (e) => /23505/.test(e.message) && !e.message.includes("secret@example.com"));
c = fake({ insertError: dup });
await assert.rejects(restore(c, { file, index: idx, verbose: true, ...quiet }), (e) => e.message.includes("secret@example.com"));

// 10. missing target table
c = fake({ cols: colRows.filter((r) => r.tbl !== "events") });
await assert.rejects(restore(c, { file, index: idx, ...quiet }), /missing tables: events/);

// 11. CLI: dry-run needs no DB; no default target; production refused before any connection
const run = (args, env = {}) => spawnSync("node", ["scripts/restore-to-db.mjs", ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
const dry = run(["--input", file, "--dry-run"]);
assert.equal(dry.status, 0); assert.match(dry.stdout, /children\s+3/);
const noTarget = run(["--input", file]); assert.notEqual(noTarget.status, 0); assert.match(noTarget.stderr, /no default target/);
const prod = run(["--input", file, "--confirm-disposable", "db.pvgfazctvxwlapalugdr.supabase.co"], { RESTORE_DATABASE_URL: "postgresql://postgres:pw@db.pvgfazctvxwlapalugdr.supabase.co:5432/postgres" });
assert.notEqual(prod.status, 0); assert.match(prod.stderr, /PRODUCTION/);
assert.ok(!prod.stdout.includes("pw") && !prod.stderr.includes(":pw@"), "password never printed");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("restore tests passed");

-- Run (read-only) in the Supabase SQL editor to detect schema drift against src/tables.js.
-- Any row here that is not in DEFAULT_TABLES and not an intentional exclusion needs a decision.
select c.relname as table_name,
       (select array_agg(a.attname order by k.ord)
          from pg_index i
          cross join lateral unnest(i.indkey) with ordinality k(attnum, ord)
          join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
         where i.indrelid = c.oid and i.indisprimary) as primary_key
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition
  and c.relname <> 'internal_secrets'
order by 1;

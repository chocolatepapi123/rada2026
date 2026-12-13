-- Your Next Move: Independent Daily Publishing (Monday–Sunday, Africa/Nairobi)
--
-- IMPORTANT BEFORE APPLYING TO SUPABASE PROJECT pvgfazctvxwlapalugdr:
-- The original Your Next Move schema/RPC definitions were created outside this
-- repository, so verify the exact table/column names with:
--   select pg_get_functiondef('public.get_your_next_move'::regprocedure);
--   select pg_get_functiondef('public.admin_ynm_publish_week'::regprocedure);
--   select pg_get_functiondef('public.admin_ynm_upsert_collection'::regprocedure);
--   select pg_get_functiondef('public.admin_ynm_delete_collection'::regprocedure);
--   select pg_get_functiondef('public.admin_ynm_reorder_day'::regprocedure);
--
-- Status: Prepared in repository (NOT yet applied to Supabase from this environment).
-- Safety:
--   - Additive table `public.ynm_day_publications` preserves all existing week rows & history.
--   - Strictly admin-only mutations via `public._require_admin()` (hello.rada.app@gmail.com).
--   - RLS ensures anonymous/authenticated users can ONLY SELECT published days.
--   - Direct client INSERT/UPDATE/DELETE are revoked.

-- ---------------------------------------------------------------------------
-- 1) Per-day publication state table (ISO Monday week_start + ISO dow 1..7)
-- ---------------------------------------------------------------------------
create table if not exists public.ynm_day_publications (
  week_start date not null check (extract(isodow from week_start) = 1),
  dow smallint not null check (dow between 1 and 7),
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  published_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (week_start, dow)
);

create index if not exists ynm_day_publications_published_lookup_idx
  on public.ynm_day_publications (dow, week_start desc)
  where status = 'published';

create or replace function public._touch_ynm_day_publications_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_ynm_day_publications_touch on public.ynm_day_publications;
create trigger trg_ynm_day_publications_touch
  before update on public.ynm_day_publications
  for each row execute function public._touch_ynm_day_publications_updated_at();

-- ---------------------------------------------------------------------------
-- 2) Row Level Security: public read ONLY published days; no direct writes
-- ---------------------------------------------------------------------------
alter table public.ynm_day_publications enable row level security;

drop policy if exists ynm_day_publications_public_read on public.ynm_day_publications;
create policy ynm_day_publications_public_read
  on public.ynm_day_publications
  for select
  to anon, authenticated
  using (status = 'published');

revoke insert, update, delete on public.ynm_day_publications from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3) Backfill historical week-level published rows (if base table exists)
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.ynm_weeks') is not null then
    insert into public.ynm_day_publications (week_start, dow, status, published_at)
    select w.week_start,
           d.dow::smallint,
           'published',
           coalesce(w.published_at, now())
      from public.ynm_weeks w
      cross join generate_series(1, 7) as d(dow)
     where w.status = 'published'
    on conflict (week_start, dow) do nothing;
  else
    raise notice 'public.ynm_weeks not found — backfill published weeks into public.ynm_day_publications after confirming the deployed table name.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4) Helper: Africa/Nairobi date & ISO Monday week start + day status check
-- ---------------------------------------------------------------------------
create or replace function public._ynm_nairobi_today()
returns date
language sql
stable
as $$
  select (now() at time zone 'Africa/Nairobi')::date;
$$;

create or replace function public._ynm_nairobi_week_start(p_date date default null)
returns date
language sql
stable
as $$
  select date_trunc('week', coalesce(p_date, public._ynm_nairobi_today())::timestamp)::date;
$$;

create or replace function public.ynm_is_day_published(
  p_week date,
  p_dow int
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.ynm_day_publications
     where week_start = p_week
       and dow = p_dow
       and status = 'published'
  );
$$;

revoke all on function public.ynm_is_day_published(date, int) from public;
grant execute on function public.ynm_is_day_published(date, int) to anon, authenticated;

-- Helper guard for write RPCs: reject edits to a published day until unpublished.
-- Call this at the top of admin_ynm_upsert_collection / admin_ynm_delete_collection /
-- admin_ynm_reorder_day in Supabase after confirming their deployed bodies.
create or replace function public._ynm_assert_day_editable(
  p_week date,
  p_dow int
)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.ynm_is_day_published(p_week, p_dow) then
    raise exception 'This day is published and locked. Unpublish the day before editing.'
      using errcode = '22023';
  end if;
end;
$$;

revoke all on function public._ynm_assert_day_editable(date, int) from public, anon;
grant execute on function public._ynm_assert_day_editable(date, int) to authenticated;

-- ---------------------------------------------------------------------------
-- 5) Admin helper: validate a single day using existing admin_ynm_get_week RPC
-- ---------------------------------------------------------------------------
create or replace function public._ynm_validate_day_payload(
  p_week date,
  p_dow int
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_names text[] := array['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  v_week_json jsonb;
  v_day_json jsonb;
  v_cols jsonb := '[]'::jsonb;
  v_col jsonb;
  v_count int := 0;
  v_active_count int := 0;
  v_problems text[] := '{}'::text[];
  v_spot_count int;
  v_is_active boolean;
begin
  if extract(isodow from p_week) <> 1 then
    raise exception 'p_week must be a Monday (Africa/Nairobi)' using errcode = '22023';
  end if;
  if p_dow is null or p_dow < 1 or p_dow > 7 then
    raise exception 'p_dow must be between 1 (Monday) and 7 (Sunday)' using errcode = '22023';
  end if;

  v_week_json := public.admin_ynm_get_week(p_week);
  select elem
    into v_day_json
    from jsonb_array_elements(coalesce(v_week_json -> 'days', '[]'::jsonb)) as elem
   where (elem ->> 'dow')::int = p_dow
   limit 1;

  v_cols := coalesce(v_day_json -> 'collections', '[]'::jsonb);
  v_count := jsonb_array_length(v_cols);

  if v_count <> 5 then
    v_problems := array_append(
      v_problems,
      format('%s needs 5 collections (currently %s/5).', v_names[p_dow], v_count)
    );
  end if;

  for v_col in select * from jsonb_array_elements(v_cols)
  loop
    v_is_active := coalesce((v_col ->> 'is_active')::boolean, true);
    if v_is_active then
      v_active_count := v_active_count + 1;
      v_spot_count := jsonb_array_length(coalesce(v_col -> 'spots', '[]'::jsonb));
      if v_spot_count < 1 then
        v_problems := array_append(
          v_problems,
          format(
            '%s #%s ("%s") has no active spots.',
            v_names[p_dow],
            coalesce(v_col ->> 'position', '?'),
            coalesce(nullif(trim(v_col ->> 'title'), ''), 'Untitled')
          )
        );
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'dow', p_dow,
    'date', p_week + (p_dow - 1),
    'collection_count', v_count,
    'active_count', v_active_count,
    'is_complete', array_length(v_problems, 1) is null,
    'problems', to_jsonb(v_problems)
  );
end;
$$;

revoke all on function public._ynm_validate_day_payload(date, int) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6) Admin RPC: get all 7 day statuses (Monday..Sunday) for a week
-- ---------------------------------------------------------------------------
create or replace function public.admin_ynm_get_day_statuses(
  p_week date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dow int;
  v_pub public.ynm_day_publications%rowtype;
  v_val jsonb;
  v_status text;
  v_out jsonb := '[]'::jsonb;
begin
  perform public._require_admin();

  if extract(isodow from p_week) <> 1 then
    raise exception 'p_week must be a Monday (Africa/Nairobi)' using errcode = '22023';
  end if;

  for v_dow in 1..7
  loop
    select *
      into v_pub
      from public.ynm_day_publications
     where week_start = p_week
       and dow = v_dow
     limit 1;

    v_val := public._ynm_validate_day_payload(p_week, v_dow);

    if found and v_pub.status = 'published' then
      v_status := 'published';
    elsif coalesce((v_val ->> 'is_complete')::boolean, false) then
      v_status := 'draft';
    else
      v_status := 'incomplete';
    end if;

    v_out := v_out || jsonb_build_array(
      jsonb_build_object(
        'dow', v_dow,
        'date', p_week + (v_dow - 1),
        'status', v_status,
        'published', v_status = 'published',
        'published_at', case when v_status = 'published' then v_pub.published_at else null end,
        'collection_count', (v_val ->> 'collection_count')::int,
        'active_count', (v_val ->> 'active_count')::int,
        'is_complete', coalesce((v_val ->> 'is_complete')::boolean, false),
        'problems', coalesce(v_val -> 'problems', '[]'::jsonb)
      )
    );
  end loop;

  return jsonb_build_object(
    'week_start', p_week,
    'days', v_out
  );
end;
$$;

revoke all on function public.admin_ynm_get_day_statuses(date) from public, anon;
grant execute on function public.admin_ynm_get_day_statuses(date) to authenticated;

-- ---------------------------------------------------------------------------
-- 7) Admin RPC: atomically publish ONE day (never alters any other day)
-- ---------------------------------------------------------------------------
create or replace function public.admin_ynm_publish_day(
  p_week date,
  p_dow int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_val jsonb;
  v_problems text[];
  v_published_at timestamptz := now();
begin
  perform public._require_admin();

  v_val := public._ynm_validate_day_payload(p_week, p_dow);
  select coalesce(array_agg(elem), '{}'::text[])
    into v_problems
    from jsonb_array_elements_text(coalesce(v_val -> 'problems', '[]'::jsonb)) as elem;

  if array_length(v_problems, 1) is not null then
    raise exception '%', array_to_string(v_problems, E'\n') using errcode = '22023';
  end if;

  insert into public.ynm_day_publications (
    week_start, dow, status, published_at, published_by, updated_by
  )
  values (
    p_week, p_dow::smallint, 'published', v_published_at, auth.uid(), auth.uid()
  )
  on conflict (week_start, dow) do update
    set status = 'published',
        published_at = v_published_at,
        published_by = auth.uid(),
        updated_by = auth.uid(),
        updated_at = now();

  return jsonb_build_object(
    'week_start', p_week,
    'dow', p_dow,
    'date', p_week + (p_dow - 1),
    'status', 'published',
    'published_at', v_published_at,
    'warnings', '[]'::jsonb
  );
end;
$$;

revoke all on function public.admin_ynm_publish_day(date, int) from public, anon;
grant execute on function public.admin_ynm_publish_day(date, int) to authenticated;

-- ---------------------------------------------------------------------------
-- 8) Admin RPC: atomically unpublish ONE day (never alters any other day)
-- ---------------------------------------------------------------------------
create or replace function public.admin_ynm_unpublish_day(
  p_week date,
  p_dow int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._require_admin();

  if extract(isodow from p_week) <> 1 then
    raise exception 'p_week must be a Monday (Africa/Nairobi)' using errcode = '22023';
  end if;
  if p_dow is null or p_dow < 1 or p_dow > 7 then
    raise exception 'p_dow must be between 1 (Monday) and 7 (Sunday)' using errcode = '22023';
  end if;

  insert into public.ynm_day_publications (
    week_start, dow, status, published_at, published_by, updated_by
  )
  values (
    p_week, p_dow::smallint, 'draft', null, null, auth.uid()
  )
  on conflict (week_start, dow) do update
    set status = 'draft',
        published_at = null,
        published_by = null,
        updated_by = auth.uid(),
        updated_at = now();

  return jsonb_build_object(
    'week_start', p_week,
    'dow', p_dow,
    'date', p_week + (p_dow - 1),
    'status', 'draft',
    'published_at', null
  );
end;
$$;

revoke all on function public.admin_ynm_unpublish_day(date, int) from public, anon;
grant execute on function public.admin_ynm_unpublish_day(date, int) to authenticated;

-- ---------------------------------------------------------------------------
-- 9) Admin RPC: bulk publish/unpublish all 7 days atomically (keeps week RPCs compatible)
-- ---------------------------------------------------------------------------
create or replace function public.admin_ynm_publish_week_atomic(
  p_week date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dow int;
  v_val jsonb;
  v_all_problems text[] := '{}'::text[];
  v_day_problems text[];
  v_published_at timestamptz := now();
  v_week_res jsonb;
begin
  perform public._require_admin();

  if extract(isodow from p_week) <> 1 then
    raise exception 'p_week must be a Monday (Africa/Nairobi)' using errcode = '22023';
  end if;

  -- Validate ALL 7 days before publishing ANY day (all-or-nothing transaction).
  for v_dow in 1..7
  loop
    v_val := public._ynm_validate_day_payload(p_week, v_dow);
    select coalesce(array_agg(elem), '{}'::text[])
      into v_day_problems
      from jsonb_array_elements_text(coalesce(v_val -> 'problems', '[]'::jsonb)) as elem;
    v_all_problems := v_all_problems || v_day_problems;
  end loop;

  if array_length(v_all_problems, 1) is not null then
    raise exception '%', array_to_string(v_all_problems, E'\n') using errcode = '22023';
  end if;

  -- Sync legacy week-level status via existing RPC (preserves historical records).
  v_week_res := public.admin_ynm_publish_week(p_week);

  insert into public.ynm_day_publications (
    week_start, dow, status, published_at, published_by, updated_by
  )
  select p_week, d.dow::smallint, 'published', v_published_at, auth.uid(), auth.uid()
    from generate_series(1, 7) as d(dow)
  on conflict (week_start, dow) do update
    set status = 'published',
        published_at = v_published_at,
        published_by = auth.uid(),
        updated_by = auth.uid(),
        updated_at = now();

  return coalesce(v_week_res, '{}'::jsonb) || jsonb_build_object(
    'week_start', p_week,
    'status', 'published',
    'published_days', 7,
    'warnings', coalesce(v_week_res -> 'warnings', '[]'::jsonb)
  );
end;
$$;

revoke all on function public.admin_ynm_publish_week_atomic(date) from public, anon;
grant execute on function public.admin_ynm_publish_week_atomic(date) to authenticated;

create or replace function public.admin_ynm_unpublish_week_atomic(
  p_week date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._require_admin();

  if extract(isodow from p_week) <> 1 then
    raise exception 'p_week must be a Monday (Africa/Nairobi)' using errcode = '22023';
  end if;

  perform public.admin_ynm_unpublish_week(p_week);

  insert into public.ynm_day_publications (
    week_start, dow, status, published_at, published_by, updated_by
  )
  select p_week, d.dow::smallint, 'draft', null, null, auth.uid()
    from generate_series(1, 7) as d(dow)
  on conflict (week_start, dow) do update
    set status = 'draft',
        published_at = null,
        published_by = null,
        updated_by = auth.uid(),
        updated_at = now();

  return jsonb_build_object(
    'week_start', p_week,
    'status', 'draft',
    'published_days', 0
  );
end;
$$;

revoke all on function public.admin_ynm_unpublish_week_atomic(date) from public, anon;
grant execute on function public.admin_ynm_unpublish_week_atomic(date) to authenticated;

-- ---------------------------------------------------------------------------
-- 10) Required follow-up patch on deployed `public.get_your_next_move()`
-- ---------------------------------------------------------------------------
-- Because the original `public.get_your_next_move()` SQL body is not stored in
-- this repository, update its `WHERE` clauses in Supabase so BOTH the current
-- week lookup AND the up-to-8-week fallback lookup join `ynm_day_publications`:
--
--   inner join public.ynm_day_publications dp
--           on dp.week_start = <week_start_col>
--          and dp.dow = v_dow
--          and dp.status = 'published'
--
-- Never return draft days from `public.get_your_next_move()`, and include
-- `'day_status', 'published'` (or `'unpublished'` with empty collections) in
-- the JSON response. Keep `public.admin_ynm_preview(p_date)` unfiltered so
-- admins can still preview drafts.
--
-- Also add `perform public._ynm_assert_day_editable(p_week, p_dow);` at the top
-- of `admin_ynm_upsert_collection`, `admin_ynm_delete_collection` (looking up
-- the row's week_start and dow), and `admin_ynm_reorder_day` so published days
-- cannot be mutated server-side without explicitly calling `admin_ynm_unpublish_day`.

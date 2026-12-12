-- Weekly Top 10 Rankings (Hybrid Automatic + Admin Editorial Control)
-- Scope types: 'movies', 'events', 'spots' ('all' or canonical spot category id)
-- Week boundaries follow Africa/Nairobi (ISO Monday -> Sunday).
-- NOTE: Prepare only. Apply and verify in Supabase SQL Editor separately.

-- 1) Helper: ISO Monday (week start) in Africa/Nairobi
create or replace function public._nairobi_week_start(p_ts timestamptz default now())
returns date
language sql
immutable
as $$
  select date_trunc('week', (p_ts at time zone 'Africa/Nairobi')::date::timestamp)::date;
$$;

-- 2) Weekly ranking header table (preserves historical weeks)
create table if not exists public.top10_ranking_weeks (
  id uuid primary key default gen_random_uuid(),
  scope_type text not null check (scope_type in ('spots', 'movies', 'events')),
  scope_key text not null check (length(trim(scope_key)) > 0 and length(scope_key) <= 64),
  week_start date not null check (extract(isodow from week_start) = 1),
  week_end date not null,
  status text not null default 'draft' check (status in ('draft', 'published')),
  auto_snapshot jsonb not null default '[]'::jsonb,
  excluded_ids text[] not null default '{}'::text[],
  notes text,
  published_at timestamptz,
  published_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint top10_week_end_matches check (week_end = week_start + 6),
  constraint top10_scope_week_unique unique (scope_type, scope_key, week_start)
);

create index if not exists top10_ranking_weeks_lookup_idx
  on public.top10_ranking_weeks (week_start desc, status, scope_type, scope_key);

-- 3) Ranked entries (#1..#10, no duplicates, no colliding positions)
create table if not exists public.top10_ranking_entries (
  id uuid primary key default gen_random_uuid(),
  ranking_id uuid not null references public.top10_ranking_weeks(id) on delete cascade,
  item_id text not null check (length(trim(item_id)) > 0),
  position smallint not null check (position between 1 and 10),
  source text not null default 'manual' check (source in ('auto', 'manual', 'pinned')),
  is_pinned boolean not null default false,
  auto_rank smallint check (auto_rank is null or auto_rank between 1 and 100),
  auto_score numeric(10, 2),
  reason text,
  item_snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint top10_entry_unique_item unique (ranking_id, item_id),
  constraint top10_entry_unique_pos unique (ranking_id, position)
);

create index if not exists top10_ranking_entries_order_idx
  on public.top10_ranking_entries (ranking_id, position asc);

-- Keep updated_at current
create or replace function public._touch_top10_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_top10_weeks_touch on public.top10_ranking_weeks;
create trigger trg_top10_weeks_touch
  before update on public.top10_ranking_weeks
  for each row execute function public._touch_top10_updated_at();

drop trigger if exists trg_top10_entries_touch on public.top10_ranking_entries;
create trigger trg_top10_entries_touch
  before update on public.top10_ranking_entries
  for each row execute function public._touch_top10_updated_at();

-- 4) Row Level Security: public can ONLY read published rankings; no direct client writes
alter table public.top10_ranking_weeks enable row level security;
alter table public.top10_ranking_entries enable row level security;

drop policy if exists top10_weeks_public_read on public.top10_ranking_weeks;
create policy top10_weeks_public_read
  on public.top10_ranking_weeks
  for select
  to anon, authenticated
  using (status = 'published');

drop policy if exists top10_entries_public_read on public.top10_ranking_entries;
create policy top10_entries_public_read
  on public.top10_ranking_entries
  for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.top10_ranking_weeks w
      where w.id = ranking_id
        and w.status = 'published'
    )
  );

revoke insert, update, delete on public.top10_ranking_weeks from public, anon, authenticated;
revoke insert, update, delete on public.top10_ranking_entries from public, anon, authenticated;

-- 5) Public RPC: fetch a single published ranking for a Nairobi week (returns NULL when unpublished)
create or replace function public.get_published_top10(
  p_scope_type text,
  p_scope_key text default 'all',
  p_week_start date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_week date := coalesce(p_week_start, public._nairobi_week_start(now()));
  v_key text := lower(trim(coalesce(nullif(p_scope_key, ''), 'all')));
  v_row public.top10_ranking_weeks%rowtype;
  v_entries jsonb := '[]'::jsonb;
begin
  select *
    into v_row
    from public.top10_ranking_weeks
   where scope_type = lower(trim(p_scope_type))
     and scope_key = v_key
     and week_start = v_week
     and status = 'published'
   limit 1;

  if not found then
    return null;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'item_id', e.item_id,
        'position', e.position,
        'source', e.source,
        'is_pinned', e.is_pinned,
        'auto_rank', e.auto_rank,
        'auto_score', e.auto_score,
        'reason', e.reason,
        'item_snapshot', e.item_snapshot
      )
      order by e.position asc
    ),
    '[]'::jsonb
  )
    into v_entries
    from public.top10_ranking_entries e
   where e.ranking_id = v_row.id;

  return jsonb_build_object(
    'id', v_row.id,
    'scope_type', v_row.scope_type,
    'scope_key', v_row.scope_key,
    'week_start', v_row.week_start,
    'week_end', v_row.week_end,
    'status', v_row.status,
    'published_at', v_row.published_at,
    'entries', v_entries
  );
end;
$$;

revoke all on function public.get_published_top10(text, text, date) from public;
grant execute on function public.get_published_top10(text, text, date) to anon, authenticated;

-- 6) Public RPC: fetch all published rankings for a Nairobi week in one round trip
create or replace function public.get_all_published_top10_for_week(
  p_week_start date default null
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with target as (
    select coalesce(p_week_start, public._nairobi_week_start(now())) as wk
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', w.id,
        'scope_type', w.scope_type,
        'scope_key', w.scope_key,
        'week_start', w.week_start,
        'week_end', w.week_end,
        'status', w.status,
        'published_at', w.published_at,
        'entries', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'item_id', e.item_id,
              'position', e.position,
              'source', e.source,
              'is_pinned', e.is_pinned,
              'auto_rank', e.auto_rank,
              'auto_score', e.auto_score,
              'reason', e.reason,
              'item_snapshot', e.item_snapshot
            )
            order by e.position asc
          )
          from public.top10_ranking_entries e
          where e.ranking_id = w.id
        ), '[]'::jsonb)
      )
      order by w.scope_type, w.scope_key
    ),
    '[]'::jsonb
  )
  from public.top10_ranking_weeks w, target t
  where w.week_start = t.wk
    and w.status = 'published';
$$;

revoke all on function public.get_all_published_top10_for_week(date) from public;
grant execute on function public.get_all_published_top10_for_week(date) to anon, authenticated;

-- 7) Public-safe aggregated engagement signals (no user_id or private rows exposed)
create or replace function public.get_top10_auto_signals(
  p_week_start date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_week date := coalesce(p_week_start, public._nairobi_week_start(now()));
  v_week_end date := v_week + 6;
  v_visits jsonb := '{}'::jsonb;
  v_going jsonb := '{}'::jsonb;
  v_reviews jsonb := '{}'::jsonb;
  v_showtimes jsonb := '{}'::jsonb;
begin
  -- Verified spot visits during this Nairobi week window
  select coalesce(jsonb_object_agg(spot_id, cnt), '{}'::jsonb)
    into v_visits
    from (
      select regexp_replace(trim(spot_id), '^unclaimed-', '', 'i') as spot_id,
             count(*)::int as cnt
        from public.spot_visits
       where visited_on between v_week and v_week_end
       group by 1
    ) t;

  -- Event interest counts from rada_going
  select coalesce(jsonb_object_agg(event_id, cnt), '{}'::jsonb)
    into v_going
    from (
      select event_id::text as event_id,
             count(*)::int as cnt
        from public.rada_going
       group by 1
    ) t;

  -- Aggregated review counts and average ratings from rada_reviews
  select coalesce(jsonb_object_agg(spot_id, jsonb_build_object('count', cnt, 'avg', avg_r)), '{}'::jsonb)
    into v_reviews
    from (
      select regexp_replace(trim(spot_id), '^unclaimed-', '', 'i') as spot_id,
             count(*)::int as cnt,
             round(avg(rating)::numeric, 2) as avg_r
        from public.rada_reviews
       where rating is not null
       group by 1
    ) t;

  -- Cinema showtimes count within this Nairobi week window
  select coalesce(jsonb_object_agg(movie_id, cnt), '{}'::jsonb)
    into v_showtimes
    from (
      select movie_id::text as movie_id,
             count(*)::int as cnt
        from public.cinema_showtimes
       where show_date between v_week and v_week_end
       group by 1
    ) t;

  return jsonb_build_object(
    'week_start', v_week,
    'week_end', v_week_end,
    'spot_visits', v_visits,
    'event_going', v_going,
    'spot_reviews', v_reviews,
    'movie_showtimes', v_showtimes
  );
end;
$$;

revoke all on function public.get_top10_auto_signals(date) from public;
grant execute on function public.get_top10_auto_signals(date) to anon, authenticated;

-- 8) Admin RPC: list historical/current/upcoming ranking weeks
create or replace function public.admin_top10_list_weeks(
  p_scope_type text default null,
  p_scope_key text default null,
  p_limit int default 24
)
returns table (
  id uuid,
  scope_type text,
  scope_key text,
  week_start date,
  week_end date,
  status text,
  entry_count int,
  excluded_count int,
  published_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public._require_admin();

  return query
    select w.id,
           w.scope_type,
           w.scope_key,
           w.week_start,
           w.week_end,
           w.status,
           (select count(*)::int from public.top10_ranking_entries e where e.ranking_id = w.id) as entry_count,
           coalesce(array_length(w.excluded_ids, 1), 0)::int as excluded_count,
           w.published_at,
           w.updated_at
      from public.top10_ranking_weeks w
     where (p_scope_type is null or w.scope_type = lower(trim(p_scope_type)))
       and (p_scope_key is null or w.scope_key = lower(trim(p_scope_key)))
     order by w.week_start desc, w.scope_type asc, w.scope_key asc
     limit greatest(1, least(coalesce(p_limit, 24), 100));
end;
$$;

revoke all on function public.admin_top10_list_weeks(text, text, int) from public, anon;
grant execute on function public.admin_top10_list_weeks(text, text, int) to authenticated;

-- 9) Admin RPC: get a single week record (draft or published) with entries & auto snapshot
create or replace function public.admin_top10_get_week(
  p_scope_type text,
  p_scope_key text,
  p_week_start date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row public.top10_ranking_weeks%rowtype;
  v_entries jsonb := '[]'::jsonb;
begin
  perform public._require_admin();

  select *
    into v_row
    from public.top10_ranking_weeks
   where scope_type = lower(trim(p_scope_type))
     and scope_key = lower(trim(coalesce(nullif(p_scope_key, ''), 'all')))
     and week_start = p_week_start
   limit 1;

  if not found then
    return null;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'item_id', e.item_id,
        'position', e.position,
        'source', e.source,
        'is_pinned', e.is_pinned,
        'auto_rank', e.auto_rank,
        'auto_score', e.auto_score,
        'reason', e.reason,
        'item_snapshot', e.item_snapshot
      )
      order by e.position asc
    ),
    '[]'::jsonb
  )
    into v_entries
    from public.top10_ranking_entries e
   where e.ranking_id = v_row.id;

  return jsonb_build_object(
    'id', v_row.id,
    'scope_type', v_row.scope_type,
    'scope_key', v_row.scope_key,
    'week_start', v_row.week_start,
    'week_end', v_row.week_end,
    'status', v_row.status,
    'auto_snapshot', v_row.auto_snapshot,
    'excluded_ids', to_jsonb(v_row.excluded_ids),
    'notes', v_row.notes,
    'published_at', v_row.published_at,
    'updated_at', v_row.updated_at,
    'entries', v_entries
  );
end;
$$;

revoke all on function public.admin_top10_get_week(text, text, date) from public, anon;
grant execute on function public.admin_top10_get_week(text, text, date) to authenticated;

-- 10) Admin RPC: save draft atomically (validates uniqueness, positions 1..10, max 10 items)
create or replace function public.admin_top10_save_draft(
  p_scope_type text,
  p_scope_key text,
  p_week_start date,
  p_entries jsonb,
  p_excluded_ids text[] default '{}'::text[],
  p_auto_snapshot jsonb default '[]'::jsonb,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope_type text := lower(trim(p_scope_type));
  v_scope_key text := lower(trim(coalesce(nullif(p_scope_key, ''), 'all')));
  v_week_id uuid;
  v_elem jsonb;
  v_item_id text;
  v_pos int;
  v_source text;
  v_is_pinned boolean;
  v_excluded text[] := coalesce(p_excluded_ids, '{}'::text[]);
begin
  perform public._require_admin();

  if v_scope_type not in ('spots', 'movies', 'events') then
    raise exception 'Invalid scope_type: %', v_scope_type using errcode = '22023';
  end if;
  if extract(isodow from p_week_start) <> 1 then
    raise exception 'week_start must be a Monday (Africa/Nairobi)' using errcode = '22023';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'p_entries must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_entries) > 10 then
    raise exception 'A Top 10 ranking cannot contain more than 10 items' using errcode = '22023';
  end if;

  insert into public.top10_ranking_weeks (
    scope_type, scope_key, week_start, week_end, status,
    auto_snapshot, excluded_ids, notes, updated_by
  )
  values (
    v_scope_type, v_scope_key, p_week_start, p_week_start + 6, 'draft',
    coalesce(p_auto_snapshot, '[]'::jsonb), v_excluded, p_notes, auth.uid()
  )
  on conflict (scope_type, scope_key, week_start) do update
    set auto_snapshot = case
          when jsonb_array_length(coalesce(excluded.auto_snapshot, '[]'::jsonb)) > 0
            then excluded.auto_snapshot
          else public.top10_ranking_weeks.auto_snapshot
        end,
        excluded_ids = excluded.excluded_ids,
        notes = excluded.notes,
        updated_by = auth.uid(),
        updated_at = now()
  returning id into v_week_id;

  delete from public.top10_ranking_entries where ranking_id = v_week_id;

  for v_elem in select * from jsonb_array_elements(p_entries)
  loop
    v_item_id := trim(coalesce(v_elem ->> 'item_id', ''));
    v_pos := coalesce((v_elem ->> 'position')::int, 0);
    v_source := lower(trim(coalesce(v_elem ->> 'source', 'manual')));
    v_is_pinned := coalesce((v_elem ->> 'is_pinned')::boolean, v_source = 'pinned');

    if v_item_id = '' then
      raise exception 'Each ranking entry requires a non-empty item_id' using errcode = '22023';
    end if;
    if v_pos < 1 or v_pos > 10 then
      raise exception 'Entry position must be between 1 and 10 (got %)', v_pos using errcode = '22023';
    end if;
    if v_source not in ('auto', 'manual', 'pinned') then
      v_source := case when v_is_pinned then 'pinned' else 'manual' end;
    end if;
    if v_item_id = any(v_excluded) then
      raise exception 'Item % is excluded from this ranking', v_item_id using errcode = '22023';
    end if;

    insert into public.top10_ranking_entries (
      ranking_id, item_id, position, source, is_pinned,
      auto_rank, auto_score, reason, item_snapshot
    )
    values (
      v_week_id,
      v_item_id,
      v_pos::smallint,
      v_source,
      v_is_pinned,
      nullif(v_elem ->> 'auto_rank', '')::smallint,
      nullif(v_elem ->> 'auto_score', '')::numeric(10, 2),
      nullif(trim(coalesce(v_elem ->> 'reason', '')), ''),
      coalesce(v_elem -> 'item_snapshot', '{}'::jsonb)
    );
  end loop;

  return public.admin_top10_get_week(v_scope_type, v_scope_key, p_week_start);
end;
$$;

revoke all on function public.admin_top10_save_draft(text, text, date, jsonb, text[], jsonb, text) from public, anon;
grant execute on function public.admin_top10_save_draft(text, text, date, jsonb, text[], jsonb, text) to authenticated;

-- 11) Admin RPC: publish a ranking week
create or replace function public.admin_top10_publish_week(
  p_scope_type text,
  p_scope_key text,
  p_week_start date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope_type text := lower(trim(p_scope_type));
  v_scope_key text := lower(trim(coalesce(nullif(p_scope_key, ''), 'all')));
  v_week_id uuid;
  v_count int;
begin
  perform public._require_admin();

  select id
    into v_week_id
    from public.top10_ranking_weeks
   where scope_type = v_scope_type
     and scope_key = v_scope_key
     and week_start = p_week_start
   limit 1;

  if not found then
    raise exception 'Save a draft before publishing this week' using errcode = 'P0002';
  end if;

  select count(*)::int into v_count
    from public.top10_ranking_entries
   where ranking_id = v_week_id;

  if v_count < 1 then
    raise exception 'Cannot publish an empty Top 10 ranking' using errcode = '22023';
  end if;

  update public.top10_ranking_weeks
     set status = 'published',
         published_at = now(),
         published_by = auth.uid(),
         updated_by = auth.uid()
   where id = v_week_id;

  return public.admin_top10_get_week(v_scope_type, v_scope_key, p_week_start);
end;
$$;

revoke all on function public.admin_top10_publish_week(text, text, date) from public, anon;
grant execute on function public.admin_top10_publish_week(text, text, date) to authenticated;

-- 12) Admin RPC: unpublish back to draft (preserves history & entries)
create or replace function public.admin_top10_unpublish_week(
  p_scope_type text,
  p_scope_key text,
  p_week_start date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope_type text := lower(trim(p_scope_type));
  v_scope_key text := lower(trim(coalesce(nullif(p_scope_key, ''), 'all')));
begin
  perform public._require_admin();

  update public.top10_ranking_weeks
     set status = 'draft',
         updated_by = auth.uid()
   where scope_type = v_scope_type
     and scope_key = v_scope_key
     and week_start = p_week_start;

  return public.admin_top10_get_week(v_scope_type, v_scope_key, p_week_start);
end;
$$;

revoke all on function public.admin_top10_unpublish_week(text, text, date) from public, anon;
grant execute on function public.admin_top10_unpublish_week(text, text, date) to authenticated;

-- 13) Admin RPC: delete an unpublished draft only (never removes published history)
create or replace function public.admin_top10_delete_draft(
  p_scope_type text,
  p_scope_key text,
  p_week_start date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope_type text := lower(trim(p_scope_type));
  v_scope_key text := lower(trim(coalesce(nullif(p_scope_key, ''), 'all')));
  v_status text;
begin
  perform public._require_admin();

  select status into v_status
    from public.top10_ranking_weeks
   where scope_type = v_scope_type
     and scope_key = v_scope_key
     and week_start = p_week_start
   limit 1;

  if not found then
    return;
  end if;
  if v_status = 'published' then
    raise exception 'Unpublish before removing a published historical ranking' using errcode = '22023';
  end if;

  delete from public.top10_ranking_weeks
   where scope_type = v_scope_type
     and scope_key = v_scope_key
     and week_start = p_week_start;
end;
$$;

revoke all on function public.admin_top10_delete_draft(text, text, date) from public, anon;
grant execute on function public.admin_top10_delete_draft(text, text, date) to authenticated;

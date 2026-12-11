-- Add explicit 'covered' status and durable covered_by_anchor_id reference to seed_anchors,
-- and reset unverified historical 'done' rows that were never actually seeded.
-- Apply in Supabase SQL Editor alongside 20261210100000_repair_seed_anchors_regions.sql
-- before resuming regional seeding workflows.

do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.seed_anchors'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%seed_status%'
  loop
    execute format('alter table public.seed_anchors drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.seed_anchors
  add constraint seed_anchors_seed_status_check
  check (seed_status in ('pending', 'running', 'done', 'failed', 'covered'));

alter table public.seed_anchors
  add column if not exists covered_by_anchor_id uuid references public.seed_anchors(id) on delete set null;

create index if not exists seed_anchors_covered_by_idx
  on public.seed_anchors (covered_by_anchor_id)
  where covered_by_anchor_id is not null;

-- Do not treat historical unresolved geocodes or unverified "covered by" / 0-spot anchors
-- as 'done'. Reset them to 'pending' (preserving coordinates and resolved metadata) so
-- resolve_pending(), cluster(), and seed_anchor() can evaluate them accurately.
update public.seed_anchors
set seed_status = 'pending',
    covered_by_anchor_id = null,
    claimed_by = null,
    claimed_at = null,
    note = case
      when coalesce(note, '') ilike 'covered by %' then 'reset unverified historical coverage'
      when resolve_status = 'unresolved' then coalesce(note, 'unresolved geocode')
      else coalesce(note, 'reset unverified zero-spot done state')
    end,
    updated_at = now()
where (
  seed_status = 'done'
  and (
    resolve_status = 'unresolved'
    or coalesce(spots_added, 0) = 0
    or coalesce(note, '') ilike 'covered by %'
  )
)
or (
  seed_status = 'covered'
  and (
    covered_by_anchor_id is null
    or not exists (
      select 1
      from public.seed_anchors center
      where center.id = public.seed_anchors.covered_by_anchor_id
        and center.region = public.seed_anchors.region
        and center.resolve_status = 'resolved'
        and center.seed_status = 'done'
        and coalesce(center.spots_added, 0) > 0
    )
  )
);

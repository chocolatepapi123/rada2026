-- Radaa five-region seeder coordination.
-- Apply once in Supabase SQL Editor before enabling the regional workflow.

alter table public.seed_anchors
  add column if not exists region text,
  add column if not exists claimed_by text,
  add column if not exists claimed_at timestamptz;

update public.seed_anchors
set region = case
  when lower(coalesce(county, '')) like '%kiambu%' then 'kiambu'
  when lower(coalesce(county, '')) like '%kajiado%' then 'kajiado'
  when lower(coalesce(county, '')) like '%machakos%' then 'machakos'
  when lower(coalesce(county, '')) like '%nairobi%'
    and lower(coalesce(area, '')) ~ '(kahawa|kasarani|roysambu|githurai|mwiki|zimmerman|ruaraka|eastleigh|thika road)'
    then 'nairobi_north_east'
  else 'nairobi_west'
end
where region is null;

alter table public.seed_anchors
  alter column region set default 'nairobi_west',
  alter column region set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'seed_anchors_region_check'
      and conrelid = 'public.seed_anchors'::regclass
  ) then
    alter table public.seed_anchors
      add constraint seed_anchors_region_check
      check (region in ('nairobi_west','nairobi_north_east','kiambu','kajiado','machakos'));
  end if;
end $$;

create index if not exists seed_anchors_region_pick_idx
  on public.seed_anchors (region, seed_status, resolve_status, kind, radius_m desc);

-- Atomic claim: prevents two regional workers from receiving the same anchor,
-- even if a workflow is accidentally dispatched twice.
create or replace function public.seed_claim_anchor(
  p_region text,
  p_worker text,
  p_stale_minutes integer default 180
)
returns setof public.seed_anchors
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_region not in ('nairobi_west','nairobi_north_east','kiambu','kajiado','machakos') then
    raise exception 'Invalid seeder region: %', p_region;
  end if;

  return query
  with candidate as (
    select id
    from public.seed_anchors
    where region = p_region
      and resolve_status = 'resolved'
      and (
        seed_status = 'pending'
        or (
          seed_status = 'running'
          and coalesce(claimed_at, updated_at) < now() - make_interval(mins => greatest(p_stale_minutes, 1))
        )
      )
    order by kind asc, radius_m desc, institution asc
    for update skip locked
    limit 1
  )
  update public.seed_anchors a
  set seed_status = 'running',
      claimed_by = p_worker,
      claimed_at = now(),
      updated_at = now()
  from candidate c
  where a.id = c.id
  returning a.*;
end;
$$;

revoke all on function public.seed_claim_anchor(text,text,integer) from public, anon, authenticated;
grant execute on function public.seed_claim_anchor(text,text,integer) to service_role;

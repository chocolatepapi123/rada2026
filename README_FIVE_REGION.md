# Radaa five-region seeder update

This update keeps `seeder/seed.py` as the existing scraper and processing engine. It adds a regional adapter, a single workflow-level continuation check, and database-side anchor claiming.

## Regions

- `nairobi_west`: CBD, Westlands, Parklands, Kilimani, Karen, Lavington, Lang'ata, Nairobi West and other Nairobi areas not in the north/east list.
- `nairobi_north_east`: Kahawa, Kasarani, Roysambu, Githurai, Mwiki, Zimmerman, Ruaraka, Eastleigh and Thika Road.
- `kiambu`: all Kiambu County anchors, including Juja, Ruiru, Ruaka, Thika, Kiambu Town, Kikuyu and Limuru.
- `kajiado`: Kitengela, Ongata Rongai, Ngong and Kiserian.
- `machakos`: Syokimau, Athi River, Mlolongo and Machakos Town.

## Safety / quota design

- Five distinct matrix jobs are created, one per region.
- Jobs run sequentially (`max-parallel: 1`) and the workflow retains the existing `rada-seeder` concurrency group. This intentionally prevents simultaneous workers from racing the existing rolling-24-hour counters in `seed_runs`.
- Each worker's anchor queue, pending-resolution pass and clustering pass are region-scoped.
- `seed_claim_anchor` uses a row lock with `SKIP LOCKED` and records the worker claim in Supabase.
- Place/photo caps remain shared across regions through the existing `seed_runs` counters, read before each regional run.
- One final workflow job decides whether to queue another complete five-region cycle, preventing five duplicate chain dispatches.
- The independent `Radaa Seeder - STOP` workflow remains available.

## Apply order

1. Upload the ZIP contents through the repository's existing `incoming/` workflow. It contains only normal repository paths and does not include `.github/`.
2. Add the supplied `seed.yml` manually at `.github/workflows/seed.yml` (the incoming workflow intentionally skips `.github/`). This replaces the old single-worker workflow.
3. Run the SQL in `supabase/migrations/20261208090000_five_region_seeder.sql` once in Supabase SQL Editor. It adds the region/claim columns, backfills existing anchors, and installs the atomic claim RPC.
4. Only after the migration is applied should the five-region workflow be started with action `start`.

Do not start the old workflow before the replacement workflow and SQL migration are in place.

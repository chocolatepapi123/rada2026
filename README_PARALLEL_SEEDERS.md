# Radaa parallel regional seeders

This update changes the five-region matrix into five independent GitHub Actions workflows, plus one launch/central-stop workflow.

## Files
- `seeder/run_region.py` — region-scoped worker adapter; atomically claims only its own anchors; scopes stale reset, pending queue, seed run accounting and seeded spot cap by region; prevents one empty region from turning off the shared global switch.
- `seeder/chain_check_region.py` — region-specific continuation check.
- `.github/workflows/radaa_five_region_seed.yml` — launch-all / central-stop controller.
- `.github/workflows/radaa_nairobi_west.yml`
- `.github/workflows/radaa_nairobi_north_east.yml`
- `.github/workflows/radaa_kiambu.yml`
- `.github/workflows/radaa_kajiado.yml`
- `.github/workflows/radaa_machakos.yml`

## Important database prerequisite
Before starting these workflows, apply the accompanying Claude SQL change: add `region text` to `seed_runs`, backfill historical rows to `nairobi_west` only where appropriate or leave legacy rows region `legacy`, and ensure new regional runs store their region. Add an index on `(region, started_at)`. Do not fabricate region for historical runs. This allows each workflow to account only its own daily usage.

The runner divides configured global ceilings equally across five regions (default: 1,000 spots, 800 places/day, 600 photo downloads/day per region). This is a conservative fixed allocation, not dynamic quota borrowing. Global total remains bounded by the sum of five allocations.

## Deployment
The existing incoming ZIP workflow deliberately skips `.github` paths. Upload this ZIP through `incoming/` to install the two seeder Python files and README. Then add/replace the seven workflow files under `.github/workflows/` using the supplied files. Replace the old matrix workflow at `.github/workflows/radaa_five_region_seed.yml` with the supplied launch/stop controller. Do not start until Claude has applied the SQL change and reset only eligible zero-spot anchors.

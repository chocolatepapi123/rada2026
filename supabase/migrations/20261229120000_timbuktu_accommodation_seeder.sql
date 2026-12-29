-- Additive migration for the standalone Timbuktu Kenya accommodation discovery & enrichment seeder.
-- Preserves all existing tables, rows, categories, regions, and the general seeder kill switch (`seeder_enabled`).
-- Safe to run multiple times (idempotent).

-- 1. Independent kill switch in public.feature_switches (defaults to disabled / false).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'feature_switches'
  ) THEN
    INSERT INTO public.feature_switches (key, enabled, note)
    VALUES (
      'timbuktu_accommodation_seeder_enabled',
      false,
      'Independent kill switch for the Timbuktu accommodation discovery & enrichment seeder (separate from seeder_enabled).'
    )
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;

-- 2. Additive provenance & location-anchor columns on public.unclaimedspots.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'unclaimedspots'
  ) THEN
    ALTER TABLE public.unclaimedspots
      ADD COLUMN IF NOT EXISTS source_provider text,
      ADD COLUMN IF NOT EXISTS source_url text,
      ADD COLUMN IF NOT EXISTS source_retrieved_at timestamptz,
      ADD COLUMN IF NOT EXISTS source_region text,
      ADD COLUMN IF NOT EXISTS source_area text;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conname = 'unclaimedspots_source_region_check'
    ) THEN
      ALTER TABLE public.unclaimedspots
        ADD CONSTRAINT unclaimedspots_source_region_check
        CHECK (
          source_region IS NULL
          OR source_region IN (
            'nairobi_west',
            'nairobi_north_east',
            'kiambu',
            'kajiado',
            'machakos'
          )
        );
    END IF;

    CREATE UNIQUE INDEX IF NOT EXISTS unclaimedspots_source_provider_url_uidx
      ON public.unclaimedspots (source_provider, source_url)
      WHERE source_provider IS NOT NULL AND source_url IS NOT NULL;
  END IF;
END $$;

-- 3. Additive accommodation enrichment, provenance & confidence columns on public.spot_details.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'spot_details'
  ) THEN
    ALTER TABLE public.spot_details
      ADD COLUMN IF NOT EXISTS accommodation_details jsonb,
      ADD COLUMN IF NOT EXISTS facilities jsonb,
      ADD COLUMN IF NOT EXISTS experiences jsonb,
      ADD COLUMN IF NOT EXISTS pricing_details jsonb,
      ADD COLUMN IF NOT EXISTS booking_details jsonb,
      ADD COLUMN IF NOT EXISTS enrichment_provenance jsonb,
      ADD COLUMN IF NOT EXISTS extraction_confidence double precision,
      ADD COLUMN IF NOT EXISTS last_enriched_at timestamptz;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conname = 'spot_details_extraction_confidence_check'
    ) THEN
      ALTER TABLE public.spot_details
        ADD CONSTRAINT spot_details_extraction_confidence_check
        CHECK (
          extraction_confidence IS NULL
          OR (extraction_confidence >= 0 AND extraction_confidence <= 1)
        );
    END IF;
  END IF;
END $$;

-- 4. Additive image rights & licensing metadata columns on public.photo_manifest.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'photo_manifest'
  ) THEN
    ALTER TABLE public.photo_manifest
      ADD COLUMN IF NOT EXISTS image_category text,
      ADD COLUMN IF NOT EXISTS source_url text,
      ADD COLUMN IF NOT EXISTS source_name text,
      ADD COLUMN IF NOT EXISTS copyright_owner text,
      ADD COLUMN IF NOT EXISTS photographer text,
      ADD COLUMN IF NOT EXISTS licence_status text NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS permission_reference text,
      ADD COLUMN IF NOT EXISTS permitted_usage_scope text,
      ADD COLUMN IF NOT EXISTS attribution_requirement text,
      ADD COLUMN IF NOT EXISTS licence_expiry date,
      ADD COLUMN IF NOT EXISTS is_cover boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS display_order integer NOT NULL DEFAULT 0;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conname = 'photo_manifest_licence_status_check'
    ) THEN
      ALTER TABLE public.photo_manifest
        ADD CONSTRAINT photo_manifest_licence_status_check
        CHECK (licence_status IN ('pending', 'licensed', 'restricted', 'expired'));
    END IF;

    CREATE INDEX IF NOT EXISTS photo_manifest_spot_licence_idx
      ON public.photo_manifest (spot_id, licence_status, display_order);
  END IF;
END $$;

-- 5. Dedicated run log table for the accommodation seeder (keeps general public.seed_runs isolated).
CREATE TABLE IF NOT EXISTS public.accommodation_seed_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  mode text NOT NULL CHECK (mode IN ('dry-run', 'discover', 'enrich', 'extract', 'stop')),
  region text CHECK (
    region IS NULL
    OR region IN (
      'nairobi_west',
      'nairobi_north_east',
      'kiambu',
      'kajiado',
      'machakos'
    )
  ),
  permission_gate_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  discovered_count integer NOT NULL DEFAULT 0,
  enriched_count integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  duplicate_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  images_accepted integer NOT NULL DEFAULT 0,
  images_blocked integer NOT NULL DEFAULT 0,
  error_count integer NOT NULL DEFAULT 0,
  report jsonb,
  note text
);

ALTER TABLE public.accommodation_seed_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.accommodation_seed_runs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.accommodation_seed_runs TO service_role;

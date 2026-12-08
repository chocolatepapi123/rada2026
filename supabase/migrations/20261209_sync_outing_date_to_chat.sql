-- Synchronize outing date, time, and spot title updates into the linked outing group chat
-- without duplicating system messages. Idempotent and safe when tables differ across environments.

CREATE OR REPLACE FUNCTION public.rada_format_outing_when(p_date text, p_time text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_day text := '';
  v_clock text := '';
  v_hour int;
  v_min text;
BEGIN
  IF p_date IS NOT NULL AND p_date ~ '^\d{4}-\d{1,2}-\d{1,2}$' THEN
    v_day := to_char(p_date::date, 'Dy FMDD Mon');
  ELSIF p_date IS NOT NULL AND btrim(p_date) <> '' THEN
    v_day := btrim(p_date);
  END IF;

  IF p_time IS NOT NULL AND p_time ~ '^\d{1,2}:\d{2}' THEN
    v_hour := substring(p_time from '^(\d{1,2})')::int;
    v_min := substring(p_time from '^\d{1,2}:(\d{2})');
    v_clock := ((v_hour % 12) + CASE WHEN (v_hour % 12) = 0 THEN 12 ELSE 0 END)::text
      || ':' || v_min || ' ' || CASE WHEN v_hour >= 12 THEN 'PM' ELSE 'AM' END;
  ELSIF p_time IS NOT NULL AND btrim(p_time) <> '' THEN
    v_clock := btrim(p_time);
  END IF;

  IF v_day <> '' AND v_clock <> '' THEN
    RETURN v_day || ', ' || v_clock;
  END IF;
  RETURN COALESCE(NULLIF(v_day, ''), v_clock);
END;
$$;

CREATE OR REPLACE FUNCTION public.rada_sync_outing_chat_metadata()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title text;
  v_host text;
  v_when text;
  v_unlock_text text;
  v_chat_ids text[];
BEGIN
  IF NEW.date IS NOT DISTINCT FROM OLD.date
     AND NEW.time IS NOT DISTINCT FROM OLD.time
     AND NEW.spot_title IS NOT DISTINCT FROM OLD.spot_title THEN
    RETURN NEW;
  END IF;

  IF to_regclass('public.conversations') IS NULL THEN
    RETURN NEW;
  END IF;

  v_title := COALESCE(NULLIF(btrim(NEW.spot_title), ''), 'Hangout Venue');
  v_host := COALESCE(NULLIF(btrim(NEW.host_handle), ''), '@host');
  IF left(v_host, 1) <> '@' THEN
    v_host := '@' || v_host;
  END IF;
  v_when := public.rada_format_outing_when(NEW.date, NEW.time);
  v_unlock_text := 'Group chat is open for "' || v_title || '"'
    || CASE WHEN v_when <> '' THEN ' on ' || v_when ELSE '' END
    || '. Hosted by ' || v_host || '.';

  SELECT array_agg(id)
    INTO v_chat_ids
    FROM public.conversations
   WHERE outing_id = NEW.id::text
      OR id = ('grp-outing-' || NEW.id::text);

  IF v_chat_ids IS NULL OR array_length(v_chat_ids, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  UPDATE public.conversations
     SET outing_title = v_title,
         name = 'Outing: ' || v_title
   WHERE id = ANY(v_chat_ids);

  IF to_regclass('public.messages') IS NOT NULL THEN
    UPDATE public.messages
       SET content = v_unlock_text
     WHERE conversation_id = ANY(v_chat_ids)
       AND kind = 'system'
       AND (
         content LIKE 'Group chat is open for %'
         OR content LIKE 'Temporary Group Chat unlocked for %'
       );
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.outings') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_rada_sync_outing_chat_metadata ON public.outings;
    CREATE TRIGGER trg_rada_sync_outing_chat_metadata
      AFTER UPDATE OF date, time, spot_title ON public.outings
      FOR EACH ROW
      EXECUTE FUNCTION public.rada_sync_outing_chat_metadata();
  END IF;
END $$;

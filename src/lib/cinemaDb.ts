import { useEffect, useState } from 'react';
import { supabase, isSupabaseConfigured } from './supabase.ts';
import type { CinemaMovie, CinemaShowtime, CinemaVenueLink } from '../types.ts';
import { cleanMovieTitle, formatCinemaShortDate, titleKey } from './cinemaProviders.ts';

const TTL_MS = 10 * 60 * 1000;
const cinemaCache = new Map<string, { at: number; data: CinemaMovie[] }>();

export interface MovieGenreRow {
  id?: string | number;
  slug?: string;
  label: string;
  sort: number;
}

const GENRE_TTL_MS = 10 * 60 * 1000;
let genreCache: { at: number; rows: MovieGenreRow[] } | null = null;
let genreInflight: Promise<MovieGenreRow[]> | null = null;

const localISO = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Supabase returns at most 1000 rows per request, so page through. */
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    const { data, error } = await build(from, from + size - 1);
    if (error) throw error;
    if (!data?.length) break;
    out.push(...data);
    if (data.length < size) break;
  }
  return out;
}

const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null);
const to12 = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};

function parseMovieGenres(rawGenres: unknown, fallbackGenre?: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (val: unknown) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  if (Array.isArray(rawGenres)) {
    for (const g of rawGenres) push(g);
  }
  if (out.length === 0 && typeof fallbackGenre === 'string') {
    for (const part of fallbackGenre.split(/[,/·|]+/)) push(part);
  }
  return out;
}

/**
 * Loads all movie genres from public.movie_genres ordered by `sort`.
 */
export async function fetchMovieGenres(force = false): Promise<MovieGenreRow[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  if (!force && genreCache && Date.now() - genreCache.at < GENRE_TTL_MS) {
    return genreCache.rows;
  }
  if (!force && genreInflight) return genreInflight;

  genreInflight = (async () => {
    try {
      const { data, error } = await supabase
        .from('movie_genres')
        .select('*')
        .order('sort', { ascending: true });
      if (error) {
        console.warn('[RADA] movie_genres load failed', error.message);
        return genreCache?.rows ?? [];
      }
      const rows: MovieGenreRow[] = (Array.isArray(data) ? data : [])
        .map((r: any) => ({
          id: r?.id,
          slug: typeof r?.slug === 'string' ? r.slug : undefined,
          label: String(r?.label ?? r?.name ?? '').trim(),
          sort: Number(r?.sort ?? 0),
        }))
        .filter((r) => Boolean(r.label))
        .sort((a, b) => a.sort - b.sort);
      genreCache = { at: Date.now(), rows };
      return rows;
    } catch (e) {
      console.warn('[RADA] movie_genres load error', e);
      return genreCache?.rows ?? [];
    } finally {
      genreInflight = null;
    }
  })();

  return genreInflight;
}

/**
 * React hook returning all rows from `movie_genres` ordered by `sort`.
 */
export function useMovieGenres() {
  const [genres, setGenres] = useState<MovieGenreRow[]>(() => genreCache?.rows ?? []);
  const [loading, setLoading] = useState<boolean>(() => !genreCache);

  useEffect(() => {
    let active = true;
    fetchMovieGenres().then((rows) => {
      if (!active) return;
      setGenres(rows);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  return { genres, loading };
}

/**
 * Movies seeded by scripts/seed-cinemas.ts (Anga, Century Cinemax, Unseen, KenyaBuzz).
 * When `genreLabel` is provided (and not 'All'), filters `cinema_movies` with `.contains('genres', [genreLabel])`.
 * Returns [] when Supabase isn't configured or the tables are empty, so callers can fall back.
 */
export async function fetchSeededCinema(force = false, genreLabel?: string): Promise<CinemaMovie[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const activeGenre = genreLabel && genreLabel !== 'All' && genreLabel !== 'all' ? genreLabel.trim() : null;
  const cacheKey = activeGenre || '__all__';
  const cached = cinemaCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < TTL_MS) return cached.data;

  try {
    const today = localISO();
    const [movies, shows] = await Promise.all([
      fetchAll<any>((a, b) => {
        let q = supabase.from('cinema_movies').select('*').order('title');
        if (activeGenre) q = q.contains('genres', [activeGenre]);
        return q.range(a, b);
      }),
      fetchAll<any>((a, b) =>
        supabase.from('cinema_showtimes').select('*').gte('show_date', today)
          .order('show_date').order('show_time').range(a, b)),
    ]);

    const byMovie = new Map<string, CinemaShowtime[]>();
    for (const s of shows) {
      const st: CinemaShowtime = {
        id: s.id, venue: s.venue, venueKey: s.venue_key, date: s.show_date, time: hhmm(s.show_time),
        startsAt: s.starts_at, format: s.format, screen: s.screen, priceKes: s.price_kes, bookingUrl: s.booking_url,
      };
      (byMovie.get(s.movie_id) ?? byMovie.set(s.movie_id, []).get(s.movie_id)!).push(st);
    }

    const data: CinemaMovie[] = movies.map((m: any) => {
      const venues: CinemaVenueLink[] = Array.isArray(m.venues) ? m.venues : [];
      const showtimes = byMovie.get(m.id) ?? [];
      const names = venues.map(v => v.venue);
      const first = showtimes[0];
      const genres = parseMovieGenres(m.genres, m.genre);
      return {
        id: m.id,
        title: cleanMovieTitle(m.title),
        genre: genres.length ? genres.join(', ') : (m.genre ?? undefined),
        genres,
        date: m.release_date ?? today,
        format: m.format ?? '2D',
        img: m.poster_url ?? m.backdrop_url ?? '',
        url: m.movie_url,
        bookingUrl: m.booking_url,
        location: names.join(', '),
        locationName: names.length > 1 ? `${names.length} cinemas` : names[0],
        times: first && first.time ? `${formatCinemaShortDate(first.date)} · ${to12(first.time)}` : undefined,
        provider: m.provider,
        synopsis: m.synopsis ?? undefined,
        rating: m.rating ?? undefined,
        runtimeMin: m.runtime_min ?? undefined,
        language: m.language ?? undefined,
        trailerUrl: m.trailer_url ?? undefined,
        status: m.status,
        venues,
        showtimes,
      } as CinemaMovie;
    });

    cinemaCache.set(cacheKey, { at: Date.now(), data });
    return data;
  } catch (e) {
    console.warn('[RADA] seeded cinema load failed', e);
    return cinemaCache.get(cacheKey)?.data ?? [];
  }
}

/**
 * Deduplicates cinema movie entries across formats/dates/providers using normalized `titleKey`.
 */
export function dedupeCinemaMovies(movies: CinemaMovie[]): CinemaMovie[] {
  const buckets = new Map<string, CinemaMovie[]>();
  for (const m of movies) {
    const key = titleKey(m.title) || String(m.id);
    (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(m);
  }

  const out: CinemaMovie[] = [];
  for (const entries of buckets.values()) {
    if (entries.length === 1) {
      const single = entries[0];
      const genres = parseMovieGenres(single.genres, single.genre);
      out.push({
        ...single,
        title: cleanMovieTitle(single.title),
        genres,
        genre: genres.length ? genres.join(', ') : single.genre,
      });
      continue;
    }

    const bestTitle = cleanMovieTitle(
      [...entries]
        .map((e) => cleanMovieTitle(e.title))
        .sort((a, b) => a.length - b.length)[0] || entries[0].title,
    );

    const genresSeen = new Set<string>();
    const genres: string[] = [];
    for (const e of entries) {
      for (const g of parseMovieGenres(e.genres, e.genre)) {
        const k = g.toLowerCase();
        if (!genresSeen.has(k)) {
          genresSeen.add(k);
          genres.push(g);
        }
      }
    }

    const venueMap = new Map<string, CinemaVenueLink>();
    for (const e of entries) {
      for (const v of e.venues || []) {
        const vk = v.venueKey || v.venue;
        if (vk && !venueMap.has(vk)) venueMap.set(vk, v);
      }
    }
    const venues = [...venueMap.values()];

    const showtimeMap = new Map<string, CinemaShowtime>();
    for (const e of entries) {
      for (const s of e.showtimes || []) {
        if (!showtimeMap.has(s.id)) showtimeMap.set(s.id, s);
      }
    }
    const showtimes = [...showtimeMap.values()].sort((a, b) =>
      `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`),
    );

    const formats = Array.from(
      new Set(
        entries
          .flatMap((e) => [e.format, ...(e.showtimes || []).map((s) => s.format || '')])
          .filter(Boolean) as string[],
      ),
    );

    const primary = entries.find((e) => e.img) || entries[0];
    const venueNames = Array.from(
      new Set([
        ...venues.map((v) => v.venue),
        ...entries.flatMap((e) =>
          (e.location || e.locationName || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ]),
    );

    out.push({
      ...primary,
      title: bestTitle,
      genre: genres.length ? genres.join(', ') : primary.genre,
      genres,
      format: formats.join(' / ') || primary.format || '2D',
      img: entries.map((e) => e.img).find(Boolean) || primary.img,
      synopsis: entries.map((e) => e.synopsis).find(Boolean) || primary.synopsis,
      rating: entries.map((e) => e.rating).find(Boolean) || primary.rating,
      runtimeMin: entries.map((e) => e.runtimeMin).find(Boolean) || primary.runtimeMin,
      trailerUrl: entries.map((e) => e.trailerUrl).find(Boolean) || primary.trailerUrl,
      language: entries.map((e) => e.language).find(Boolean) || primary.language,
      times: entries.map((e) => e.times).find(Boolean) || primary.times,
      location: venueNames.join(', ') || primary.location,
      locationName:
        venueNames.length > 1
          ? `${venueNames.length} cinemas`
          : venueNames[0] || primary.locationName,
      venues: venues.length ? venues : primary.venues,
      showtimes: showtimes.length ? showtimes : primary.showtimes,
    });
  }

  return out;
}

export { to12 as formatShowTime };

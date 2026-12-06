import React, { useEffect, useRef, useState } from 'react';
import { Check, Loader2, LocateFixed, MapPin, X } from 'lucide-react';
import { reversePhotonPlace, searchPhotonPlaces, type PlaceSelection } from '../lib/photon';

export interface TopPlaceOption {
  id: string | number;
  title: string;
  subtitle?: string | null;
  lat?: number;
  lng?: number;
}

interface PlaceSearchInputProps {
  value: string;
  onValueChange: (text: string) => void;
  selectedPlace: PlaceSelection | null;
  onSelectPlace: (place: PlaceSelection) => void;
  onClearSelection?: () => void;
  placeholder?: string;
  userBias?: { lat: number; lng: number } | null;
  showCurrentLocation?: boolean;
  topSectionTitle?: string;
  topSectionItems?: TopPlaceOption[];
  onSelectTopItem?: (item: TopPlaceOption) => void;
  hasExternalSelection?: boolean;
  inputClassName?: string;
  accent?: string;
  onError?: (msg: string) => void;
  maxLength?: number;
  emptyHint?: React.ReactNode;
}

export const PlaceSearchInput: React.FC<PlaceSearchInputProps> = ({
  value,
  onValueChange,
  selectedPlace,
  onSelectPlace,
  onClearSelection,
  placeholder = 'Search a place in Kenya…',
  userBias = null,
  showCurrentLocation = true,
  topSectionTitle,
  topSectionItems = [],
  onSelectTopItem,
  hasExternalSelection = false,
  inputClassName,
  accent = '#E0533C',
  onError,
  maxLength = 100,
  emptyHint,
}) => {
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<PlaceSelection[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [locating, setLocating] = useState(false);
  const [localBias, setLocalBias] = useState<{ lat: number; lng: number } | null>(userBias);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (userBias) setLocalBias(userBias);
  }, [userBias]);

  const isSelected = Boolean(selectedPlace || hasExternalSelection);
  const trimmed = value.trim();

  useEffect(() => {
    const handleOutside = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setFocused(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, []);

  useEffect(() => {
    if (isSelected || trimmed.length < 2) {
      setResults([]);
      setLoading(false);
      setSearched(false);
      return;
    }

    const ctl = new AbortController();
    setLoading(true);
    setSearched(false);
    const timer = setTimeout(async () => {
      try {
        const hits = await searchPhotonPlaces(trimmed, {
          bias: localBias,
          signal: ctl.signal,
        });
        if (!ctl.signal.aborted) {
          setResults(hits);
          setSearched(true);
          setLoading(false);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || ctl.signal.aborted) return;
        setResults([]);
        setSearched(true);
        setLoading(false);
      }
    }, 350);

    return () => {
      ctl.abort();
      clearTimeout(timer);
    };
  }, [trimmed, isSelected, localBias]);

  const handleUseCurrentLocation = () => {
    if (locating) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onError?.('Location is not supported on this device.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          setLocalBias({ lat, lng });
          const place = await reversePhotonPlace(lat, lng);
          onValueChange(place.name);
          onSelectPlace(place);
          setFocused(false);
          setResults([]);
        } catch (err: any) {
          onError?.(err?.message || 'Could not detect your current location.');
        } finally {
          setLocating(false);
        }
      },
      (err) => {
        setLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          onError?.('Location permission was denied. Search for a place instead.');
        } else {
          onError?.('Could not get your GPS location right now.');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  const showDropdown =
    focused &&
    !isSelected &&
    (topSectionItems.length > 0 || trimmed.length >= 2);

  return (
    <div ref={rootRef} className="relative">
      <div className="relative flex items-center">
        <MapPin
          className="w-4 h-4 absolute left-3.5 pointer-events-none shrink-0"
          style={{ color: isSelected ? '#059669' : accent }}
        />
        <input
          ref={inputRef}
          type="text"
          value={value}
          maxLength={maxLength}
          onFocus={() => setFocused(true)}
          onChange={(e) => {
            const next = e.target.value;
            if (isSelected) onClearSelection?.();
            onValueChange(next);
            setFocused(true);
          }}
          placeholder={placeholder}
          className={
            inputClassName ||
            'w-full pl-10 pr-9 py-3 text-[14px] rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/[0.04] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-[#E0533C]'
          }
          autoComplete="off"
          autoCorrect="off"
        />
        {value && (
          <button
            type="button"
            aria-label="Clear place"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              onClearSelection?.();
              onValueChange('');
              setResults([]);
              setSearched(false);
              setFocused(true);
              inputRef.current?.focus();
            }}
            className="absolute right-3 w-6 h-6 rounded-full bg-slate-200/80 dark:bg-white/10 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer hover:bg-slate-300/80"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {showCurrentLocation && (
        <div className="mt-2 flex items-center justify-between gap-2 flex-wrap">
          <button
            type="button"
            disabled={locating}
            onPointerDown={(e) => e.preventDefault()}
            onClick={handleUseCurrentLocation}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-white/[0.07] hover:bg-slate-200/80 dark:hover:bg-white/[0.12] text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer transition disabled:opacity-60"
          >
            {locating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: accent }} />
            ) : (
              <LocateFixed className="w-3.5 h-3.5" style={{ color: accent }} />
            )}
            <span>{locating ? 'Locating…' : 'Use my current location'}</span>
          </button>

          {selectedPlace && (
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
              <Check className="w-3.5 h-3.5" />
              <span>Pinned to map</span>
            </span>
          )}
        </div>
      )}

      {!showCurrentLocation && selectedPlace && (
        <p className="mt-1.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
          <Check className="w-3.5 h-3.5" />
          <span>Pinned to map</span>
        </p>
      )}

      {!isSelected && emptyHint}

      {showDropdown && (
        <div
          className="mt-2 rounded-2xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 shadow-xl max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-white/5 z-30 relative"
          role="listbox"
        >
          {topSectionItems.length > 0 && (
            <div>
              {topSectionTitle && (
                <p className="px-3.5 py-2 text-[10px] font-black uppercase tracking-wider text-slate-400 bg-slate-50/90 dark:bg-white/[0.03] sticky top-0">
                  {topSectionTitle}
                </p>
              )}
              {topSectionItems.map((sp) => (
                <button
                  key={`top-${String(sp.id)}`}
                  type="button"
                  role="option"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onSelectTopItem?.(sp);
                    setFocused(false);
                  }}
                  className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition flex items-start gap-2.5"
                >
                  <MapPin className="w-4 h-4 mt-0.5 shrink-0" style={{ color: accent }} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-bold text-slate-900 dark:text-slate-100 truncate">
                      {sp.title}
                    </p>
                    {sp.subtitle && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {sp.subtitle}
                      </p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}

          {trimmed.length >= 2 && (
            <div>
              {topSectionTitle && (
                <p className="px-3.5 py-2 text-[10px] font-black uppercase tracking-wider text-slate-400 bg-slate-50/90 dark:bg-white/[0.03] sticky top-0">
                  Other places
                </p>
              )}

              {loading && (
                <div className="px-3.5 py-3 text-[12px] text-slate-500 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: accent }} />
                  <span>Searching places…</span>
                </div>
              )}

              {!loading && searched && results.length === 0 && (
                <p className="px-3.5 py-3 text-[12px] text-slate-400">
                  No places found
                </p>
              )}

              {results.map((place, idx) => (
                <button
                  key={`${place.osm_id ?? idx}-${place.name}-${place.lat}`}
                  type="button"
                  role="option"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onValueChange(place.name);
                    onSelectPlace(place);
                    setFocused(false);
                  }}
                  className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition flex items-start gap-2.5 border-t border-slate-100/80 dark:border-white/5 first:border-t-0"
                >
                  <MapPin className="w-4 h-4 mt-0.5 shrink-0 text-slate-400" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-bold text-slate-900 dark:text-slate-100 truncate">
                      {place.name}
                    </p>
                    {place.subtitle && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {place.subtitle}
                      </p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default PlaceSearchInput;

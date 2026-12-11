import React from 'react';
import { Bookmark, MapPin, Compass, ArrowUpRight } from 'lucide-react';
import type { SavedItem, SpotItem } from '../types.ts';
import { getSpotCategoryIds } from '../lib/spotCategories.ts';
import { getSpotCategoryAccent, accentVars } from '../lib/spotAccentTheme.ts';
import { SpotCategoryBadges } from './SpotCategoryBadge.tsx';
import { BRAND_LOGO_TRANSPARENT, BRAND_NAME } from '../lib/brand.ts';

export const NotOnRadaaBadge: React.FC<{
  size?: 'xs' | 'sm';
  className?: string;
}> = ({ size = 'xs', className = '' }) => {
  const sizeCls =
    size === 'sm'
      ? 'px-2.5 py-1 text-[10px] gap-1.5'
      : 'px-1.5 py-0.5 text-[8.5px] gap-1';
  const imgCls = size === 'sm' ? 'h-3 w-auto' : 'h-2.5 w-auto';

  return (
    <span
      className={`inline-flex items-center rounded-full bg-white/95 text-slate-900 border border-slate-200/80 shadow-xs font-black tracking-tight whitespace-nowrap ${sizeCls} ${className}`}
    >
      <img
        src={BRAND_LOGO_TRANSPARENT}
        alt={BRAND_NAME}
        className={`${imgCls} object-contain shrink-0 block`}
        draggable={false}
      />
      <span>Not on RADAA</span>
    </span>
  );
};

export const SpotCategoryPlaceholder: React.FC<{
  category?: string | null;
  className?: string;
  compact?: boolean;
  children?: React.ReactNode;
}> = ({ category, className = 'h-44 rounded-2xl', compact = false, children }) => {
  const accent = getSpotCategoryAccent(category);
  const Icon = accent.Icon || Compass;

  return (
    <div
      className={`relative overflow-hidden flex flex-col items-center justify-center select-none ${className}`}
      style={{ background: accent.gradient }}
    >
      <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-white/10 pointer-events-none" />
      <div
        className={`relative z-0 rounded-2xl bg-white/20 backdrop-blur-md border border-white/25 flex items-center justify-center shadow-xs ${
          compact ? 'w-10 h-10' : 'w-14 h-14'
        }`}
      >
        <Icon className={compact ? 'w-5 h-5' : 'w-7 h-7'} style={{ color: accent.textOn }} />
      </div>
      {!compact && (
        <span
          className="relative z-0 mt-2 text-[11px] font-black uppercase tracking-wider opacity-90 px-2.5 py-0.5 rounded-full bg-black/20"
          style={{ color: accent.textOn }}
        >
          {accent.label}
        </span>
      )}
      {children}
    </div>
  );
};

interface OutsidePlacesSectionProps {
  places: SpotItem[];
  loading?: boolean;
  savedItems?: SavedItem[];
  onToggleSave?: (item: any, kind: 'spot') => void;
  onOpenSpot: (spot: SpotItem) => void;
  layout?: 'carousel' | 'grid';
  ctaLabel?: string;
}

export const OutsidePlacesSection: React.FC<OutsidePlacesSectionProps> = ({
  places,
  loading = false,
  savedItems = [],
  onToggleSave,
  onOpenSpot,
  layout = 'grid',
  ctaLabel = 'View',
}) => {
  if (!loading && places.length === 0) return null;

  const isSaved = (id: string | number) =>
    savedItems.some((s) => String(s.id) === String(id) && s.kind === 'spot');

  return (
    <section className="space-y-3 pt-1" aria-label="More places">
      <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <div className="w-6 h-6 rounded-full bg-[#E0533C]/12 text-[#E0533C] flex items-center justify-center shrink-0">
            <Compass className="w-3.5 h-3.5" />
          </div>
          <h3 className="text-xs font-black tracking-wider uppercase text-slate-900 dark:text-slate-100">
            More places
          </h3>
          <NotOnRadaaBadge size="xs" />
        </div>
        {loading && places.length === 0 && (
          <span className="text-[10px] font-bold text-slate-400 shrink-0">Searching...</span>
        )}
      </div>

      {places.length > 0 && (
        <div
          className={
            layout === 'carousel'
              ? '-mx-4 px-4 flex gap-3 overflow-x-auto hide-scrollbar pb-2 md:mx-0 md:px-0 md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-4 md:overflow-visible'
              : 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3.5'
          }
        >
          {places.map((spot) => {
            const catIds = getSpotCategoryIds(spot);
            const primaryCatId = catIds[0] || spot.category;
            const accent = getSpotCategoryAccent(primaryCatId);
            const saved = isSaved(spot.id);

            return (
              <div
                key={String(spot.id)}
                onClick={() => onOpenSpot(spot)}
                style={accentVars(accent)}
                className={`${
                  layout === 'carousel' ? 'w-64 md:w-full shrink-0 rounded-3xl p-3' : 'min-w-0 rounded-2xl p-2'
                } bg-white dark:bg-[#1C1A1E] border border-slate-200/90 dark:border-slate-800 shadow-xs flex flex-col justify-between cursor-pointer hover:border-[#E0533C] transition group`}
              >
                <div>
                  <SpotCategoryPlaceholder
                    category={primaryCatId}
                    compact
                    className={layout === 'carousel' ? 'h-32 rounded-2xl mb-2.5' : 'h-24 rounded-xl mb-2'}
                  >
                    <NotOnRadaaBadge size="xs" className="absolute top-2 left-2 z-10" />
                    {onToggleSave && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSave(spot, 'spot');
                        }}
                        aria-label={saved ? 'Remove from saved' : 'Save spot'}
                        className={`absolute top-2 right-2 z-10 w-7 h-7 rounded-full flex items-center justify-center transition cursor-pointer shadow-xs ${
                          saved ? 'bg-[#E0533C] text-white' : 'bg-black/60 text-white hover:bg-black/80'
                        }`}
                        title={saved ? 'In Your Plans' : 'Save to Collection'}
                      >
                        <Bookmark className={`w-3.5 h-3.5 ${saved ? 'fill-white' : ''}`} />
                      </button>
                    )}
                  </SpotCategoryPlaceholder>

                  <div className="space-y-1 px-0.5">
                    <h4 className="font-extrabold text-[13px] text-slate-900 dark:text-slate-100 group-hover:text-[#E0533C] truncate transition">
                      {spot.title}
                    </h4>

                    <div>
                      <SpotCategoryBadges category={spot.category} extraCategories={spot.extra_categories} size="xs" />
                    </div>

                    {(spot.address || spot.neighborhood) && (
                      <p className="text-[11px] text-[#475569] dark:text-slate-300 flex items-center gap-1 truncate font-medium">
                        <MapPin className="w-3 h-3 shrink-0 text-[color:var(--accent-text)] dark:text-[color:var(--accent-ink)]" />
                        <span className="truncate">{spot.address || spot.neighborhood}</span>
                      </p>
                    )}
                  </div>
                </div>

                <div className="pt-2 mt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSpot(spot);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl text-[11px] font-black transition shadow-xs cursor-pointer hover:opacity-90 bg-[var(--accent)] dark:bg-[var(--accent-deep)] text-[color:var(--accent-on)] dark:text-[color:var(--accent-ink)] border border-transparent dark:border-[color:var(--accent-line)] inline-flex items-center justify-center gap-1"
                  >
                    <span>{ctaLabel}</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

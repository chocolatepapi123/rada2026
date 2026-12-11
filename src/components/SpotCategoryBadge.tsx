import React from 'react';
import { getCategoryDef, getSpotCategoryIds, parseExtraCategories, FALLBACK_CATEGORY } from '../lib/spotCategories.ts';

interface SpotCategoryTileProps {
  category?: string | null;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const SIZE_MAP = {
  xs: { box: 'w-5 h-5 rounded-md', icon: 'w-3 h-3' },
  sm: { box: 'w-6 h-6 rounded-lg', icon: 'w-3.5 h-3.5' },
  md: { box: 'w-7 h-7 rounded-xl', icon: 'w-3.5 h-3.5' },
};

/**
 * Pastel rounded-square icon tile matching the S05 category cards.
 */
export const SpotCategoryTile: React.FC<SpotCategoryTileProps> = ({
  category,
  size = 'sm',
  className = '',
}) => {
  const def = category ? getCategoryDef(category) : FALLBACK_CATEGORY;
  const Icon = def.icon;
  const dims = SIZE_MAP[size];

  return (
    <span
      className={`${dims.box} inline-flex items-center justify-center shrink-0 ${className}`}
      style={{ backgroundColor: `${def.color}1F` }}
      aria-hidden="true"
    >
      <Icon className={dims.icon} style={{ color: def.color }} />
    </span>
  );
};

interface SpotCategoryBadgeProps {
  category?: string | null;
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * Compact pill/card showing the S05 rounded-square icon tile + canonical category label.
 */
export const SpotCategoryBadge: React.FC<SpotCategoryBadgeProps> = ({
  category,
  size = 'xs',
  className = '',
}) => {
  const def = category ? getCategoryDef(category) : FALLBACK_CATEGORY;
  const label = def.id === 'other' && category ? category : def.label;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-xl bg-white dark:bg-[#121113] border border-slate-200/80 dark:border-slate-800 ${
        size === 'xs' ? 'pl-1 pr-2 py-0.5 text-[10px]' : 'pl-1.5 pr-2.5 py-1 text-[11px]'
      } font-bold text-slate-700 dark:text-slate-200 max-w-full ${className}`}
    >
      <SpotCategoryTile category={category} size={size === 'xs' ? 'xs' : 'sm'} />
      <span className="truncate">{label}</span>
    </span>
  );
};

interface SpotCategoryBadgesProps {
  category?: string | null;
  extraCategories?: unknown;
  size?: 'xs' | 'sm';
  max?: number;
  className?: string;
}

/**
 * Renders all categories for a spot ([primary, ...extra_categories]) as deduplicated chips.
 */
export const SpotCategoryBadges: React.FC<SpotCategoryBadgesProps> = ({
  category,
  extraCategories,
  size = 'xs',
  max,
  className = '',
}) => {
  const ids = getSpotCategoryIds({ category, extra_categories: extraCategories });
  const rawExtras = parseExtraCategories(extraCategories);
  const items: string[] = ids.length > 0
    ? [...ids]
    : category
      ? [category, ...rawExtras.filter((x) => x !== category)]
      : rawExtras;

  if (items.length === 0) return null;
  const visible = typeof max === 'number' && max > 0 ? items.slice(0, max) : items;

  return (
    <div className={`flex flex-wrap items-center gap-1 ${className}`}>
      {visible.map((cat) => (
        <SpotCategoryBadge key={cat} category={cat} size={size} />
      ))}
    </div>
  );
};

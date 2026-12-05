import React, { useState } from 'react';
import { UtensilsCrossed, Wine, Ticket, ShoppingBag, Flame, Compass } from 'lucide-react';
import { getOfferVisualAccent, safePosterUrl } from '../lib/offers.ts';

interface OfferPosterProps {
  posterUrl?: string | null;
  category?: string | null;
  title?: string;
  className?: string;
  compact?: boolean;
  children?: React.ReactNode;
}

export const OfferPoster: React.FC<OfferPosterProps> = ({
  posterUrl,
  category,
  title = '',
  className = 'h-36 w-full',
  compact = false,
  children,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const safeSrc = safePosterUrl(posterUrl);
  const showImage = Boolean(safeSrc) && !imgFailed;
  const accent = getOfferVisualAccent(category);

  const Icon =
    accent.kind === 'food'
      ? UtensilsCrossed
      : accent.kind === 'drinks'
        ? Wine
        : accent.kind === 'tickets'
          ? Ticket
          : accent.kind === 'apparel'
            ? ShoppingBag
            : accent.kind === 'deals'
              ? Flame
              : Compass;

  return (
    <div
      className={`relative overflow-hidden select-none ${className}`}
      style={showImage ? undefined : { background: accent.gradient }}
    >
      {showImage ? (
        <img
          loading="lazy"
          decoding="async"
          src={safeSrc}
          alt={title}
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center relative">
          <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-white/10 pointer-events-none" />
          <div
            className={`relative z-0 rounded-2xl bg-white/20 backdrop-blur-md border border-white/25 flex items-center justify-center shadow-xs ${
              compact ? 'w-9 h-9' : 'w-12 h-12'
            }`}
          >
            <Icon className={compact ? 'w-4 h-4' : 'w-6 h-6'} style={{ color: accent.textOn }} />
          </div>
          {!compact && (
            <span
              className="relative z-0 mt-1.5 text-[10px] font-black uppercase tracking-wider opacity-90 px-2.5 py-0.5 rounded-full bg-black/20"
              style={{ color: accent.textOn }}
            >
              {accent.label}
            </span>
          )}
        </div>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent pointer-events-none" />
      {children}
    </div>
  );
};

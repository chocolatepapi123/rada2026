import React, { useEffect, useState } from 'react';
import { Calendar, Check, Copy, Download, MapPin, Share2, Tag, User, X } from 'lucide-react';
import {
  copyShareLinkAction,
  nativeShareAction,
  registerShareCardHandler,
  type ShareCardKind,
  type ShareParams,
} from '../utils/shareUtils.ts';
import type { ToastOptions } from './Toast.tsx';

const KIND_LABELS: Record<ShareCardKind, string> = {
  spot: 'Spot',
  event: 'Event',
  outing: 'Outing',
  offer: 'Offer & Deal',
  movie: 'Cinema',
  plan: 'Saved Plan',
  profile: 'Profile',
  business: 'Venue',
  general: 'RADA PULSE',
};

const FONT = "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:') && !src.startsWith('/')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width > maxW && current) {
      lines.push(current);
      current = word;
      if (lines.length === maxLines) break;
    } else {
      current = candidate;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…';
  }
  return lines;
}

async function renderCompactShareCardPng(card: ShareParams & { url: string }): Promise<Blob | null> {
  const W = 960;
  const hasImage = Boolean(card.imageUrl);
  const H = hasImage ? 620 : 420;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#18161B';
  ctx.fillRect(0, 0, W, H);

  // Warm coral accent strip at top
  const accentGrad = ctx.createLinearGradient(0, 0, W, 0);
  accentGrad.addColorStop(0, '#E0533C');
  accentGrad.addColorStop(1, '#EE8A47');
  ctx.fillStyle = accentGrad;
  ctx.fillRect(0, 0, W, 10);

  let contentY = 44;

  // Brand header
  const logo = await loadImage('/assets/aistudio/RADAPULSE_Logo_Transparent_9a9a4145.png');
  if (logo) {
    // Draw clean white badge behind black transparent logo
    roundRect(ctx, 40, contentY, 210, 54, 18);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    const ratio = logo.width / Math.max(1, logo.height);
    const lh = 34;
    const lw = Math.min(182, lh * ratio);
    ctx.drawImage(logo, 54, contentY + 10, lw, lh);
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 28px ${FONT}`;
    ctx.fillText('RADA PULSE', 40, contentY + 36);
  }

  const kindLabel = KIND_LABELS[card.kind || 'general'].toUpperCase();
  ctx.font = `800 20px ${FONT}`;
  const kw = ctx.measureText(kindLabel).width + 34;
  roundRect(ctx, W - 40 - kw, contentY + 6, kw, 42, 21);
  ctx.fillStyle = '#E0533C';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.fillText(kindLabel, W - 40 - kw + 17, contentY + 27);
  ctx.textBaseline = 'alphabetic';

  contentY += 76;

  if (hasImage) {
    const img = await loadImage(card.imageUrl!);
    roundRect(ctx, 40, contentY, W - 80, 230, 24);
    ctx.save();
    ctx.clip();
    if (img) {
      const scale = Math.max((W - 80) / img.width, 230 / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, 40 + (W - 80 - dw) / 2, contentY + (230 - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = '#26232B';
      ctx.fillRect(40, contentY, W - 80, 230);
    }
    ctx.restore();
    contentY += 258;
  } else {
    contentY += 10;
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 38px ${FONT}`;
  const titleLines = wrapText(ctx, card.title, W - 80, 2);
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, 40, contentY + 34 + idx * 44);
  });
  contentY += titleLines.length * 44 + 14;

  const metaParts = [card.date, card.location, card.price, card.hostName].filter(Boolean) as string[];
  if (metaParts.length > 0) {
    ctx.fillStyle = '#EE8A47';
    ctx.font = `700 22px ${FONT}`;
    const metaLine = wrapText(ctx, metaParts.join('  ·  '), W - 80, 1)[0] || '';
    ctx.fillText(metaLine, 40, contentY + 20);
    contentY += 36;
  }

  const desc = (card.subtitle || card.text || '').trim();
  if (desc) {
    ctx.fillStyle = '#CBD5E1';
    ctx.font = `500 22px ${FONT}`;
    const descLines = wrapText(ctx, desc, W - 80, 2);
    descLines.forEach((line, idx) => {
      ctx.fillText(line, 40, contentY + 22 + idx * 30);
    });
  }

  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 18px ${FONT}`;
  const shortUrl = card.url.replace(/^https?:\/\//, '');
  ctx.fillText(wrapText(ctx, shortUrl, W - 80, 1)[0] || shortUrl, 40, H - 26);

  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

interface ShareCardModalProps {
  showToast: (msg: string, options?: ToastOptions) => void;
}

export const ShareCardModal: React.FC<ShareCardModalProps> = ({ showToast }) => {
  const [card, setCard] = useState<(ShareParams & { url: string }) | null>(null);
  const [copied, setCopied] = useState(false);
  const [imgBroken, setImgBroken] = useState(false);
  const [savingImage, setSavingImage] = useState(false);

  useEffect(() => {
    return registerShareCardHandler((next) => {
      setCopied(false);
      setImgBroken(false);
      setCard(next);
    });
  }, []);

  useEffect(() => {
    if (!card) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCard(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [card]);

  if (!card) return null;

  const kindLabel = KIND_LABELS[card.kind || 'general'];
  const showImage = Boolean(card.imageUrl && !imgBroken);
  const summaryText = (card.subtitle || card.text || '').trim();

  const handleCopy = async () => {
    const ok = await copyShareLinkAction({
      url: card.url,
      onSuccess: (msg) => {
        setCopied(true);
        card.onSuccess?.(msg);
        showToast(msg, { type: 'success' });
        setTimeout(() => setCopied(false), 2000);
      },
      onError: (err) => {
        card.onError?.(err);
        showToast(err, { type: 'error' });
      },
    });
    if (!ok) showToast('Could not copy link.', { type: 'error' });
  };

  const handleShare = async () => {
    const ok = await nativeShareAction({
      ...card,
      onSuccess: (msg) => {
        card.onSuccess?.(msg);
        showToast(msg, { type: 'success' });
      },
      onError: (err) => {
        card.onError?.(err);
        showToast(err, { type: 'error' });
      },
    });
    if (ok) setCard(null);
  };

  const handleSaveCard = async () => {
    setSavingImage(true);
    try {
      const blob = await renderCompactShareCardPng(card);
      if (!blob) {
        showToast('Could not export card image.', { type: 'error' });
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `radapulse-${card.kind || 'share'}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      showToast('RADA PULSE card saved!', { type: 'success' });
    } finally {
      setSavingImage(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[260] bg-black/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label={`Share ${card.title}`}
      onClick={() => setCard(null)}
    >
      <div
        className="w-full sm:max-w-sm bg-white dark:bg-[#1C1A1E] text-slate-900 dark:text-slate-100 rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden animate-in slide-in-from-bottom-4 duration-200"
        onClick={(e) => e.stopPropagation()}
        style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
      >
        {/* Top coral accent line */}
        <div className="h-1.5 w-full bg-gradient-to-r from-[#E0533C] to-[#EE8A47]" />

        <div className="p-4 space-y-3">
          {/* Card Brand Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="bg-[#F8F8F6] dark:bg-white rounded-xl px-2 py-1 border border-slate-200/80 dark:border-transparent shrink-0">
                <img
                  src="/assets/aistudio/RADAPULSE_Logo_Transparent_9a9a4145.png"
                  alt="RADA PULSE"
                  className="h-4 w-auto object-contain"
                />
              </div>
              <span className="text-[10px] font-black uppercase tracking-wider text-[#E0533C] truncate">
                {kindLabel}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCard(null)}
              aria-label="Close share card"
              className="w-11 h-11 -mr-2 rounded-full hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-center text-slate-500 dark:text-slate-300 cursor-pointer transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Compact Share Card Preview */}
          <div className="rounded-2xl bg-[#F8F8F6] dark:bg-[#121113] border border-slate-200/80 dark:border-slate-800 overflow-hidden">
            {showImage && (
              <div className="h-36 w-full bg-slate-200 dark:bg-slate-900 overflow-hidden">
                <img
                  src={card.imageUrl}
                  alt={card.title}
                  referrerPolicy="no-referrer"
                  onError={() => setImgBroken(true)}
                  className="w-full h-full object-cover"
                />
              </div>
            )}

            <div className="p-3.5 space-y-2">
              <h3 className="text-[15px] font-black leading-snug text-slate-900 dark:text-white line-clamp-2">
                {card.title}
              </h3>

              {(card.date || card.location || card.price || card.hostName || card.category) && (
                <div className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  {card.date && (
                    <p className="flex items-center gap-1.5 truncate">
                      <Calendar className="w-3.5 h-3.5 text-[#E0533C] shrink-0" />
                      <span className="truncate">{card.date}</span>
                    </p>
                  )}
                  {card.location && (
                    <p className="flex items-center gap-1.5 truncate">
                      <MapPin className="w-3.5 h-3.5 text-[#E0533C] shrink-0" />
                      <span className="truncate">{card.location}</span>
                    </p>
                  )}
                  {(card.price || card.category) && (
                    <p className="flex items-center gap-1.5 truncate">
                      <Tag className="w-3.5 h-3.5 text-[#E0533C] shrink-0" />
                      <span className="truncate">{[card.price, card.category].filter(Boolean).join(' · ')}</span>
                    </p>
                  )}
                  {card.hostName && (
                    <p className="flex items-center gap-1.5 truncate">
                      <User className="w-3.5 h-3.5 text-[#E0533C] shrink-0" />
                      <span className="truncate">{card.hostName}</span>
                    </p>
                  )}
                </div>
              )}

              {summaryText && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed line-clamp-2">
                  {summaryText}
                </p>
              )}

              <div className="pt-1.5 border-t border-slate-200/70 dark:border-slate-800/90 flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono text-slate-400 truncate flex-1">{card.url}</span>
              </div>
            </div>
          </div>

          {/* Card Actions */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[44px] rounded-2xl px-2.5 bg-slate-100 dark:bg-white/[0.08] hover:bg-slate-200 dark:hover:bg-white/[0.14] text-slate-900 dark:text-white text-xs font-extrabold flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98]"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy link'}</span>
            </button>
            <button
              type="button"
              onClick={handleSaveCard}
              disabled={savingImage}
              className="min-h-[44px] rounded-2xl px-2.5 bg-slate-100 dark:bg-white/[0.08] hover:bg-slate-200 dark:hover:bg-white/[0.14] text-slate-900 dark:text-white text-xs font-extrabold flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98] disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{savingImage ? 'Saving' : 'Save card'}</span>
            </button>
            <button
              type="button"
              onClick={handleShare}
              className="min-h-[44px] rounded-2xl px-2.5 bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white text-xs font-extrabold shadow-md shadow-[#E0533C]/20 flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98]"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ShareCardModal;

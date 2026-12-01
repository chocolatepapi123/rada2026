import { logPlatformEvent } from '../lib/platformAnalytics';

export type ShareCardKind =
  | 'spot'
  | 'event'
  | 'outing'
  | 'offer'
  | 'movie'
  | 'plan'
  | 'profile'
  | 'business'
  | 'general';

export interface ShareParams {
  title: string;
  text: string;
  url?: string;
  kind?: ShareCardKind;
  subtitle?: string;
  imageUrl?: string;
  location?: string;
  date?: string;
  category?: string;
  price?: string;
  hostName?: string;
  onSuccess?: (msg: string) => void;
  onError?: (err: string) => void;
}

type ShareCardHandler = (params: ShareParams & { url: string }) => void;

let shareCardHandler: ShareCardHandler | null = null;

export function registerShareCardHandler(handler: ShareCardHandler | null): () => void {
  shareCardHandler = handler;
  return () => {
    if (shareCardHandler === handler) {
      shareCardHandler = null;
    }
  };
}

export function buildShareText(params: Pick<ShareParams, 'title' | 'text' | 'url' | 'location' | 'date' | 'price'>): string {
  const parts = [params.title];
  const meta = [params.date, params.location, params.price].filter(Boolean).join(' · ');
  if (meta) parts.push(meta);
  if (params.text && params.text.trim() !== params.title.trim()) parts.push(params.text.trim());
  if (params.url) parts.push(params.url);
  return parts.join('\n');
}

export async function copyShareLinkAction(params: {
  url: string;
  onSuccess?: (msg: string) => void;
  onError?: (err: string) => void;
}): Promise<boolean> {
  const { url, onSuccess, onError } = params;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      logPlatformEvent('share');
      onSuccess?.('Link copied to clipboard!');
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined') {
      const textarea = document.createElement('textarea');
      textarea.value = url;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      logPlatformEvent('share');
      onSuccess?.('Link copied to clipboard!');
      return true;
    }
  } catch {
    // Ignore
  }
  onError?.('Unable to copy link.');
  return false;
}

export async function nativeShareAction(params: ShareParams & { url: string }): Promise<boolean> {
  const { title, text, url, onSuccess, onError } = params;
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      logPlatformEvent('share');
      onSuccess?.('Shared successfully!');
      return true;
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return false;
      }
    }
  }
  return copyShareLinkAction({ url, onSuccess, onError });
}

/**
 * Opens the customized RADA PULSE share card modal when mounted,
 * or falls back cleanly to native share / clipboard copy.
 */
export async function shareContent(params: ShareParams): Promise<boolean> {
  const resolvedUrl = params.url || (typeof window !== 'undefined' ? window.location.href : 'https://radapulse.app');
  if (shareCardHandler) {
    shareCardHandler({ ...params, url: resolvedUrl });
    return true;
  }
  return nativeShareAction({ ...params, url: resolvedUrl });
}

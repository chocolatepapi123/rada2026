import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Play, Pause, Volume2, VolumeX, Maximize2, AlertCircle, RotateCcw, X } from 'lucide-react';
import { formatMediaDuration } from '../utils/mediaUtils.ts';

interface VideoMessagePlayerProps {
  videoUrl: string;
  isLoading?: boolean;
  onRefreshUrl?: () => Promise<boolean | void> | void;
  isCircular?: boolean;
  videoDuration?: number;
  isMyMessage?: boolean;
  isSelectMode?: boolean;
  time?: string;
  replyTo?: {
    sender: string;
    text: string;
  };
}

export const VideoMessagePlayer: React.FC<VideoMessagePlayerProps> = ({
  videoUrl,
  isLoading = false,
  onRefreshUrl,
  isCircular = false,
  videoDuration = 6,
  isMyMessage: _isMyMessage = false,
  isSelectMode = false,
  time,
  replyTo
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(videoDuration);
  const [isMuted, setIsMuted] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [showFullModal, setShowFullModal] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const modalVideoRef = useRef<HTMLVideoElement | null>(null);
  const autoRetryCountRef = useRef(0);

  useEffect(() => {
    if (videoDuration && videoDuration > 0) {
      setDuration(videoDuration);
    }
  }, [videoDuration]);

  useEffect(() => {
    setHasError(false);
    setIsPlaying(false);
    setCurrentTime(0);
    if (videoRef.current && videoUrl) {
      videoRef.current.load();
    }
  }, [videoUrl]);

  useEffect(() => {
    if (!showFullModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowFullModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showFullModal]);

  const handleTimeUpdate = () => {
    if (videoRef.current) {
      setCurrentTime(videoRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (videoRef.current && !isNaN(videoRef.current.duration) && isFinite(videoRef.current.duration)) {
      setDuration(Math.max(1, Math.round(videoRef.current.duration)));
    }
    autoRetryCountRef.current = 0;
    setHasError(false);
  };

  const handleEnded = () => {
    setIsPlaying(false);
    setCurrentTime(0);
  };

  const handleError = () => {
    if (!videoUrl) return;
    if (onRefreshUrl && autoRetryCountRef.current < 1) {
      autoRetryCountRef.current = 1;
      Promise.resolve(onRefreshUrl()).then((refreshed) => {
        if (refreshed === false) {
          setHasError(true);
          setIsPlaying(false);
        }
      }).catch(() => {
        setHasError(true);
        setIsPlaying(false);
      });
      return;
    }
    setHasError(true);
    setIsPlaying(false);
  };

  const handleRetry = async () => {
    setHasError(false);
    if (onRefreshUrl) {
      autoRetryCountRef.current = 1;
      try {
        const refreshed = await onRefreshUrl();
        if (refreshed === false) {
          setHasError(true);
        }
      } catch {
        setHasError(true);
      }
      return;
    }
    if (videoRef.current && videoUrl) {
      videoRef.current.load();
      videoRef.current.play()
        .then(() => setIsPlaying(true))
        .catch(() => setHasError(true));
    }
  };

  const handleToggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (videoRef.current) {
      const newMuted = !isMuted;
      videoRef.current.muted = newMuted;
      setIsMuted(newMuted);
    }
  };

  const handleOpenFullscreen = (e: React.MouseEvent) => {
    if (isSelectMode) return;
    e.stopPropagation();
    setShowFullModal(true);
  };

  const requestNativeFullscreen = (e: React.MouseEvent) => {
    e.stopPropagation();
    const vid = modalVideoRef.current as (HTMLVideoElement & {
      webkitEnterFullscreen?: () => void;
      webkitRequestFullscreen?: () => Promise<void> | void;
    }) | null;
    if (!vid) return;
    try {
      if (typeof vid.requestFullscreen === 'function') {
        void vid.requestFullscreen();
      } else if (typeof vid.webkitRequestFullscreen === 'function') {
        void vid.webkitRequestFullscreen();
      } else if (typeof vid.webkitEnterFullscreen === 'function') {
        vid.webkitEnterFullscreen();
      }
    } catch {
      /* ignore if blocked by browser */
    }
  };

  // Full-screen viewer ported to document.body so parent transforms/scroll containers never clip it
  const fullModalContent = showFullModal ? (
    <div
      className="fixed inset-0 z-[300] bg-black/95 flex items-center justify-center p-3 sm:p-6"
      onClick={(e) => {
        e.stopPropagation();
        setShowFullModal(false);
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Video fullscreen viewer"
    >
      <div
        className="absolute top-4 left-4 right-4 flex items-center justify-between z-20 pointer-events-none"
        style={{ marginTop: 'env(safe-area-inset-top, 0px)' }}
      >
        {!isCircular ? (
          <button
            type="button"
            onClick={requestNativeFullscreen}
            className="pointer-events-auto h-10 px-3 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center gap-1.5 text-xs font-extrabold backdrop-blur-xs transition cursor-pointer"
            aria-label="Device fullscreen"
            title="Device fullscreen"
          >
            <Maximize2 className="w-4 h-4" />
            <span>Fullscreen</span>
          </button>
        ) : <span />}
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setShowFullModal(false); }}
          className="pointer-events-auto w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center backdrop-blur-xs transition cursor-pointer"
          aria-label="Close video"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
      <video
        ref={modalVideoRef}
        src={videoUrl}
        controls
        autoPlay
        playsInline
        onError={handleError}
        onClick={(e) => e.stopPropagation()}
        className={isCircular
          ? 'rounded-full object-cover border-4 border-[#E0533C] bg-black w-[min(85vw,420px)] h-[min(85vw,420px)] shadow-2xl'
          : 'w-full h-full max-w-[96vw] max-h-[84dvh] object-contain bg-black rounded-2xl shadow-2xl'}
      />
    </div>
  ) : null;

  const fullModal =
    fullModalContent && typeof document !== 'undefined'
      ? createPortal(fullModalContent, document.body)
      : fullModalContent;

  // Circular video progress calculations
  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  if (!videoUrl && isLoading) {
    return (
      <div className="flex flex-col items-center">
        {isCircular ? (
          <div className="w-36 h-36 sm:w-40 sm:h-40 rounded-full border-4 border-[#E0533C]/40 bg-slate-900/70 animate-pulse flex items-center justify-center">
            <Play className="w-6 h-6 text-white/50 ml-0.5" />
          </div>
        ) : (
          <div className="w-[290px] sm:w-[325px] max-w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-900/70 aspect-video animate-pulse flex items-center justify-center">
            <Play className="w-7 h-7 text-white/50 ml-0.5" />
          </div>
        )}
        {time && <span className="text-[9px] opacity-70 mt-1">{time}</span>}
      </div>
    );
  }

  if (hasError || !videoUrl) {
    return (
      <div className="flex flex-col items-center">
        {replyTo && (
          <div className="p-1.5 bg-black/20 rounded-lg text-[10px] border-l-2 border-white/60 mb-1 max-w-[260px]">
            <span className="font-bold opacity-80 block">{replyTo.sender}</span>
            <p className="truncate opacity-75">{replyTo.text}</p>
          </div>
        )}
        <div className="p-3 bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 rounded-2xl max-w-[260px] text-xs space-y-2 text-slate-800 dark:text-slate-200">
          <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="font-bold text-[11px]">Video message unavailable</span>
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400">
            Unable to stream this media attachment.
          </p>
          <button
            type="button"
            onClick={handleRetry}
            className="w-full py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-[10px] font-bold flex items-center justify-center gap-1.5 shadow-xs transition"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Retry Loading</span>
          </button>
        </div>
        {time && <span className="text-[9px] opacity-70 mt-1">{time}</span>}
      </div>
    );
  }

  /* 1. Circular Video Note */
  if (isCircular) {
    return (
      <div className="relative flex flex-col items-center">
        {replyTo && (
          <div className="p-1.5 bg-black/20 rounded-lg text-[10px] border-l-2 border-white/60 mb-1 max-w-[220px]">
            <span className="font-bold opacity-80 block">{replyTo.sender}</span>
            <p className="truncate opacity-75">{replyTo.text}</p>
          </div>
        )}

        <div
          onClick={handleOpenFullscreen}
          className="relative w-36 h-36 sm:w-40 sm:h-40 rounded-full overflow-hidden border-4 border-[#E0533C] dark:border-[#D17A68] shadow-xl bg-black group select-none cursor-pointer"
          title="Open video"
        >
          <video
            ref={videoRef}
            src={videoUrl}
            playsInline
            muted={isMuted}
            preload="metadata"
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onEnded={handleEnded}
            onError={handleError}
            className="w-full h-full object-cover pointer-events-none"
          />

          <svg className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none" viewBox="0 0 100 100">
            <circle
              cx="50"
              cy="50"
              r="46"
              fill="none"
              stroke="#E0533C"
              strokeWidth="4"
              strokeDasharray="289.02"
              strokeDashoffset={289.02 * (1 - progressRatio)}
              className="transition-all duration-150"
            />
          </svg>

          <div className={`absolute inset-0 bg-black/35 flex items-center justify-center transition-opacity duration-200 ${
            isPlaying ? 'opacity-0 group-hover:opacity-100' : 'opacity-100'
          }`}>
            <div className="w-10 h-10 rounded-full bg-[#E0533C]/90 dark:bg-[#A94F3E]/90 text-white flex items-center justify-center shadow-lg">
              {isPlaying ? (
                <Pause className="w-5 h-5" />
              ) : (
                <Play className="w-5 h-5 ml-0.5" />
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleToggleMute}
            className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/90 transition shadow-xs z-10"
            title={isMuted ? 'Unmute' : 'Mute'}
          >
            {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={handleOpenFullscreen}
            className="absolute top-2 left-2 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/90 transition shadow-xs z-10"
            title="Open Fullscreen"
          >
            <Maximize2 className="w-3 h-3" />
          </button>

          <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 bg-black/70 backdrop-blur-xs text-white text-[9px] font-mono font-bold px-2 py-0.5 rounded-full shadow pointer-events-none">
            {isPlaying
              ? `${formatMediaDuration(currentTime)} / ${formatMediaDuration(duration)}`
              : formatMediaDuration(duration)}
          </div>
        </div>

        {time && <span className="text-[9px] opacity-70 mt-1">{time}</span>}

        {fullModal}
      </div>
    );
  }

  /* 2. Rectangular Video Message Card (slightly larger + reliable fullscreen portal) */
  return (
    <div className="space-y-1.5 w-[290px] sm:w-[325px] max-w-full">
      {replyTo && (
        <div className="p-1.5 bg-black/20 rounded-lg text-[10px] border-l-2 border-white/60 mb-1">
          <span className="font-bold opacity-80 block">{replyTo.sender}</span>
          <p className="truncate opacity-75">{replyTo.text}</p>
        </div>
      )}

      <div
        onClick={handleOpenFullscreen}
        className="relative rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-black shadow-md aspect-video group cursor-pointer"
        title="Open video fullscreen"
      >
        <video
          ref={videoRef}
          src={videoUrl}
          playsInline
          preload="metadata"
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onEnded={handleEnded}
          onError={handleError}
          className="w-full h-full object-cover pointer-events-none"
        />
        <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/15 transition">
          <div className="w-12 h-12 rounded-full bg-[#E0533C]/90 text-white flex items-center justify-center shadow-lg group-hover:scale-105 transition">
            <Play className="w-6 h-6 ml-0.5" />
          </div>
        </div>
        <button
          type="button"
          onClick={handleOpenFullscreen}
          className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/65 hover:bg-black/85 text-white flex items-center justify-center shadow-xs z-10 cursor-pointer transition"
          title="Fullscreen"
          aria-label="Open video fullscreen"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
        <div className="absolute bottom-1.5 right-2 bg-black/70 text-white text-[9px] font-mono font-bold px-2 py-0.5 rounded-full">
          {formatMediaDuration(duration)}
        </div>
      </div>
      {fullModal}

      {time && (
        <span className="text-[9px] opacity-70 block text-right">
          {time}
        </span>
      )}
    </div>
  );
};

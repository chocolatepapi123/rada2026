import React, { Component, useCallback, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import {
  BRAND_LOGO_ORANGE,
  BRAND_LOGO_TRANSPARENT,
  BRAND_NAME,
  BRAND_ORANGE,
} from '../lib/brand.ts';
import {
  STARTUP_STAGE_LABELS,
  getStartupDiagnostics,
  loadAppModule,
  markStageCompleted,
  markStageStarted,
  recordStartupFailure,
  sanitizeStartupError,
  type AppModuleShape,
  type StartupDiagnostics,
  type StartupStage,
} from '../lib/startupBoot.ts';

export const BootLoadingScreen: React.FC<{ attempt?: number }> = ({ attempt = 1 }) => (
  <div
    role="status"
    aria-live="polite"
    aria-label={`Starting ${BRAND_NAME}`}
    data-rada-boot-ui="loading"
    className="fixed inset-0 z-[9999] flex flex-col items-center justify-center select-none overflow-hidden"
    style={{ background: BRAND_ORANGE }}
  >
    <div className="flex flex-col items-center justify-center px-6">
      <img
        src={BRAND_LOGO_ORANGE}
        alt={BRAND_NAME}
        draggable={false}
        className="block h-auto rounded-[12%]"
        style={{ width: 340, maxWidth: '84vw' }}
      />
    </div>
    <p
      className="fixed bottom-12 left-0 right-0 text-center text-[13px] font-semibold text-white/85 px-6"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      {attempt > 1 ? `Retrying ${BRAND_NAME} startup…` : `Starting ${BRAND_NAME}…`}
    </p>
  </div>
);

export interface StartupErrorScreenProps {
  stage: StartupStage;
  error: unknown;
  attempts?: number;
  onRetry: () => void;
  onReload?: () => void;
}

export const StartupErrorScreen: React.FC<StartupErrorScreenProps> = ({
  stage,
  error,
  attempts = 1,
  onRetry,
  onReload,
}) => {
  const cleanMessage = sanitizeStartupError(error);
  const stageLabel = STARTUP_STAGE_LABELS[stage];
  const handleReload = onReload || (() => window.location.reload());

  return (
    <div
      role="alert"
      data-rada-boot-ui="error"
      data-rada-failed-stage={stage}
      className="min-h-screen bg-[#FDFBF7] dark:bg-[#121113] text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center p-6 text-center select-none"
    >
      <div className="w-full max-w-sm bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xl space-y-4">
        <div className="px-4 py-2 rounded-2xl dark:bg-white/95 inline-flex items-center justify-center mx-auto">
          <img
            src={BRAND_LOGO_TRANSPARENT}
            alt={BRAND_NAME}
            className="h-10 w-auto object-contain block"
            draggable={false}
          />
        </div>

        <div className="space-y-1.5">
          <h1 className="text-lg font-black text-slate-900 dark:text-slate-100">
            {BRAND_NAME} could not start
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {cleanMessage}
          </p>
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 px-3 py-2 text-[11px] font-bold text-slate-500 dark:text-slate-400">
          Stage: {stageLabel} ({stage}){attempts > 1 ? ` · Attempt ${attempts}` : ''}
        </div>

        <div className="pt-1 flex flex-col gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="w-full py-3 px-4 text-white font-extrabold rounded-2xl text-xs transition-all shadow-md cursor-pointer active:scale-95"
            style={{ background: BRAND_ORANGE }}
          >
            Retry
          </button>
          <button
            type="button"
            onClick={handleReload}
            className="w-full py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-semibold rounded-2xl text-xs transition cursor-pointer"
          >
            Reload Page
          </button>
        </div>
      </div>
    </div>
  );
};

interface AppRenderErrorBoundaryProps {
  children: ReactNode;
  diagnostics?: StartupDiagnostics;
  onRetry: () => void;
  onReportError?: (error: Error, info: ErrorInfo) => void;
}

interface AppRenderErrorBoundaryState {
  error: Error | null;
}

export class AppRenderErrorBoundary extends Component<
  AppRenderErrorBoundaryProps,
  AppRenderErrorBoundaryState
> {
  public state: AppRenderErrorBoundaryState = { error: null };

  public static getDerivedStateFromError(error: Error): AppRenderErrorBoundaryState {
    return { error };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    recordStartupFailure('app_render', error, this.props.diagnostics ?? getStartupDiagnostics());
    try {
      this.props.onReportError?.(error, info);
    } catch {
      // Never let monitoring failure disrupt the fallback error screen
    }
  }

  public render() {
    if (this.state.error) {
      const diag = this.props.diagnostics ?? getStartupDiagnostics();
      return (
        <StartupErrorScreen
          stage="app_render"
          error={this.state.error}
          attempts={diag.attempts}
          onRetry={() => {
            this.setState({ error: null });
            this.props.onRetry();
          }}
        />
      );
    }
    return this.props.children;
  }
}

export interface StartupShellProps {
  loadApp?: () => Promise<AppModuleShape>;
  diagnostics?: StartupDiagnostics;
  importTimeoutMs?: number;
  onAfterMount?: () => void;
  onRetryReload?: () => void;
}

const defaultAppLoader = (): Promise<AppModuleShape> => import('../App.tsx');

export const StartupShell: React.FC<StartupShellProps> = ({
  loadApp = defaultAppLoader,
  diagnostics,
  importTimeoutMs,
  onAfterMount,
  onRetryReload,
}) => {
  const diag = diagnostics ?? getStartupDiagnostics();
  const [attempt, setAttempt] = useState(1);
  const [LoadedApp, setLoadedApp] = useState<React.ComponentType<any> | null>(null);
  const [importError, setImportError] = useState<unknown>(null);
  const mountedReportedRef = useRef(false);

  useEffect(() => {
    if (!mountedReportedRef.current) {
      mountedReportedRef.current = true;
      markStageStarted('react_mount', diag);
      markStageCompleted('react_mount', diag);
      try {
        onAfterMount?.();
      } catch {
        // Non-fatal post-mount hook failures must never stop App import
      }
    }
  }, [diag, onAfterMount]);

  useEffect(() => {
    let active = true;
    setImportError(null);

    loadAppModule(loadApp, { timeoutMs: importTimeoutMs, diagnostics: diag })
      .then((mod) => {
        if (!active) return;
        markStageStarted('app_render', diag);
        setLoadedApp(() => mod.default);
      })
      .catch((err) => {
        if (!active) return;
        setImportError(err);
      });

    return () => {
      active = false;
    };
  }, [attempt, loadApp, importTimeoutMs, diag]);

  const handleRetry = useCallback(() => {
    setLoadedApp(null);
    setImportError(null);
    setAttempt((n) => n + 1);
  }, []);

  if (importError) {
    return (
      <StartupErrorScreen
        stage="app_import"
        error={importError}
        attempts={attempt}
        onRetry={handleRetry}
        onReload={onRetryReload}
      />
    );
  }

  if (!LoadedApp) {
    return <BootLoadingScreen attempt={attempt} />;
  }

  return (
    <AppRenderErrorBoundary
      diagnostics={diag}
      onRetry={handleRetry}
      onReportError={(error, info) => {
        import('../lib/monitoring.ts')
          .then((m) => m.reportError('react', error, info?.componentStack?.split('\n').slice(0, 6).join('\n')))
          .catch(() => {});
      }}
    >
      <AppReadyMarker diagnostics={diag} />
      <LoadedApp />
    </AppRenderErrorBoundary>
  );
};

const AppReadyMarker: React.FC<{ diagnostics: StartupDiagnostics }> = ({ diagnostics }) => {
  useEffect(() => {
    markStageCompleted('app_render', diagnostics);
  }, [diagnostics]);
  return null;
};

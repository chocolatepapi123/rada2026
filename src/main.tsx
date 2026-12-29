import React from 'react';
import ReactDOM from 'react-dom/client';
import { StartupShell } from './components/StartupShell.tsx';
import {
  getStartupDiagnostics,
  markStageCompleted,
  markStageStarted,
  renderFatalDomFallback,
  runSafeStartupEffects,
} from './lib/startupBoot.ts';
import './index.css';

const diagnostics = getStartupDiagnostics();
markStageStarted('entry_execution', diagnostics);

// Guard against transient background/wake-up network blips and ResizeObserver errors
try {
  window.addEventListener('error', (e) => {
    if (!e.message || e.message.includes('ResizeObserver') || e.message.includes('Script error')) {
      return;
    }
    console.warn('[RADA Runtime Error]', e.error || e.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = (reason?.message || String(reason || '')).toLowerCase();
    // Mobile browsers discard network connections after 3+ minutes in background.
    // Suppress abort/fetch errors so they don't tear down the JS context on wake-up.
    if (
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('aborterror') ||
      msg.includes('load failed') ||
      msg.includes('dynamically imported module')
    ) {
      event.preventDefault();
      console.warn('[RADA Resumed from Background - Network Reconnected]:', msg);
    }
  });
} catch {
  // Ignore listener registration errors in restricted contexts
}

async function clearPrivateServiceWorkerCaches() {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const target = navigator.serviceWorker.controller || reg?.active;
      target?.postMessage({ type: 'RADAA_CLEAR_PRIVATE_CACHES' });
    }
  } catch {}
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.endsWith('-runtime')).map((k) => caches.delete(k)));
    }
  } catch {}
}

try {
  window.addEventListener('rada:clear-sw-cache', () => {
    void clearPrivateServiceWorkerCaches();
  });

  // Offline shell, push & PWA notifications (sw.js bypasses Vite dev URLs automatically)
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((registration) => {
          registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                installing.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          });
        })
        .catch((err) => console.warn('[RADA] Service worker failed:', err));
    });
  }
} catch {
  // Ignore service worker registration setup failures
}

markStageCompleted('entry_execution', diagnostics);

function runPostMountEffects() {
  void runSafeStartupEffects(
    [
      {
        name: 'monitoring',
        run: () => import('./lib/monitoring.ts').then((m) => m.initMonitoring()),
      },
      {
        name: 'image_optimizer',
        run: () => import('./lib/imageOptimizer.ts').then((m) => m.startImageOptimizer()),
      },
      {
        name: 'platform_analytics',
        run: () => import('./lib/platformAnalytics.ts').then((m) => m.logPlatformEvent('app_open')),
      },
      {
        name: 'pwa_install',
        run: () => import('./lib/pwaInstall.ts').then((m) => m.initPWAInstall()),
      },
    ],
    diagnostics
  );
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  renderFatalDomFallback(
    document.body,
    'entry_execution',
    new Error('Root container element (#root) was not found in index.html.')
  );
} else {
  markStageStarted('react_mount', diagnostics);
  try {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <StartupShell diagnostics={diagnostics} onAfterMount={runPostMountEffects} />
      </React.StrictMode>
    );
  } catch (err) {
    renderFatalDomFallback(rootEl, 'react_mount', err);
  }
}

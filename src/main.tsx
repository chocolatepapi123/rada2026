import React from 'react';
import ReactDOM from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initMonitoring } from './lib/monitoring.ts';
import { logPlatformEvent } from './lib/platformAnalytics.ts';
import { startImageOptimizer } from './lib/imageOptimizer.ts';
import './lib/pwaInstall.ts';
import './index.css';

initMonitoring();
startImageOptimizer();
logPlatformEvent('app_open');

// Guard against transient background/wake-up network blips and ResizeObserver errors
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

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Low-RAM phones skip transform/layout animations entirely; everyone else follows their OS setting. */}
    <MotionConfig reducedMotion={document.documentElement.classList.contains('low-end') ? 'always' : 'user'}>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </MotionConfig>
  </React.StrictMode>
);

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



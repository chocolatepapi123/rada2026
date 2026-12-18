import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createStartupDiagnostics,
  loadAppModule,
  markStageCompleted,
  markStageStarted,
  renderFatalDomFallback,
  runSafeStartupEffects,
  sanitizeStartupError,
} from '../src/lib/startupBoot.ts';
import {
  AppRenderErrorBoundary,
  BootLoadingScreen,
  StartupErrorScreen,
  StartupShell,
} from '../src/components/StartupShell.tsx';
import { initMonitoring } from '../src/lib/monitoring.ts';
import { logPlatformEvent } from '../src/lib/platformAnalytics.ts';
import { startImageOptimizer } from '../src/lib/imageOptimizer.ts';

test('StartupShell renders minimal boot loading UI immediately before App.tsx is loaded', () => {
  const html = renderToStaticMarkup(
    React.createElement(StartupShell, {
      loadApp: () => new Promise(() => {}),
      diagnostics: createStartupDiagnostics(),
    })
  );

  assert.match(html, /data-rada-boot-ui="loading"/);
  assert.match(html, /Starting RADAA/);
  assert.match(html, /radaa-logo-orange\.png/);

  const bootHtml = renderToStaticMarkup(React.createElement(BootLoadingScreen, { attempt: 2 }));
  assert.match(bootHtml, /Retrying RADAA startup/);
});

test('loadAppModule catches async rejections, sync throws, timeouts, and invalid exports while tracking app_import diagnostics', async () => {
  // 1. Async module fetch/evaluation rejection
  const d1 = createStartupDiagnostics();
  await assert.rejects(
    () => loadAppModule(() => Promise.reject(new Error('Failed to fetch dynamically imported module: https://radaa.app/assets/index.js?token=secret123')), { diagnostics: d1 }),
    /Failed to fetch/
  );
  assert.equal(d1.failedStage, 'app_import');
  assert.equal(d1.attempts, 1);
  assert.equal(d1.completedStages.includes('app_import'), false);
  assert.match(d1.errorMessage || '', /required application file failed to load/i);

  // 2. Synchronous throw inside loader
  const d2 = createStartupDiagnostics();
  await assert.rejects(
    () =>
      loadAppModule(() => {
        throw new SyntaxError('Unexpected token <');
      }, { diagnostics: d2 }),
    /Unexpected token/
  );
  assert.equal(d2.failedStage, 'app_import');
  assert.match(d2.errorMessage || '', /Unexpected token/);

  // 3. Stalled import hits timeout rather than hanging forever on static splash
  const d3 = createStartupDiagnostics();
  await assert.rejects(
    () => loadAppModule(() => new Promise(() => {}), { timeoutMs: 15, diagnostics: d3 }),
    /timed out/
  );
  assert.equal(d3.failedStage, 'app_import');
  assert.match(d3.errorMessage || '', /timed out/i);

  // 4. Module without valid default React component fails safely
  const d4 = createStartupDiagnostics();
  await assert.rejects(
    () => loadAppModule(async () => ({ default: null as unknown as React.ComponentType }), { diagnostics: d4 }),
    /valid root component/
  );
  assert.equal(d4.failedStage, 'app_import');

  // 5. Retry succeeds and clears previous app_import failure
  const MockApp: React.FC = () => React.createElement('div', null, 'OK');
  const mod = await loadAppModule(async () => ({ default: MockApp }), { diagnostics: d4 });
  assert.equal(mod.default, MockApp);
  assert.equal(d4.failedStage, null);
  assert.equal(d4.errorMessage, null);
  assert.equal(d4.attempts, 2);
  assert.equal(d4.completedStages.includes('app_import'), true);
});

test('StartupErrorScreen displays sanitized error, diagnostic stage, and Retry controls', () => {
  const dirtyError = new Error(
    'Boot failed Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig at /Users/dev/rada2026/src/App.tsx?apikey=secret#hash\n    at eval (index.js:1:1)'
  );
  const clean = sanitizeStartupError(dirtyError);
  assert.equal(clean.includes('eyJhbGci'), false);
  assert.equal(clean.includes('secret'), false);
  assert.equal(clean.includes('/Users/dev'), false);
  assert.equal(clean.includes('\n'), false);

  const html = renderToStaticMarkup(
    React.createElement(StartupErrorScreen, {
      stage: 'app_import',
      error: dirtyError,
      attempts: 2,
      onRetry: () => {},
    })
  );

  assert.match(html, /data-rada-boot-ui="error"/);
  assert.match(html, /data-rada-failed-stage="app_import"/);
  assert.match(html, /RADAA could not start/);
  assert.match(html, /Stage: App Module Import \(app_import\) · Attempt 2/);
  assert.match(html, />Retry</);
  assert.match(html, />Reload Page</);
  assert.equal(html.includes('eyJhbGci'), false);
});

test('AppRenderErrorBoundary records app_render failures and survives throwing error reporters', () => {
  const diag = createStartupDiagnostics();
  markStageStarted('entry_execution', diag);
  markStageCompleted('entry_execution', diag);
  markStageStarted('react_mount', diag);
  markStageCompleted('react_mount', diag);
  markStageStarted('app_import', diag);
  markStageCompleted('app_import', diag);
  markStageStarted('app_render', diag);

  const boundary = new AppRenderErrorBoundary({
    children: null,
    diagnostics: diag,
    onRetry: () => {},
    onReportError: () => {
      throw new Error('monitoring reporter crashed');
    },
  });

  const derived = AppRenderErrorBoundary.getDerivedStateFromError(new Error('App render boom'));
  assert.equal(derived.error?.message, 'App render boom');
  boundary.componentDidCatch(derived.error!, { componentStack: '\n    at App' });

  assert.equal(diag.failedStage, 'app_render');
  assert.equal(diag.errorMessage, 'App render boom');

  (boundary as any).state = derived;
  const renderedHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
  assert.match(renderedHtml, /data-rada-failed-stage="app_render"/);
  assert.match(renderedHtml, /Stage: App Render \(app_render\)/);
  assert.match(renderedHtml, />Retry</);
});

test('monitoring, analytics, and image optimizer failures never prevent startup or throw', async () => {
  const diag = createStartupDiagnostics();

  await runSafeStartupEffects(
    [
      {
        name: 'monitoring',
        run: () => {
          throw new Error('monitoring broken');
        },
      },
      {
        name: 'image_optimizer',
        run: () => Promise.reject(new Error('MutationObserver unavailable')),
      },
      {
        name: 'platform_analytics',
        run: () => {
          throw new Error('analytics rpc failed');
        },
      },
    ],
    diag
  );

  assert.equal(diag.failedStage, null);
  assert.equal(diag.nonFatalWarnings.length, 3);
  assert.deepEqual(
    diag.nonFatalWarnings.map((w) => w.name).sort(),
    ['image_optimizer', 'monitoring', 'platform_analytics']
  );

  // Calling the hardened helpers directly in a hostile global environment must never throw
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    addEventListener: () => {
      throw new Error('blocked addEventListener');
    },
  };
  try {
    assert.doesNotThrow(() => initMonitoring());
    assert.doesNotThrow(() => logPlatformEvent('app_open'));
    assert.doesNotThrow(() => startImageOptimizer());
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }

  // Fatal DOM fallback handles missing container safely without throwing
  assert.doesNotThrow(() => renderFatalDomFallback(null, 'react_mount', new Error('createRoot failed')));
});

test('main.tsx and StartupShell.tsx preserve boot-safe architecture and existing protections', () => {
  const mainSrc = readFileSync(join(process.cwd(), 'src/main.tsx'), 'utf8');
  const shellSrc = readFileSync(join(process.cwd(), 'src/components/StartupShell.tsx'), 'utf8');

  // main.tsx must never statically import App.tsx or heavy side-effect modules before React mounts
  assert.doesNotMatch(mainSrc, /import\s+App\s+from\s+['"]\.\/App/);
  assert.doesNotMatch(mainSrc, /^import\s+.*['"]\.\/lib\/(monitoring|platformAnalytics|imageOptimizer|pwaInstall|supabase)/m);
  assert.match(mainSrc, /ReactDOM\.createRoot\(rootEl\)\.render/);
  assert.match(mainSrc, /<StartupShell/);
  assert.match(mainSrc, /runSafeStartupEffects/);
  assert.match(mainSrc, /renderFatalDomFallback/);

  // Preserves PWA service worker registration and private cache clear
  assert.match(mainSrc, /navigator\.serviceWorker\s*\n?\s*\.register\('\/sw\.js'\)/);
  assert.match(mainSrc, /rada:clear-sw-cache/);

  // StartupShell dynamically imports App.tsx and provides guarded fallback UI
  assert.match(shellSrc, /import\(['"]\.\.\/App\.tsx['"]\)/);
  assert.match(shellSrc, /BootLoadingScreen/);
  assert.match(shellSrc, /StartupErrorScreen/);
  assert.match(shellSrc, /AppRenderErrorBoundary/);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  _setAppEnvForTest,
  assertNotStagingProductionWrite,
  getAppEnv,
  isProductionEnv,
  isStagingEnv,
  isStagingId,
  makeStagingId,
  parseAppEnv,
  StagingSafetyError,
} from '../src/lib/appEnv.ts';
import {
  _resetStagingStoreForTest,
  countStagedRecords,
  emptyStagingDocument,
  loadStagingStore,
  overlayAsks,
  overlayEvents,
  overlayOutings,
  overlaySpots,
  overlayYnmCollections,
  parseStagingImportJson,
  serializeStagingExport,
  stageDeleteRecord,
  stageDiscardRecord,
  stageMediaFile,
  stageSetYnmDayState,
  stageUpsertRecord,
  StagingStoreError,
} from '../src/lib/stagingStore.ts';
import { handleStagingContentRequest, type StagingFunctionEnv } from '../netlify/functions/staging-content.ts';

function jsonRes(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeBaseEnv(overrides: Partial<StagingFunctionEnv> = {}): StagingFunctionEnv {
  return {
    APP_ENV: 'staging',
    STAGING_GITHUB_TOKEN: 'ghp_test_token_not_real',
    STAGING_GITHUB_REPO: 'chocolatepapi123/rada2026',
    STAGING_GITHUB_BRANCH: 'development',
    STAGING_SUPABASE_URL: 'https://example.supabase.co',
    STAGING_SUPABASE_ANON_KEY: 'anon-test-key',
    STAGING_ADMIN_EMAILS: 'admin@radaa.app',
    STAGING_ALLOWED_ORIGINS: 'https://staging--radaa.netlify.app',
    ...overrides,
  };
}

function makeAdminFetchMock(opts: {
  initialSha?: string | null;
  initialContent?: unknown;
  putStatus?: number;
  userStatus?: number;
  userEmail?: string;
  profileRole?: string;
  mediaStatus?: number;
}) {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  const encoded = btoa(JSON.stringify(opts.initialContent ?? emptyStagingDocument()));

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url.includes('/auth/v1/user')) {
      if ((opts.userStatus ?? 200) !== 200) return jsonRes(opts.userStatus ?? 401, { error: 'invalid' });
      return jsonRes(200, { id: 'user-1', email: opts.userEmail ?? 'admin@radaa.app' });
    }
    if (url.includes('/rest/v1/profiles')) {
      return jsonRes(200, [{ role: opts.profileRole ?? 'user' }]);
    }
    if (url.includes('/contents/staging-content/media/')) {
      if ((opts.mediaStatus ?? 201) >= 400) return jsonRes(opts.mediaStatus ?? 500, { message: 'fail' });
      return jsonRes(201, {
        content: {
          sha: 'media-sha-1',
          download_url: 'https://raw.githubusercontent.com/chocolatepapi123/rada2026/development/staging-content/media/test.png',
        },
      });
    }
    if (url.includes('/contents/staging-content/content.json')) {
      if (method === 'GET') {
        if (opts.initialSha === null) return jsonRes(404, { message: 'Not Found' });
        return jsonRes(200, { sha: opts.initialSha ?? 'sha-100', content: encoded });
      }
      if (method === 'PUT') {
        if ((opts.putStatus ?? 200) === 409) return jsonRes(409, { message: 'conflict' });
        if ((opts.putStatus ?? 200) >= 400) return jsonRes(opts.putStatus ?? 500, { message: 'error' });
        return jsonRes(200, {
          content: { sha: 'sha-101' },
          commit: { sha: 'commit-xyz' },
        });
      }
    }
    return jsonRes(404, { message: 'Unhandled mock URL' });
  }) as typeof fetch;

  return { mockFetch, calls };
}

test('explicit environment separation fails safely for missing or unrecognized values', () => {
  assert.equal(parseAppEnv('staging'), 'staging');
  assert.equal(parseAppEnv(' STAGING '), 'staging');
  assert.equal(parseAppEnv('production'), 'production');
  assert.equal(parseAppEnv(''), 'unknown');
  assert.equal(parseAppEnv(undefined), 'unknown');
  assert.equal(parseAppEnv('preview'), 'unknown');
  assert.equal(parseAppEnv('development'), 'unknown');

  _setAppEnvForTest('unknown');
  assert.equal(getAppEnv(), 'unknown');
  assert.equal(isStagingEnv(), false);
  assert.equal(isProductionEnv(), false);

  _setAppEnvForTest('production');
  assert.equal(isStagingEnv(), false);
  assert.equal(isProductionEnv(), true);
  assert.doesNotThrow(() => assertNotStagingProductionWrite('upsertListing'));

  _setAppEnvForTest('staging');
  assert.equal(isStagingEnv(), true);
  assert.equal(isProductionEnv(), false);
  assert.throws(() => assertNotStagingProductionWrite('upsertListing'), StagingSafetyError);

  _setAppEnvForTest(null);
});

test('staging IDs are prefixed and collision-free', () => {
  const a = makeStagingId('spots', 'Kilimani Roastery');
  const b = makeStagingId('spots', 'Kilimani Roastery');
  assert.equal(isStagingId(a), true);
  assert.equal(isStagingId(b), true);
  assert.notEqual(a, b);
  assert.equal(isStagingId('12345'), false);
  assert.equal(isStagingId(12345), false);
});

test('pure overlays apply new, edited, and deleted tombstones without mutating production arrays', () => {
  const prodSpots = [
    { id: 'sp-1', title: 'Prod Spot 1', category: 'Cafes' },
    { id: 'sp-2', title: 'Prod Spot 2', category: 'Bars' },
  ];
  const doc = emptyStagingDocument();
  doc.spots['stg-spot-new'] = {
    id: 'stg-spot-new',
    type: 'spots',
    status: 'new',
    updatedAt: '2026-12-15T10:00:00Z',
    data: { id: 'stg-spot-new', title: 'Staged New Spot', category: 'Cafes' },
  };
  doc.spots['sp-1'] = {
    id: 'sp-1',
    type: 'spots',
    status: 'edited',
    updatedAt: '2026-12-15T10:05:00Z',
    data: { id: 'sp-1', title: 'Prod Spot 1 (Staging Edit)', category: 'Cafes' },
  };
  doc.spots['sp-2'] = {
    id: 'sp-2',
    type: 'spots',
    status: 'deleted',
    updatedAt: '2026-12-15T10:10:00Z',
    data: { id: 'sp-2', title: 'Prod Spot 2' },
  };

  const overlaid = overlaySpots(prodSpots, doc);
  assert.equal(overlaid.length, 2);
  assert.equal(overlaid[0].title, 'Staged New Spot');
  assert.equal(overlaid[1].title, 'Prod Spot 1 (Staging Edit)');
  // Production source array stays completely untouched
  assert.equal(prodSpots.length, 2);
  assert.equal(prodSpots[0].title, 'Prod Spot 1');
  assert.equal(prodSpots[1].title, 'Prod Spot 2');

  // Verify other 4 content type overlays work identically
  doc.events['stg-ev-1'] = { id: 'stg-ev-1', type: 'events', status: 'new', updatedAt: '2026-12-15T10:00:00Z', data: { id: 'stg-ev-1', title: 'Staged Event' } };
  doc.outings['out-1'] = { id: 'out-1', type: 'outings', status: 'deleted', updatedAt: '2026-12-15T10:00:00Z', data: null };
  doc.asks['ask-1'] = { id: 'ask-1', type: 'asks', status: 'edited', updatedAt: '2026-12-15T10:00:00Z', data: { id: 'ask-1', body: 'Staged Ask Body' } };
  doc.ynmCollections['ynm-1'] = { id: 'ynm-1', type: 'ynmCollections', status: 'new', updatedAt: '2026-12-15T10:00:00Z', data: { id: 'ynm-1', title: 'Mon Col', week_start: '2026-12-14', dow: 1, position: 1 } };

  assert.equal(overlayEvents([{ id: 'ev-1', title: 'Live' }], doc).length, 2);
  assert.equal(overlayOutings([{ id: 'out-1', spotTitle: 'Live Outing' }], doc).length, 0);
  assert.equal(overlayAsks([{ id: 'ask-1', body: 'Live Ask' }], doc)[0].body, 'Staged Ask Body');
  assert.equal(overlayYnmCollections([], doc, '2026-12-14', 1).length, 1);
  assert.equal(overlayYnmCollections([], doc, '2026-12-14', 2).length, 0);
  assert.equal(countStagedRecords(doc).total, 7);
});

test('stagingStore saves, deletes, discards, and fails visibly when endpoint errors or returns non-JSON', async () => {
  _setAppEnvForTest('staging');
  _resetStagingStoreForTest({ sha: 'sha-100', mode: 'github' });

  let remoteDoc = emptyStagingDocument();
  let remoteSha = 'sha-100';
  const endpointMock = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'GET') {
      return jsonRes(200, { branch: 'development', sha: remoteSha, content: remoteDoc });
    }
    if (method === 'PUT') {
      const parsed = JSON.parse(String(init?.body || '{}'));
      remoteDoc = parsed.content;
      remoteSha = `sha-${Number(remoteSha.split('-')[1] || 100) + 1}`;
      return jsonRes(200, { branch: 'development', sha: remoteSha, content: remoteDoc });
    }
    return jsonRes(405, { error: 'method not allowed' });
  }) as typeof fetch;
  const transport = { fetchImpl: endpointMock, endpoint: 'https://staging.example/.netlify/functions/staging-content', token: 'tok' };

  const created = await stageUpsertRecord('spots', { id: 'stg-spot-1', title: 'Test Cafe' }, { isNew: true, transport });
  assert.equal(created.status, 'new');

  await stageDeleteRecord('events', 'prod-ev-1', { snapshot: { id: 'prod-ev-1', title: 'Live Event' }, transport });
  await stageSetYnmDayState('2026-12-14', 1, 'published', { transport });

  const exported = serializeStagingExport((await loadStagingStore(true, transport)).doc);
  const reimported = parseStagingImportJson(exported);
  assert.equal(reimported.error, null);
  assert.ok(reimported.doc);

  await stageDiscardRecord('spots', 'stg-spot-1', { transport });

  // Missing / non-JSON endpoint MUST throw StagingStoreError (never silently fall back to prod)
  const badTransport = {
    endpoint: 'https://staging.example/.netlify/functions/staging-content',
    fetchImpl: (async () => new Response('<html>404</html>', { status: 404, headers: { 'Content-Type': 'text/html' } })) as typeof fetch,
  };
  await assert.rejects(
    () => stageUpsertRecord('spots', { id: 'stg-spot-fail', title: 'Should Fail' }, { isNew: true, transport: badTransport }),
    StagingStoreError
  );

  // Disallowed MIME type (e.g. SVG) must fail loudly instead of uploading to Supabase Storage
  const svgFile = new File(['<svg></svg>'], 'bad.svg', { type: 'image/svg+xml' });
  await assert.rejects(() => stageMediaFile(svgFile, { transport }), StagingStoreError);

  _setAppEnvForTest(null);
});

test('parseStagingImportJson rejects invalid JSON, unsafe URLs, and prototype keys', () => {
  assert.ok(parseStagingImportJson('').error);
  assert.ok(parseStagingImportJson('{bad json').error);
  assert.ok(parseStagingImportJson(JSON.stringify({ version: 99 })).error);

  const xssDoc = {
    version: 1,
    spots: {
      s1: { id: 's1', type: 'spots', status: 'new', updatedAt: '2026-12-15T00:00:00Z', data: { id: 's1', img: 'javascript:alert(1)' } },
    },
  };
  assert.ok(parseStagingImportJson(JSON.stringify(xssDoc)).error);

  const protoDoc = '{"version":1,"spots":{"__proto__":{"status":"new","data":{}}}}';
  assert.ok(parseStagingImportJson(protoDoc).error);
});

test('Netlify Function enforces staging env, protected branch guard, auth/admin, conflict detection, and media validation', async () => {
  // 1. Rejects non-staging env
  const prodRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', { method: 'GET' }),
    { env: makeBaseEnv({ APP_ENV: 'production' }) }
  );
  assert.equal(prodRes.status, 403);

  // 2. Rejects main/master branch
  const mainRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', { method: 'GET' }),
    { env: makeBaseEnv({ STAGING_GITHUB_BRANCH: 'main' }) }
  );
  assert.equal(mainRes.status, 400);

  // 3. Rejects unauthenticated PUT
  const unauthRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: emptyStagingDocument() }),
    }),
    { env: makeBaseEnv() }
  );
  assert.equal(unauthRes.status, 401);

  // 4. Rejects non-admin PUT
  const nonAdminMock = makeAdminFetchMock({ userEmail: 'regular@example.com', profileRole: 'user' });
  const nonAdminRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-token' },
      body: JSON.stringify({ baseSha: 'sha-100', content: emptyStagingDocument() }),
    }),
    { env: makeBaseEnv(), fetchImpl: nonAdminMock.mockFetch }
  );
  assert.equal(nonAdminRes.status, 403);

  // 5. Detects SHA conflict with 409
  const conflictMock = makeAdminFetchMock({ initialSha: 'sha-newer', userEmail: 'admin@radaa.app' });
  const conflictRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-token' },
      body: JSON.stringify({ baseSha: 'sha-older', content: emptyStagingDocument() }),
    }),
    { env: makeBaseEnv(), fetchImpl: conflictMock.mockFetch }
  );
  assert.equal(conflictRes.status, 409);

  // 6. Happy-path GET & PUT with exact allowed origin (no wildcard CORS)
  const okMock = makeAdminFetchMock({ initialSha: 'sha-100', userEmail: 'admin@radaa.app' });
  const getRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', {
      method: 'GET',
      headers: { Origin: 'https://staging--radaa.netlify.app' },
    }),
    { env: makeBaseEnv(), fetchImpl: okMock.mockFetch }
  );
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('access-control-allow-origin'), 'https://staging--radaa.netlify.app');
  assert.notEqual(getRes.headers.get('access-control-allow-origin'), '*');

  const putRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-token' },
      body: JSON.stringify({ baseSha: 'sha-100', content: emptyStagingDocument() }),
    }),
    { env: makeBaseEnv(), fetchImpl: okMock.mockFetch }
  );
  assert.equal(putRes.status, 200);
  const putBody = await putRes.json();
  assert.equal(putBody.sha, 'sha-101');
  assert.equal(putBody.branch, 'development');

  // 7. Rejects SVG upload and allows valid PNG upload under staging-content/media/
  const svgRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-token' },
      body: JSON.stringify({ action: 'upload-media', id: 'stg-media-1234', mimeType: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }),
    }),
    { env: makeBaseEnv(), fetchImpl: okMock.mockFetch }
  );
  assert.equal(svgRes.status, 400);

  const pngRes = await handleStagingContentRequest(
    new Request('https://staging.example/.netlify/functions/staging-content', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-token' },
      body: JSON.stringify({
        action: 'upload-media',
        id: 'stg-media-1234',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      }),
    }),
    { env: makeBaseEnv(), fetchImpl: okMock.mockFetch }
  );
  assert.equal(pngRes.status, 201);
  const pngBody = await pngRes.json();
  assert.equal(pngBody.path, 'staging-content/media/stg-media-1234.png');
});

test('staging mode blocks production write RPCs and storage uploads in real app modules', async () => {
  _setAppEnvForTest('staging');
  _resetStagingStoreForTest({ sha: 'sha-100', mode: 'github' });

  const cloudSync = await import('../src/lib/cloudSync.ts');
  const asks = await import('../src/lib/asks.ts');
  const ynm = await import('../src/lib/yourNextMove.ts');

  // Direct fetch interceptor: proves staging attempts go ONLY to staging endpoint, never Supabase
  const origFetch = globalThis.fetch;
  const hitUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    hitUrls.push(`${(init?.method || 'GET').toUpperCase()} ${url}`);
    if (url.includes('staging-content')) {
      return jsonRes(200, { branch: 'development', sha: 'sha-101', content: emptyStagingDocument() });
    }
    throw new Error(`Unexpected external call in staging test: ${url}`);
  }) as typeof fetch;

  try {
    const upsertErr = await cloudSync.upsertListing('spot', { id: 'stg-spot-99', title: 'Staged Spot' }, null, 'user-1');
    assert.equal(upsertErr, null);

    const avatarRes = await cloudSync.uploadAvatar('user-1', new File(['x'], 'a.png', { type: 'image/png' }));
    assert.match(String(avatarRes.error || ''), /staging/i);

    const askErr = await asks.createAsk(
      'Anyone around Westlands tonight?',
      'Westlands',
      new Date(Date.now() + 3600_000),
      { url: 'https://example.com/photo.jpg', type: 'image' }
    );
    assert.equal(askErr, null);

    const likeErr = await asks.likeAsk('ask-1');
    assert.match(String(likeErr || ''), /staging/i);

    const ynmId = await ynm.adminYnmUpsertCollection({
      p_id: null,
      p_week: '2026-12-14',
      p_dow: 1,
      p_position: 1,
      p_title: 'Staged Monday Collection',
      p_description: 'Test',
      p_categories: ['Cafes'],
      p_is_active: true,
      p_auto_fill: true,
      p_max_spots: 10,
      p_spot_ids: [],
    });
    assert.equal(isStagingId(ynmId), true);

    const pubDay = await ynm.adminYnmPublishDay('2026-12-14', 1);
    assert.equal(pubDay.status, 'published');
    assert.match(pubDay.warnings[0] || '', /NOT published to live/i);

    // Every outbound request hit only the staging endpoint — zero Supabase writes!
    assert.ok(hitUrls.length > 0);
    assert.equal(hitUrls.some((u) => u.includes('supabase')), false);
  } finally {
    globalThis.fetch = origFetch;
    _setAppEnvForTest(null);
  }
});

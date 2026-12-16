/**
 * Netlify Function: GitHub-backed staging content store.
 *
 * Security & Safety Guarantees:
 * - Only operates when APP_ENV or VITE_APP_ENV explicitly equals "staging".
 * - Only reads/writes `staging-content/content.json` and `staging-content/media/<safe-id>.<ext>`
 *   on the configured staging branch (default: "development"). NEVER permits "main" or "master".
 * - Requires a valid Supabase Bearer JWT and admin verification on ALL write operations (PUT/POST/DELETE).
 * - Uses GitHub file SHA optimistic concurrency so concurrent updates return 409 Conflict instead of overwriting.
 * - Validates JSON schema, payload size, MIME types, and safe URL schemes before persisting.
 * - Never logs secrets/tokens and never sets wildcard CORS on authenticated responses.
 */

const CONTENT_PATH = 'staging-content/content.json';
const MEDIA_DIR = 'staging-content/media';
const FORBIDDEN_BRANCHES = new Set(['main', 'master', 'prod', 'production', 'live']);
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_MEDIA_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const ALLOWED_MEDIA_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const MAX_JSON_BYTES = 2_500_000;
const MAX_MEDIA_BYTES = 3_000_000;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const ALLOWED_SECTIONS = ['spots', 'events', 'ynmCollections', 'asks', 'outings'] as const;
const ALLOWED_STATUSES = new Set(['new', 'edited', 'deleted']);
const URL_FIELDS = new Set(['img', 'image', 'thumbnail', 'url', 'media_url', 'spotImage', 'cover_image', 'avatar', 'hostAvatar', 'userAvatar']);

export interface StagingFunctionEnv {
  APP_ENV?: string;
  VITE_APP_ENV?: string;
  STAGING_GITHUB_TOKEN?: string;
  STAGING_GITHUB_REPO?: string;
  STAGING_GITHUB_BRANCH?: string;
  STAGING_SUPABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  STAGING_SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  STAGING_ADMIN_EMAILS?: string;
  STAGING_ALLOWED_ORIGINS?: string;
}

export interface StagingFunctionDeps {
  env?: StagingFunctionEnv;
  fetchImpl?: typeof fetch;
}

function readDefaultEnv(): StagingFunctionEnv {
  const proc = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process;
  const e = proc?.env || {};
  return {
    APP_ENV: e.APP_ENV,
    VITE_APP_ENV: e.VITE_APP_ENV,
    STAGING_GITHUB_TOKEN: e.STAGING_GITHUB_TOKEN,
    STAGING_GITHUB_REPO: e.STAGING_GITHUB_REPO,
    STAGING_GITHUB_BRANCH: e.STAGING_GITHUB_BRANCH,
    STAGING_SUPABASE_URL: e.STAGING_SUPABASE_URL,
    VITE_SUPABASE_URL: e.VITE_SUPABASE_URL,
    STAGING_SUPABASE_ANON_KEY: e.STAGING_SUPABASE_ANON_KEY,
    VITE_SUPABASE_ANON_KEY: e.VITE_SUPABASE_ANON_KEY,
    STAGING_ADMIN_EMAILS: e.STAGING_ADMIN_EMAILS,
    STAGING_ALLOWED_ORIGINS: e.STAGING_ALLOWED_ORIGINS,
  };
}

function corsHeaders(req: Request, env: StagingFunctionEnv): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allowed = (env.STAGING_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, PUT, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, If-Match';
  }
  return headers;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  req: Request,
  env: StagingFunctionEnv
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders(req, env),
  });
}

function isExplicitStaging(env: StagingFunctionEnv): boolean {
  const a = String(env.APP_ENV || '').trim().toLowerCase();
  const v = String(env.VITE_APP_ENV || '').trim().toLowerCase();
  return a === 'staging' || v === 'staging';
}

function validateBranch(raw: string | undefined): { branch: string | null; error: string | null } {
  const branch = (raw || 'development').trim();
  if (!branch || branch.includes('..') || /\s/.test(branch) || !/^[A-Za-z0-9/_.-]+$/.test(branch)) {
    return { branch: null, error: 'Invalid STAGING_GITHUB_BRANCH configuration.' };
  }
  if (FORBIDDEN_BRANCHES.has(branch.toLowerCase())) {
    return {
      branch: null,
      error: `Refusing to use protected branch "${branch}" for staging content. Use "development".`,
    };
  }
  return { branch, error: null };
}

function isSafeUrl(value: string): boolean {
  const t = value.trim();
  if (!t) return true;
  if (t.startsWith('/')) return !t.startsWith('//');
  if (SAFE_DATA_IMAGE_RE.test(t)) return true;
  try {
    const u = new URL(t);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function checkUrlsDeep(value: unknown, path = 'root', depth = 0): string | null {
  if (depth > 8) return `Payload nested too deeply at ${path}.`;
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const err = checkUrlsDeep(value[i], `${path}[${i}]`, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      return `Forbidden key "${k}" at ${path}.`;
    }
    if (typeof v === 'string' && URL_FIELDS.has(k) && !isSafeUrl(v)) {
      return `Unsafe URL scheme in "${path}.${k}".`;
    }
    if (Array.isArray(v) && (k === 'images' || k === 'photos')) {
      for (let i = 0; i < v.length; i++) {
        if (typeof v[i] === 'string' && !isSafeUrl(v[i])) {
          return `Unsafe image URL in "${path}.${k}[${i}]".`;
        }
      }
    } else if (v && typeof v === 'object') {
      const err = checkUrlsDeep(v, `${path}.${k}`, depth + 1);
      if (err) return err;
    }
  }
  return null;
}

function validateContentDocument(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'Staging content must be a JSON object.';
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) {
    return 'Unsupported staging content version (expected 1).';
  }
  for (const section of ALLOWED_SECTIONS) {
    const secVal = obj[section];
    if (secVal === undefined) continue;
    if (!secVal || typeof secVal !== 'object' || Array.isArray(secVal)) {
      return `Section "${section}" must be an object.`;
    }
    for (const [key, entry] of Object.entries(secVal as Record<string, any>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return `Invalid key in "${section}".`;
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return `Entry "${section}.${key}" must be an object.`;
      }
      if (!ALLOWED_STATUSES.has(String(entry.status || ''))) {
        return `Invalid status on "${section}.${key}".`;
      }
      if (entry.status !== 'deleted' && (!entry.data || typeof entry.data !== 'object')) {
        return `Missing data payload on "${section}.${key}".`;
      }
      const urlErr = checkUrlsDeep(entry.data, `${section}.${key}`);
      if (urlErr) return urlErr;
    }
  }
  return null;
}

function decodeBase64Utf8(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

async function verifyAdminCaller(
  req: Request,
  env: StagingFunctionEnv,
  fetchFn: typeof fetch
): Promise<{ ok: true; email: string; userId: string } | { ok: false; status: number; error: string }> {
  const authHeader = req.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    return { ok: false, status: 401, error: 'Authentication required to modify staging content.' };
  }
  const token = match[1].trim();
  const supabaseUrl = (env.STAGING_SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = env.STAGING_SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '';
  if (!supabaseUrl || !anonKey) {
    return {
      ok: false,
      status: 500,
      error: 'Server auth verification is not configured (missing STAGING_SUPABASE_URL / STAGING_SUPABASE_ANON_KEY).',
    };
  }

  let userRes: Response;
  try {
    userRes = await fetchFn(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
      },
    });
  } catch {
    return { ok: false, status: 502, error: 'Could not verify session with auth provider.' };
  }

  if (!userRes.ok) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  const userData = await userRes.json();
  const userId = String(userData?.id || '');
  const email = String(userData?.email || '').trim().toLowerCase();
  if (!userId) {
    return { ok: false, status: 401, error: 'Authenticated user identity missing.' };
  }

  const allowlist = (env.STAGING_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (email && allowlist.includes(email)) {
    return { ok: true, email, userId };
  }

  // Fallback check: caller's profile role in Supabase (scoped strictly to caller JWT)
  try {
    const profileRes = await fetchFn(
      `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=role`,
      {
        method: 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      }
    );
    if (profileRes.ok) {
      const rows = await profileRes.json();
      const role = Array.isArray(rows) ? String(rows[0]?.role || '').toLowerCase() : '';
      if (role === 'admin' || role === 'super_admin') {
        return { ok: true, email, userId };
      }
    }
  } catch {
    // Deny by default below
  }

  return { ok: false, status: 403, error: 'Admin privileges are required to modify staging content.' };
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'radaa-staging-content-layer',
  };
}

export async function handleStagingContentRequest(
  req: Request,
  deps?: StagingFunctionDeps
): Promise<Response> {
  const env = deps?.env ?? readDefaultEnv();
  const fetchFn = deps?.fetchImpl ?? fetch;

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(req, env) });
  }

  // Explicit environment guard — fail closed
  if (!isExplicitStaging(env)) {
    return jsonResponse(
      403,
      { error: 'Staging content endpoint is disabled outside explicit staging environment.', code: 'NOT_STAGING_ENV' },
      req,
      env
    );
  }

  const repo = (env.STAGING_GITHUB_REPO || '').trim();
  const token = (env.STAGING_GITHUB_TOKEN || '').trim();
  const { branch, error: branchErr } = validateBranch(env.STAGING_GITHUB_BRANCH);

  if (branchErr || !branch) {
    return jsonResponse(400, { error: branchErr || 'Invalid branch.', code: 'INVALID_BRANCH' }, req, env);
  }
  if (!repo || !REPO_RE.test(repo)) {
    return jsonResponse(
      500,
      { error: 'STAGING_GITHUB_REPO is missing or invalid (expected "owner/repo").', code: 'MISSING_REPO' },
      req,
      env
    );
  }
  if (!token) {
    return jsonResponse(
      500,
      { error: 'STAGING_GITHUB_TOKEN is not configured on the staging deployment.', code: 'MISSING_TOKEN' },
      req,
      env
    );
  }

  const contentUrl = `https://api.github.com/repos/${repo}/contents/${CONTENT_PATH}`;

  // ── GET: read current staging content overlay ─────────────────────────────
  if (req.method === 'GET') {
    try {
      const ghRes = await fetchFn(`${contentUrl}?ref=${encodeURIComponent(branch)}`, {
        method: 'GET',
        headers: githubHeaders(token),
      });
      if (ghRes.status === 404) {
        return jsonResponse(
          200,
          {
            branch,
            sha: null,
            content: {
              version: 1,
              updatedAt: null,
              updatedBy: null,
              revision: 0,
              spots: {},
              events: {},
              ynmCollections: {},
              ynmDayStates: {},
              asks: {},
              outings: {},
              media: {},
            },
          },
          req,
          env
        );
      }
      if (!ghRes.ok) {
        return jsonResponse(
          ghRes.status >= 500 ? 502 : ghRes.status,
          { error: `GitHub read failed (${ghRes.status}).`, code: 'GITHUB_READ_FAILED' },
          req,
          env
        );
      }
      const ghData = await ghRes.json();
      const decoded = decodeBase64Utf8(String(ghData?.content || ''));
      const parsed = JSON.parse(decoded);
      return jsonResponse(
        200,
        { branch, sha: typeof ghData?.sha === 'string' ? ghData.sha : null, content: parsed },
        req,
        env
      );
    } catch {
      return jsonResponse(
        502,
        { error: 'Failed to read staging content from GitHub.', code: 'GITHUB_READ_ERROR' },
        req,
        env
      );
    }
  }

  // ── PUT: save full staging content document with optimistic SHA concurrency ──
  if (req.method === 'PUT') {
    const auth = await verifyAdminCaller(req, env, fetchFn);
    if (!auth.ok) {
      return jsonResponse(auth.status, { error: auth.error, code: auth.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN' }, req, env);
    }

    const rawText = await req.text();
    if (rawText.length > MAX_JSON_BYTES) {
      return jsonResponse(413, { error: 'Staging content payload exceeds max size (2.5 MB).', code: 'PAYLOAD_TOO_LARGE' }, req, env);
    }

    let body: any;
    try {
      body = JSON.parse(rawText);
    } catch {
      return jsonResponse(400, { error: 'Invalid JSON request body.', code: 'INVALID_JSON' }, req, env);
    }

    const doc = body?.content;
    const validationErr = validateContentDocument(doc);
    if (validationErr) {
      return jsonResponse(400, { error: validationErr, code: 'VALIDATION_FAILED' }, req, env);
    }

    const requestedSha = typeof body?.baseSha === 'string' && body.baseSha.trim() ? body.baseSha.trim() : (req.headers.get('if-match') || '').replace(/"/g, '').trim() || null;

    // Fetch latest SHA from GitHub to enforce conflict detection
    let currentSha: string | null = null;
    try {
      const headRes = await fetchFn(`${contentUrl}?ref=${encodeURIComponent(branch)}`, {
        method: 'GET',
        headers: githubHeaders(token),
      });
      if (headRes.ok) {
        const headData = await headRes.json();
        currentSha = typeof headData?.sha === 'string' ? headData.sha : null;
      } else if (headRes.status !== 404) {
        return jsonResponse(502, { error: `GitHub preflight read failed (${headRes.status}).`, code: 'GITHUB_PREFLIGHT_FAILED' }, req, env);
      }
    } catch {
      return jsonResponse(502, { error: 'Could not reach GitHub for conflict check.', code: 'GITHUB_UNREACHABLE' }, req, env);
    }

    if (currentSha && requestedSha && currentSha !== requestedSha) {
      return jsonResponse(
        409,
        {
          error: 'Staging content was updated elsewhere. Reload staging content before saving again.',
          code: 'CONFLICT',
          latestSha: currentSha,
        },
        req,
        env
      );
    }
    if (currentSha && !requestedSha) {
      return jsonResponse(
        409,
        {
          error: 'Missing baseSha for existing staging content file. Reload first to avoid overwriting newer changes.',
          code: 'CONFLICT',
          latestSha: currentSha,
        },
        req,
        env
      );
    }

    const stamped = {
      ...doc,
      version: 1,
      updatedAt: new Date().toISOString(),
      updatedBy: auth.email || auth.userId,
    };
    const commitMsg = typeof body?.message === 'string' && body.message.trim()
      ? body.message.trim().slice(0, 120)
      : `chore(staging): update content by ${auth.email || 'admin'}`;

    const ghBody: Record<string, unknown> = {
      message: commitMsg,
      content: encodeUtf8Base64(JSON.stringify(stamped, null, 2) + '\n'),
      branch,
    };
    if (currentSha) ghBody.sha = currentSha;

    try {
      const putRes = await fetchFn(contentUrl, {
        method: 'PUT',
        headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify(ghBody),
      });
      if (putRes.status === 409) {
        return jsonResponse(
          409,
          { error: 'Concurrent edit conflict on GitHub. Reload staging content and retry.', code: 'CONFLICT' },
          req,
          env
        );
      }
      if (!putRes.ok) {
        return jsonResponse(
          putRes.status >= 500 ? 502 : putRes.status,
          { error: `GitHub write failed (${putRes.status}).`, code: 'GITHUB_WRITE_FAILED' },
          req,
          env
        );
      }
      const putData = await putRes.json();
      return jsonResponse(
        200,
        {
          branch,
          sha: typeof putData?.content?.sha === 'string' ? putData.content.sha : null,
          commitSha: typeof putData?.commit?.sha === 'string' ? putData.commit.sha : null,
          content: stamped,
        },
        req,
        env
      );
    } catch {
      return jsonResponse(502, { error: 'Failed to commit staging content to GitHub.', code: 'GITHUB_WRITE_ERROR' }, req, env);
    }
  }

  // ── POST: isolated media upload to staging-content/media/<safe-id>.<ext> ──
  if (req.method === 'POST') {
    const auth = await verifyAdminCaller(req, env, fetchFn);
    if (!auth.ok) {
      return jsonResponse(auth.status, { error: auth.error, code: auth.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN' }, req, env);
    }

    const rawText = await req.text();
    if (rawText.length > MAX_MEDIA_BYTES * 1.4) {
      return jsonResponse(413, { error: 'Media payload too large for staging upload.', code: 'MEDIA_TOO_LARGE' }, req, env);
    }

    let body: any;
    try {
      body = JSON.parse(rawText);
    } catch {
      return jsonResponse(400, { error: 'Invalid JSON body.', code: 'INVALID_JSON' }, req, env);
    }

    if (body?.action !== 'upload-media') {
      return jsonResponse(400, { error: 'Unsupported action.', code: 'UNSUPPORTED_ACTION' }, req, env);
    }

    const id = String(body?.id || '').trim();
    const mimeType = String(body?.mimeType || '').trim().toLowerCase();
    const dataUrl = String(body?.dataUrl || '').trim();

    if (!SAFE_MEDIA_ID_RE.test(id)) {
      return jsonResponse(400, { error: 'Invalid media ID.', code: 'INVALID_MEDIA_ID' }, req, env);
    }
    const ext = ALLOWED_MEDIA_MIMES[mimeType];
    if (!ext) {
      return jsonResponse(400, { error: 'Unsupported media MIME type.', code: 'UNSUPPORTED_MEDIA_TYPE' }, req, env);
    }
    const m = dataUrl.match(SAFE_DATA_IMAGE_RE);
    if (!m || !m[1]) {
      return jsonResponse(400, { error: 'Invalid image data URL.', code: 'INVALID_MEDIA_DATA' }, req, env);
    }
    const cleanBase64 = m[1].replace(/\s+/g, '');
    if (cleanBase64.length * 0.75 > MAX_MEDIA_BYTES) {
      return jsonResponse(413, { error: 'Image exceeds 3 MB staging media limit.', code: 'MEDIA_TOO_LARGE' }, req, env);
    }

    const safePath = `${MEDIA_DIR}/${id}.${ext}`;
    const mediaApiUrl = `https://api.github.com/repos/${repo}/contents/${safePath}`;

    try {
      const putRes = await fetchFn(mediaApiUrl, {
        method: 'PUT',
        headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `chore(staging-media): add ${id}.${ext}`,
          content: cleanBase64,
          branch,
        }),
      });
      if (!putRes.ok) {
        return jsonResponse(
          putRes.status >= 500 ? 502 : putRes.status,
          { error: `GitHub media upload failed (${putRes.status}).`, code: 'GITHUB_MEDIA_FAILED' },
          req,
          env
        );
      }
      const data = await putRes.json();
      const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${safePath}`;
      const url = typeof data?.content?.download_url === 'string' && isSafeUrl(data.content.download_url)
        ? data.content.download_url
        : rawUrl;
      return jsonResponse(201, { path: safePath, url, branch }, req, env);
    } catch {
      return jsonResponse(502, { error: 'Failed to upload staging media to GitHub.', code: 'GITHUB_MEDIA_ERROR' }, req, env);
    }
  }

  return jsonResponse(405, { error: 'Method not allowed.' }, req, env);
}

export default async function handler(req: Request): Promise<Response> {
  return handleStagingContentRequest(req);
}

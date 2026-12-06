import type { R2Bucket, R2ObjectBody, WorkerEnv } from './types';
import {
  isS3SafeStoragePath,
  toSafeStoragePath,
} from '../src/lib/storagePath';
import {
  querySupabaseBucketUsage,
  resolveStorageQuotaBytes,
} from '../src/lib/storageUsage';

interface StoredGameMetadata {
  id: string;
  title: string;
  description: string;
  category: string;
  coverKey: string | null;
  entryPath: string;
  htmlPaths: string[];
  fileCount: number;
  totalSize: number;
  sourceType: 'html' | 'folder' | 'zip';
  storagePrefix: string;
  createdAtMs: number;
  updatedAtMs: number;
}

interface TokenPayload {
  purpose: 'auth' | 'play' | 'cover';
  sub: string;
  storagePrefix?: string;
  gameId?: string;
  exp: number;
}

const LIBRARY_INDEX_KEY = 'metadata/library.json';
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per file
const MAX_GAME_TOTAL_BYTES = 250 * 1024 * 1024; // 250 MB per game
const MAX_FILES_PER_GAME = 5000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const PLAY_TTL_MS = 4 * 60 * 60 * 1000;
const COVER_TTL_MS = 2 * 60 * 60 * 1000;

const MIME_MAP: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  webm: 'video/webm',
  mp4: 'video/mp4',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  xml: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

function guessMime(path: string): string {
  const clean = path.split('?')[0].split('#')[0];
  const dot = clean.lastIndexOf('.');
  if (dot === -1) return 'application/octet-stream';
  return MIME_MAP[clean.slice(dot + 1).toLowerCase()] || 'application/octet-stream';
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const binary = atob(padded);
    const buffer = new ArrayBuffer(binary.length);
    const out = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function sha256Bytes(text: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return new Uint8Array(digest);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signToken(payload: TokenPayload, secret: string): Promise<string> {
  const dataBytes = new TextEncoder().encode(JSON.stringify(payload));
  const dataB64 = toBase64Url(dataBytes);
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(dataB64));
  const sigB64 = toBase64Url(new Uint8Array(sigBuf));
  return `${dataB64}.${sigB64}`;
}

async function verifyToken(token: string, secret: string): Promise<TokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [dataB64, sigB64] = parts;
  const sigBytes = fromBase64Url(sigB64);
  const dataBytes = fromBase64Url(dataB64);
  if (!sigBytes || !dataBytes) return null;

  const key = await importHmacKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    new TextEncoder().encode(dataB64)
  );
  if (!valid) return null;

  try {
    const parsed = JSON.parse(new TextDecoder().decode(dataBytes)) as TokenPayload;
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getCorsHeaders(request: Request, env: WorkerEnv): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin) return {};

  const requestUrl = new URL(request.url);
  const allowedList = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (origin === requestUrl.origin || allowedList.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        'Authorization, Content-Type, X-Game-Id, X-Storage-Prefix, X-File-Path, X-Cover-Ext',
      Vary: 'Origin',
    };
  }

  return {};
}

function jsonResponse(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders,
    },
  });
}

function isValidId(val: unknown): val is string {
  return typeof val === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(val);
}

function sanitizeRelativePath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
  if (!normalized || normalized.length > 512) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) return null;
  return normalized;
}

function safeDecodeURIComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function encodeUriPath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function readLibraryIndex(bucket: R2Bucket): Promise<StoredGameMetadata[]> {
  const obj = await bucket.get(LIBRARY_INDEX_KEY);
  if (!obj) return [];
  try {
    const parsed = await obj.json<StoredGameMetadata[]>();
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeLibraryIndex(bucket: R2Bucket, games: StoredGameMetadata[]): Promise<void> {
  await bucket.put(LIBRARY_INDEX_KEY, JSON.stringify(games), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
}

async function deletePrefixObjects(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor, limit: 1000 });
    if (listed.objects.length > 0) {
      await bucket.delete(listed.objects.map((o) => o.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

async function requireAuth(
  request: Request,
  env: WorkerEnv
): Promise<TokenPayload | null> {
  if (!env.SESSION_SECRET) return null;
  const header = request.headers.get('Authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  const payload = await verifyToken(token, env.SESSION_SECRET);
  if (!payload || payload.purpose !== 'auth') return null;
  return payload;
}

function parseRangeHeader(
  rangeHeader: string | null,
  size: number
): { start: number; end: number } | null {
  if (!rangeHeader || size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  let start = match[1] ? parseInt(match[1], 10) : 0;
  let end = match[2] ? parseInt(match[2], 10) : size - 1;
  if (!match[1] && match[2]) {
    start = Math.max(0, size - parseInt(match[2], 10));
    end = size - 1;
  }
  if (Number.isNaN(start) || Number.isNaN(end) || start >= size || end < start) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

async function resolveR2GameObject(
  bucket: R2Bucket,
  storagePrefix: string,
  relPath: string,
  rangeHeader: string | null
): Promise<{ obj: R2ObjectBody; resolvedPath: string; isRange: boolean; rangeStart?: number; rangeEnd?: number; fullSize?: number } | null> {
  const exactKey = `${storagePrefix}/${relPath}`;
  let targetKey = exactKey;
  let resolvedPath = relPath;
  let headInfo = await bucket.head(exactKey);

  if (!headInfo) {
    const lowerTarget = `${storagePrefix}/${relPath}`.toLowerCase();
    const indexTarget = `${lowerTarget}/index.html`;
    let cursor: string | undefined;
    let matchedKey: string | null = null;

    do {
      const listed = await bucket.list({ prefix: `${storagePrefix}/`, cursor, limit: 1000 });
      const found =
        listed.objects.find((o) => o.key.toLowerCase() === lowerTarget) ||
        listed.objects.find((o) => o.key.toLowerCase() === indexTarget);
      if (found) {
        matchedKey = found.key;
        break;
      }
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);

    if (!matchedKey) return null;
    targetKey = matchedKey;
    resolvedPath = matchedKey.slice(storagePrefix.length + 1);
    headInfo = await bucket.head(targetKey);
    if (!headInfo) return null;
  }

  const parsedRange = parseRangeHeader(rangeHeader, headInfo.size);
  if (parsedRange) {
    const length = parsedRange.end - parsedRange.start + 1;
    const rangedObj = await bucket.get(targetKey, {
      range: { offset: parsedRange.start, length },
    });
    if (!rangedObj) return null;
    return {
      obj: rangedObj,
      resolvedPath,
      isRange: true,
      rangeStart: parsedRange.start,
      rangeEnd: parsedRange.end,
      fullSize: headInfo.size,
    };
  }

  const fullObj = await bucket.get(targetKey);
  if (!fullObj) return null;
  return {
    obj: fullObj,
    resolvedPath,
    isRange: false,
    fullSize: headInfo.size,
  };
}

function getSupabasePublicJuegosBase(env: WorkerEnv): string | null {
  const raw = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return `${parsed.origin}/storage/v1/object/public/juegos`;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const cors = getCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    // 0a. Supabase public bucket proxy status
    if (request.method === 'GET' && pathname === '/api/play-proxy-status') {
      return jsonResponse(
        { available: Boolean(getSupabasePublicJuegosBase(env)) },
        200,
        cors
      );
    }

    // 0a-bis. Supabase bucket "juegos" storage usage summary (never exposes keys or file names)
    if (request.method === 'GET' && pathname === '/api/storage-usage') {
      const supabaseUrl = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim();
      const publishableKey = (
        env.SUPABASE_PUBLISHABLE_KEY ||
        env.VITE_SUPABASE_PUBLISHABLE_KEY ||
        ''
      ).trim();

      if (!supabaseUrl || !publishableKey) {
        return jsonResponse(
          { error: 'No se pudo consultar el almacenamiento' },
          503,
          { ...cors, 'Cache-Control': 'no-store' }
        );
      }

      const quotaBytes = resolveStorageQuotaBytes(
        env.SUPABASE_STORAGE_QUOTA_BYTES || env.VITE_SUPABASE_STORAGE_QUOTA_BYTES
      );

      try {
        const usage = await querySupabaseBucketUsage({
          supabaseUrl,
          publishableKey,
          bucket: 'juegos',
          quotaBytes,
        });
        return jsonResponse(
          {
            bucket: usage.bucket,
            usedBytes: usage.usedBytes,
            availableBytes: usage.availableBytes,
            capacityBytes: usage.capacityBytes,
            percentage: usage.percentage,
            fileCount: usage.fileCount,
          },
          200,
          { ...cors, 'Cache-Control': 'no-store' }
        );
      } catch {
        return jsonResponse(
          { error: 'No se pudo consultar el almacenamiento' },
          502,
          { ...cors, 'Cache-Control': 'no-store' }
        );
      }
    }

    // 0b. Isolated game playback proxy for Supabase public bucket "juegos" (/play/sb/*)
    if (request.method === 'GET' && pathname.startsWith('/play/sb/')) {
      const basePublicUrl = getSupabasePublicJuegosBase(env);
      if (!basePublicUrl) {
        return new Response('Supabase URL no configurada en Cloudflare Workers.', {
          status: 503,
        });
      }

      const rawTail = pathname.slice('/play/sb/'.length);
      let decodedRel = safeDecodeURIComponent(rawTail);
      if (decodedRel === null) {
        return new Response('Ruta no válida.', { status: 400 });
      }

      if (!decodedRel || decodedRel.endsWith('/')) {
        decodedRel += 'index.html';
      }
      const cleanRel = sanitizeRelativePath(decodedRel);
      if (!cleanRel) {
        return new Response('Ruta no permitida.', { status: 400 });
      }

      const normalizedRel = toSafeStoragePath(cleanRel);
      const candidateRels = isS3SafeStoragePath(cleanRel)
        ? normalizedRel && normalizedRel !== cleanRel
          ? [cleanRel, normalizedRel]
          : [cleanRel]
        : normalizedRel
          ? [normalizedRel]
          : [cleanRel];

      const rangeHeader = request.headers.get('Range');

      try {
        let upstream: Response | null = null;
        let resolvedRel = candidateRels[0];

        for (const relCandidate of candidateRels) {
          const targetUrl = `${basePublicUrl}/${encodeUriPath(relCandidate)}`;
          const attempt = await fetch(targetUrl, {
            headers: rangeHeader ? { Range: rangeHeader } : undefined,
          });
          if (attempt.ok || attempt.status === 206) {
            upstream = attempt;
            resolvedRel = relCandidate;
            break;
          }
          await attempt.body?.cancel();
          upstream = attempt;
        }

        if (!upstream || (!upstream.ok && upstream.status !== 206)) {
          return new Response(`Archivo no encontrado: ${cleanRel}`, {
            status:
              upstream && (upstream.status === 404 || upstream.status === 400) ? 404 : 502,
          });
        }

        const mime = guessMime(resolvedRel);
        const headers = new Headers();
        headers.set('Content-Type', mime);
        headers.set('Accept-Ranges', 'bytes');
        headers.set('Cache-Control', 'no-store');
        headers.set('Access-Control-Allow-Origin', '*');
        headers.set('X-Content-Type-Options', 'nosniff');
        if (mime.startsWith('text/html') || mime.startsWith('image/svg+xml')) {
          headers.set(
            'Content-Security-Policy',
            'sandbox allow-scripts allow-forms allow-pointer-lock allow-modals'
          );
        }

        const contentRange = upstream.headers.get('content-range');
        if (contentRange && upstream.status === 206) {
          headers.set('Content-Range', contentRange);
        }
        const contentLength = upstream.headers.get('content-length');
        if (contentLength) {
          headers.set('Content-Length', contentLength);
        }

        return new Response(upstream.body, {
          status: upstream.status === 206 ? 206 : 200,
          headers,
        });
      } catch {
        return new Response('Error al cargar el archivo del juego desde Supabase Storage.', {
          status: 502,
        });
      }
    }

    // Serve Vite/React SPA assets when R2 legacy backend is not active
    if (!env.ARCADE_BUCKET && env.ASSETS && !pathname.startsWith('/api/') && !pathname.startsWith('/play/')) {
      return env.ASSETS.fetch(request);
    }

    // 1. Auth status
    if (request.method === 'GET' && pathname === '/api/auth/status') {
      return jsonResponse(
        {
          configured: Boolean(env.ADMIN_PASSWORD && env.SESSION_SECRET),
          needsSetup: false,
          r2Configured: Boolean(env.ARCADE_BUCKET),
          ownerEmailRequired: Boolean(env.OWNER_EMAIL),
        },
        200,
        cors
      );
    }

    // 2. Login
    if (request.method === 'POST' && pathname === '/api/auth/login') {
      if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
        return jsonResponse(
          {
            error:
              'Faltan los secretos ADMIN_PASSWORD o SESSION_SECRET en Cloudflare Workers.',
          },
          503,
          cors
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        password?: unknown;
        email?: unknown;
      };

      if (typeof body.password !== 'string' || body.password.length === 0) {
        return jsonResponse({ error: 'Introduce tu contraseña.' }, 400, cors);
      }

      if (env.OWNER_EMAIL) {
        const suppliedEmail =
          typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (suppliedEmail !== env.OWNER_EMAIL.trim().toLowerCase()) {
          return jsonResponse({ error: 'Correo electrónico o contraseña incorrectos.' }, 401, cors);
        }
      }

      const [a, b] = await Promise.all([
        sha256Bytes(body.password),
        sha256Bytes(env.ADMIN_PASSWORD),
      ]);
      if (!constantTimeEqual(a, b)) {
        return jsonResponse({ error: 'Correo electrónico o contraseña incorrectos.' }, 401, cors);
      }

      const exp = Date.now() + AUTH_TTL_MS;
      const emailLabel = env.OWNER_EMAIL || (typeof body.email === 'string' ? body.email.trim() : 'propietario');
      const token = await signToken(
        { purpose: 'auth', sub: emailLabel, exp },
        env.SESSION_SECRET
      );

      return jsonResponse({ token, email: emailLabel, expiresAt: exp }, 200, cors);
    }

    const bucket = env.ARCADE_BUCKET;
    if (!bucket) {
      if (env.ASSETS && !pathname.startsWith('/api/') && !pathname.startsWith('/play/')) {
        return env.ASSETS.fetch(request);
      }
      return jsonResponse({ error: 'Ruta no encontrada.' }, 404, cors);
    }

    // 3. Signed cover image delivery
    if (request.method === 'GET' && pathname.startsWith('/api/cover/')) {
      if (!env.SESSION_SECRET) {
        return new Response('Servicio no configurado', { status: 503 });
      }
      const gameId = safeDecodeURIComponent(pathname.slice('/api/cover/'.length));
      const expStr = url.searchParams.get('exp');
      const sig = url.searchParams.get('sig');
      if (!gameId || !isValidId(gameId) || !expStr || !sig) {
        return new Response('Acceso no autorizado', { status: 403 });
      }
      const exp = Number(expStr);
      if (!Number.isFinite(exp) || exp <= Date.now()) {
        return new Response('Enlace expirado', { status: 403 });
      }

      const key = await importHmacKey(env.SESSION_SECRET);
      const sigBytes = fromBase64Url(sig);
      if (!sigBytes) return new Response('Firma inválida', { status: 403 });
      const ok = await crypto.subtle.verify(
        'HMAC',
        key,
        sigBytes,
        new TextEncoder().encode(`cover:${gameId}:${exp}`)
      );
      if (!ok) return new Response('Firma inválida', { status: 403 });

      const games = await readLibraryIndex(bucket);
      const game = games.find((g) => g.id === gameId);
      if (!game || !game.coverKey) {
        return new Response('Portada no encontrada', { status: 404 });
      }

      const coverObj = await bucket.get(game.coverKey);
      if (!coverObj) {
        return new Response('Portada no encontrada', { status: 404 });
      }

      return new Response(coverObj.body, {
        status: 200,
        headers: {
          'Content-Type': coverObj.httpMetadata?.contentType || guessMime(game.coverKey),
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    // 4. Isolated game player asset & HTML delivery (/play/:playToken/*)
    if (request.method === 'GET' && pathname.startsWith('/play/')) {
      if (!env.SESSION_SECRET) {
        return new Response('Servicio no configurado', { status: 503 });
      }
      const rest = pathname.slice('/play/'.length);
      const slashIdx = rest.indexOf('/');
      if (slashIdx === -1) {
        return new Response('Ruta de juego inválida', { status: 400 });
      }
      const playToken = rest.slice(0, slashIdx);
      const rawRelPath = rest.slice(slashIdx + 1);

      const payload = await verifyToken(playToken, env.SESSION_SECRET);
      if (!payload || payload.purpose !== 'play' || !payload.storagePrefix) {
        return new Response('Sesión de juego expirada o no autorizada.', { status: 403 });
      }

      let decodedRel = rawRelPath;
      try {
        decodedRel = decodeURIComponent(rawRelPath);
      } catch {
        decodedRel = rawRelPath;
      }
      if (!decodedRel || decodedRel.endsWith('/')) {
        decodedRel += 'index.html';
      }
      const cleanRel = sanitizeRelativePath(decodedRel);
      if (!cleanRel) {
        return new Response('Ruta no permitida', { status: 400 });
      }

      const resolved = await resolveR2GameObject(
        bucket,
        payload.storagePrefix,
        cleanRel,
        request.headers.get('Range')
      );

      if (!resolved) {
        return new Response(`Archivo no encontrado: ${cleanRel}`, { status: 404 });
      }

      const mime = resolved.obj.httpMetadata?.contentType || guessMime(resolved.resolvedPath);
      const headers = new Headers();
      headers.set('Content-Type', mime);
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', 'no-store');

      const allowedAncestors = (env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const frameAncestors = ["'self'", ...allowedAncestors].join(' ');
      headers.set('Content-Security-Policy', `frame-ancestors ${frameAncestors}`);

      if (resolved.isRange && resolved.rangeStart !== undefined && resolved.rangeEnd !== undefined && resolved.fullSize !== undefined) {
        headers.set(
          'Content-Range',
          `bytes ${resolved.rangeStart}-${resolved.rangeEnd}/${resolved.fullSize}`
        );
        headers.set('Content-Length', String(resolved.rangeEnd - resolved.rangeStart + 1));
        return new Response(resolved.obj.body, { status: 206, headers });
      }

      headers.set('Content-Length', String(resolved.obj.size));
      return new Response(resolved.obj.body, { status: 200, headers });
    }

    // === All routes below require authenticated owner Bearer token ===
    const authPayload = await requireAuth(request, env);
    if (!authPayload) {
      return jsonResponse({ error: 'No autorizado. Inicia sesión primero.' }, 401, cors);
    }

    // 5. List games
    if (request.method === 'GET' && pathname === '/api/games') {
      const games = await readLibraryIndex(bucket);
      games.sort((a, b) => b.createdAtMs - a.createdAtMs);

      const exp = Date.now() + COVER_TTL_MS;
      const key = await importHmacKey(env.SESSION_SECRET!);

      const enriched = await Promise.all(
        games.map(async (g) => {
          let coverUrl: string | null = null;
          if (g.coverKey) {
            const sigBuf = await crypto.subtle.sign(
              'HMAC',
              key,
              new TextEncoder().encode(`cover:${g.id}:${exp}`)
            );
            const sig = toBase64Url(new Uint8Array(sigBuf));
            coverUrl = `/api/cover/${encodeURIComponent(g.id)}?exp=${exp}&sig=${sig}`;
          }
          return { ...g, coverUrl };
        })
      );

      return jsonResponse({ games: enriched }, 200, cors);
    }

    // 6. Upload single original game file directly into R2 preserving folder structure
    if (request.method === 'PUT' && pathname === '/api/games/file') {
      const storageSlug = request.headers.get('X-Storage-Prefix') || '';
      const rawFilePath = safeDecodeURIComponent(request.headers.get('X-File-Path') || '');

      if (!/^juegos\/[a-zA-Z0-9_-]{1,128}$/.test(storageSlug)) {
        return jsonResponse({ error: 'Prefijo de almacenamiento inválido.' }, 400, cors);
      }

      const cleanPath = rawFilePath ? sanitizeRelativePath(rawFilePath) : null;
      if (!cleanPath) {
        return jsonResponse({ error: 'Ruta de archivo inválida.' }, 400, cors);
      }

      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_SINGLE_FILE_BYTES) {
        return jsonResponse(
          { error: `El archivo "${cleanPath}" supera el límite de 25 MB por archivo.` },
          413,
          cors
        );
      }

      const contentType =
        request.headers.get('Content-Type') || guessMime(cleanPath);

      await bucket.put(`${storageSlug}/${cleanPath}`, bytes, {
        httpMetadata: { contentType },
      });

      return jsonResponse({ ok: true, path: cleanPath }, 200, cors);
    }

    // 7. Upload custom cover image
    if (request.method === 'PUT' && pathname === '/api/games/cover') {
      const gameId = request.headers.get('X-Game-Id') || '';
      const ext = (request.headers.get('X-Cover-Ext') || 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'jpg';
      if (!isValidId(gameId)) {
        return jsonResponse({ error: 'ID de juego inválido.' }, 400, cors);
      }

      const contentType = request.headers.get('Content-Type') || 'image/jpeg';
      if (!contentType.startsWith('image/')) {
        return jsonResponse({ error: 'La portada debe ser una imagen válida.' }, 400, cors);
      }

      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > 5 * 1024 * 1024) {
        return jsonResponse({ error: 'La imagen de portada supera los 5 MB.' }, 413, cors);
      }

      const coverKey = `portadas/${gameId}/cover-${Date.now()}.${ext}`;
      await bucket.put(coverKey, bytes, {
        httpMetadata: { contentType },
      });

      return jsonResponse({ ok: true, coverKey }, 200, cors);
    }

    // 8. Save new game metadata to library index
    if (request.method === 'POST' && pathname === '/api/games') {
      const body = (await request.json().catch(() => ({}))) as Partial<StoredGameMetadata>;
      if (!isValidId(body.id)) {
        return jsonResponse({ error: 'ID de juego inválido.' }, 400, cors);
      }
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : '';
      if (!title) {
        return jsonResponse({ error: 'El nombre del juego es obligatorio.' }, 400, cors);
      }
      const description =
        typeof body.description === 'string' ? body.description.trim().slice(0, 220) : '';
      const category =
        typeof body.category === 'string' && body.category.trim()
          ? body.category.trim().slice(0, 40)
          : 'General';
      const entryPath =
        typeof body.entryPath === 'string' ? sanitizeRelativePath(body.entryPath) : null;
      if (!entryPath) {
        return jsonResponse({ error: 'Ruta HTML principal inválida.' }, 400, cors);
      }
      const storagePrefix = typeof body.storagePrefix === 'string' ? body.storagePrefix : '';
      if (!/^juegos\/[a-zA-Z0-9_-]{1,128}$/.test(storagePrefix)) {
        return jsonResponse({ error: 'Prefijo de almacenamiento inválido.' }, 400, cors);
      }
      const fileCount = Number(body.fileCount ?? 0);
      const totalSize = Number(body.totalSize ?? 0);
      if (
        !Number.isInteger(fileCount) ||
        fileCount < 1 ||
        fileCount > MAX_FILES_PER_GAME ||
        !Number.isFinite(totalSize) ||
        totalSize < 0 ||
        totalSize > MAX_GAME_TOTAL_BYTES
      ) {
        return jsonResponse({ error: 'El tamaño o cantidad de archivos supera los límites permitidos.' }, 400, cors);
      }

      const htmlPaths = Array.isArray(body.htmlPaths)
        ? body.htmlPaths
            .map((p) => (typeof p === 'string' ? sanitizeRelativePath(p) : null))
            .filter((p): p is string => Boolean(p))
            .slice(0, 50)
        : [entryPath];

      const sourceType =
        body.sourceType === 'zip' || body.sourceType === 'folder' ? body.sourceType : 'html';
      const coverKey =
        typeof body.coverKey === 'string' && body.coverKey.startsWith(`portadas/${body.id}/`)
          ? body.coverKey
          : null;

      const now = Date.now();
      const record: StoredGameMetadata = {
        id: body.id,
        title,
        description,
        category,
        coverKey,
        entryPath,
        htmlPaths: htmlPaths.length > 0 ? htmlPaths : [entryPath],
        fileCount,
        totalSize,
        sourceType,
        storagePrefix,
        createdAtMs: now,
        updatedAtMs: now,
      };

      const games = await readLibraryIndex(bucket);
      const nextGames = [record, ...games.filter((g) => g.id !== record.id)];
      await writeLibraryIndex(bucket, nextGames);

      let coverUrl: string | null = null;
      if (record.coverKey) {
        const exp = Date.now() + COVER_TTL_MS;
        const key = await importHmacKey(env.SESSION_SECRET!);
        const sigBuf = await crypto.subtle.sign(
          'HMAC',
          key,
          new TextEncoder().encode(`cover:${record.id}:${exp}`)
        );
        coverUrl = `/api/cover/${encodeURIComponent(record.id)}?exp=${exp}&sig=${toBase64Url(new Uint8Array(sigBuf))}`;
      }

      return jsonResponse({ game: { ...record, coverUrl } }, 201, cors);
    }

    // 9. Update game metadata
    if (request.method === 'PATCH' && pathname.startsWith('/api/games/')) {
      const gameId = safeDecodeURIComponent(pathname.slice('/api/games/'.length));
      if (!gameId || !isValidId(gameId)) {
        return jsonResponse({ error: 'ID inválido.' }, 400, cors);
      }

      const games = await readLibraryIndex(bucket);
      const idx = games.findIndex((g) => g.id === gameId);
      if (idx === -1) {
        return jsonResponse({ error: 'Juego no encontrado.' }, 404, cors);
      }

      const existing = games[idx];
      const body = (await request.json().catch(() => ({}))) as {
        title?: unknown;
        description?: unknown;
        category?: unknown;
        entryPath?: unknown;
        coverKey?: unknown;
        removeCover?: unknown;
      };

      const title =
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim().slice(0, 80)
          : existing.title;
      const description =
        typeof body.description === 'string'
          ? body.description.trim().slice(0, 220)
          : existing.description;
      const category =
        typeof body.category === 'string' && body.category.trim()
          ? body.category.trim().slice(0, 40)
          : existing.category || 'General';
      const entryPath =
        typeof body.entryPath === 'string'
          ? sanitizeRelativePath(body.entryPath) || existing.entryPath
          : existing.entryPath;

      let coverKey = existing.coverKey;
      if (body.removeCover === true) {
        if (existing.coverKey) {
          await bucket.delete(existing.coverKey);
        }
        coverKey = null;
      } else if (
        typeof body.coverKey === 'string' &&
        body.coverKey.startsWith(`portadas/${gameId}/`)
      ) {
        if (existing.coverKey && existing.coverKey !== body.coverKey) {
          await bucket.delete(existing.coverKey);
        }
        coverKey = body.coverKey;
      }

      const updated: StoredGameMetadata = {
        ...existing,
        title,
        description,
        category,
        entryPath,
        coverKey,
        updatedAtMs: Date.now(),
      };

      games[idx] = updated;
      await writeLibraryIndex(bucket, games);

      let coverUrl: string | null = null;
      if (updated.coverKey) {
        const exp = Date.now() + COVER_TTL_MS;
        const key = await importHmacKey(env.SESSION_SECRET!);
        const sigBuf = await crypto.subtle.sign(
          'HMAC',
          key,
          new TextEncoder().encode(`cover:${updated.id}:${exp}`)
        );
        coverUrl = `/api/cover/${encodeURIComponent(updated.id)}?exp=${exp}&sig=${toBase64Url(new Uint8Array(sigBuf))}`;
      }

      return jsonResponse({ game: { ...updated, coverUrl } }, 200, cors);
    }

    // 10. Delete game & all R2 objects
    if (request.method === 'DELETE' && pathname.startsWith('/api/games/')) {
      const gameId = safeDecodeURIComponent(pathname.slice('/api/games/'.length));
      if (!gameId || !isValidId(gameId)) {
        return jsonResponse({ error: 'ID inválido.' }, 400, cors);
      }

      const games = await readLibraryIndex(bucket);
      const target = games.find((g) => g.id === gameId);
      if (!target) {
        return jsonResponse({ error: 'Juego no encontrado.' }, 404, cors);
      }

      await deletePrefixObjects(bucket, `${target.storagePrefix}/`);
      await deletePrefixObjects(bucket, `portadas/${gameId}/`);

      await writeLibraryIndex(
        bucket,
        games.filter((g) => g.id !== gameId)
      );

      return jsonResponse({ ok: true }, 200, cors);
    }

    // 11. Create isolated play session token
    if (request.method === 'POST' && pathname === '/api/play-session') {
      const body = (await request.json().catch(() => ({}))) as { gameId?: unknown };
      if (!isValidId(body.gameId)) {
        return jsonResponse({ error: 'ID de juego inválido.' }, 400, cors);
      }

      const games = await readLibraryIndex(bucket);
      const game = games.find((g) => g.id === body.gameId);
      if (!game) {
        return jsonResponse({ error: 'Juego no encontrado.' }, 404, cors);
      }

      const playToken = await signToken(
        {
          purpose: 'play',
          sub: authPayload.sub,
          gameId: game.id,
          storagePrefix: game.storagePrefix,
          exp: Date.now() + PLAY_TTL_MS,
        },
        env.SESSION_SECRET!
      );

      return jsonResponse(
        {
          playUrl: `/play/${playToken}/${encodeUriPath(game.entryPath)}`,
        },
        200,
        cors
      );
    }

    return jsonResponse({ error: 'Ruta no encontrada.' }, 404, cors);
  },
};

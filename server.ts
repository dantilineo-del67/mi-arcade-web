import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  isS3SafeStoragePath,
  toSafeStoragePath,
} from './src/lib/storagePath.ts';
import {
  querySupabaseBucketUsage,
  resolveStorageQuotaBytes,
} from './src/lib/storageUsage.ts';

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
  purpose: 'auth' | 'play';
  sub: string;
  storagePrefix?: string;
  gameId?: string;
  exp: number;
}

const PORT = 3000;
const LIBRARY_INDEX_KEY = 'metadata/library.json';
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_GAME_TOTAL_BYTES = 250 * 1024 * 1024;
const MAX_FILES_PER_GAME = 5000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const PLAY_TTL_MS = 4 * 60 * 60 * 1000;
const COVER_TTL_MS = 2 * 60 * 60 * 1000;

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length > 0
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

let claimedPasswordHash: { salt: string; hashHex: string } | null = null;

function isR2Configured(): boolean {
  return Boolean(
    process.env.R2_ACCOUNT_ID?.trim() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim()
  );
}

function getR2Client(): { client: S3Client; bucket: string } | null {
  if (!isR2Configured()) return null;
  const accountId = process.env.R2_ACCOUNT_ID!.trim();
  const bucket = process.env.R2_BUCKET_NAME?.trim() || 'mi-arcade-juegos';

  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!.trim(),
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!.trim(),
    },
  });

  return { client, bucket };
}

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

function guessMime(filePath: string): string {
  const clean = filePath.split('?')[0].split('#')[0];
  const dot = clean.lastIndexOf('.');
  if (dot === -1) return 'application/octet-stream';
  return MIME_MAP[clean.slice(dot + 1).toLowerCase()] || 'application/octet-stream';
}

function signHmac(dataStr: string): string {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(dataStr)
    .digest('base64url');
}

function signToken(payload: TokenPayload): string {
  const dataB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = signHmac(dataB64);
  return `${dataB64}.${sig}`;
}

function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [dataB64, sigB64] = parts;
  const expectedSig = signHmac(dataB64);
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(dataB64, 'base64url').toString('utf-8')) as TokenPayload;
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function verifyPassword(provided: string): boolean {
  const envPass = process.env.ADMIN_PASSWORD?.trim();
  if (envPass) {
    const a = crypto.createHash('sha256').update(provided).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (claimedPasswordHash) {
    const derived = crypto.scryptSync(provided, claimedPasswordHash.salt, 64);
    const stored = Buffer.from(claimedPasswordHash.hashHex, 'hex');
    return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
  }
  return false;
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

function encodeUriPath(relPath: string): string {
  return relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function readLibraryIndex(r2: { client: S3Client; bucket: string }): Promise<StoredGameMetadata[]> {
  try {
    const res = await r2.client.send(
      new GetObjectCommand({ Bucket: r2.bucket, Key: LIBRARY_INDEX_KEY })
    );
    const text = await res.Body?.transformToString('utf-8');
    if (!text) return [];
    const parsed = JSON.parse(text) as StoredGameMetadata[];
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
    if (name === 'NoSuchKey' || name === 'NotFound') return [];
    throw err;
  }
}

async function writeLibraryIndex(
  r2: { client: S3Client; bucket: string },
  games: StoredGameMetadata[]
): Promise<void> {
  await r2.client.send(
    new PutObjectCommand({
      Bucket: r2.bucket,
      Key: LIBRARY_INDEX_KEY,
      Body: JSON.stringify(games),
      ContentType: 'application/json; charset=utf-8',
    })
  );
}

async function deleteR2Prefix(
  r2: { client: S3Client; bucket: string },
  prefix: string
): Promise<void> {
  let token: string | undefined;
  do {
    const listed = await r2.client.send(
      new ListObjectsV2Command({
        Bucket: r2.bucket,
        Prefix: prefix,
        ContinuationToken: token,
      })
    );
    const keys = (listed.Contents ?? [])
      .map((o) => o.Key)
      .filter((k): k is string => Boolean(k));
    if (keys.length > 0) {
      await r2.client.send(
        new DeleteObjectsCommand({
          Bucket: r2.bucket,
          Delete: { Objects: keys.map((Key) => ({ Key })) },
        })
      );
    }
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
}

function requireBearerAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'No autorizado. Inicia sesión primero.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifyToken(token);
  if (!payload || payload.purpose !== 'auth') {
    res.status(401).json({ error: 'Sesión expirada o inválida.' });
    return;
  }
  (req as Request & { authUser?: TokenPayload }).authUser = payload;
  next();
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  const jsonParser = express.json({ limit: '2mb' });

  app.get('/api/auth/status', (_req, res) => {
    const hasEnvPass = Boolean(process.env.ADMIN_PASSWORD?.trim());
    const needsSetup = !hasEnvPass && claimedPasswordHash === null;
    res.json({
      configured: true,
      needsSetup,
      r2Configured: isR2Configured(),
      ownerEmailRequired: Boolean(process.env.OWNER_EMAIL?.trim()),
    });
  });

  app.post('/api/auth/setup', jsonParser, (req, res) => {
    if (process.env.ADMIN_PASSWORD?.trim() || claimedPasswordHash !== null) {
      res.status(409).json({ error: 'La contraseña de acceso ya ha sido configurada.' });
      return;
    }

    const body = req.body as { password?: unknown; email?: unknown };
    if (typeof body.password !== 'string' || body.password.length < 6) {
      res.status(400).json({ error: 'Elige una contraseña de al menos 6 caracteres.' });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.scryptSync(body.password, salt, 64).toString('hex');
    claimedPasswordHash = { salt, hashHex };

    const emailLabel =
      process.env.OWNER_EMAIL?.trim() ||
      (typeof body.email === 'string' && body.email.trim() ? body.email.trim() : 'propietario');
    const exp = Date.now() + AUTH_TTL_MS;
    const token = signToken({ purpose: 'auth', sub: emailLabel, exp });

    res.status(201).json({ token, email: emailLabel, expiresAt: exp });
  });

  app.post('/api/auth/login', jsonParser, (req, res) => {
    const body = req.body as { password?: unknown; email?: unknown };
    if (typeof body.password !== 'string' || body.password.length === 0) {
      res.status(400).json({ error: 'Introduce tu contraseña.' });
      return;
    }

    if (!process.env.ADMIN_PASSWORD?.trim() && claimedPasswordHash === null) {
      res.status(409).json({ error: 'Configura primero tu contraseña de acceso.' });
      return;
    }

    const ownerEmail = process.env.OWNER_EMAIL?.trim();
    if (ownerEmail) {
      const suppliedEmail =
        typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (suppliedEmail !== ownerEmail.toLowerCase()) {
        res.status(401).json({ error: 'Correo electrónico o contraseña incorrectos.' });
        return;
      }
    }

    if (!verifyPassword(body.password)) {
      res.status(401).json({ error: 'Correo electrónico o contraseña incorrectos.' });
      return;
    }

    const emailLabel =
      ownerEmail ||
      (typeof body.email === 'string' && body.email.trim() ? body.email.trim() : 'propietario');
    const exp = Date.now() + AUTH_TTL_MS;
    const token = signToken({ purpose: 'auth', sub: emailLabel, exp });
    res.json({ token, email: emailLabel, expiresAt: exp });
  });

  app.get('/api/cover/:gameId', async (req, res) => {
    const r2 = getR2Client();
    if (!r2) {
      res.status(503).send('Cloudflare R2 no configurado.');
      return;
    }
    const gameId = req.params.gameId;
    const expStr = typeof req.query.exp === 'string' ? req.query.exp : '';
    const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
    const exp = Number(expStr);

    if (!isValidId(gameId) || !Number.isFinite(exp) || exp <= Date.now() || !sig) {
      res.status(403).send('Enlace de portada inválido o expirado.');
      return;
    }

    const expectedSig = signHmac(`cover:${gameId}:${exp}`);
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).send('Firma inválida.');
      return;
    }

    const games = await readLibraryIndex(r2);
    const game = games.find((g) => g.id === gameId);
    if (!game || !game.coverKey) {
      res.status(404).send('Portada no encontrada.');
      return;
    }

    try {
      const obj = await r2.client.send(
        new GetObjectCommand({ Bucket: r2.bucket, Key: game.coverKey })
      );
      const bytes = await obj.Body?.transformToByteArray();
      if (!bytes) {
        res.status(404).send('Portada vacía.');
        return;
      }
      res.setHeader('Content-Type', obj.ContentType || guessMime(game.coverKey));
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(Buffer.from(bytes));
    } catch {
      res.status(404).send('Portada no encontrada.');
    }
  });

  const getSupabasePublicJuegosBase = (): string | null => {
    const raw = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      return `${parsed.origin}/storage/v1/object/public/juegos`;
    } catch {
      return null;
    }
  };

  app.get('/api/play-proxy-status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ available: Boolean(getSupabasePublicJuegosBase()) });
  });

  app.get('/api/storage-usage', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
    const publishableKey = (
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      ''
    ).trim();

    if (!supabaseUrl || !publishableKey) {
      res.status(503).json({ error: 'No se pudo consultar el almacenamiento' });
      return;
    }

    const quotaBytes = resolveStorageQuotaBytes(
      process.env.SUPABASE_STORAGE_QUOTA_BYTES || process.env.VITE_SUPABASE_STORAGE_QUOTA_BYTES
    );

    try {
      const usage = await querySupabaseBucketUsage({
        supabaseUrl,
        publishableKey,
        bucket: 'juegos',
        quotaBytes,
      });
      res.json({
        bucket: usage.bucket,
        usedBytes: usage.usedBytes,
        availableBytes: usage.availableBytes,
        capacityBytes: usage.capacityBytes,
        percentage: usage.percentage,
        fileCount: usage.fileCount,
      });
    } catch {
      res.status(502).json({ error: 'No se pudo consultar el almacenamiento' });
    }
  });

  app.get('/play/sb/*', async (req, res) => {
    const basePublicUrl = getSupabasePublicJuegosBase();
    if (!basePublicUrl) {
      res.status(503).send('Supabase URL no configurada en el servidor.');
      return;
    }

    const prefix = '/play/sb/';
    const rawTail = req.path.startsWith(prefix) ? req.path.slice(prefix.length) : '';
    let decodedRel = rawTail;
    try {
      decodedRel = decodeURIComponent(rawTail);
    } catch {
      res.status(400).send('Ruta no válida.');
      return;
    }

    if (!decodedRel || decodedRel.endsWith('/')) {
      decodedRel += 'index.html';
    }
    const cleanRel = sanitizeRelativePath(decodedRel);
    if (!cleanRel) {
      res.status(400).send('Ruta no permitida.');
      return;
    }

    const normalizedRel = toSafeStoragePath(cleanRel);
    const candidateRels = isS3SafeStoragePath(cleanRel)
      ? normalizedRel && normalizedRel !== cleanRel
        ? [cleanRel, normalizedRel]
        : [cleanRel]
      : normalizedRel
        ? [normalizedRel]
        : [cleanRel];

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

    try {
      let upstream: globalThis.Response | null = null;
      let resolvedRel = candidateRels[0];

      for (const relCandidate of candidateRels) {
        const targetUrl = `${basePublicUrl}/${encodeUriPath(relCandidate)}`;
        const resAttempt = await fetch(targetUrl, {
          headers: rangeHeader ? { Range: rangeHeader } : undefined,
        });
        if (resAttempt.ok || resAttempt.status === 206) {
          upstream = resAttempt;
          resolvedRel = relCandidate;
          break;
        }
        upstream = resAttempt;
      }

      if (!upstream || (!upstream.ok && upstream.status !== 206)) {
        res
          .status(upstream && (upstream.status === 404 || upstream.status === 400) ? 404 : 502)
          .send(`Archivo no encontrado: ${cleanRel}`);
        return;
      }

      const buf = Buffer.from(await upstream.arrayBuffer());
      const mime = guessMime(resolvedRel);

      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', mime);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (mime.startsWith('text/html') || mime.startsWith('image/svg+xml')) {
        res.setHeader(
          'Content-Security-Policy',
          'sandbox allow-scripts allow-forms allow-pointer-lock allow-modals'
        );
      }

      const contentRange = upstream.headers.get('content-range');
      if (contentRange && upstream.status === 206) {
        res.setHeader('Content-Range', contentRange);
      }
      res.setHeader('Content-Length', String(buf.byteLength));
      res.send(buf);
    } catch {
      res.status(502).send('Error al cargar el archivo del juego desde Supabase Storage.');
    }
  });

  app.get('/play/:playToken/*', async (req, res) => {
    const playToken = req.params.playToken;
    const payload = verifyToken(playToken);
    if (!payload || payload.purpose !== 'play' || !payload.storagePrefix) {
      res.status(403).send('Sesión de juego expirada o no autorizada.');
      return;
    }

    const r2 = getR2Client();
    if (!r2) {
      res.status(503).send('Cloudflare R2 no configurado.');
      return;
    }

    const prefix = `/play/${playToken}/`;
    const rawTail = req.path.startsWith(prefix) ? req.path.slice(prefix.length) : '';
    let decodedRel = rawTail;
    try {
      decodedRel = decodeURIComponent(rawTail);
    } catch {
      decodedRel = rawTail;
    }
    if (!decodedRel || decodedRel.endsWith('/')) {
      decodedRel += 'index.html';
    }
    const cleanRel = sanitizeRelativePath(decodedRel);
    if (!cleanRel) {
      res.status(400).send('Ruta no permitida.');
      return;
    }

    let targetKey = `${payload.storagePrefix}/${cleanRel}`;
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

    const tryGet = async (key: string) => {
      return r2.client.send(
        new GetObjectCommand({
          Bucket: r2.bucket,
          Key: key,
          Range: rangeHeader,
        })
      );
    };

    try {
      let obj;
      try {
        obj = await tryGet(targetKey);
      } catch {
        // Case-insensitive or folder/index.html fallback
        const lowerTarget = `${payload.storagePrefix}/${cleanRel}`.toLowerCase();
        const indexTarget = `${lowerTarget}/index.html`;
        const listed = await r2.client.send(
          new ListObjectsV2Command({
            Bucket: r2.bucket,
            Prefix: `${payload.storagePrefix}/`,
          })
        );
        const found =
          (listed.Contents ?? []).find((o) => o.Key?.toLowerCase() === lowerTarget) ||
          (listed.Contents ?? []).find((o) => o.Key?.toLowerCase() === indexTarget);
        if (!found?.Key) {
          res.status(404).send(`Archivo no encontrado: ${cleanRel}`);
          return;
        }
        targetKey = found.Key;
        obj = await tryGet(targetKey);
      }

      const bytes = await obj.Body?.transformToByteArray();
      if (!bytes) {
        res.status(404).send(`Archivo vacío: ${cleanRel}`);
        return;
      }

      res.status(obj.ContentRange ? 206 : 200);
      res.setHeader('Content-Type', obj.ContentType || guessMime(targetKey));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
      if (obj.ContentRange) {
        res.setHeader('Content-Range', obj.ContentRange);
      }
      res.setHeader('Content-Length', String(bytes.byteLength));
      res.send(Buffer.from(bytes));
    } catch {
      res.status(502).send('Error al leer el archivo desde Cloudflare R2.');
    }
  });

  app.get('/api/games', requireBearerAuth, async (_req, res) => {
    const r2 = getR2Client();
    if (!r2) {
      res.status(503).json({
        error:
          'Cloudflare R2 no está configurado todavía en las variables del servidor (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME).',
      });
      return;
    }

    try {
      const games = await readLibraryIndex(r2);
      games.sort((a, b) => b.createdAtMs - a.createdAtMs);

      const exp = Date.now() + COVER_TTL_MS;
      const enriched = games.map((g) => {
        const coverUrl = g.coverKey
          ? `/api/cover/${encodeURIComponent(g.id)}?exp=${exp}&sig=${signHmac(`cover:${g.id}:${exp}`)}`
          : null;
        return { ...g, coverUrl };
      });

      res.json({ games: enriched });
    } catch (err) {
      res.status(502).json({
        error: `No se pudo leer la biblioteca en Cloudflare R2: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.put(
    '/api/games/file',
    requireBearerAuth,
    express.raw({ type: '*/*', limit: '26mb' }),
    async (req, res) => {
      const r2 = getR2Client();
      if (!r2) {
        res.status(503).json({ error: 'Cloudflare R2 no está configurado en el servidor.' });
        return;
      }

      const storageSlug = String(req.headers['x-storage-prefix'] || '');
      let rawFilePath = '';
      try {
        rawFilePath = decodeURIComponent(String(req.headers['x-file-path'] || ''));
      } catch {
        res.status(400).json({ error: 'Ruta de archivo inválida.' });
        return;
      }

      if (!/^juegos\/[a-zA-Z0-9_-]{1,128}$/.test(storageSlug)) {
        res.status(400).json({ error: 'Prefijo de almacenamiento inválido.' });
        return;
      }

      const cleanPath = sanitizeRelativePath(rawFilePath);
      if (!cleanPath) {
        res.status(400).json({ error: 'Ruta de archivo inválida.' });
        return;
      }

      const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (bodyBuf.byteLength > MAX_SINGLE_FILE_BYTES) {
        res.status(413).json({ error: `El archivo "${cleanPath}" supera el límite de 25 MB.` });
        return;
      }

      const contentType = String(req.headers['content-type'] || '') || guessMime(cleanPath);
      await r2.client.send(
        new PutObjectCommand({
          Bucket: r2.bucket,
          Key: `${storageSlug}/${cleanPath}`,
          Body: bodyBuf,
          ContentType: contentType,
        })
      );

      res.json({ ok: true, path: cleanPath });
    }
  );

  app.put(
    '/api/games/cover',
    requireBearerAuth,
    express.raw({ type: '*/*', limit: '6mb' }),
    async (req, res) => {
      const r2 = getR2Client();
      if (!r2) {
        res.status(503).json({ error: 'Cloudflare R2 no está configurado en el servidor.' });
        return;
      }

      const gameId = String(req.headers['x-game-id'] || '');
      const ext =
        String(req.headers['x-cover-ext'] || 'jpg')
          .replace(/[^a-z0-9]/gi, '')
          .slice(0, 5) || 'jpg';

      if (!isValidId(gameId)) {
        res.status(400).json({ error: 'ID de juego inválido.' });
        return;
      }

      const contentType = String(req.headers['content-type'] || 'image/jpeg');
      if (!contentType.startsWith('image/')) {
        res.status(400).json({ error: 'La portada debe ser una imagen válida.' });
        return;
      }

      const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (bodyBuf.byteLength > 5 * 1024 * 1024) {
        res.status(413).json({ error: 'La portada supera el límite de 5 MB.' });
        return;
      }

      const coverKey = `portadas/${gameId}/cover-${Date.now()}.${ext}`;
      await r2.client.send(
        new PutObjectCommand({
          Bucket: r2.bucket,
          Key: coverKey,
          Body: bodyBuf,
          ContentType: contentType,
        })
      );

      res.json({ ok: true, coverKey });
    }
  );

  app.post('/api/games', requireBearerAuth, jsonParser, async (req, res) => {
    const r2 = getR2Client();
    if (!r2) {
      res.status(503).json({ error: 'Cloudflare R2 no está configurado en el servidor.' });
      return;
    }

    const body = req.body as Partial<StoredGameMetadata>;
    if (!isValidId(body.id)) {
      res.status(400).json({ error: 'ID de juego inválido.' });
      return;
    }
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : '';
    if (!title) {
      res.status(400).json({ error: 'El nombre del juego es obligatorio.' });
      return;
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
      res.status(400).json({ error: 'Ruta HTML principal inválida.' });
      return;
    }
    const storagePrefix = typeof body.storagePrefix === 'string' ? body.storagePrefix : '';
    if (!/^juegos\/[a-zA-Z0-9_-]{1,128}$/.test(storagePrefix)) {
      res.status(400).json({ error: 'Prefijo de almacenamiento inválido.' });
      return;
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
      res.status(400).json({ error: 'El tamaño o cantidad de archivos supera los límites permitidos.' });
      return;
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

    const games = await readLibraryIndex(r2);
    const nextGames = [record, ...games.filter((g) => g.id !== record.id)];
    await writeLibraryIndex(r2, nextGames);

    const exp = Date.now() + COVER_TTL_MS;
    const coverUrl = record.coverKey
      ? `/api/cover/${encodeURIComponent(record.id)}?exp=${exp}&sig=${signHmac(`cover:${record.id}:${exp}`)}`
      : null;

    res.status(201).json({ game: { ...record, coverUrl } });
  });

  app.patch('/api/games/:gameId', requireBearerAuth, jsonParser, async (req, res) => {
    const r2 = getR2Client();
    if (!r2) {
      res.status(503).json({ error: 'Cloudflare R2 no está configurado en el servidor.' });
      return;
    }

    const gameId = req.params.gameId;
    if (!isValidId(gameId)) {
      res.status(400).json({ error: 'ID inválido.' });
      return;
    }

    const games = await readLibraryIndex(r2);
    const idx = games.findIndex((g) => g.id === gameId);
    if (idx === -1) {
      res.status(404).json({ error: 'Juego no encontrado.' });
      return;
    }

    const existing = games[idx];
    const body = req.body as {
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
        await deleteR2Prefix(r2, `portadas/${gameId}/`);
      }
      coverKey = null;
    } else if (
      typeof body.coverKey === 'string' &&
      body.coverKey.startsWith(`portadas/${gameId}/`)
    ) {
      if (existing.coverKey && existing.coverKey !== body.coverKey) {
        await r2.client.send(
          new DeleteObjectsCommand({
            Bucket: r2.bucket,
            Delete: { Objects: [{ Key: existing.coverKey }] },
          })
        );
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
    await writeLibraryIndex(r2, games);

    const exp = Date.now() + COVER_TTL_MS;
    const coverUrl = updated.coverKey
      ? `/api/cover/${encodeURIComponent(updated.id)}?exp=${exp}&sig=${signHmac(`cover:${updated.id}:${exp}`)}`
      : null;

    res.json({ game: { ...updated, coverUrl } });
  });

  app.delete('/api/games/:gameId', requireBearerAuth, async (req, res) => {
    const r2 = getR2Client();
    if (!r2) {
      res.status(503).json({ error: 'Cloudflare R2 no está configurado en el servidor.' });
      return;
    }

    const gameId = req.params.gameId;
    if (!isValidId(gameId)) {
      res.status(400).json({ error: 'ID inválido.' });
      return;
    }

    const games = await readLibraryIndex(r2);
    const target = games.find((g) => g.id === gameId);
    if (!target) {
      res.status(404).json({ error: 'Juego no encontrado.' });
      return;
    }

    await deleteR2Prefix(r2, `${target.storagePrefix}/`);
    await deleteR2Prefix(r2, `portadas/${gameId}/`);
    await writeLibraryIndex(
      r2,
      games.filter((g) => g.id !== gameId)
    );

    res.json({ ok: true });
  });

  app.post('/api/play-session', requireBearerAuth, jsonParser, async (req, res) => {
    const r2 = getR2Client();
    if (!r2) {
      res.status(503).json({ error: 'Cloudflare R2 no está configurado en el servidor.' });
      return;
    }

    const body = req.body as { gameId?: unknown };
    if (!isValidId(body.gameId)) {
      res.status(400).json({ error: 'ID de juego inválido.' });
      return;
    }

    const games = await readLibraryIndex(r2);
    const game = games.find((g) => g.id === body.gameId);
    if (!game) {
      res.status(404).json({ error: 'Juego no encontrado.' });
      return;
    }

    const playToken = signToken({
      purpose: 'play',
      sub: (req as Request & { authUser?: TokenPayload }).authUser?.sub || 'owner',
      gameId: game.id,
      storagePrefix: game.storagePrefix,
      exp: Date.now() + PLAY_TTL_MS,
    });

    res.json({
      playUrl: `/play/${playToken}/${encodeUriPath(game.entryPath)}`,
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Mi Arcade server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();

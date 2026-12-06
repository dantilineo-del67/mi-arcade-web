import type { ParsedGameImport } from './importer';
import {
  encodeUriPath,
  sanitizeRelativePath,
  toSafeStoragePath,
} from './storagePath';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  SUPABASE_BUCKET,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_TABLE,
  SUPABASE_URL,
} from './supabase';
import {
  buildBucketStorageUsage,
  querySupabaseBucketUsage,
  resolveStorageQuotaBytes,
  type BucketStorageUsage,
} from './storageUsage';

export type { BucketStorageUsage } from './storageUsage';

export interface SupabaseJuegoRow {
  id: string;
  nombre: string;
  descripcion: string | null;
  archivo: string;
  imagen: string | null;
  fecha_creacion: string;
}

export interface CloudGameRecord {
  id: string;
  title: string;
  description: string;
  archivo: string;
  storagePath: string | null;
  coverUrl: string | null;
  createdAt: string;
  createdAtMs: number;
  entryPath: string;
  htmlPaths: string[];
}

export type PlaySessionResult =
  | { mode: 'proxy'; playUrl: string }
  | { mode: 'srcdoc'; srcDoc: string };

const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per file
const MAX_GAME_TOTAL_BYTES = 150 * 1024 * 1024; // 150 MB per game
const MAX_FILES_PER_GAME = 2000;

function sanitizeSafeUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
      return null;
    } catch {
      return null;
    }
  }

  // Reject dangerous URI schemes like javascript:, data:, vbscript:
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  }

  const cleanRel = sanitizeRelativePath(trimmed);
  if (!cleanRel || !isSupabaseConfigured()) return null;
  const supabase = getSupabaseClient();
  return supabase.storage.from(SUPABASE_BUCKET).getPublicUrl(cleanRel).data.publicUrl;
}

function extractBucketRelativePath(archivoUrlOrPath: string): string | null {
  const trimmed = archivoUrlOrPath.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
    return sanitizeRelativePath(trimmed);
  }

  try {
    const parsed = new URL(trimmed);
    if (SUPABASE_URL) {
      const configuredOrigin = new URL(SUPABASE_URL).origin;
      if (parsed.origin !== configuredOrigin) return null;
    }
    const marker = `/storage/v1/object/public/${SUPABASE_BUCKET}/`;
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) return null;
    const rawTail = decodeURIComponent(parsed.pathname.slice(idx + marker.length));
    return sanitizeRelativePath(rawTail);
  } catch {
    return null;
  }
}

function mapRowToRecord(row: SupabaseJuegoRow): CloudGameRecord {
  const safeArchivo = sanitizeSafeUrl(row.archivo) || '';
  const storagePath = extractBucketRelativePath(row.archivo);
  const entryPath = storagePath
    ? storagePath.split('/').slice(1).join('/') || storagePath
    : 'index.html';
  const createdMs = Date.parse(row.fecha_creacion);

  return {
    id: row.id,
    title: row.nombre || 'Juego sin título',
    description: row.descripcion || '',
    archivo: safeArchivo,
    storagePath,
    coverUrl: sanitizeSafeUrl(row.imagen),
    createdAt: row.fecha_creacion,
    createdAtMs: Number.isFinite(createdMs) ? createdMs : Date.now(),
    entryPath,
    htmlPaths: [entryPath],
  };
}

function slugifyTitle(title: string): string {
  const ascii = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return ascii || 'juego';
}

function guessImageExt(mimeType: string, fileName?: string): string {
  if (fileName && fileName.includes('.')) {
    const ext = fileName.split('.').pop()?.toLowerCase();
    if (ext && /^[a-z0-9]{2,5}$/.test(ext)) return ext;
  }
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'image/svg+xml') return 'svg';
  if (mimeType === 'image/gif') return 'gif';
  return 'jpg';
}

export async function fetchCloudGames(): Promise<CloudGameRecord[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from(SUPABASE_TABLE)
    .select('id, nombre, descripcion, archivo, imagen, fecha_creacion')
    .order('fecha_creacion', { ascending: false });

  if (error) {
    throw new Error(`No se pudieron cargar los juegos desde Supabase: ${error.message}`);
  }

  return ((data ?? []) as SupabaseJuegoRow[])
    .map(mapRowToRecord)
    .filter((g) => Boolean(g.archivo));
}

export function subscribeToGamesChanges(onChange: () => void): () => void {
  if (!isSupabaseConfigured()) return () => {};
  const supabase = getSupabaseClient();
  const channel = supabase
    .channel('public-juegos-changes')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: SUPABASE_TABLE },
      () => {
        onChange();
      }
    )
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
  };
}

export async function fetchBucketStorageUsage(): Promise<BucketStorageUsage> {
  if (!isSupabaseConfigured()) {
    throw new Error('No se pudo consultar el almacenamiento');
  }

  const rawClientQuota = import.meta.env.VITE_SUPABASE_STORAGE_QUOTA_BYTES;
  const hasExplicitClientQuota =
    typeof rawClientQuota === 'string' && /^\d+$/.test(rawClientQuota.trim());
  const clientQuotaBytes = resolveStorageQuotaBytes(rawClientQuota);

  try {
    const res = await fetch('/api/storage-usage', { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';

    if (res.ok && ct.includes('application/json')) {
      const data = (await res.json()) as Partial<BucketStorageUsage>;
      if (
        typeof data.usedBytes === 'number' &&
        Number.isFinite(data.usedBytes) &&
        typeof data.capacityBytes === 'number' &&
        Number.isFinite(data.capacityBytes)
      ) {
        const capacityBytes = hasExplicitClientQuota ? clientQuotaBytes : data.capacityBytes;
        return buildBucketStorageUsage({
          bucket: typeof data.bucket === 'string' && data.bucket ? data.bucket : SUPABASE_BUCKET,
          usedBytes: data.usedBytes,
          capacityBytes,
          fileCount: typeof data.fileCount === 'number' ? data.fileCount : 0,
        });
      }
      throw new Error('No se pudo consultar el almacenamiento');
    }

    if (res.status === 502) {
      throw new Error('No se pudo consultar el almacenamiento');
    }

    // 404 or 503 (e.g. static hosting or Worker without runtime publishable key):
    // query Supabase directly with public keys.
    if (res.status !== 404 && res.status !== 503) {
      throw new Error('No se pudo consultar el almacenamiento');
    }
  } catch (err) {
    if (
      err instanceof Error &&
      err.message === 'No se pudo consultar el almacenamiento'
    ) {
      throw err;
    }
    // Network / static fallback continues below
  }

  return querySupabaseBucketUsage({
    supabaseUrl: SUPABASE_URL,
    publishableKey: SUPABASE_PUBLISHABLE_KEY,
    bucket: SUPABASE_BUCKET,
    quotaBytes: clientQuotaBytes,
  });
}

export async function uploadGameToCloud(
  parsed: ParsedGameImport,
  options: {
    title: string;
    description: string;
    entryPath: string;
    coverBlob?: Blob | null;
    coverFileName?: string;
    onProgress?: (done: number, total: number, currentFile: string) => void;
  }
): Promise<CloudGameRecord> {
  const supabase = getSupabaseClient();

  const cleanTitle = options.title.trim().slice(0, 80);
  if (!cleanTitle) {
    throw new Error('El nombre del juego no puede estar vacío.');
  }

  if (parsed.files.length === 0 || parsed.files.length > MAX_FILES_PER_GAME) {
    throw new Error(
      `El juego debe contener entre 1 y ${MAX_FILES_PER_GAME} archivos.`
    );
  }

  if (parsed.totalSize > MAX_GAME_TOTAL_BYTES) {
    throw new Error('El juego supera el tamaño máximo permitido de 150 MB.');
  }

  const chosenEntry = sanitizeRelativePath(options.entryPath || parsed.entryPath);
  if (!chosenEntry) {
    throw new Error('La ruta del archivo HTML principal no es válida.');
  }

  const gameId = crypto.randomUUID();
  const folderPrefix = `${slugifyTitle(cleanTitle)}-${gameId}`;

  // Build collision-free S3-safe paths for every file while keeping the relation to chosenEntry
  const usedSafePaths = new Set<string>();
  const resolvedSafePathByOriginal = new Map<string, string>();
  const uploadItems = parsed.files.map((file) => {
    const cleanOriginal = sanitizeRelativePath(file.path);
    if (!cleanOriginal) {
      throw new Error(`Ruta de archivo no permitida: "${file.path}".`);
    }
    if (file.data.byteLength > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`El archivo "${cleanOriginal}" supera el límite de 25 MB.`);
    }

    const baseSafe = file.storagePath || toSafeStoragePath(cleanOriginal);
    if (!baseSafe) {
      throw new Error(`No se pudo normalizar la ruta del archivo: "${cleanOriginal}".`);
    }

    let finalSafe = baseSafe;
    if (usedSafePaths.has(finalSafe)) {
      const lastSlash = baseSafe.lastIndexOf('/');
      const dir = lastSlash !== -1 ? baseSafe.slice(0, lastSlash + 1) : '';
      const fileName = lastSlash !== -1 ? baseSafe.slice(lastSlash + 1) : baseSafe;
      const lastDot = fileName.lastIndexOf('.');
      const stem = lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
      const ext = lastDot > 0 ? fileName.slice(lastDot) : '';
      let counter = 2;
      while (usedSafePaths.has(`${dir}${stem}-${counter}${ext}`)) {
        counter++;
      }
      finalSafe = `${dir}${stem}-${counter}${ext}`;
    }

    usedSafePaths.add(finalSafe);
    resolvedSafePathByOriginal.set(cleanOriginal, finalSafe);
    return {
      cleanOriginal,
      safePath: finalSafe,
      mimeType: file.mimeType,
      data: file.data,
    };
  });

  const safeEntryPath =
    resolvedSafePathByOriginal.get(chosenEntry) || toSafeStoragePath(chosenEntry);
  if (!safeEntryPath) {
    throw new Error('No se pudo normalizar la ruta del archivo HTML principal.');
  }

  const totalFiles = uploadItems.length;
  let uploadedCount = 0;
  let cursor = 0;
  const CONCURRENCY = 5;

  async function worker() {
    while (cursor < totalFiles) {
      const idx = cursor++;
      const item = uploadItems[idx];

      const objectPath = `${folderPrefix}/${item.safePath}`;
      const blob = new Blob([item.data], {
        type: item.mimeType || 'application/octet-stream',
      });

      const { error } = await supabase.storage
        .from(SUPABASE_BUCKET)
        .upload(objectPath, blob, {
          contentType: item.mimeType || 'application/octet-stream',
          upsert: false,
        });

      if (error) {
        throw new Error(
          `Error al subir "${item.cleanOriginal}" a Supabase Storage: ${error.message}`
        );
      }

      uploadedCount++;
      options.onProgress?.(uploadedCount, totalFiles, item.cleanOriginal);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, totalFiles) }, () => worker())
  );

  let coverPublicUrl: string | null = null;
  if (options.coverBlob) {
    if (!options.coverBlob.type.startsWith('image/')) {
      throw new Error('La portada debe ser una imagen válida.');
    }
    if (options.coverBlob.size > 5 * 1024 * 1024) {
      throw new Error('La imagen de portada supera los 5 MB.');
    }

    const ext = guessImageExt(options.coverBlob.type || 'image/jpeg', options.coverFileName);
    const coverPath = `${folderPrefix}/__portada/cover-${Date.now()}.${ext}`;
    const { error: coverErr } = await supabase.storage
      .from(SUPABASE_BUCKET)
      .upload(coverPath, options.coverBlob, {
        contentType: options.coverBlob.type || 'image/jpeg',
        upsert: false,
      });

    if (coverErr) {
      throw new Error(`No se pudo subir la portada a Supabase: ${coverErr.message}`);
    }

    coverPublicUrl = supabase.storage.from(SUPABASE_BUCKET).getPublicUrl(coverPath).data.publicUrl;
  }

  const entryPublicUrl = supabase.storage
    .from(SUPABASE_BUCKET)
    .getPublicUrl(`${folderPrefix}/${safeEntryPath}`).data.publicUrl;

  const { data: insertedRow, error: insertErr } = await supabase
    .from(SUPABASE_TABLE)
    .insert({
      id: gameId,
      nombre: cleanTitle,
      descripcion: options.description.trim().slice(0, 220),
      archivo: entryPublicUrl,
      imagen: coverPublicUrl,
      fecha_creacion: new Date().toISOString(),
    })
    .select('id, nombre, descripcion, archivo, imagen, fecha_creacion')
    .single();

  if (insertErr || !insertedRow) {
    throw new Error(
      `Los archivos se subieron, pero no se pudo guardar el registro en public.juegos: ${
        insertErr?.message || 'error desconocido'
      }`
    );
  }

  return mapRowToRecord(insertedRow as SupabaseJuegoRow);
}

export async function updateCloudGameMetadata(
  game: CloudGameRecord,
  patch: {
    title: string;
    description: string;
    newCoverFile?: File | null;
    removeCover?: boolean;
  }
): Promise<CloudGameRecord> {
  const supabase = getSupabaseClient();
  let nextCoverUrl = game.coverUrl;

  if (patch.removeCover) {
    nextCoverUrl = null;
  } else if (patch.newCoverFile) {
    const ext = guessImageExt(patch.newCoverFile.type, patch.newCoverFile.name);
    const coverPath = `${game.id}/__portada/cover-${Date.now()}.${ext}`;
    const { error: coverErr } = await supabase.storage
      .from(SUPABASE_BUCKET)
      .upload(coverPath, patch.newCoverFile, {
        contentType: patch.newCoverFile.type || 'image/jpeg',
        upsert: false,
      });
    if (coverErr) {
      throw new Error(`No se pudo subir la nueva portada: ${coverErr.message}`);
    }
    nextCoverUrl = supabase.storage.from(SUPABASE_BUCKET).getPublicUrl(coverPath).data.publicUrl;
  }

  const { data, error } = await supabase
    .from(SUPABASE_TABLE)
    .update({
      nombre: patch.title.trim().slice(0, 80),
      descripcion: patch.description.trim().slice(0, 220),
      imagen: nextCoverUrl,
    })
    .eq('id', game.id)
    .select('id, nombre, descripcion, archivo, imagen, fecha_creacion')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'No se pudieron guardar los cambios.');
  }

  return mapRowToRecord(data as SupabaseJuegoRow);
}

export async function deleteCloudGame(game: CloudGameRecord): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from(SUPABASE_TABLE).delete().eq('id', game.id);
  if (error) {
    throw new Error(`No se pudo eliminar el juego: ${error.message}`);
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function injectBaseTagForSrcdoc(html: string, baseHref: string): string {
  const baseTag = `<base href="${escapeHtmlAttr(baseHref)}">`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}\n${baseTag}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${baseTag}</head>`);
  }
  return `<!doctype html><html><head>${baseTag}</head><body>${html}</body></html>`;
}

let cachedProxyAvailable: boolean | null = null;

async function isServerPlayProxyAvailable(): Promise<boolean> {
  if (cachedProxyAvailable !== null) return cachedProxyAvailable;
  try {
    const res = await fetch('/api/play-proxy-status', { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      cachedProxyAvailable = false;
      return false;
    }
    const data = (await res.json()) as { available?: boolean };
    cachedProxyAvailable = Boolean(data.available);
    return cachedProxyAvailable;
  } catch {
    cachedProxyAvailable = false;
    return false;
  }
}

export async function createCloudPlaySession(
  game: CloudGameRecord
): Promise<PlaySessionResult> {
  if (!game.archivo) {
    throw new Error('Este juego no tiene un archivo HTML válido.');
  }

  if (game.storagePath && (await isServerPlayProxyAvailable())) {
    return {
      mode: 'proxy',
      playUrl: `/play/sb/${encodeUriPath(game.storagePath)}`,
    };
  }

  // Fallback for pure static hosting: fetch HTML text and render inside isolated opaque-origin srcdoc
  // with <base href> pointing to the public Supabase Storage directory (never mutating stored files).
  const res = await fetch(game.archivo, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('No se pudo descargar el archivo HTML principal del juego desde Supabase.');
  }
  const htmlText = await res.text();
  const lastSlash = game.archivo.lastIndexOf('/');
  const baseHref = lastSlash !== -1 ? game.archivo.slice(0, lastSlash + 1) : game.archivo;
  return {
    mode: 'srcdoc',
    srcDoc: injectBaseTagForSrcdoc(htmlText, baseHref),
  };
}

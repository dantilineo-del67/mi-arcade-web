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

async function uploadParsedFilesToPrefix(
  parsed: ParsedGameImport,
  folderPrefix: string,
  chosenEntryRaw: string,
  onProgress?: (done: number, total: number, currentFile: string) => void
): Promise<{ safeEntryPath: string; uploadedObjectPaths: string[] }> {
  const supabase = getSupabaseClient();

  if (parsed.files.length === 0 || parsed.files.length > MAX_FILES_PER_GAME) {
    throw new Error(
      `El juego debe contener entre 1 y ${MAX_FILES_PER_GAME} archivos.`
    );
  }

  if (parsed.totalSize > MAX_GAME_TOTAL_BYTES) {
    throw new Error('El juego supera el tamaño máximo permitido de 150 MB.');
  }

  const chosenEntry = sanitizeRelativePath(chosenEntryRaw || parsed.entryPath);
  if (!chosenEntry) {
    throw new Error('La ruta del archivo HTML principal no es válida.');
  }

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
  const uploadedObjectPaths: string[] = [];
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

      uploadedObjectPaths.push(objectPath);
      uploadedCount++;
      onProgress?.(uploadedCount, totalFiles, item.cleanOriginal);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, totalFiles) }, () => worker())
  );

  return { safeEntryPath, uploadedObjectPaths };
}

function extractGameFolderPrefix(storagePath: string | null): string | null {
  if (!storagePath) return null;
  const clean = sanitizeRelativePath(storagePath);
  if (!clean || !clean.includes('/')) return null;
  const firstSegment = clean.split('/')[0]?.trim() || '';
  if (!firstSegment || firstSegment === '__portada') return null;
  return firstSegment;
}

async function isFolderExclusiveToGame(
  folderPrefix: string,
  gameId: string
): Promise<boolean> {
  if (folderPrefix.includes(gameId)) {
    return true;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from(SUPABASE_TABLE)
    .select('id, archivo')
    .neq('id', gameId);

  if (error || !Array.isArray(data)) {
    return false;
  }

  const prefixSlash = `${folderPrefix}/`;
  return !data.some((row) => {
    const rel = extractBucketRelativePath(String((row as { archivo?: string }).archivo || ''));
    return Boolean(rel && rel.startsWith(prefixSlash));
  });
}

async function listStorageKeysUnderPrefix(folderPrefix: string): Promise<string[]> {
  const cleanPrefix = folderPrefix.replace(/^\/+|\/+$/g, '');
  if (!cleanPrefix) return [];

  const prefixSlash = `${cleanPrefix}/`;
  const supabase = getSupabaseClient();

  try {
    const keys: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const { data, error } = await supabase.storage
        .from(SUPABASE_BUCKET)
        .listV2({
          prefix: prefixSlash,
          limit: 1000,
          with_delimiter: false,
          ...(cursor ? { cursor } : {}),
        });

      if (error) {
        throw error;
      }

      for (const obj of data?.objects ?? []) {
        const key = obj.key || obj.name;
        if (obj.id && key && key.startsWith(prefixSlash)) {
          keys.push(key);
        }
      }

      if (!data?.hasNext || !data.nextCursor) {
        return keys;
      }
      cursor = data.nextCursor;
    }
    return keys;
  } catch {
    // Fallback to recursive V1 list
    const keys: string[] = [];
    const queue: string[] = [cleanPrefix];
    const visited = new Set<string>();
    let requests = 0;

    while (queue.length > 0 && requests < 500) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);

      let offset = 0;
      const limit = 1000;
      while (requests < 500) {
        requests++;
        const { data, error } = await supabase.storage
          .from(SUPABASE_BUCKET)
          .list(current, {
            limit,
            offset,
            sortBy: { column: 'name', order: 'asc' },
          });

        if (error) {
          throw new Error(
            `No se pudieron listar los archivos del bucket «${SUPABASE_BUCKET}»: ${error.message}`
          );
        }

        const items = data ?? [];
        for (const item of items) {
          if (!item.name) continue;
          const fullKey = `${current}/${item.name}`;
          if (item.id === null) {
            if (!visited.has(fullKey)) queue.push(fullKey);
          } else if (fullKey.startsWith(prefixSlash)) {
            keys.push(fullKey);
          }
        }

        if (items.length < limit) break;
        offset += limit;
      }
    }

    return keys;
  }
}

async function removeStorageKeysInBatches(paths: string[]): Promise<void> {
  const uniquePaths = Array.from(
    new Set(
      paths
        .map((p) => sanitizeRelativePath(p))
        .filter((p): p is string => Boolean(p))
    )
  );
  if (uniquePaths.length === 0) return;

  const supabase = getSupabaseClient();
  const BATCH_SIZE = 100;

  for (let i = 0; i < uniquePaths.length; i += BATCH_SIZE) {
    const batch = uniquePaths.slice(i, i + BATCH_SIZE);
    const { error } = await supabase.storage.from(SUPABASE_BUCKET).remove(batch);
    if (error) {
      throw new Error(
        `No se pudieron eliminar los archivos del bucket «${SUPABASE_BUCKET}»: ${error.message}`
      );
    }
  }
}

function formatSupabaseWriteError(
  actionLabel: string,
  err: { message?: string; code?: string } | null
): string {
  const msg = err?.message || '';
  const lower = msg.toLowerCase();
  if (
    err?.code === '42501' ||
    lower.includes('row-level security') ||
    lower.includes('permission denied') ||
    lower.includes('not authorized')
  ) {
    return `No tienes permisos de administrador para ${actionLabel} este juego.`;
  }
  return msg || `No se pudo ${actionLabel} el juego.`;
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

  const gameId = crypto.randomUUID();
  const folderPrefix = `${slugifyTitle(cleanTitle)}-${gameId}`;

  const { safeEntryPath } = await uploadParsedFilesToPrefix(
    parsed,
    folderPrefix,
    options.entryPath,
    options.onProgress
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

export async function updateCloudGame(
  game: CloudGameRecord,
  patch: {
    title: string;
    description: string;
    newCoverFile?: File | null;
    removeCover?: boolean;
    replacementImport?: ParsedGameImport | null;
    replacementEntryPath?: string;
    onProgress?: (done: number, total: number, currentFile: string) => void;
  }
): Promise<CloudGameRecord> {
  const supabase = getSupabaseClient();
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    throw new Error('Debes iniciar sesión como administrador para editar juegos.');
  }

  const cleanTitle = patch.title.trim().slice(0, 80);
  if (!cleanTitle) {
    throw new Error('El nombre del juego no puede estar vacío.');
  }

  const oldFolderPrefix = extractGameFolderPrefix(game.storagePath);
  const oldCoverPath = extractBucketRelativePath(game.coverUrl || '');

  const newlyUploadedPaths: string[] = [];
  let nextArchivoUrl = game.archivo;
  let newFolderPrefix: string | null = null;

  if (patch.replacementImport) {
    newFolderPrefix = `${slugifyTitle(cleanTitle)}-${game.id}-v${Date.now().toString(36)}`;
    const { safeEntryPath, uploadedObjectPaths } = await uploadParsedFilesToPrefix(
      patch.replacementImport,
      newFolderPrefix,
      patch.replacementEntryPath || patch.replacementImport.entryPath,
      patch.onProgress
    );
    newlyUploadedPaths.push(...uploadedObjectPaths);
    nextArchivoUrl = supabase.storage
      .from(SUPABASE_BUCKET)
      .getPublicUrl(`${newFolderPrefix}/${safeEntryPath}`).data.publicUrl;
  }

  let nextCoverUrl = game.coverUrl;
  let nextCoverPath = oldCoverPath;

  if (patch.removeCover) {
    nextCoverUrl = null;
    nextCoverPath = null;
  } else if (patch.newCoverFile) {
    if (!patch.newCoverFile.type.startsWith('image/')) {
      throw new Error('La portada debe ser una imagen válida.');
    }
    if (patch.newCoverFile.size > 5 * 1024 * 1024) {
      throw new Error('La imagen de portada supera los 5 MB.');
    }

    const ext = guessImageExt(patch.newCoverFile.type, patch.newCoverFile.name);
    const coverPrefix = newFolderPrefix || oldFolderPrefix || game.id;
    const coverPath = `${coverPrefix}/__portada/cover-${Date.now()}.${ext}`;
    const { error: coverErr } = await supabase.storage
      .from(SUPABASE_BUCKET)
      .upload(coverPath, patch.newCoverFile, {
        contentType: patch.newCoverFile.type || 'image/jpeg',
        upsert: false,
      });
    if (coverErr) {
      if (newlyUploadedPaths.length > 0) {
        await removeStorageKeysInBatches(newlyUploadedPaths).catch(() => {});
      }
      throw new Error(`No se pudo subir la nueva portada: ${coverErr.message}`);
    }
    newlyUploadedPaths.push(coverPath);
    nextCoverPath = coverPath;
    nextCoverUrl = supabase.storage.from(SUPABASE_BUCKET).getPublicUrl(coverPath).data.publicUrl;
  }

  const { data, error } = await supabase
    .from(SUPABASE_TABLE)
    .update({
      nombre: cleanTitle,
      descripcion: patch.description.trim().slice(0, 220),
      archivo: nextArchivoUrl,
      imagen: nextCoverUrl,
    })
    .eq('id', game.id)
    .select('id, nombre, descripcion, archivo, imagen, fecha_creacion')
    .single();

  if (error || !data) {
    if (newlyUploadedPaths.length > 0) {
      await removeStorageKeysInBatches(newlyUploadedPaths).catch(() => {});
    }
    throw new Error(formatSupabaseWriteError('editar', error));
  }

  // Clean up replaced files only after the database update succeeded
  const obsoleteKeys: string[] = [];

  if (newFolderPrefix) {
    if (oldFolderPrefix && (await isFolderExclusiveToGame(oldFolderPrefix, game.id))) {
      const oldKeys = await listStorageKeysUnderPrefix(oldFolderPrefix).catch(() => []);
      for (const k of oldKeys) {
        if (!nextCoverPath || k !== nextCoverPath) {
          obsoleteKeys.push(k);
        }
      }
    } else if (game.storagePath && (!nextCoverPath || game.storagePath !== nextCoverPath)) {
      obsoleteKeys.push(game.storagePath);
    }
  }

  if (oldCoverPath && oldCoverPath !== nextCoverPath) {
    obsoleteKeys.push(oldCoverPath);
  }

  if (obsoleteKeys.length > 0) {
    await removeStorageKeysInBatches(obsoleteKeys).catch(() => {
      // Non-fatal cleanup warning; DB already reflects updated files
    });
  }

  return mapRowToRecord(data as SupabaseJuegoRow);
}

export const updateCloudGameMetadata = updateCloudGame;

export async function deleteCloudGame(game: CloudGameRecord): Promise<void> {
  const supabase = getSupabaseClient();
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    throw new Error('Debes iniciar sesión como administrador para eliminar juegos.');
  }

  const { data: deletedRows, error } = await supabase
    .from(SUPABASE_TABLE)
    .delete()
    .eq('id', game.id)
    .select('id');

  if (error) {
    throw new Error(formatSupabaseWriteError('eliminar', error));
  }

  if (!deletedRows || deletedRows.length === 0) {
    throw new Error(
      'No se pudo eliminar el juego. Comprueba tus permisos de administrador en Supabase.'
    );
  }

  const keysToDelete: string[] = [];
  const folderPrefix = extractGameFolderPrefix(game.storagePath);

  if (folderPrefix && (await isFolderExclusiveToGame(folderPrefix, game.id))) {
    const folderKeys = await listStorageKeysUnderPrefix(folderPrefix);
    keysToDelete.push(...folderKeys);
    if (game.storagePath) {
      keysToDelete.push(game.storagePath);
    }
  } else if (game.storagePath) {
    keysToDelete.push(game.storagePath);
  }

  const coverPath = extractBucketRelativePath(game.coverUrl || '');
  if (coverPath) {
    keysToDelete.push(coverPath);
  }

  const legacyCoverPrefix = `${game.id}/__portada`;
  if (!folderPrefix || folderPrefix !== game.id) {
    const legacyCoverKeys = await listStorageKeysUnderPrefix(legacyCoverPrefix).catch(() => []);
    keysToDelete.push(...legacyCoverKeys);
  }

  await removeStorageKeysInBatches(keysToDelete);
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

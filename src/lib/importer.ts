import JSZip from 'jszip';
import { getMimeType, isHtmlPath } from './mime';
import type { GameSourceType } from './db';
import { toSafeStoragePath } from './storagePath';

export interface ParsedFileEntry {
  path: string;
  storagePath?: string;
  mimeType: string;
  data: ArrayBuffer;
}

export interface ParsedGameImport {
  sourceLabel: string;
  suggestedTitle: string;
  suggestedDescription: string;
  sourceType: GameSourceType;
  entryPath: string;
  htmlPaths: string[];
  files: ParsedFileEntry[];
  totalSize: number;
}

const IGNORED_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

function normalizePosixPath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/');
}

function shouldIgnoreSystemPath(path: string): boolean {
  if (!path) return true;
  const parts = path.split('/');
  if (parts.some((p) => p === '__MACOSX' || p.startsWith('._'))) return true;
  const base = parts[parts.length - 1]?.toLowerCase() ?? '';
  return IGNORED_NAMES.has(base);
}

function sortHtmlCandidates(paths: string[]): string[] {
  return [...paths].sort((a, b) => {
    const aLower = a.toLowerCase();
    const bLower = b.toLowerCase();
    const aIsRootIndex = aLower === 'index.html' || aLower === 'index.htm';
    const bIsRootIndex = bLower === 'index.html' || bLower === 'index.htm';
    if (aIsRootIndex !== bIsRootIndex) return aIsRootIndex ? -1 : 1;

    const aIsIndex = aLower.endsWith('/index.html') || aLower.endsWith('/index.htm');
    const bIsIndex = bLower.endsWith('/index.html') || bLower.endsWith('/index.htm');
    if (aIsIndex !== bIsIndex) return aIsIndex ? -1 : 1;

    const aDepth = a.split('/').length;
    const bDepth = b.split('/').length;
    if (aDepth !== bDepth) return aDepth - bDepth;

    return a.localeCompare(b);
  });
}

function cleanNameToTitle(rawName: string): string {
  const withoutExt = rawName.replace(/\.(zip|html|htm)$/i, '');
  const spaced = withoutExt.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spaced) return 'Juego sin título';
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function extractHtmlMeta(buffer: ArrayBuffer): { title: string | null; description: string | null } {
  try {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer.slice(0, 65536));
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const rawTitle = doc.querySelector('title')?.textContent?.trim() ?? '';
    const genericTitles = new Set(['document', 'untitled', 'index', 'game', 'html5 game', '']);
    const title = genericTitles.has(rawTitle.toLowerCase()) ? null : rawTitle;

    const metaDesc =
      doc.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ?? null;

    return {
      title,
      description: metaDesc && metaDesc.length > 0 ? metaDesc : null,
    };
  } catch {
    return { title: null, description: null };
  }
}

export async function parseSingleHtmlFile(file: File): Promise<ParsedGameImport> {
  const data = await file.arrayBuffer();
  const meta = extractHtmlMeta(data);
  const cleanPath = normalizePosixPath(file.name) || 'index.html';
  const safePath = toSafeStoragePath(cleanPath) || 'index.html';

  return {
    sourceLabel: file.name,
    suggestedTitle: meta.title || cleanNameToTitle(file.name),
    suggestedDescription: meta.description || '',
    sourceType: 'html',
    entryPath: cleanPath,
    htmlPaths: [cleanPath],
    files: [
      {
        path: cleanPath,
        storagePath: safePath,
        mimeType: 'text/html; charset=utf-8',
        data,
      },
    ],
    totalSize: data.byteLength,
  };
}

export async function parseZipGameFile(file: File): Promise<ParsedGameImport> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('No se pudo leer el archivo ZIP. Asegúrate de que no esté dañado.');
  }

  const files: ParsedFileEntry[] = [];
  const entries = Object.values(zip.files);

  for (const entry of entries) {
    if (entry.dir) continue;
    const normalized = normalizePosixPath(entry.name);
    if (shouldIgnoreSystemPath(normalized)) continue;
    const safePath = toSafeStoragePath(normalized);
    if (!safePath) continue;
    const data = await entry.async('arraybuffer');
    files.push({
      path: normalized,
      storagePath: safePath,
      mimeType: getMimeType(normalized),
      data,
    });
  }

  if (files.length === 0) {
    throw new Error('El archivo ZIP está vacío.');
  }

  const htmlPaths = sortHtmlCandidates(files.filter((f) => isHtmlPath(f.path)).map((f) => f.path));

  if (htmlPaths.length === 0) {
    throw new Error(
      'El archivo ZIP no contiene ningún archivo .html. Incluye al menos un index.html para poder ejecutarlo.'
    );
  }

  const entryPath = htmlPaths[0];
  const entryFile = files.find((f) => f.path === entryPath);
  const meta = entryFile ? extractHtmlMeta(entryFile.data) : { title: null, description: null };
  const totalSize = files.reduce((acc, f) => acc + f.data.byteLength, 0);

  return {
    sourceLabel: file.name,
    suggestedTitle: meta.title || cleanNameToTitle(file.name),
    suggestedDescription: meta.description || '',
    sourceType: 'zip',
    entryPath,
    htmlPaths,
    files,
    totalSize,
  };
}

export async function parseFolderEntries(
  items: Array<{ file: File; relativePath: string }>,
  folderNameHint?: string
): Promise<ParsedGameImport> {
  const files: ParsedFileEntry[] = [];
  let detectedRootName = folderNameHint || '';

  for (const item of items) {
    const rawRel = item.relativePath || item.file.webkitRelativePath || item.file.name;
    const normalized = normalizePosixPath(rawRel);
    if (shouldIgnoreSystemPath(normalized)) continue;

    if (!detectedRootName && normalized.includes('/')) {
      detectedRootName = normalized.split('/')[0];
    }

    const safePath = toSafeStoragePath(normalized);
    if (!safePath) continue;
    const data = await item.file.arrayBuffer();
    files.push({
      path: normalized,
      storagePath: safePath,
      mimeType: getMimeType(normalized),
      data,
    });
  }

  if (files.length === 0) {
    throw new Error('La carpeta seleccionada no contiene archivos.');
  }

  const htmlPaths = sortHtmlCandidates(files.filter((f) => isHtmlPath(f.path)).map((f) => f.path));
  if (htmlPaths.length === 0) {
    throw new Error(
      'No se encontró ningún archivo .html en la carpeta seleccionada. Asegúrate de incluir el archivo principal (por ejemplo, index.html).'
    );
  }

  const entryPath = htmlPaths[0];
  const entryFile = files.find((f) => f.path === entryPath);
  const meta = entryFile ? extractHtmlMeta(entryFile.data) : { title: null, description: null };
  const totalSize = files.reduce((acc, f) => acc + f.data.byteLength, 0);
  const label = detectedRootName || 'Carpeta del juego';

  return {
    sourceLabel: label,
    suggestedTitle: meta.title || cleanNameToTitle(label),
    suggestedDescription: meta.description || '',
    sourceType: 'folder',
    entryPath,
    htmlPaths,
    files,
    totalSize,
  };
}

export async function parseFileSelection(fileList: FileList): Promise<ParsedGameImport> {
  const list = Array.from(fileList);
  if (list.length === 0) {
    throw new Error('No se seleccionó ningún archivo.');
  }

  // If picked via directory input (webkitdirectory) or multiple files
  const hasRelativePaths = list.some((f) => Boolean(f.webkitRelativePath));
  if (hasRelativePaths || list.length > 1) {
    return parseFolderEntries(
      list.map((file) => ({
        file,
        relativePath: file.webkitRelativePath || file.name,
      }))
    );
  }

  const single = list[0];
  const lower = single.name.toLowerCase();

  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return parseSingleHtmlFile(single);
  }
  if (lower.endsWith('.zip')) {
    return parseZipGameFile(single);
  }

  throw new Error('Formato no compatible. Selecciona un archivo .html, un .zip o una carpeta.');
}

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}

interface FsFileEntry extends FsEntry {
  file: (success: (file: File) => void, error?: (err: DOMException) => void) => void;
}

interface FsDirectoryReader {
  readEntries: (
    success: (entries: FsEntry[]) => void,
    error?: (err: DOMException) => void
  ) => void;
}

interface FsDirectoryEntry extends FsEntry {
  createReader: () => FsDirectoryReader;
}

function readAllDirectoryEntries(reader: FsDirectoryReader): Promise<FsEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FsEntry[] = [];
    const readBatch = () => {
      reader.readEntries(
        (entries) => {
          if (entries.length === 0) {
            resolve(all);
          } else {
            all.push(...entries);
            readBatch();
          }
        },
        (err) => reject(err)
      );
    };
    readBatch();
  });
}

async function collectEntryFiles(
  entry: FsEntry,
  prefix: string,
  out: Array<{ file: File; relativePath: string }>
): Promise<void> {
  const currentPath = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FsFileEntry).file(resolve, reject);
    });
    out.push({ file, relativePath: currentPath });
  } else if (entry.isDirectory) {
    const reader = (entry as FsDirectoryEntry).createReader();
    const children = await readAllDirectoryEntries(reader);
    for (const child of children) {
      await collectEntryFiles(child, currentPath, out);
    }
  }
}

export async function parseDroppedDataTransfer(
  dataTransfer: DataTransfer
): Promise<ParsedGameImport> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries = items
    .map((item) =>
      typeof item.webkitGetAsEntry === 'function' ? (item.webkitGetAsEntry() as FsEntry | null) : null
    )
    .filter((e): e is FsEntry => e !== null);

  if (entries.length > 0) {
    const hasDirectory = entries.some((e) => e.isDirectory);
    if (hasDirectory || entries.length > 1) {
      const collected: Array<{ file: File; relativePath: string }> = [];
      for (const entry of entries) {
        await collectEntryFiles(entry, '', collected);
      }
      const rootHint = entries.length === 1 && entries[0].isDirectory ? entries[0].name : undefined;
      return parseFolderEntries(collected, rootHint);
    }
  }

  return parseFileSelection(dataTransfer.files);
}

export function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('El archivo seleccionado no es una imagen válida.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('No se pudo leer la imagen.'));
      }
    };
    reader.onerror = () => reject(new Error('No se pudo cargar la imagen.'));
    reader.readAsDataURL(file);
  });
}

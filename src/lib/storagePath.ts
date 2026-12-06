export function sanitizeRelativePath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
  if (!normalized || normalized.length > 512) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) return null;
  return normalized;
}

export function isS3SafeStoragePath(relPath: string): boolean {
  const clean = sanitizeRelativePath(relPath);
  if (!clean) return false;
  return clean.split('/').every((seg) => /^[a-zA-Z0-9._-]+$/.test(seg) && !seg.includes('..'));
}

export function toSafeStorageSegment(segment: string): string {
  const trimmed = segment.trim();
  const lastDot = trimmed.lastIndexOf('.');
  const hasExt = lastDot > 0 && lastDot < trimmed.length - 1;

  const rawStem = hasExt ? trimmed.slice(0, lastDot) : trimmed;
  const rawExt = hasExt ? trimmed.slice(lastDot + 1) : '';

  const cleanStem = rawStem
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');

  const cleanExt = rawExt
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '');

  const safeStem = cleanStem || 'archivo';
  return cleanExt ? `${safeStem}.${cleanExt}` : safeStem;
}

export function toSafeStoragePath(rawPath: string): string | null {
  const clean = sanitizeRelativePath(rawPath);
  if (!clean) return null;
  const safeSegments = clean.split('/').map((seg) => toSafeStorageSegment(seg));
  return safeSegments.join('/');
}

export function encodeUriPath(relPath: string): string {
  return relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

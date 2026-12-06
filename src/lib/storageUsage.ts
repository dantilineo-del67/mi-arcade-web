export const DEFAULT_SUPABASE_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GB (1 GiB)

export interface BucketStorageUsage {
  bucket: string;
  usedBytes: number;
  availableBytes: number;
  capacityBytes: number;
  percentage: number;
  fileCount: number;
}

export function resolveStorageQuotaBytes(
  rawValue?: string | number | null
): number {
  if (typeof rawValue === 'number') {
    if (Number.isFinite(rawValue) && rawValue > 0) {
      return Math.floor(rawValue);
    }
    return DEFAULT_SUPABASE_STORAGE_QUOTA_BYTES;
  }

  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }

  return DEFAULT_SUPABASE_STORAGE_QUOTA_BYTES;
}

export function buildBucketStorageUsage(params: {
  bucket: string;
  usedBytes: number;
  capacityBytes: number;
  fileCount: number;
}): BucketStorageUsage {
  const safeUsed = Number.isFinite(params.usedBytes) && params.usedBytes >= 0 ? Math.floor(params.usedBytes) : 0;
  const safeCapacity =
    Number.isFinite(params.capacityBytes) && params.capacityBytes > 0
      ? Math.floor(params.capacityBytes)
      : DEFAULT_SUPABASE_STORAGE_QUOTA_BYTES;
  const safeCount =
    Number.isFinite(params.fileCount) && params.fileCount >= 0 ? Math.floor(params.fileCount) : 0;
  const availableBytes = Math.max(0, safeCapacity - safeUsed);
  const rawPct = (safeUsed / safeCapacity) * 100;
  const percentage = Math.round(rawPct * 100) / 100;

  return {
    bucket: params.bucket,
    usedBytes: safeUsed,
    availableBytes,
    capacityBytes: safeCapacity,
    percentage,
    fileCount: safeCount,
  };
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 MB';
  }

  const KB = 1024;
  const MB = 1024 * 1024;
  const GB = 1024 * 1024 * 1024;

  if (bytes < KB) {
    return `${Math.round(bytes)} B`;
  }

  if (bytes < MB) {
    return `${Math.max(1, Math.round(bytes / KB))} KB`;
  }

  if (bytes < GB) {
    const mb = bytes / MB;
    if (mb >= 1023.5) {
      return '1023 MB';
    }
    if (mb < 10) {
      return `${new Intl.NumberFormat('es-ES', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(mb)} MB`;
    }
    return `${Math.round(mb)} MB`;
  }

  const gb = bytes / GB;
  const isWhole = Math.abs(gb - Math.round(gb)) < 0.005;
  return `${new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 0,
    maximumFractionDigits: isWhole ? 0 : 2,
  }).format(isWhole ? Math.round(gb) : gb)} GB`;
}

export function formatStoragePercentage(percentage: number, usedBytes: number): string {
  if (!Number.isFinite(percentage) || usedBytes <= 0 || percentage <= 0) {
    return '0 %';
  }
  if (percentage < 0.1) {
    return '< 0,1 %';
  }
  if (percentage < 10) {
    return `${new Intl.NumberFormat('es-ES', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(percentage)} %`;
  }
  return `${new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  }).format(percentage)} %`;
}

interface StorageListV2Response {
  hasNext?: boolean;
  nextCursor?: string;
  objects?: Array<{
    id?: string | null;
    name?: string;
    metadata?: { size?: number | string | null } | null;
  }>;
}

interface StorageListV1Item {
  id?: string | null;
  name?: string;
  metadata?: { size?: number | string | null } | null;
}

function parseSizeValue(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return Math.floor(val);
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const parsed = Number(val.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return 0;
}

async function queryViaListV2(params: {
  origin: string;
  bucket: string;
  publishableKey: string;
}): Promise<{ usedBytes: number; fileCount: number } | null> {
  let cursor: string | undefined;
  let usedBytes = 0;
  let fileCount = 0;
  const MAX_PAGES = 100;

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetch(
      `${params.origin}/storage/v1/object/list-v2/${encodeURIComponent(params.bucket)}`,
      {
        method: 'POST',
        headers: {
          apikey: params.publishableKey,
          Authorization: `Bearer ${params.publishableKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          limit: 1000,
          with_delimiter: false,
          ...(cursor ? { cursor } : {}),
        }),
      }
    );

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      throw new Error('No se pudo consultar el almacenamiento');
    }

    const data = (await res.json()) as StorageListV2Response;
    const objects = Array.isArray(data?.objects) ? data.objects : [];
    for (const obj of objects) {
      if (obj && obj.id !== null) {
        fileCount += 1;
        usedBytes += parseSizeValue(obj.metadata?.size);
      }
    }

    if (!data?.hasNext || !data.nextCursor) {
      return { usedBytes, fileCount };
    }
    cursor = data.nextCursor;
  }

  return { usedBytes, fileCount };
}

async function queryViaListV1Recursive(params: {
  origin: string;
  bucket: string;
  publishableKey: string;
}): Promise<{ usedBytes: number; fileCount: number }> {
  const queue: string[] = [''];
  const visited = new Set<string>();
  let usedBytes = 0;
  let fileCount = 0;
  let requests = 0;
  const MAX_REQUESTS = 500;

  while (queue.length > 0 && requests < MAX_REQUESTS) {
    const prefix = queue.shift()!;
    if (visited.has(prefix)) continue;
    visited.add(prefix);

    let offset = 0;
    const limit = 1000;

    while (requests < MAX_REQUESTS) {
      requests += 1;
      const res = await fetch(
        `${params.origin}/storage/v1/object/list/${encodeURIComponent(params.bucket)}`,
        {
          method: 'POST',
          headers: {
            apikey: params.publishableKey,
            Authorization: `Bearer ${params.publishableKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            prefix,
            limit,
            offset,
            sortBy: { column: 'name', order: 'asc' },
          }),
        }
      );

      if (!res.ok) {
        throw new Error('No se pudo consultar el almacenamiento');
      }

      const items = (await res.json()) as StorageListV1Item[];
      if (!Array.isArray(items)) {
        throw new Error('No se pudo consultar el almacenamiento');
      }

      for (const item of items) {
        if (!item || !item.name) continue;
        if (item.id === null) {
          const nextPrefix = prefix ? `${prefix}/${item.name}` : item.name;
          if (!visited.has(nextPrefix)) {
            queue.push(nextPrefix);
          }
        } else {
          fileCount += 1;
          usedBytes += parseSizeValue(item.metadata?.size);
        }
      }

      if (items.length < limit) {
        break;
      }
      offset += limit;
    }
  }

  return { usedBytes, fileCount };
}

export async function querySupabaseBucketUsage(params: {
  supabaseUrl: string;
  publishableKey: string;
  bucket?: string;
  quotaBytes?: number;
}): Promise<BucketStorageUsage> {
  const bucket = (params.bucket || 'juegos').trim() || 'juegos';
  const quotaBytes = resolveStorageQuotaBytes(params.quotaBytes);

  let origin: string;
  try {
    const parsed = new URL(params.supabaseUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('URL inválida');
    }
    origin = parsed.origin;
  } catch {
    throw new Error('No se pudo consultar el almacenamiento');
  }

  const key = params.publishableKey.trim();
  if (!key) {
    throw new Error('No se pudo consultar el almacenamiento');
  }

  // 1. Primary path: PostgreSQL RPC (single fast aggregate query over storage.objects)
  const rpcRes = await fetch(`${origin}/rest/v1/rpc/get_juegos_storage_usage`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });

  if (rpcRes.ok) {
    const raw = (await rpcRes.json()) as unknown;
    const row = Array.isArray(raw) ? raw[0] : raw;
    if (row && typeof row === 'object') {
      const rec = row as Record<string, unknown>;
      const usedBytes = parseSizeValue(rec.total_bytes);
      const fileCount = parseSizeValue(rec.file_count);
      if ('total_bytes' in rec) {
        return buildBucketStorageUsage({
          bucket,
          usedBytes,
          capacityBytes: quotaBytes,
          fileCount,
        });
      }
    }
    throw new Error('No se pudo consultar el almacenamiento');
  }

  let isMissingRpc = rpcRes.status === 404;
  if (!isMissingRpc) {
    const errText = await rpcRes.text().catch(() => '');
    if (errText.includes('PGRST202') || errText.includes('42883')) {
      isMissingRpc = true;
    }
  }

  if (!isMissingRpc) {
    throw new Error('No se pudo consultar el almacenamiento');
  }

  // 2. Fallback when the SQL RPC has not been created yet: Storage List V2 / V1
  const v2Result = await queryViaListV2({ origin, bucket, publishableKey: key });
  if (v2Result) {
    return buildBucketStorageUsage({
      bucket,
      usedBytes: v2Result.usedBytes,
      capacityBytes: quotaBytes,
      fileCount: v2Result.fileCount,
    });
  }

  const v1Result = await queryViaListV1Recursive({ origin, bucket, publishableKey: key });
  return buildBucketStorageUsage({
    bucket,
    usedBytes: v1Result.usedBytes,
    capacityBytes: quotaBytes,
    fileCount: v1Result.fileCount,
  });
}

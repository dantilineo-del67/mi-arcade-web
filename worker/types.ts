export interface R2HTTPMetadata {
  contentType?: string;
  contentDisposition?: string;
  cacheControl?: string;
}

export interface R2Range {
  offset?: number;
  length?: number;
  suffix?: number;
}

export interface R2GetOptions {
  range?: R2Range | Headers;
}

export interface R2PutOptions {
  httpMetadata?: R2HTTPMetadata;
}

export interface R2ObjectBody {
  key: string;
  size: number;
  etag: string;
  httpMetadata?: R2HTTPMetadata;
  body: ReadableStream<Uint8Array>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2ObjectInfo {
  key: string;
  size: number;
}

export interface R2Objects {
  objects: R2ObjectInfo[];
  truncated: boolean;
  cursor?: string;
}

export interface R2ListOptions {
  prefix?: string;
  cursor?: string;
  limit?: number;
}

export interface R2Bucket {
  head(key: string): Promise<R2ObjectInfo | null>;
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | Blob,
    options?: R2PutOptions
  ): Promise<R2ObjectInfo | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: R2ListOptions): Promise<R2Objects>;
}

export interface AssetsFetcher {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: AssetsFetcher;
  ARCADE_BUCKET?: R2Bucket;
  SUPABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_STORAGE_QUOTA_BYTES?: string;
  VITE_SUPABASE_STORAGE_QUOTA_BYTES?: string;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  OWNER_EMAIL?: string;
  ALLOWED_ORIGINS?: string;
}

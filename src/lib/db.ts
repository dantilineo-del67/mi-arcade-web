export type GameSourceType = 'html' | 'folder' | 'zip';

export interface GameRecord {
  id: string;
  title: string;
  description: string;
  coverUrl: string | null;
  entryPath: string;
  htmlPaths: string[];
  fileCount: number;
  totalSize: number;
  sourceType: GameSourceType;
  createdAt: number;
  updatedAt: number;
}

export interface StoredGameFile {
  key: string;
  gameId: string;
  path: string;
  mimeType: string;
  data: ArrayBuffer;
}

const DB_NAME = 'mi-arcade-db';
const DB_VERSION = 1;
const GAMES_STORE = 'games';
const FILES_STORE = 'files';
const META_STORE = 'meta';
const CLEANUP_KEY = 'pure_library_v1';

let dbPromise: Promise<IDBDatabase> | null = null;

export function openArcadeDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GAMES_STORE)) {
        db.createObjectStore(GAMES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const filesStore = db.createObjectStore(FILES_STORE, { keyPath: 'key' });
        filesStore.createIndex('byGameId', 'gameId', { unique: false });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });

  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function cleanupLegacyBuiltinsIfNeeded(): Promise<void> {
  const db = await openArcadeDB();
  const checkTx = db.transaction([META_STORE, GAMES_STORE], 'readonly');
  const cleaned = await reqToPromise(checkTx.objectStore(META_STORE).get(CLEANUP_KEY));
  if (cleaned) return;

  const allGames = (await reqToPromise(
    checkTx.objectStore(GAMES_STORE).getAll()
  )) as Array<Omit<GameRecord, 'sourceType'> & { sourceType: string }>;
  const legacyIds = allGames
    .filter((g) => g.sourceType === 'builtin')
    .map((g) => g.id);

  const tx = db.transaction([GAMES_STORE, FILES_STORE, META_STORE], 'readwrite');
  const gamesStore = tx.objectStore(GAMES_STORE);
  const filesStore = tx.objectStore(FILES_STORE);
  const index = filesStore.index('byGameId');

  for (const id of legacyIds) {
    gamesStore.delete(id);
    const keys = (await reqToPromise(index.getAllKeys(id))) as IDBValidKey[];
    for (const key of keys) {
      filesStore.delete(key);
    }
  }

  tx.objectStore(META_STORE).put({ key: CLEANUP_KEY, value: true });
  await txDone(tx);
}

export async function getAllGames(): Promise<GameRecord[]> {
  await cleanupLegacyBuiltinsIfNeeded();
  const db = await openArcadeDB();
  const tx = db.transaction(GAMES_STORE, 'readonly');
  const games = (await reqToPromise(tx.objectStore(GAMES_STORE).getAll())) as GameRecord[];
  return games.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveGameWithFiles(
  game: GameRecord,
  files: Array<{ path: string; mimeType: string; data: ArrayBuffer }>
): Promise<void> {
  const db = await openArcadeDB();
  const tx = db.transaction([GAMES_STORE, FILES_STORE], 'readwrite');
  const gamesStore = tx.objectStore(GAMES_STORE);
  const filesStore = tx.objectStore(FILES_STORE);

  gamesStore.put(game);
  for (const file of files) {
    filesStore.put({
      key: `${game.id}::${file.path}`,
      gameId: game.id,
      path: file.path,
      mimeType: file.mimeType,
      data: file.data,
    } satisfies StoredGameFile);
  }

  await txDone(tx);
}

export async function updateGameMetadata(
  id: string,
  patch: Partial<Pick<GameRecord, 'title' | 'description' | 'coverUrl' | 'entryPath'>>
): Promise<GameRecord> {
  const db = await openArcadeDB();
  const tx = db.transaction(GAMES_STORE, 'readwrite');
  const store = tx.objectStore(GAMES_STORE);
  const existing = (await reqToPromise(store.get(id))) as GameRecord | undefined;
  if (!existing) {
    throw new Error('No se encontró el juego en la biblioteca.');
  }

  const updated: GameRecord = {
    ...existing,
    ...patch,
    updatedAt: Date.now(),
  };

  store.put(updated);
  await txDone(tx);
  return updated;
}

export async function deleteGame(id: string): Promise<void> {
  const db = await openArcadeDB();
  const tx = db.transaction([GAMES_STORE, FILES_STORE], 'readwrite');
  const gamesStore = tx.objectStore(GAMES_STORE);
  const filesStore = tx.objectStore(FILES_STORE);

  gamesStore.delete(id);

  const index = filesStore.index('byGameId');
  const keys = (await reqToPromise(index.getAllKeys(id))) as IDBValidKey[];
  for (const key of keys) {
    filesStore.delete(key);
  }

  await txDone(tx);
}

export async function getGameFiles(gameId: string): Promise<StoredGameFile[]> {
  const db = await openArcadeDB();
  const tx = db.transaction(FILES_STORE, 'readonly');
  const index = tx.objectStore(FILES_STORE).index('byGameId');
  return (await reqToPromise(index.getAll(gameId))) as StoredGameFile[];
}

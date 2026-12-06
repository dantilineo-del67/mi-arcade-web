import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CloudUpload,
  Gamepad2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  deleteCloudGame,
  fetchBucketStorageUsage,
  fetchCloudGames,
  subscribeToGamesChanges,
  type BucketStorageUsage,
  type CloudGameRecord,
} from './lib/cloudLibrary';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  verifySessionIsAdmin,
} from './lib/supabase';
import { getAllGames as getLocalIndexedDbGames, type GameRecord } from './lib/db';
import { parseDroppedDataTransfer, type ParsedGameImport } from './lib/importer';
import { GameCard } from './components/GameCard';
import { AddGameModal } from './components/AddGameModal';
import { AdminLoginModal } from './components/AdminLoginModal';
import { EditGameModal } from './components/EditGameModal';
import { DeleteConfirmModal } from './components/DeleteConfirmModal';
import { GamePlayer } from './components/GamePlayer';
import { MigrationModal } from './components/MigrationModal';
import { StorageUsageCard } from './components/StorageUsageCard';

const STORAGE_POLL_INTERVAL_MS = 60_000;

export default function App() {
  const supabaseReady = isSupabaseConfigured();

  const [games, setGames] = useState<CloudGameRecord[]>([]);
  const [isLoading, setIsLoading] = useState(supabaseReady);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [localGames, setLocalGames] = useState<GameRecord[]>([]);
  const [isMigrationOpen, setIsMigrationOpen] = useState(false);

  const [activeGame, setActiveGame] = useState<CloudGameRecord | null>(null);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [droppedImportPromise, setDroppedImportPromise] =
    useState<Promise<ParsedGameImport> | null>(null);
  const [editingGame, setEditingGame] = useState<CloudGameRecord | null>(null);
  const [deletingGame, setDeletingGame] = useState<CloudGameRecord | null>(null);
  const [isWindowDragging, setIsWindowDragging] = useState(false);

  const [isAdmin, setIsAdmin] = useState(false);
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [isAdminModalOpen, setIsAdminModalOpen] = useState(false);

  const [storageUsage, setStorageUsage] = useState<BucketStorageUsage | null>(null);
  const [isStorageLoading, setIsStorageLoading] = useState(supabaseReady);
  const [storageError, setStorageError] = useState<string | null>(null);

  const syncAdminSession = useCallback(async () => {
    if (!supabaseReady) {
      setIsAdmin(false);
      setSessionEmail(null);
      return;
    }
    try {
      const supabase = getSupabaseClient();
      const { data } = await supabase.auth.getSession();
      const session = data.session;
      setSessionEmail(session?.user?.email ?? null);
      const allowed = await verifySessionIsAdmin(session);
      setIsAdmin(allowed);
    } catch {
      setIsAdmin(false);
      setSessionEmail(null);
    }
  }, [supabaseReady]);

  const loadStorageUsage = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!supabaseReady) return;
      if (!options?.silent) {
        setIsStorageLoading(true);
      }
      try {
        const usage = await fetchBucketStorageUsage();
        setStorageUsage(usage);
        setStorageError(null);
      } catch {
        setStorageError('No se pudo consultar el almacenamiento');
      } finally {
        if (!options?.silent) {
          setIsStorageLoading(false);
        }
      }
    },
    [supabaseReady]
  );

  const loadLibrary = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!supabaseReady) return;
      if (!options?.silent) {
        setIsLoading(true);
      }
      setLoadError(null);
      try {
        const list = await fetchCloudGames();
        setGames(list);
      } catch (err) {
        setLoadError(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar la biblioteca desde Supabase.'
        );
      } finally {
        if (!options?.silent) {
          setIsLoading(false);
        }
      }
    },
    [supabaseReady]
  );

  useEffect(() => {
    if (!supabaseReady) return;
    void loadLibrary();
    void loadStorageUsage();
    const unsubscribe = subscribeToGamesChanges(() => {
      void loadLibrary({ silent: true });
      void loadStorageUsage({ silent: true });
    });

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadStorageUsage({ silent: true });
      }
    }, STORAGE_POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void loadStorageUsage({ silent: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    getLocalIndexedDbGames()
      .then((found) => {
        setLocalGames(found);
      })
      .catch(() => {
        // Ignore if IndexedDB is empty or unavailable
      });

    return () => {
      unsubscribe();
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [supabaseReady, loadLibrary, loadStorageUsage]);

  useEffect(() => {
    if (!supabaseReady) return;
    void syncAdminSession();
    const supabase = getSupabaseClient();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSessionEmail(session?.user?.email ?? null);
      void verifySessionIsAdmin(session)
        .then((allowed) => setIsAdmin(allowed))
        .catch(() => setIsAdmin(false));
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [supabaseReady, syncAdminSession]);

  useEffect(() => {
    if (!supabaseReady) return;
    let dragCounter = 0;

    const hasModalOpen = () =>
      Boolean(
        activeGame ||
          isAddOpen ||
          isMigrationOpen ||
          editingGame ||
          deletingGame ||
          isAdminModalOpen
      );

    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const handleDragEnter = (e: DragEvent) => {
      if (hasModalOpen() || !hasFiles(e)) return;
      e.preventDefault();
      dragCounter++;
      setIsWindowDragging(true);
    };

    const handleDragOver = (e: DragEvent) => {
      if (hasModalOpen() || !hasFiles(e)) return;
      e.preventDefault();
    };

    const handleDragLeave = (e: DragEvent) => {
      if (hasModalOpen() || !hasFiles(e)) return;
      e.preventDefault();
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) {
        setIsWindowDragging(false);
      }
    };

    const handleDrop = (e: DragEvent) => {
      if (hasModalOpen()) return;
      if (!hasFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      dragCounter = 0;
      setIsWindowDragging(false);
      const promise = parseDroppedDataTransfer(e.dataTransfer);
      setDroppedImportPromise(promise);
      setIsAddOpen(true);
    };

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);

    return () => {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
    };
  }, [
    supabaseReady,
    activeGame,
    isAddOpen,
    isMigrationOpen,
    editingGame,
    deletingGame,
    isAdminModalOpen,
  ]);

  const filteredGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return games;
    return games.filter((g) => g.title.toLowerCase().includes(q));
  }, [games, searchQuery]);

  const handleGameAdded = (newGame: CloudGameRecord) => {
    setGames((prev) => [newGame, ...prev.filter((g) => g.id !== newGame.id)]);
    setDroppedImportPromise(null);
    void loadStorageUsage({ silent: true });
  };

  const handleGameUpdated = (updated: CloudGameRecord) => {
    setGames((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    if (activeGame?.id === updated.id) {
      setActiveGame(updated);
    }
    void loadStorageUsage({ silent: true });
  };

  const handleConfirmDelete = async (game: CloudGameRecord) => {
    if (!isAdmin) {
      throw new Error('Debes iniciar sesión como administrador para eliminar juegos.');
    }
    await deleteCloudGame(game);
    setGames((prev) => prev.filter((g) => g.id !== game.id));
    if (activeGame?.id === game.id) {
      setActiveGame(null);
    }
    void loadStorageUsage({ silent: true });
  };

  const countText =
    games.length === 1 ? '1 juego en Supabase' : `${games.length} juegos en Supabase`;

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0E14] text-slate-100 relative">
      <div
        className="pointer-events-none fixed inset-x-0 top-0 h-[360px] bg-[radial-gradient(ellipse_75%_60%_at_50%_-10%,rgba(245,158,11,0.09),transparent)]"
        aria-hidden="true"
      />

      <header className="sticky top-0 z-30 bg-[#0B0E14]/90 backdrop-blur-md border-b border-white/[0.08]">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setActiveGame(null);
            }}
            className="inline-flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-lg"
          >
            <span className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-400/30 text-amber-400 flex items-center justify-center">
              <Gamepad2 className="w-4 h-4" aria-hidden="true" />
            </span>
            <span className="font-display text-xl font-bold tracking-tight text-slate-100">
              Mi Arcade
            </span>
          </button>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIsAdminModalOpen(true)}
              disabled={!supabaseReady}
              className={
                isAdmin
                  ? 'h-10 px-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold transition-colors shrink-0 cursor-pointer'
                  : 'h-10 px-3 inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-45 text-slate-300 hover:text-white text-xs font-medium transition-colors shrink-0 cursor-pointer'
              }
              title={
                isAdmin
                  ? `Administrador conectado (${sessionEmail || 'activo'})`
                  : 'Acceso de administrador para editar y eliminar'
              }
              aria-label={isAdmin ? 'Gestionar sesión de administrador' : 'Iniciar sesión como administrador'}
            >
              {isAdmin ? (
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{isAdmin ? 'Admin activo' : 'Admin'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void loadLibrary();
                void loadStorageUsage();
              }}
              disabled={isLoading || !supabaseReady}
              className="h-10 w-10 inline-flex items-center justify-center rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-45 text-slate-300 hover:text-white transition-colors shrink-0 cursor-pointer"
              title="Sincronizar biblioteca"
              aria-label="Sincronizar biblioteca"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>

            <button
              type="button"
              disabled={!supabaseReady}
              onClick={() => {
                setDroppedImportPromise(null);
                setIsAddOpen(true);
              }}
              className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-amber-500 hover:bg-amber-400 active:bg-amber-600 disabled:opacity-45 disabled:pointer-events-none text-slate-950 font-semibold text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Añadir juego</span>
            </button>
          </div>
        </div>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
        {supabaseReady && localGames.length > 0 && (
          <div className="mb-6 rounded-xl bg-[#131822] border border-amber-400/30 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <CloudUpload className="w-5 h-5 text-amber-400 shrink-0" aria-hidden="true" />
              <p className="text-sm text-slate-200">
                Tienes{' '}
                <strong className="font-semibold text-white tabular-nums">
                  {localGames.length}
                </strong>{' '}
                {localGames.length === 1
                  ? 'juego guardado localmente'
                  : 'juegos guardados localmente'}{' '}
                en este navegador.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsMigrationOpen(true)}
              className="h-9 px-4 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Migrar a Supabase
            </button>
          </div>
        )}

        <section className="flex flex-col gap-6 pb-8 border-b border-white/[0.07]">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div className="max-w-2xl">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-100 text-balance">
                Biblioteca Arcade HTML
              </h1>
              <p className="mt-1.5 text-sm sm:text-base text-slate-400 leading-relaxed">
                Sube juegos en archivo HTML, carpeta completa o ZIP y juégalos directamente en tu navegador desde Supabase.
              </p>
              {supabaseReady && !isLoading && !loadError && (
                <p className="mt-2 text-xs text-slate-500 tabular-nums">{countText}</p>
              )}
            </div>

            <div className="w-full md:w-80 shrink-0">
              <label htmlFor="library-search" className="sr-only">
                Buscar juegos por nombre
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="library-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar juegos por nombre..."
                  className="w-full h-11 pl-10 pr-9 rounded-xl bg-[#131822] border border-white/[0.1] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400 transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
                    aria-label="Limpiar búsqueda"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <StorageUsageCard
            usage={storageUsage}
            isLoading={isStorageLoading}
            error={storageError}
            supabaseReady={supabaseReady}
            onRefresh={() => void loadStorageUsage()}
          />
        </section>

        <section className="pt-8">
          {!supabaseReady ? (
            <div className="rounded-2xl bg-[#131822] border border-amber-500/30 p-8 text-center max-w-xl mx-auto my-8 space-y-3">
              <p className="text-base font-semibold text-amber-200">
                Falta conectar tu proyecto de Supabase
              </p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Configura las variables públicas{' '}
                <code className="text-amber-300">VITE_SUPABASE_URL</code> y{' '}
                <code className="text-amber-300">VITE_SUPABASE_PUBLISHABLE_KEY</code>{' '}
                en tus secretos o archivo <code className="text-slate-200">.env</code> y recarga la página.
              </p>
            </div>
          ) : isLoading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="rounded-xl bg-[#131822] border border-white/[0.06] overflow-hidden animate-pulse"
                >
                  <div className="aspect-[4/3] bg-white/[0.04]" />
                  <div className="p-4 space-y-3">
                    <div className="h-5 w-2/3 rounded bg-white/[0.06]" />
                    <div className="h-3 w-1/3 rounded bg-white/[0.04]" />
                    <div className="h-9 w-full rounded-lg bg-white/[0.05] mt-4" />
                  </div>
                </div>
              ))}
            </div>
          ) : loadError ? (
            <div className="rounded-2xl bg-[#131822] border border-amber-500/30 p-8 text-center max-w-xl mx-auto my-8 space-y-3">
              <p className="text-base font-semibold text-amber-200">
                No se pudo conectar con Supabase
              </p>
              <p className="text-sm text-slate-300 leading-relaxed">{loadError}</p>
              <button
                type="button"
                onClick={() => void loadLibrary()}
                className="mt-2 h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-sm font-medium text-slate-100 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                <span>Reintentar conexión</span>
              </button>
            </div>
          ) : games.length === 0 ? (
            <div className="rounded-2xl bg-[#131822] border border-white/[0.08] p-10 sm:p-14 text-center max-w-xl mx-auto my-8">
              <div className="w-12 h-12 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto mb-4">
                <Upload className="w-6 h-6" aria-hidden="true" />
              </div>
              <h2 className="font-display text-xl font-semibold text-slate-100">
                La biblioteca está vacía
              </h2>
              <p className="text-sm text-slate-400 mt-2 leading-relaxed">
                Sube el primer juego desde un archivo{' '}
                <strong className="font-medium text-slate-200">.html</strong>, una{' '}
                <strong className="font-medium text-slate-200">carpeta completa</strong> o un paquete{' '}
                <strong className="font-medium text-slate-200">.zip</strong> para guardarlo en Supabase y jugarlo al instante.
              </p>
              <button
                type="button"
                onClick={() => {
                  setDroppedImportPromise(null);
                  setIsAddOpen(true);
                }}
                className="mt-6 h-10 px-5 inline-flex items-center gap-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Subir primer juego</span>
              </button>
            </div>
          ) : filteredGames.length === 0 ? (
            <div className="rounded-2xl bg-[#131822] border border-white/[0.08] p-10 text-center max-w-md mx-auto my-8">
              <p className="text-base font-semibold text-slate-100">
                No hay juegos que coincidan con la búsqueda
              </p>
              <p className="text-sm text-slate-400 mt-1.5">
                Prueba con otro nombre o muestra toda la biblioteca.
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-5 h-10 px-4 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-sm font-medium text-slate-100 transition-colors cursor-pointer"
              >
                Mostrar todos los juegos
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {filteredGames.map((game) => (
                <GameCard
                  key={game.id}
                  game={game}
                  canManage={isAdmin}
                  onPlay={(g) => setActiveGame(g)}
                  onEdit={(g) => {
                    if (isAdmin) setEditingGame(g);
                  }}
                  onDelete={(g) => {
                    if (isAdmin) setDeletingGame(g);
                  }}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="relative z-10 border-t border-white/[0.06] py-5 px-4 sm:px-6 lg:px-8">
        <div className="max-w-[1360px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>Mi Arcade · Biblioteca de videojuegos HTML</span>
          <span>Almacenamiento y base de datos en Supabase</span>
        </div>
      </footer>

      {isWindowDragging && (
        <div className="fixed inset-0 z-50 bg-[#0B0E14]/85 backdrop-blur-sm flex items-center justify-center p-6 pointer-events-none">
          <div className="max-w-md w-full rounded-2xl border-2 border-dashed border-amber-400 bg-[#131822] p-10 text-center shadow-2xl">
            <Upload className="w-10 h-10 text-amber-400 mx-auto mb-3" aria-hidden="true" />
            <p className="font-display text-xl font-semibold text-slate-100">
              Suelta aquí tu juego
            </p>
            <p className="text-sm text-slate-400 mt-1.5">
              Admite archivos .html, carpetas completas o paquetes .zip
            </p>
          </div>
        </div>
      )}

      <AddGameModal
        isOpen={isAddOpen}
        initialImportPromise={droppedImportPromise}
        onClose={() => {
          setIsAddOpen(false);
          setDroppedImportPromise(null);
        }}
        onGameAdded={handleGameAdded}
      />

      {isAdmin && (
        <>
          <EditGameModal
            game={editingGame}
            onClose={() => setEditingGame(null)}
            onGameUpdated={handleGameUpdated}
          />

          <DeleteConfirmModal
            game={deletingGame}
            onClose={() => setDeletingGame(null)}
            onConfirmDelete={handleConfirmDelete}
          />
        </>
      )}

      <AdminLoginModal
        isOpen={isAdminModalOpen}
        isAdmin={isAdmin}
        sessionEmail={sessionEmail}
        onClose={() => setIsAdminModalOpen(false)}
        onAuthChanged={syncAdminSession}
      />

      <MigrationModal
        isOpen={isMigrationOpen}
        localGames={localGames}
        onClose={() => setIsMigrationOpen(false)}
        onLocalGamesChanged={setLocalGames}
        onCloudGameAdded={handleGameAdded}
      />

      {activeGame && (
        <GamePlayer game={activeGame} onExit={() => setActiveGame(null)} />
      )}
    </div>
  );
}

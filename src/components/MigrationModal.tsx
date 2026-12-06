import { useState } from 'react';
import { AlertCircle, CheckCircle2, CloudUpload, X } from 'lucide-react';
import { deleteGame, getGameFiles, type GameRecord } from '../lib/db';
import { uploadGameToCloud, type CloudGameRecord } from '../lib/cloudLibrary';

interface MigrationModalProps {
  isOpen: boolean;
  localGames: GameRecord[];
  onClose: () => void;
  onLocalGamesChanged: (remaining: GameRecord[]) => void;
  onCloudGameAdded: (game: CloudGameRecord) => void;
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob | null> {
  try {
    if (!dataUrl.startsWith('data:')) return null;
    const res = await fetch(dataUrl);
    return await res.blob();
  } catch {
    return null;
  }
}

export function MigrationModal({
  isOpen,
  localGames,
  onClose,
  onLocalGamesChanged,
  onCloudGameAdded,
}: MigrationModalProps) {
  const [isMigrating, setIsMigrating] = useState(false);
  const [removeAfterUpload, setRemoveAfterUpload] = useState(true);
  const [currentTitle, setCurrentTitle] = useState('');
  const [completedCount, setCompletedCount] = useState(0);
  const [totalToMigrate, setTotalToMigrate] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  if (!isOpen) return null;

  const handleMigrate = async () => {
    setIsMigrating(true);
    setError(null);
    setFinished(false);
    setCompletedCount(0);
    setTotalToMigrate(localGames.length);

    let remaining = [...localGames];

    try {
      for (const localGame of localGames) {
        setCurrentTitle(localGame.title);
        const storedFiles = await getGameFiles(localGame.id);
        if (storedFiles.length === 0) {
          throw new Error(
            `No se encontraron los archivos locales de «${localGame.title}» en IndexedDB.`
          );
        }

        const coverBlob = localGame.coverUrl ? await dataUrlToBlob(localGame.coverUrl) : null;

        const cloudRecord = await uploadGameToCloud(
          {
            sourceLabel: localGame.title,
            suggestedTitle: localGame.title,
            suggestedDescription: localGame.description,
            sourceType: localGame.sourceType,
            entryPath: localGame.entryPath,
            htmlPaths: localGame.htmlPaths,
            files: storedFiles.map((f) => ({
              path: f.path,
              mimeType: f.mimeType,
              data: f.data,
            })),
            totalSize: localGame.totalSize,
          },
          {
            title: localGame.title,
            description: localGame.description,
            entryPath: localGame.entryPath,
            coverBlob,
          }
        );

        onCloudGameAdded(cloudRecord);

        if (removeAfterUpload) {
          await deleteGame(localGame.id);
          remaining = remaining.filter((g) => g.id !== localGame.id);
          onLocalGamesChanged(remaining);
        }

        setCompletedCount((c) => c + 1);
      }

      setFinished(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'La migración se detuvo por un error. Los juegos no migrados siguen seguros en IndexedDB.'
      );
    } finally {
      setIsMigrating(false);
      setCurrentTitle('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="migrate-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#131822] border border-white/10 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <h2 id="migrate-title" className="font-display text-lg font-semibold text-slate-100">
            Migrar juegos locales a Supabase
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isMigrating}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-40 transition-colors cursor-pointer"
            aria-label="Cerrar ventana"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {!finished ? (
            <>
              <p className="text-sm text-slate-300 leading-relaxed">
                Se detectaron{' '}
                <strong className="font-semibold text-white tabular-nums">
                  {localGames.length}
                </strong>{' '}
                {localGames.length === 1
                  ? 'juego guardado localmente'
                  : 'juegos guardados localmente'}{' '}
                en este navegador. Puedes subirlos a Supabase para que aparezcan en la biblioteca pública.
              </p>

              <ul className="max-h-40 overflow-y-auto rounded-xl bg-[#0D1119] border border-white/[0.08] divide-y divide-white/[0.06]">
                {localGames.map((g) => (
                  <li key={g.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-200 truncate">{g.title}</span>
                    <span className="text-slate-400 tabular-nums shrink-0 ml-3">
                      {g.fileCount} {g.fileCount === 1 ? 'archivo' : 'archivos'}
                    </span>
                  </li>
                ))}
              </ul>

              <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={removeAfterUpload}
                  disabled={isMigrating}
                  onChange={(e) => setRemoveAfterUpload(e.target.checked)}
                  className="mt-0.5 accent-amber-500"
                />
                <span>
                  Eliminar la copia local de IndexedDB solo después de confirmar que cada juego se subió correctamente a Supabase.
                </span>
              </label>

              {isMigrating && (
                <div className="rounded-xl bg-[#0D1119] border border-white/10 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-300 tabular-nums">
                    <span className="truncate">Subiendo: {currentTitle}</span>
                    <span>
                      {completedCount} / {totalToMigrate}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-amber-400 transition-all duration-150"
                      style={{
                        width: `${
                          totalToMigrate > 0 ? Math.round((completedCount / totalToMigrate) * 100) : 0
                        }%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-3 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isMigrating}
                  className="h-10 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer"
                >
                  Más tarde
                </button>
                <button
                  type="button"
                  onClick={handleMigrate}
                  disabled={isMigrating || localGames.length === 0}
                  className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap"
                >
                  <CloudUpload className="w-4 h-4" aria-hidden="true" />
                  <span>{isMigrating ? 'Migrando...' : 'Migrar a Supabase'}</span>
                </button>
              </div>
            </>
          ) : (
            <div className="text-center py-4 space-y-4">
              <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" aria-hidden="true" />
              <div>
                <p className="font-display text-lg font-semibold text-slate-100">
                  Migración completada
                </p>
                <p className="text-sm text-slate-400 mt-1">
                  Tus juegos ya están guardados en Supabase.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="h-10 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
              >
                Listo
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { AlertCircle, Trash2, X } from 'lucide-react';
import type { CloudGameRecord } from '../lib/cloudLibrary';

interface DeleteConfirmModalProps {
  game: CloudGameRecord | null;
  onClose: () => void;
  onConfirmDelete: (game: CloudGameRecord) => Promise<void>;
}

export function DeleteConfirmModal({
  game,
  onClose,
  onConfirmDelete,
}: DeleteConfirmModalProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!game) return null;

  const handleConfirm = async () => {
    setIsDeleting(true);
    setError(null);
    try {
      await onConfirmDelete(game);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el juego.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-game-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-[#131822] border border-white/10 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <h2 id="delete-game-title" className="font-display text-lg font-semibold text-slate-100">
            Eliminar juego
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isDeleting}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
            aria-label="Cerrar ventana"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="p-6">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-lg bg-rose-500/15 text-rose-400 flex items-center justify-center shrink-0">
              <Trash2 className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm text-slate-200 leading-relaxed">
                ¿Seguro que quieres eliminar <strong className="font-semibold text-white">«{game.title}»</strong> de tu biblioteca en la nube?
              </p>
              <p className="text-xs text-slate-400 mt-1.5">
                Se borrará su registro en <code className="text-slate-300">public.juegos</code> y todos los archivos de su carpeta en el bucket <code className="text-slate-300">juegos</code>. Esta acción no se puede deshacer.
              </p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="mt-6 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isDeleting}
              className="h-10 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={isDeleting}
              className="h-10 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {isDeleting ? 'Eliminando...' : 'Eliminar'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

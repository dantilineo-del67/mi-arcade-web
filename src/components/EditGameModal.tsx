import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ImagePlus, X } from 'lucide-react';
import { updateCloudGameMetadata, type CloudGameRecord } from '../lib/cloudLibrary';
import { readImageAsDataUrl } from '../lib/importer';
import { FallbackCover } from './FallbackCover';

interface EditGameModalProps {
  game: CloudGameRecord | null;
  onClose: () => void;
  onGameUpdated: (updated: CloudGameRecord) => void;
}

export function EditGameModal({ game, onClose, onGameUpdated }: EditGameModalProps) {
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [newCoverFile, setNewCoverFile] = useState<File | null>(null);
  const [removeCover, setRemoveCover] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (game) {
      setTitle(game.title);
      setDescription(game.description);
      setCoverPreviewUrl(game.coverUrl);
      setNewCoverFile(null);
      setRemoveCover(false);
      setError(null);
      setIsSaving(false);
    }
  }, [game]);

  if (!game) return null;

  const handleCoverFile = async (file: File) => {
    setError(null);
    try {
      const dataUrl = await readImageAsDataUrl(file);
      setCoverPreviewUrl(dataUrl);
      setNewCoverFile(file);
      setRemoveCover(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la portada.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('El nombre del juego no puede estar vacío.');
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const updated = await updateCloudGameMetadata(game, {
        title: cleanTitle,
        description: description.trim(),
        newCoverFile,
        removeCover,
      });
      onGameUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar los cambios.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-game-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#131822] border border-white/10 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <h2 id="edit-game-title" className="font-display text-xl font-semibold text-slate-100">
            Editar juego
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
            aria-label="Cerrar ventana"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto">
          <div>
            <label htmlFor="edit-title-input" className="block text-sm font-medium text-slate-200 mb-1.5">
              Nombre del juego
            </label>
            <input
              id="edit-title-input"
              type="text"
              value={title}
              disabled={isSaving}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              className="w-full h-10 px-3.5 rounded-lg bg-[#0D1119] border border-white/15 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
            />
          </div>

          <div>
            <label htmlFor="edit-desc-input" className="block text-sm font-medium text-slate-200 mb-1.5">
              Descripción
            </label>
            <textarea
              id="edit-desc-input"
              rows={3}
              value={description}
              disabled={isSaving}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Añade una descripción breve del juego..."
              maxLength={220}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1119] border border-white/15 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400 resize-none"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-200 mb-2">Portada</label>
            <input
              ref={coverInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleCoverFile(file);
                e.target.value = '';
              }}
            />

            <div className="flex items-center gap-4">
              <div className="w-28 aspect-[4/3] rounded-lg overflow-hidden border border-white/15 shrink-0 bg-[#0D1119]">
                {coverPreviewUrl ? (
                  <img
                    src={coverPreviewUrl}
                    alt={`Portada de ${title}`}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <FallbackCover title={title} />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => coverInputRef.current?.click()}
                  className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ImagePlus className="w-4 h-4" aria-hidden="true" />
                  <span>{coverPreviewUrl ? 'Cambiar portada' : 'Subir portada'}</span>
                </button>

                {coverPreviewUrl && (
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => {
                      setCoverPreviewUrl(null);
                      setNewCoverFile(null);
                      setRemoveCover(true);
                    }}
                    className="h-10 px-3 rounded-lg text-xs font-medium text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer"
                  >
                    Usar portada genérica
                  </button>
                )}
              </div>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-sm text-rose-200"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="h-10 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="h-10 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap"
            >
              {isSaving ? 'Guardando...' : 'Guardar cambios'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

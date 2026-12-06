import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  FileArchive,
  FileCode2,
  FolderOpen,
  ImagePlus,
  RotateCcw,
  X,
} from 'lucide-react';
import { updateCloudGame, type CloudGameRecord } from '../lib/cloudLibrary';
import {
  parseFileSelection,
  readImageAsDataUrl,
  type ParsedGameImport,
} from '../lib/importer';
import { FallbackCover } from './FallbackCover';

interface EditGameModalProps {
  game: CloudGameRecord | null;
  onClose: () => void;
  onGameUpdated: (updated: CloudGameRecord) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function EditGameModal({ game, onClose, onGameUpdated }: EditGameModalProps) {
  const coverInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [newCoverFile, setNewCoverFile] = useState<File | null>(null);
  const [removeCover, setRemoveCover] = useState(false);

  const [replacementImport, setReplacementImport] = useState<ParsedGameImport | null>(null);
  const [replacementEntryPath, setReplacementEntryPath] = useState('');
  const [isParsingFiles, setIsParsingFiles] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    done: number;
    total: number;
    currentFile: string;
  } | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (game) {
      setTitle(game.title);
      setDescription(game.description);
      setCoverPreviewUrl(game.coverUrl);
      setNewCoverFile(null);
      setRemoveCover(false);
      setReplacementImport(null);
      setReplacementEntryPath('');
      setIsParsingFiles(false);
      setUploadProgress(null);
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

  const handleReplacementFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    setIsParsingFiles(true);
    try {
      const parsed = await parseFileSelection(fileList);
      setReplacementImport(parsed);
      setReplacementEntryPath(parsed.entryPath);
    } catch (err) {
      setReplacementImport(null);
      setReplacementEntryPath('');
      setError(
        err instanceof Error ? err.message : 'No se pudieron procesar los nuevos archivos del juego.'
      );
    } finally {
      setIsParsingFiles(false);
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
    setUploadProgress(null);
    try {
      const updated = await updateCloudGame(game, {
        title: cleanTitle,
        description: description.trim(),
        newCoverFile,
        removeCover,
        replacementImport,
        replacementEntryPath,
        onProgress: (done, total, currentFile) => {
          setUploadProgress({ done, total, currentFile });
        },
      });
      onGameUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar los cambios.');
    } finally {
      setIsSaving(false);
      setUploadProgress(null);
    }
  };

  const busy = isSaving || isParsingFiles;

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
            disabled={busy}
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
              disabled={busy}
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
              disabled={busy}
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
                  disabled={busy}
                  onClick={() => coverInputRef.current?.click()}
                  className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ImagePlus className="w-4 h-4" aria-hidden="true" />
                  <span>{coverPreviewUrl ? 'Cambiar portada' : 'Subir portada'}</span>
                </button>

                {coverPreviewUrl && (
                  <button
                    type="button"
                    disabled={busy}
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

          <div className="rounded-xl bg-[#0D1119] border border-white/[0.08] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-slate-200">
                  Archivos del juego (opcional)
                </p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Actual: <code className="text-slate-300">{game.entryPath}</code>. Déjalo igual para conservar los archivos actuales.
                </p>
              </div>
              {replacementImport && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setReplacementImport(null);
                    setReplacementEntryPath('');
                  }}
                  className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md text-xs text-slate-300 hover:text-white bg-white/[0.06] hover:bg-white/[0.12] transition-colors cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Deshacer</span>
                </button>
              )}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".html,.htm,.zip,text/html,application/zip"
              className="hidden"
              onChange={(e) => {
                void handleReplacementFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              webkitdirectory=""
              multiple
              className="hidden"
              onChange={(e) => {
                void handleReplacementFiles(e.target.files);
                e.target.value = '';
              }}
            />

            {!replacementImport ? (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-slate-200 transition-colors cursor-pointer"
                >
                  <FileCode2 className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <FileArchive className="w-3.5 h-3.5 text-amber-400 -ml-1" aria-hidden="true" />
                  <span>Cambiar por HTML o ZIP</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => folderInputRef.current?.click()}
                  className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-slate-200 transition-colors cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>Cambiar por carpeta</span>
                </button>
              </div>
            ) : (
              <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-amber-200 truncate">
                    Nuevo paquete: {replacementImport.sourceLabel}
                  </span>
                  <span className="text-amber-300/90 tabular-nums shrink-0">
                    {replacementImport.files.length}{' '}
                    {replacementImport.files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
                    {formatSize(replacementImport.totalSize)}
                  </span>
                </div>

                {replacementImport.htmlPaths.length > 1 && (
                  <div>
                    <label
                      htmlFor="edit-entry-select"
                      className="block text-[11px] font-medium text-slate-300 mb-1"
                    >
                      Archivo HTML principal
                    </label>
                    <select
                      id="edit-entry-select"
                      value={replacementEntryPath}
                      disabled={busy}
                      onChange={(e) => setReplacementEntryPath(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-md bg-[#131822] border border-white/15 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                    >
                      {replacementImport.htmlPaths.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <p className="text-[11px] text-slate-400">
                  Al guardar se subirán los nuevos archivos conservando sus carpetas y se limpiarán los anteriores.
                </p>
              </div>
            )}
          </div>

          {uploadProgress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-300 tabular-nums">
                <span className="truncate pr-2">Subiendo {uploadProgress.currentFile}</span>
                <span>
                  {uploadProgress.done}/{uploadProgress.total}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-150"
                  style={{
                    width: `${Math.round((uploadProgress.done / Math.max(1, uploadProgress.total)) * 100)}%`,
                  }}
                />
              </div>
            </div>
          )}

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
              disabled={busy}
              className="h-10 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={busy}
              className="h-10 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap"
            >
              {isParsingFiles
                ? 'Leyendo archivos...'
                : isSaving
                  ? 'Guardando...'
                  : 'Guardar cambios'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

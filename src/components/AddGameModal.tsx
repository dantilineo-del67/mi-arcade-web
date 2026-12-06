import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  FileArchive,
  FileCode2,
  FolderOpen,
  ImagePlus,
  Upload,
  X,
} from 'lucide-react';
import {
  parseDroppedDataTransfer,
  parseFileSelection,
  readImageAsDataUrl,
  type ParsedGameImport,
} from '../lib/importer';
import { uploadGameToCloud, type CloudGameRecord } from '../lib/cloudLibrary';

interface AddGameModalProps {
  isOpen: boolean;
  initialImportPromise: Promise<ParsedGameImport> | null;
  onClose: () => void;
  onGameAdded: (game: CloudGameRecord) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AddGameModal({
  isOpen,
  initialImportPromise,
  onClose,
  onGameAdded,
}: AddGameModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  const [parsed, setParsed] = useState<ParsedGameImport | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [entryPath, setEntryPath] = useState('');
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    done: number;
    total: number;
    currentFile: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resetState = () => {
    setParsed(null);
    setTitle('');
    setDescription('');
    setEntryPath('');
    setCoverPreviewUrl(null);
    setCoverFile(null);
    setIsDragging(false);
    setIsParsing(false);
    setIsSaving(false);
    setUploadProgress(null);
    setError(null);
  };

  const applyParsedImport = (result: ParsedGameImport) => {
    setParsed(result);
    setTitle(result.suggestedTitle);
    setDescription(result.suggestedDescription);
    setEntryPath(result.entryPath);
  };

  useEffect(() => {
    if (!isOpen) {
      resetState();
      return;
    }
    if (initialImportPromise) {
      setIsParsing(true);
      setError(null);
      initialImportPromise
        .then((result) => {
          applyParsedImport(result);
        })
        .catch((err) => {
          setParsed(null);
          setError(err instanceof Error ? err.message : 'No se pudieron procesar los archivos.');
        })
        .finally(() => {
          setIsParsing(false);
        });
    }
  }, [isOpen, initialImportPromise]);

  const runImport = async (importer: () => Promise<ParsedGameImport>) => {
    setError(null);
    setIsParsing(true);
    try {
      const result = await importer();
      applyParsedImport(result);
    } catch (err) {
      setParsed(null);
      setError(err instanceof Error ? err.message : 'No se pudieron procesar los archivos.');
    } finally {
      setIsParsing(false);
    }
  };

  const handleCoverFile = async (file: File) => {
    setError(null);
    try {
      const dataUrl = await readImageAsDataUrl(file);
      setCoverPreviewUrl(dataUrl);
      setCoverFile(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la portada.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed) {
      setError('Selecciona primero un archivo .html, una carpeta o un paquete .zip válido.');
      return;
    }
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Escribe un nombre para el juego.');
      return;
    }

    setIsSaving(true);
    setUploadProgress({ done: 0, total: parsed.files.length, currentFile: '' });
    setError(null);
    try {
      const record = await uploadGameToCloud(parsed, {
        title: cleanTitle,
        description: description.trim(),
        entryPath: entryPath || parsed.entryPath,
        coverBlob: coverFile,
        coverFileName: coverFile?.name,
        onProgress: (done, total, currentFile) => {
          setUploadProgress({ done, total, currentFile });
        },
      });
      onGameAdded(record);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo subir el juego a Supabase.'
      );
    } finally {
      setIsSaving(false);
      setUploadProgress(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-game-title"
    >
      <div className="w-full max-w-xl rounded-2xl bg-[#131822] border border-white/10 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <h2 id="add-game-title" className="font-display text-xl font-semibold text-slate-100">
            Añadir juego a Mi Arcade
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-40 transition-colors cursor-pointer"
            aria-label="Cerrar ventana"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto">
          <div>
            <label className="block text-sm font-medium text-slate-200 mb-2">
              Archivos del juego (.html, carpeta completa o .zip)
            </label>

            <input
              ref={fileInputRef}
              type="file"
              accept=".html,.htm,.zip"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  const files = e.target.files;
                  void runImport(() => parseFileSelection(files));
                }
                e.target.value = '';
              }}
            />

            <input
              ref={folderInputRef}
              type="file"
              multiple
              webkitdirectory=""
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  const files = e.target.files;
                  void runImport(() => parseFileSelection(files));
                }
                e.target.value = '';
              }}
            />

            {!parsed ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const promise = parseDroppedDataTransfer(e.dataTransfer);
                  void runImport(() => promise);
                }}
                className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
                  isDragging
                    ? 'border-amber-400 bg-amber-500/10'
                    : 'border-white/15 bg-[#0D1119]'
                }`}
              >
                <Upload className="w-8 h-8 mx-auto text-amber-400 mb-2" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-100">
                  {isParsing
                    ? 'Leyendo archivos y estructura...'
                    : 'Arrastra aquí tu archivo .html, tu .zip o la carpeta del juego'}
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  Se subirá intacto a Supabase Storage conservando sus rutas relativas
                </p>

                <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={isParsing || isSaving}
                    onClick={() => fileInputRef.current?.click()}
                    className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-slate-100 transition-colors cursor-pointer"
                  >
                    <FileCode2 className="w-4 h-4 text-amber-400" aria-hidden="true" />
                    <span>Elegir .html o .zip</span>
                  </button>

                  <button
                    type="button"
                    disabled={isParsing || isSaving}
                    onClick={() => folderInputRef.current?.click()}
                    className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-slate-100 transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4 text-amber-400" aria-hidden="true" />
                    <span>Elegir carpeta del juego</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[#0D1119] border border-white/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
                    {parsed.sourceType === 'zip' ? (
                      <FileArchive className="w-5 h-5" aria-hidden="true" />
                    ) : parsed.sourceType === 'folder' ? (
                      <FolderOpen className="w-5 h-5" aria-hidden="true" />
                    ) : (
                      <FileCode2 className="w-5 h-5" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-100 truncate">
                      {parsed.sourceLabel}
                    </p>
                    <p className="text-xs text-slate-400 tabular-nums mt-0.5">
                      {parsed.sourceType === 'zip'
                        ? `Paquete ZIP · ${parsed.files.length} archivos · ${formatSize(parsed.totalSize)}`
                        : parsed.sourceType === 'folder'
                          ? `Carpeta · ${parsed.files.length} archivos · ${formatSize(parsed.totalSize)}`
                          : `Archivo HTML · ${formatSize(parsed.totalSize)}`}
                    </p>
                  </div>
                </div>

                {!isSaving && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-slate-200 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      Archivo
                    </button>
                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-slate-200 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      Carpeta
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {parsed && parsed.htmlPaths.length > 1 && (
            <div>
              <label htmlFor="entry-html-select" className="block text-sm font-medium text-slate-200 mb-1.5">
                Archivo HTML principal
              </label>
              <select
                id="entry-html-select"
                value={entryPath}
                disabled={isSaving}
                onChange={(e) => setEntryPath(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#0D1119] border border-white/15 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
              >
                {parsed.htmlPaths.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="add-title-input" className="block text-sm font-medium text-slate-200 mb-1.5">
              Nombre del juego
            </label>
            <input
              id="add-title-input"
              type="text"
              value={title}
              disabled={isSaving}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ej. Mi Juego HTML"
              maxLength={80}
              className="w-full h-10 px-3.5 rounded-lg bg-[#0D1119] border border-white/15 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
            />
          </div>

          <div>
            <label htmlFor="add-desc-input" className="block text-sm font-medium text-slate-200 mb-1.5">
              Descripción breve (opcional)
            </label>
            <textarea
              id="add-desc-input"
              rows={2}
              value={description}
              disabled={isSaving}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Añade una breve descripción..."
              maxLength={220}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1119] border border-white/15 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400 resize-none"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-200 mb-1.5">
              Portada personalizada (opcional)
            </label>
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

            <div className="flex items-center gap-3">
              {coverPreviewUrl ? (
                <div className="relative w-24 aspect-[4/3] rounded-lg overflow-hidden border border-white/15 shrink-0">
                  <img
                    src={coverPreviewUrl}
                    alt="Vista previa de portada"
                    className="w-full h-full object-cover"
                  />
                </div>
              ) : null}

              <button
                type="button"
                disabled={isSaving}
                onClick={() => coverInputRef.current?.click()}
                className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                <ImagePlus className="w-4 h-4" aria-hidden="true" />
                <span>{coverPreviewUrl ? 'Cambiar portada' : 'Subir imagen'}</span>
              </button>

              {coverPreviewUrl && !isSaving && (
                <button
                  type="button"
                  onClick={() => {
                    setCoverPreviewUrl(null);
                    setCoverFile(null);
                  }}
                  className="h-10 px-3 rounded-lg text-xs font-medium text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer"
                >
                  Quitar
                </button>
              )}
            </div>
          </div>

          {uploadProgress && (
            <div className="rounded-xl bg-[#0D1119] border border-white/10 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-300 tabular-nums">
                <span>Subiendo a Supabase Storage...</span>
                <span>
                  {uploadProgress.done} / {uploadProgress.total} archivos
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-150"
                  style={{
                    width: `${
                      uploadProgress.total > 0
                        ? Math.round((uploadProgress.done / uploadProgress.total) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
              {uploadProgress.currentFile && (
                <p className="text-[11px] text-slate-400 truncate">{uploadProgress.currentFile}</p>
              )}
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
              disabled={isSaving}
              className="h-10 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-sm font-medium text-slate-200 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={!parsed || isSaving || isParsing}
              className="h-10 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 disabled:pointer-events-none text-slate-950 font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap"
            >
              {isSaving ? 'Subiendo a Supabase...' : 'Subir a Mi Arcade'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

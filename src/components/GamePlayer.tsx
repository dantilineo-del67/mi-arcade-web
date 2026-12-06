import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, Maximize2, Minimize2, RotateCw } from 'lucide-react';
import {
  createCloudPlaySession,
  type CloudGameRecord,
  type PlaySessionResult,
} from '../lib/cloudLibrary';

interface GamePlayerProps {
  game: CloudGameRecord;
  onExit: () => void;
}

export function GamePlayer({ game, onExit }: GamePlayerProps) {
  const stageContainerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const [session, setSession] = useState<PlaySessionResult | null>(null);
  const [reloadNonce, setReloadNonce] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    setSession(null);

    createCloudPlaySession(game)
      .then((res) => {
        if (cancelled) return;
        setSession(res);
        setIsLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar el juego desde Supabase Storage.'
        );
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [game, reloadNonce]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stageContainerRef.current?.requestFullscreen) {
        await stageContainerRef.current.requestFullscreen();
      } else if (iframeRef.current?.requestFullscreen) {
        await iframeRef.current.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial in restricted contexts
    }
  }, []);

  const handleRestart = () => {
    setReloadNonce((n) => n + 1);
  };

  return (
    <div
      ref={stageContainerRef}
      className="fixed inset-0 z-40 flex flex-col bg-[#07090E] text-slate-100"
    >
      <header className="h-14 px-3 sm:px-6 bg-[#0E131D] border-b border-white/[0.08] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onExit}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-slate-100 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Volver a la biblioteca</span>
          </button>

          <h1 className="font-display text-base sm:text-lg font-semibold text-slate-100 truncate">
            {game.title}
          </h1>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRestart}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            title="Reiniciar juego"
          >
            <RotateCw className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">Reiniciar</span>
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="h-10 px-3.5 inline-flex items-center gap-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="w-4 h-4" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
            </span>
          </button>
        </div>
      </header>

      <main className="flex-1 min-h-0 w-full flex items-center justify-center p-2 sm:p-4 lg:p-6 bg-[#07090E]">
        {isLoading ? (
          <div className="flex flex-col items-center gap-3 text-slate-300">
            <div className="w-8 h-8 rounded-full border-2 border-amber-500/30 border-t-amber-400 animate-spin" />
            <p className="text-sm">Cargando «{game.title}» desde Supabase...</p>
          </div>
        ) : error ? (
          <div className="max-w-md w-full rounded-xl bg-[#131822] border border-rose-500/30 p-6 text-center space-y-4">
            <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" aria-hidden="true" />
            <p className="text-sm text-rose-100">{error}</p>
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={onExit}
                className="h-10 px-4 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-sm font-medium text-slate-100 cursor-pointer"
              >
                Volver
              </button>
              <button
                type="button"
                onClick={handleRestart}
                className="h-10 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-sm font-semibold text-slate-950 cursor-pointer"
              >
                Reintentar
              </button>
            </div>
          </div>
        ) : session?.mode === 'proxy' ? (
          <iframe
            ref={iframeRef}
            key={`${game.id}-proxy-${reloadNonce}`}
            src={session.playUrl}
            title={`Juego: ${game.title}`}
            sandbox="allow-scripts allow-forms allow-pointer-lock allow-modals"
            allow="fullscreen; autoplay; gamepad"
            allowFullScreen
            onLoad={() => {
              iframeRef.current?.focus();
            }}
            className="w-full h-full max-w-[1440px] rounded-lg border border-white/[0.09] bg-black shadow-2xl"
          />
        ) : session?.mode === 'srcdoc' ? (
          <iframe
            ref={iframeRef}
            key={`${game.id}-srcdoc-${reloadNonce}`}
            srcDoc={session.srcDoc}
            title={`Juego: ${game.title}`}
            sandbox="allow-scripts allow-forms allow-pointer-lock allow-modals"
            allow="fullscreen; autoplay; gamepad"
            allowFullScreen
            onLoad={() => {
              iframeRef.current?.focus();
            }}
            className="w-full h-full max-w-[1440px] rounded-lg border border-white/[0.09] bg-black shadow-2xl"
          />
        ) : null}
      </main>
    </div>
  );
}

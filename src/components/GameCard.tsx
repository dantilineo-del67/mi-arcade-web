import { useState } from 'react';
import { Pencil, Play, Trash2 } from 'lucide-react';
import type { CloudGameRecord } from '../lib/cloudLibrary';
import { FallbackCover } from './FallbackCover';

interface GameCardProps {
  game: CloudGameRecord;
  canManage?: boolean;
  onPlay: (game: CloudGameRecord) => void;
  onEdit: (game: CloudGameRecord) => void;
  onDelete: (game: CloudGameRecord) => void;
}

function formatCreatedDate(ms: number): string {
  try {
    return new Intl.DateTimeFormat('es-ES', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

export function GameCard({
  game,
  canManage = false,
  onPlay,
  onEdit,
  onDelete,
}: GameCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const showImage = Boolean(game.coverUrl) && !imgFailed;
  const dateLabel = formatCreatedDate(game.createdAtMs);

  return (
    <article className="group flex flex-col rounded-xl bg-[#131822] border border-white/[0.08] overflow-hidden transition-all duration-200 hover:-translate-y-1 hover:border-amber-400/40 hover:shadow-[0_14px_34px_-12px_rgba(0,0,0,0.75)]">
      <button
        type="button"
        onClick={() => onPlay(game)}
        className="relative aspect-[4/3] w-full overflow-hidden bg-[#0D1119] text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        aria-label={`Jugar a ${game.title}`}
      >
        {showImage ? (
          <img
            src={game.coverUrl!}
            alt={`Portada de ${game.title}`}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <div className="w-full h-full transition-transform duration-300 ease-out group-hover:scale-[1.04]">
            <FallbackCover title={game.title} />
          </div>
        )}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#131822] via-[#131822]/40 to-transparent"
          aria-hidden="true"
        />
      </button>

      <div className="flex flex-col flex-1 p-4 pt-2">
        <h2 className="font-display text-lg font-semibold text-slate-100 leading-snug truncate">
          {game.title}
        </h2>

        <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-400 tabular-nums truncate">
          <span>HTML5</span>
          {dateLabel && (
            <>
              <span aria-hidden="true">·</span>
              <span>{dateLabel}</span>
            </>
          )}
        </div>

        <p className="mt-2.5 text-sm text-slate-400 leading-relaxed line-clamp-2 flex-1">
          {game.description.trim() || 'Juego HTML almacenado en Supabase y listo para jugar.'}
        </p>

        <div className="mt-4 pt-3 border-t border-white/[0.06] flex items-center gap-2">
          <button
            type="button"
            onClick={() => onPlay(game)}
            className="flex-1 h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500 hover:bg-amber-400 active:bg-amber-600 text-slate-950 font-semibold text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <Play className="w-4 h-4 fill-current" aria-hidden="true" />
            <span>Jugar</span>
          </button>

          <button
            type="button"
            disabled={!canManage}
            aria-disabled={!canManage}
            onClick={() => {
              if (canManage) onEdit(game);
            }}
            className={
              canManage
                ? 'h-10 w-10 inline-flex items-center justify-center rounded-lg bg-white/[0.05] hover:bg-white/[0.12] text-slate-300 hover:text-white transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400'
                : 'h-10 w-10 inline-flex items-center justify-center rounded-lg bg-white/[0.03] text-slate-500 opacity-40 shrink-0 cursor-not-allowed'
            }
            aria-label={`Editar ${game.title}`}
            title={canManage ? 'Editar información, portada o archivos' : 'Solo disponible para el administrador'}
          >
            <Pencil className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={!canManage}
            aria-disabled={!canManage}
            onClick={() => {
              if (canManage) onDelete(game);
            }}
            className={
              canManage
                ? 'h-10 w-10 inline-flex items-center justify-center rounded-lg bg-white/[0.05] hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400'
                : 'h-10 w-10 inline-flex items-center justify-center rounded-lg bg-white/[0.03] text-slate-500 opacity-40 shrink-0 cursor-not-allowed'
            }
            aria-label={`Eliminar ${game.title}`}
            title={canManage ? 'Eliminar juego y archivos' : 'Solo disponible para el administrador'}
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  );
}

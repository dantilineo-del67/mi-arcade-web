import { AlertCircle, HardDrive, RefreshCw } from 'lucide-react';
import {
  formatStorageBytes,
  formatStoragePercentage,
  type BucketStorageUsage,
} from '../lib/storageUsage';

interface StorageUsageCardProps {
  usage: BucketStorageUsage | null;
  isLoading: boolean;
  error: string | null;
  supabaseReady: boolean;
  onRefresh: () => void;
}

function getToneClasses(percentage: number) {
  if (percentage > 90) {
    return {
      bar: 'bg-red-500',
      text: 'text-red-400',
      badge: 'bg-red-500/12 text-red-300 border-red-500/25',
      icon: 'text-red-400 bg-red-500/12 border-red-500/25',
    };
  }
  if (percentage >= 70) {
    return {
      bar: 'bg-orange-500',
      text: 'text-orange-400',
      badge: 'bg-orange-500/12 text-orange-300 border-orange-500/25',
      icon: 'text-orange-400 bg-orange-500/12 border-orange-500/25',
    };
  }
  return {
    bar: 'bg-emerald-500',
    text: 'text-emerald-400',
    badge: 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25',
    icon: 'text-emerald-400 bg-emerald-500/12 border-emerald-500/25',
  };
}

export function StorageUsageCard({
  usage,
  isLoading,
  error,
  supabaseReady,
  onRefresh,
}: StorageUsageCardProps) {
  if (!supabaseReady) {
    return null;
  }

  if (error && !usage) {
    return (
      <div
        className="rounded-xl bg-[#131822] border border-white/[0.08] px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-8 h-8 rounded-lg bg-white/[0.05] border border-white/[0.08] text-slate-400 flex items-center justify-center shrink-0">
            <AlertCircle className="w-4 h-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium text-slate-200">
              No se pudo consultar el almacenamiento
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Comprueba la conexión con el bucket <code className="text-slate-400">juegos</code> en Supabase.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="h-8 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 text-xs font-medium text-slate-200 transition-colors shrink-0 cursor-pointer self-start sm:self-center"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Reintentar</span>
        </button>
      </div>
    );
  }

  if (!usage) {
    return (
      <div className="rounded-xl bg-[#131822] border border-white/[0.08] px-4 py-3.5 animate-pulse">
        <div className="flex items-center justify-between gap-4">
          <div className="h-4 w-48 rounded bg-white/[0.06]" />
          <div className="h-4 w-16 rounded bg-white/[0.06]" />
        </div>
        <div className="mt-3 h-2 w-full rounded-full bg-white/[0.06]" />
        <div className="mt-2.5 flex flex-wrap gap-4">
          <div className="h-3.5 w-28 rounded bg-white/[0.04]" />
          <div className="h-3.5 w-28 rounded bg-white/[0.04]" />
          <div className="h-3.5 w-28 rounded bg-white/[0.04]" />
        </div>
      </div>
    );
  }

  const tone = getToneClasses(usage.percentage);
  const clampedBarPct =
    usage.usedBytes > 0
      ? Math.min(100, Math.max(usage.percentage, 1))
      : 0;
  const usedLabel = formatStorageBytes(usage.usedBytes);
  const availableLabel = formatStorageBytes(usage.availableBytes);
  const capacityLabel = formatStorageBytes(usage.capacityBytes);
  const pctLabel = formatStoragePercentage(usage.percentage, usage.usedBytes);
  const filesLabel =
    usage.fileCount === 1 ? '1 archivo' : `${usage.fileCount} archivos`;

  return (
    <div className="rounded-xl bg-[#131822] border border-white/[0.08] px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${tone.icon}`}
          >
            <HardDrive className="w-4 h-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h2 className="text-sm font-semibold text-slate-100 leading-tight">
                Espacio del bucket <code className="text-amber-300/90 font-mono text-xs">juegos</code>
              </h2>
              <span className="text-xs text-slate-500 tabular-nums">
                · {filesLabel}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
              Suma de archivos en el bucket (referencia de {capacityLabel}, no mide la cuota global de tu cuenta Supabase).
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 ml-auto">
          <span
            className={`inline-flex items-center px-2.5 py-1 rounded-md border text-xs font-semibold tabular-nums ${tone.badge}`}
          >
            {pctLabel} utilizado
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-white/[0.05] hover:bg-white/[0.11] disabled:opacity-45 text-slate-400 hover:text-slate-100 transition-colors cursor-pointer"
            title="Actualizar espacio ocupado"
            aria-label="Actualizar espacio ocupado"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        className="mt-3 h-2 w-full rounded-full bg-white/[0.07] overflow-hidden"
        role="progressbar"
        aria-label="Porcentaje de almacenamiento utilizado en el bucket juegos"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(usage.percentage * 10) / 10)}
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ease-out ${tone.bar}`}
          style={{ width: `${clampedBarPct}%` }}
        />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 text-xs tabular-nums">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-slate-400">
            Utilizado:{' '}
            <strong className={`font-semibold ${tone.text}`}>{usedLabel}</strong>
          </span>
          <span className="text-slate-400">
            Disponible:{' '}
            <strong className="font-semibold text-slate-200">{availableLabel}</strong>
          </span>
        </div>

        <div className="flex items-center gap-3">
          {error && (
            <span className="text-amber-300/90 text-[11px]">
              No se pudo consultar el almacenamiento
            </span>
          )}
          <span className="text-slate-400">
            Capacidad de referencia:{' '}
            <strong className="font-semibold text-slate-200">{capacityLabel}</strong>
          </span>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { AlertCircle, Lock, LogOut, ShieldCheck, X } from 'lucide-react';
import {
  CONFIGURED_ADMIN_EMAIL,
  signInAdminWithPassword,
  signOutAdmin,
} from '../lib/supabase';

interface AdminLoginModalProps {
  isOpen: boolean;
  isAdmin: boolean;
  sessionEmail: string | null;
  onClose: () => void;
  onAuthChanged: () => Promise<void> | void;
}

export function AdminLoginModal({
  isOpen,
  isAdmin,
  sessionEmail,
  onClose,
  onAuthChanged,
}: AdminLoginModalProps) {
  const [email, setEmail] = useState(CONFIGURED_ADMIN_EMAIL || '');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setEmail(sessionEmail || CONFIGURED_ADMIN_EMAIL || '');
      setPassword('');
      setError(null);
      setIsSubmitting(false);
    }
  }, [isOpen, sessionEmail]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      await signInAdminWithPassword(email, password);
      await onAuthChanged();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo iniciar sesión como administrador.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setError(null);
    setIsSubmitting(true);
    try {
      await signOutAdmin();
      await onAuthChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cerrar la sesión.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-auth-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-[#131822] border border-white/10 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-400/30 text-amber-400 flex items-center justify-center">
              {isAdmin ? (
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Lock className="w-4 h-4" aria-hidden="true" />
              )}
            </span>
            <h2 id="admin-auth-title" className="font-display text-lg font-semibold text-slate-100">
              {isAdmin ? 'Sesión de administrador' : 'Acceso de administrador'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
            aria-label="Cerrar ventana"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {isAdmin ? (
          <div className="p-6 space-y-5">
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-4 text-sm text-emerald-200 space-y-1">
              <p className="font-semibold">Modo administrador activo</p>
              <p className="text-xs text-emerald-300/90 break-all">
                Conectado como <span className="font-medium">{sessionEmail}</span>. Ya puedes editar y eliminar juegos de la biblioteca.
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="h-10 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer"
              >
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={isSubmitting}
                className="h-10 px-4 inline-flex items-center gap-2 rounded-lg bg-rose-600/90 hover:bg-rose-500 disabled:opacity-45 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>{isSubmitting ? 'Saliendo...' : 'Cerrar sesión'}</span>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            <p className="text-xs text-slate-400 leading-relaxed">
              Inicia sesión con tu cuenta administradora de Supabase Auth para desbloquear la edición y eliminación de juegos. Los visitantes pueden seguir jugando y subiendo juegos sin iniciar sesión.
            </p>

            {sessionEmail && (
              <div
                role="status"
                className="rounded-lg bg-amber-500/10 border border-amber-500/25 p-3 text-xs text-amber-200 flex items-center justify-between gap-3"
              >
                <span className="min-w-0 truncate">
                  La sesión actual ({sessionEmail}) no es administradora.
                </span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={isSubmitting}
                  className="shrink-0 underline hover:text-white cursor-pointer"
                >
                  Salir
                </button>
              </div>
            )}

            <div>
              <label htmlFor="admin-email-input" className="block text-sm font-medium text-slate-200 mb-1.5">
                Correo electrónico
              </label>
              <input
                id="admin-email-input"
                type="email"
                autoComplete="email"
                required
                value={email}
                disabled={isSubmitting}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@ejemplo.com"
                className="w-full h-10 px-3.5 rounded-lg bg-[#0D1119] border border-white/15 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label htmlFor="admin-password-input" className="block text-sm font-medium text-slate-200 mb-1.5">
                Contraseña
              </label>
              <input
                id="admin-password-input"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                disabled={isSubmitting}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Tu contraseña de administrador"
                className="w-full h-10 px-3.5 rounded-lg bg-[#0D1119] border border-white/15 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <div className="pt-2 flex items-center justify-end gap-3 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="h-10 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-sm font-medium text-slate-200 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="h-10 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
              >
                {isSubmitting ? 'Verificando...' : 'Iniciar sesión'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_BUCKET = 'juegos';
export const SUPABASE_TABLE = 'juegos';

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
export const SUPABASE_PUBLISHABLE_KEY = (
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();
export const CONFIGURED_ADMIN_EMAIL = (import.meta.env.VITE_ADMIN_EMAIL || '')
  .trim()
  .toLowerCase();

let cachedClient: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Falta configurar VITE_SUPABASE_URL y VITE_SUPABASE_PUBLISHABLE_KEY en las variables de entorno.'
    );
  }

  if (!cachedClient) {
    cachedClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }

  return cachedClient;
}

export async function verifySessionIsAdmin(session: Session | null): Promise<boolean> {
  if (!session?.user || !isSupabaseConfigured()) {
    return false;
  }

  const userEmail = (session.user.email || '').trim().toLowerCase();
  if (CONFIGURED_ADMIN_EMAIL && userEmail !== CONFIGURED_ADMIN_EMAIL) {
    return false;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('is_arcade_admin');

  if (!error && typeof data === 'boolean') {
    return data;
  }

  // Fallback only if the SQL helper isarcade_admin() has not been created yet,
  // and only when VITE_ADMIN_EMAIL was explicitly configured.
  const isMissingRpc =
    error?.code === 'PGRST202' ||
    error?.code === '42883' ||
    error?.message?.toLowerCase().includes('could not find the function');

  if (isMissingRpc && CONFIGURED_ADMIN_EMAIL) {
    return userEmail === CONFIGURED_ADMIN_EMAIL;
  }

  return false;
}

export async function signInAdminWithPassword(
  email: string,
  password: string
): Promise<{ email: string; isAdmin: boolean }> {
  const supabase = getSupabaseClient();
  const cleanEmail = email.trim();

  if (!cleanEmail || !password) {
    throw new Error('Introduce el correo y la contraseña de administrador.');
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });

  if (error || !data.session) {
    throw new Error('Correo electrónico o contraseña incorrectos.');
  }

  const isAdmin = await verifySessionIsAdmin(data.session);
  if (!isAdmin) {
    await supabase.auth.signOut();
    throw new Error('Esta cuenta no tiene permisos de administrador en Mi Arcade.');
  }

  return {
    email: data.session.user.email || cleanEmail,
    isAdmin: true,
  };
}

export async function signOutAdmin(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseClient();
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw new Error(`No se pudo cerrar sesión: ${error.message}`);
  }
}

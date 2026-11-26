import { createClient, SupabaseClient } from '@supabase/supabase-js';

const STORAGE_KEY = 'quickorder_supabase_config_v1';

export const DEFAULT_SUPABASE_CONFIG = {
  url: '',
  anonKey: '',
  projectId: '',
};

export interface SupabaseConfigState {
  url: string;
  anonKey: string;
  projectId: string;
  isFromEnv: boolean;
  isConfigured: boolean;
  error?: string;
}

function isValidHttpUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Resolves Supabase configuration in strict priority order:
 * 1. Vite environment variables (import.meta.env.VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY)
 * 2. Saved localStorage config (quickorder_supabase_config_v1)
 * 3. Safe empty defaults (DEFAULT_SUPABASE_CONFIG) with clear non-crashing error state
 */
export function getSupabaseConfig(): SupabaseConfigState {
  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL
      ? String(import.meta.env.VITE_SUPABASE_URL).trim()
      : '';
  const envKey =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_ANON_KEY
      ? String(import.meta.env.VITE_SUPABASE_ANON_KEY).trim()
      : '';

  if (envUrl || envKey) {
    if (isValidHttpUrl(envUrl) && envKey.length > 0) {
      const projectId = envUrl.replace(/^https?:\/\//, '').split('.')[0] || '';
      return {
        url: envUrl,
        anonKey: envKey,
        projectId,
        isFromEnv: true,
        isConfigured: true,
      };
    }
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        const savedUrl = typeof parsed?.url === 'string' ? parsed.url.trim() : '';
        const savedKey = typeof parsed?.anonKey === 'string' ? parsed.anonKey.trim() : '';
        if (isValidHttpUrl(savedUrl) && savedKey.length > 0) {
          return {
            url: savedUrl,
            anonKey: savedKey,
            projectId: parsed.projectId || savedUrl.replace(/^https?:\/\//, '').split('.')[0] || '',
            isFromEnv: false,
            isConfigured: true,
          };
        }
      }
    }
  } catch (e) {
    console.warn('Error reading saved Supabase config:', e);
  }

  return {
    ...DEFAULT_SUPABASE_CONFIG,
    isFromEnv: false,
    isConfigured: false,
    error:
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY or connect via Settings.',
  };
}

export function saveSupabaseConfig(url: string, anonKey: string): SupabaseConfigState {
  const cleanUrl = url.trim();
  const cleanKey = anonKey.trim();
  const projectId = cleanUrl.replace(/^https?:\/\//, '').split('.')[0] || '';
  const valid = isValidHttpUrl(cleanUrl) && cleanKey.length > 0;
  const config = {
    url: cleanUrl,
    anonKey: cleanKey,
    projectId,
    isFromEnv: false,
  };

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    }
  } catch (e) {
    console.warn('Error saving Supabase config to storage:', e);
  }

  currentClient = null;
  currentClientSignature = '';

  return {
    ...config,
    isConfigured: valid,
    error: valid
      ? undefined
      : 'Invalid Supabase URL or Anon Key. Project URL must start with https://.',
  };
}

export function clearSupabaseStorageConfig() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch (e) {
    console.warn('Error clearing Supabase config from storage:', e);
  }
  currentClient = null;
  currentClientSignature = '';
}

export function getMissingSupabaseEnvVars(): string[] {
  const cfg = getSupabaseConfig();
  if (cfg.isConfigured) return [];
  const missing: string[] = [];
  const envUrl =
    typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SUPABASE_URL?.trim() : '';
  const envKey =
    typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SUPABASE_ANON_KEY?.trim() : '';
  if (!envUrl) missing.push('VITE_SUPABASE_URL');
  if (!envKey) missing.push('VITE_SUPABASE_ANON_KEY');
  return missing;
}

export function isSupabaseReady(): boolean {
  return getSupabaseConfig().isConfigured;
}

export const isSupabaseConfigured: boolean = getSupabaseConfig().isConfigured;

/**
 * Safe recursive Proxy so importing/calling `supabase` when unconfigured
 * never throws uncaught runtime errors and always returns a clear error object.
 */
function createSafeSupabaseFallback(errorMessage?: string): SupabaseClient {
  const message =
    errorMessage ||
    'Supabase is not configured. Orders are safely saved on your device in offline mode.';
  const handler: ProxyHandler<any> = {
    get(_target, prop) {
      if (prop === 'then') {
        return (resolve: (val: any) => void) =>
          resolve({
            data: null,
            error: {
              message,
              code: 'SUPABASE_NOT_CONFIGURED',
            },
          });
      }
      if (prop === 'auth') {
        return {
          getSession: () => Promise.resolve({ data: { session: null }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
        };
      }
      return () => new Proxy(() => {}, handler);
    },
    apply() {
      return new Proxy(() => {}, handler);
    },
  };
  return new Proxy(() => {}, handler) as unknown as SupabaseClient;
}

let currentClient: SupabaseClient | null = null;
let currentClientSignature = '';

function getActiveClient(): SupabaseClient {
  const cfg = getSupabaseConfig();
  if (cfg.isConfigured) {
    const signature = `${cfg.url}|${cfg.anonKey}`;
    if (!currentClient || currentClientSignature !== signature) {
      currentClient = createClient(cfg.url, cfg.anonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
        },
      });
      currentClientSignature = signature;
    }
    return currentClient;
  }
  return createSafeSupabaseFallback(cfg.error);
}

/**
 * Authoritative Supabase Client:
 * Dynamically proxies calls to the active client (from env vars or localStorage)
 * or to a safe non-crashing fallback when unconfigured.
 */
export const supabase: SupabaseClient = new Proxy(
  {},
  {
    get(_target, prop) {
      const active = getActiveClient() as any;
      const value = active[prop];
      if (typeof value === 'function') {
        return value.bind(active);
      }
      return value;
    },
  }
) as unknown as SupabaseClient;

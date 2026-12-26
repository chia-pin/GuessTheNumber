import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY environment variables.');
}

export const supabase = createClient(
  supabaseUrl ?? 'https://placeholder.supabase.co',
  supabaseAnonKey ?? 'placeholder-key'
);

const TOKEN_STORAGE_KEY = 'gtn_client_token';
const NAME_STORAGE_KEY = 'gtn_nickname';

export function getClientToken(): string {
  let token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    token = crypto.randomUUID();
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  }
  return token;
}

export function getSavedNickname(): string {
  return localStorage.getItem(NAME_STORAGE_KEY) ?? '';
}

export function saveNickname(name: string): void {
  localStorage.setItem(NAME_STORAGE_KEY, name.trim());
}

import { createClient, type PostgrestError } from '@supabase/supabase-js';
import { SUPABASE_ANON_KEY, SUPABASE_URL } from '@/config';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

/** Turns database errors into messages a shop owner can act on. */
export function friendlyError(error: unknown): string {
  const e = error as Partial<PostgrestError> & { message?: string };
  const msg = e?.message || String(error || 'Something went wrong');
  if (/failed to fetch|network/i.test(msg)) return 'No internet connection. Check your connection and try again.';
  if (/JWT expired|invalid jwt/i.test(msg)) return 'Your session expired. Please sign in again.';
  if (/row-level security|permission denied/i.test(msg)) return 'Your account is not allowed to do this. Ask the owner.';
  return msg;
}

/** Shop & bar businesses: the request header that tells the database which section a sale is
 *  made in (read by the kivu_sale_section trigger, migration 011). */
export const SECTION_HEADER = 'x-kivu-section';

/** Calls a database function and throws a readable error on failure. `section` marks sales made
 *  by this call as Shop or Bar sales in a Shop & bar business. */
export async function rpc<T = unknown>(fn: string, args?: Record<string, unknown>, opts: { section?: 'shop' | 'bar' } = {}): Promise<T> {
  const call = supabase.rpc(fn, args);
  const { data, error } = await (opts.section ? call.setHeader(SECTION_HEADER, opts.section) : call);
  if (error) throw Object.assign(new Error(friendlyError(error)), { cause: error, code: error.code });
  return data as T;
}

/** True when the database does not have this function yet (its migration has not been run). */
export function isMissingFunction(error: unknown): boolean {
  const e = error as { code?: string; message?: string; cause?: { code?: string } };
  return e?.code === 'PGRST202' || e?.cause?.code === 'PGRST202' || /could not find the function/i.test(e?.message || '');
}

/** True when a table is not in the database (PostgREST PGRST205 / Postgres 42P01). */
export function isMissingTable(error: unknown): boolean {
  const e = error as { code?: string; message?: string };
  return e?.code === 'PGRST205' || e?.code === '42P01' || /could not find the table|relation .* does not exist/i.test(e?.message || '');
}

/** Calls an Edge Function and throws the function's own error message on failure. */
export async function callFunction<T = unknown>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let message = error.message;
    try { message = ((await (error as { context: Response }).context.json()) as { error?: string }).error || message; } catch { /* keep generic */ }
    throw new Error(friendlyError({ message }));
  }
  return data as T;
}

/** Runs a select builder and throws a readable error on failure. */
export async function rows<T>(query: PromiseLike<{ data: T[] | null; error: PostgrestError | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw Object.assign(new Error(friendlyError(error)), { cause: error, code: error.code });
  return data ?? [];
}

/** Synthetic sign-in email for staff, who log in with phone number + 6-digit PIN. */
export const staffAuthEmail = (phone: string) => `staff.${phone.replace(/\D/g, '')}@auth.duka.local`;

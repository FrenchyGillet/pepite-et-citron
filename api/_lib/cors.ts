/**
 * CORS for the Android / iOS app (Capacitor).
 *
 * The web app calls /api/* from its own origin and needs nothing. The store
 * app runs its page on https://localhost (Android) or capacitor://localhost
 * (iOS), so its calls are cross-origin: those two origins, and only them, are
 * allowed. No cookie is involved (the Supabase token travels in the
 * Authorization header), hence no Allow-Credentials.
 *
 * Kept free of Node imports: middleware.ts (Edge runtime) uses it too.
 */

export const NATIVE_APP_ORIGINS: readonly string[] = ['https://localhost', 'capacitor://localhost'];

/** CORS headers for this request's Origin, or null when it is not allowed. */
export function corsHeaders(origin: string | null | undefined): Record<string, string> | null {
  if (!origin || !NATIVE_APP_ORIGINS.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin':  origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age':       '600',
    Vary:                           'Origin',
  };
}

interface CorsRequest  { method?: string; headers: Record<string, string | string[] | undefined> }
interface CorsResponse {
  setHeader(name: string, value: string): unknown;
  status(code: number): { end(): unknown };
}

/**
 * Adds the CORS headers for the app's origins. Returns true when the request
 * was a preflight (OPTIONS) and has been answered: the handler stops there.
 */
export function applyCors(req: CorsRequest, res: CorsResponse): boolean {
  const raw = req.headers.origin;
  const headers = corsHeaders(Array.isArray(raw) ? raw[0] : raw);
  if (headers) for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  if (req.method !== 'OPTIONS') return false;
  res.status(headers ? 204 : 403).end();
  return true;
}

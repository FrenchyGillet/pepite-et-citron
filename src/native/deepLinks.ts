import { PUBLIC_APP_URL } from '@/utils/platform';

/** What the app does with a link that opened it (Android App Links). */
export type AppLinkAction =
  /** Password-reset link: set this session, then show the new-password form. */
  | { kind: 'recovery'; accessToken: string; refreshToken: string }
  /** Any other link of the site: open this screen. */
  | { kind: 'navigate'; path: string };

const APP_HOST = new URL(PUBLIC_APP_URL).host;

/**
 * Reads a link that opened the app. Only https://pepite-citron.com links are
 * followed; anything else is ignored (null).
 */
export function appLinkAction(rawUrl: string): AppLinkAction | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  if (url.protocol !== 'https:' || url.host !== APP_HOST) return null;

  // Supabase puts the recovery session in the fragment (implicit flow)
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const accessToken  = hash.get('access_token');
  const refreshToken = hash.get('refresh_token');
  if (hash.get('type') === 'recovery' && accessToken && refreshToken) {
    return { kind: 'recovery', accessToken, refreshToken };
  }

  const path = url.pathname === '/' ? '/vote' : url.pathname;
  return { kind: 'navigate', path: `${path}${url.search}` };
}

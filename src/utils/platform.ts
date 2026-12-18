import { Capacitor } from '@capacitor/core';

/** Production address of the web app: the links we share and the App Links. */
export const PUBLIC_APP_URL = 'https://pepite-citron.com';

/**
 * True inside the Android / iOS app (Capacitor). The page is then served from
 * https://localhost (Android) or capacitor://localhost (iOS): relative URLs and
 * window.location.origin no longer point at our site.
 */
export const IS_NATIVE: boolean = Capacitor.isNativePlatform();

/** Removes the trailing slash so `${origin}/path` never has two slashes. */
function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Origin of the links people open: team and guest vote links, the
 * password-reset link. The web keeps its own origin (localhost in dev, a
 * Vercel preview, production); the app uses the public site, whose links
 * open the app through Android App Links.
 */
export function appOrigin(native: boolean = IS_NATIVE): string {
  if (!native) return window.location.origin;
  return trimSlash(import.meta.env.VITE_APP_URL || PUBLIC_APP_URL);
}

/** URL of one of our serverless functions (`/api/…`), absolute in the app. */
export function apiUrl(path: string, native: boolean = IS_NATIVE): string {
  return native ? `${appOrigin(true)}${path}` : path;
}

import { createSign } from 'node:crypto';

/**
 * Firebase Cloud Messaging (HTTP v1) for the Android / iOS app.
 *
 * Credentials: FIREBASE_SERVICE_ACCOUNT_JSON, the JSON key of a Google service
 * account allowed to send FCM messages (role "Firebase Cloud Messaging API
 * Admin"), raw or base64. Server-side only (Vercel env), never in the repo.
 */

interface ServiceAccount {
  project_id:   string;
  client_email: string;
  private_key:  string;
}

export interface FcmMessage {
  title: string;
  body:  string;
  /** Path opened when the notification is tapped, e.g. /vote */
  url:   string;
  type:  string;
}

/** Outcome per token: sent, gone (remove the row) or failed (keep it). */
export type FcmResult = 'sent' | 'gone' | 'failed';

const FCM_PREFIX = 'fcm:';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export function readServiceAccount(raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON): ServiceAccount | null {
  if (!raw) return null;
  try {
    const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const sa = JSON.parse(text) as Partial<ServiceAccount>;
    if (!sa.project_id || !sa.client_email || !sa.private_key) return null;
    return sa as ServiceAccount;
  } catch {
    return null;
  }
}

export function fcmConfigured(): boolean {
  return readServiceAccount() !== null;
}

/** FCM token stored in push_subscriptions.endpoint (migration 20260032). */
export function fcmEndpoint(token: string): string {
  return `${FCM_PREFIX}${token}`;
}

export function tokenFromEndpoint(endpoint: string): string | null {
  return endpoint.startsWith(FCM_PREFIX) ? endpoint.slice(FCM_PREFIX.length) : null;
}

const base64url = (input: string | Buffer) => Buffer.from(input).toString('base64url');

/** Signed JWT exchanged for an OAuth access token (service-account flow). */
export function signedAssertion(sa: ServiceAccount, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header  = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({
    iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600,
  }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${base64url(signer.sign(sa.private_key))}`;
}

let cached: { token: string; expiresAt: number } | null = null;

async function accessToken(sa: ServiceAccount): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion:  signedAssertion(sa),
    }),
  });
  if (!res.ok) throw new Error(`FCM auth failed: ${res.status}`);
  const json = await res.json() as { access_token: string; expires_in: number };
  cached = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return cached.token;
}

/** Test hook: forget the cached access token. */
export function __resetFcmCache(): void { cached = null; }

/** Sends one message per token. Never throws. */
export async function sendFcm(tokens: string[], message: FcmMessage): Promise<FcmResult[]> {
  const sa = readServiceAccount();
  if (!sa || tokens.length === 0) return tokens.map(() => 'failed');
  let bearer: string;
  try {
    bearer = await accessToken(sa);
  } catch (err) {
    console.error('fcm:', err instanceof Error ? err.message : err);
    return tokens.map(() => 'failed');
  }
  const url = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
  return Promise.all(tokens.map(async (token): Promise<FcmResult> => {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: message.title, body: message.body },
            data: { url: message.url, type: message.type },
            android: { ttl: '3600s', priority: 'high' },
          },
        }),
      });
      if (res.ok) return 'sent';
      // Uninstalled app or token no longer valid: drop the row. Not on
      // INVALID_ARGUMENT: a bad payload would otherwise wipe every device.
      const err = await res.json().catch(() => ({})) as { error?: { status?: string } };
      if (res.status === 404 || err.error?.status === 'UNREGISTERED') return 'gone';
      console.error('fcm delivery error:', res.status, err.error?.status);
      return 'failed';
    } catch (err) {
      console.error('fcm delivery error:', err instanceof Error ? err.message : err);
      return 'failed';
    }
  }));
}

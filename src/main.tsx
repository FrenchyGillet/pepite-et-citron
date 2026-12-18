/// <reference types="vite/client" />
import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { persistQueryClient } from '@tanstack/query-persist-client-core';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import * as Sentry from '@sentry/react';
import App from '@/App';
import { trackAppLaunch } from '@/utils/analytics';
import { printedLinkTarget } from '@/utils/printedLinks';
import { getLang, loadLanguage, t } from '@/i18n';
import { IS_NATIVE } from '@/utils/platform';

// Android / iOS app only: its glue is a separate chunk the website never loads.
const NativeBridge = IS_NATIVE
  ? lazy(() => import('@/native/NativeBridge').then(m => ({ default: m.NativeBridge })))
  : null;
if (IS_NATIVE) {
  void import('@/native/share').then(m => m.installNativeShare())
    .catch((err: unknown) => console.error('native share:', err));
}

// Printed QR codes (/sweat): normally redirected by middleware.ts before the
// app loads. If the app loads on that path anyway (redirect not deployed,
// middleware skipped), go to the destination instead of /login — before the
// router starts and before trackAppLaunch counts the campaign.
const printedTarget = printedLinkTarget(window.location.pathname, window.location.search);
if (printedTarget) window.history.replaceState(null, '', printedTarget);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Retries are owned by withRetry() in api.ts (network blips, timeouts,
      // 5xx — never 4xx). A second layer here just multiplied every retry
      // budget and could hang pull-to-refresh for ~60 s. Keep it at 0.
      retry: 0,
      staleTime: 10_000,
      // gcTime must be ≥ persister maxAge to keep data alive between sessions
      gcTime: 24 * 60 * 60 * 1000, // 24 h
    },
  },
});

// ── Persist query cache to localStorage ───────────────────────────────────────
// On reload, stale data is served instantly while a fresh fetch runs in the
// background — eliminates the empty-state flash after page refresh.
try {
  const persister = createSyncStoragePersister({
    storage: window.localStorage,
    key:     'pepite_query_cache',
    // Throttle writes to avoid hammering localStorage on every invalidation
    throttleTime: 1_000,
  });

  void persistQueryClient({
    queryClient,
    persister,
    maxAge: 24 * 60 * 60 * 1000, // discard cache older than 24 h
    // Only persist the queries that matter for the initial render;
    // sensitive / user-specific data is re-fetched fresh every session.
    dehydrateOptions: {
      shouldDehydrateQuery: (query) => {
        const key = query.queryKey[0] as string;
        // Persist: players, activeMatch, matches, votes, currentSeason
        // Skip: orgMembers (sensitive), allVotes (heavy), guestTokens (short-lived)
        // Only successful results (TanStack's default rule, which a custom
        // filter replaces): never snapshot a query mid-flight or in error.
        return query.state.status === 'success'
          && ['players', 'activeMatch', 'match', 'votes', 'matches', 'currentSeason'].includes(key);
      },
    },
  });
} catch {
  // localStorage unavailable (private browsing quota) — degrade gracefully
}

// ── Reload once when a freshly-deployed Service Worker takes control ──────────
// The SW calls skipWaiting()/clientsClaim(), so on a new deploy it activates
// and claims this page mid-session. Reload so the DOM matches the new asset
// hashes instead of risking a 404 on the next lazy-loaded chunk.
if ('serviceWorker' in navigator) {
  // Only reload on *updates* — not the null→SW transition of a first-ever visit.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !hadController) return;
    reloading = true;
    window.location.reload();
  });
}

const SENTRY_DSN = import.meta.env.VITE_SENTRY_DSN as string | undefined;
const IS_PROD    = import.meta.env.MODE === 'production';

// Always initialise Sentry — without DSN it stays in "no-op" mode but the
// ErrorBoundary still works. With DSN, errors are sent to Sentry cloud.
Sentry.init({
  dsn: SENTRY_DSN || undefined,
  environment: import.meta.env.MODE,
  release: import.meta.env.VITE_APP_VERSION as string | undefined,
  enabled: IS_PROD,
  integrations: [
    Sentry.browserTracingIntegration(),
  ],
  tracesSampleRate: IS_PROD ? 0.1 : 0,
  ignoreErrors: [
    'AbortError',
    'Délai dépassé',
    'NetworkError',
    'Failed to fetch',
    'Load failed',
  ],
});

// Fallback error capture — fires even when Sentry has no DSN configured.
// In production without DSN, errors are logged to console with full context
// so they appear in Vercel's function logs.
if (IS_PROD && !SENTRY_DSN) {
  window.addEventListener('error', (e) => {
    console.error('[unhandled error]', {
      message: e.message,
      source:  e.filename,
      line:    e.lineno,
      col:     e.colno,
      stack:   e.error?.stack,
    });
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('[unhandled promise rejection]', {
      reason: e.reason instanceof Error ? e.reason.stack : String(e.reason),
    });
  });
}

trackAppLaunch();

// English and Dutch are separate chunks (precached by the service worker):
// load the device's language before the first render, so the app does not
// flash in French. If it fails, the app starts in French.
const renderApp = () => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Sentry.ErrorBoundary
      fallback={() => (
        <div style={{
          minHeight: '100dvh', display: 'flex', alignItems: 'center',
          justifyContent: 'center', background: '#111', padding: 24,
        }}>
          <div style={{
            background: '#1c1c1e', borderRadius: 16, padding: '32px 24px',
            maxWidth: 360, width: '100%', textAlign: 'center',
          }}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>💥</div>
            <div style={{ fontSize: 17, fontWeight: 700, color: '#fff', marginBottom: 8 }}>
              {t('crash.title')}
            </div>
            <div style={{ fontSize: 13, color: '#888', marginBottom: 20, lineHeight: 1.6 }}>
              {t('crash.reported')}<br />
              {t('crash.reload')}
            </div>
            <button
              // A full reload: resetError alone re-renders the same broken tree.
              onClick={() => window.location.reload()}
              style={{
                width: '100%', padding: '14px', borderRadius: 12,
                background: '#ffd60a', color: '#000', fontWeight: 700,
                fontSize: 15, border: 'none', cursor: 'pointer',
              }}
            >
              {t('common.reload')}
            </button>
          </div>
        </div>
      )}
    >
      <BrowserRouter>
        <QueryClientProvider client={queryClient}>
          <App />
          {NativeBridge && <Suspense fallback={null}><NativeBridge /></Suspense>}
        </QueryClientProvider>
      </BrowserRouter>
    </Sentry.ErrorBoundary>
  </StrictMode>
);

void loadLanguage(getLang()).catch((err: unknown) => console.error('i18n: could not load', getLang(), err)).finally(renderApp);

import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";
import { VitePWA } from "vite-plugin-pwa";
import { sweatRedirect } from "./middleware";

/**
 * Exact-path rewrites to static HTML pages declared in vercel.json (SEO
 * guides, /privacy…), so dev serves them like production does.
 */
function staticPageRewrites(): Map<string, string> {
  const { rewrites } = JSON.parse(fs.readFileSync(path.resolve(__dirname, "vercel.json"), "utf8")) as {
    rewrites: Array<{ source: string; destination: string; missing?: unknown }>;
  };
  return new Map(
    rewrites
      .filter(r => !r.missing && r.destination.endsWith(".html") && !/[:(*]/.test(r.source))
      .map(r => [r.source, r.destination]),
  );
}

/**
 * The SPA entry is app.html (not index.html), so Vite's built-in "serve
 * index.html for every route" fallback no longer fires. This plugin restores
 * it for `vite dev` / `vite preview` and mirrors the production vercel.json
 * routing: "/" is the static landing page, static pages keep their rewrites,
 * every other app route is the SPA.
 */
function devRouting(): Plugin {
  const staticPages = staticPageRewrites();
  const resolve = (rawUrl: string): string | null => {
    const [pathname, query = ""] = rawUrl.split("?");
    if (pathname === "/") {
      const q = new URLSearchParams(query);
      return q.has("org") || q.has("guest") ? "/app.html" : "/landing.html";
    }
    const staticPage = staticPages.get(pathname);
    if (staticPage) return staticPage;
    if (
      !pathname.includes(".") &&
      !pathname.startsWith("/@") &&
      !pathname.startsWith("/src/") &&
      !pathname.startsWith("/node_modules/") &&
      !pathname.startsWith("/api/") &&
      !pathname.startsWith("/sb-api/")
    ) {
      return "/app.html";
    }
    return null;
  };
  type DevResponse = { writeHead: (status: number, headers: Record<string, string>) => void; end: () => void };
  const middleware = (server: { middlewares: { use: (fn: (req: { url?: string }, res: DevResponse, next: () => void) => void) => void } }) => {
    server.middlewares.use((req, res, next) => {
      // Printed QR code redirects (middleware.ts, Edge Middleware in production).
      const redirect = req.url ? sweatRedirect(new URL(req.url, "http://localhost")) : undefined;
      if (redirect) {
        res.writeHead(redirect.status, Object.fromEntries(redirect.headers));
        res.end();
        return;
      }
      if (req.url) {
        const to = resolve(req.url);
        if (to) req.url = to;
      }
      next();
    });
  };
  return {
    name: "dev-routing",
    configureServer: middleware,
    configurePreviewServer: middleware,
  };
}

/** Folder of the Android / iOS build (`vite build --mode native`), Capacitor's webDir. */
const NATIVE_OUT_DIR = "dist-native";

/**
 * Files of public/ that only the website needs: marketing and SEO pages, the
 * PWA manifest. The store app ships without them (legal pages open online).
 */
const WEB_ONLY_FILES = [
  "landing.html", "landing.js", "guide.css", "lang-switch.css", "lang-switch.js",
  "privacy.html", "terms.html", "supprimer-mon-compte.html", "robots.txt", "sitemap.xml", "manifest.webmanifest",
  "pwa-guard.js", "guides", "en", "nl", ".well-known",
];

/**
 * Content Security Policy of the store app (no Vercel headers there): the
 * page may only talk to our API, Supabase and Sentry.
 */
const NATIVE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' https://pepite-citron.com https://*.supabase.co wss://*.supabase.co https://*.ingest.sentry.io",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-src 'none'",
].join("; ");

/**
 * The store app build: Capacitor opens index.html, so app.html is renamed;
 * no PWA manifest link, no Umami (nothing is measured in the app).
 */
function nativeBuild(): Plugin {
  return {
    name: "native-build",
    apply: "build",
    transformIndexHtml(html) {
      return html
        .replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${NATIVE_CSP}" />`)
        .replace(/\s*<link rel="manifest"[^>]*>/, "")
        .replace(/\s*<!-- Umami Analytics[\s\S]*?<\/script>/, "");
    },
    closeBundle() {
      const out = path.resolve(__dirname, NATIVE_OUT_DIR);
      fs.renameSync(path.join(out, "app.html"), path.join(out, "index.html"));
      for (const f of WEB_ONLY_FILES) fs.rmSync(path.join(out, f), { recursive: true, force: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  const native = mode === "native";
  return {
  plugins: [
    devRouting(),
    react(),
    native && nativeBuild(),

    // The store app has no service worker: push goes through FCM there.
    !native && VitePWA({
      registerType: "autoUpdate",

      // ── injectManifest: use our own SW (src/sw.ts) for push support ─────────
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",

      // Assets to precache alongside the generated SW manifest
      includeAssets: ["icon.svg", "icon-192x192.png", "icon-512x512.png"],

      // Inject the SW registration snippet into index.html automatically
      injectRegister: "auto",

      // ── Web App Manifest ────────────────────────────────────────────────────
      manifest: {
        name: "Pépite & Citron",
        short_name: "P&C",
        description:
          "Vote pour la pépite et le citron de chaque match — en quelques secondes, depuis le vestiaire.",
        lang: "fr",
        scope: "/",
        // "/" now serves the static marketing page; the installed app opens
        // its own SPA shell (which React Router redirects to /vote).
        start_url: "/app.html",
        display: "standalone",
        // Dark app → black chrome & splash background
        theme_color: "#000000",
        background_color: "#000000",
        icons: [
          {
            src: "/icon-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            // Separate maskable entry (safe zone guaranteed)
            src: "/icon-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/icon-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
        ],
      },

      // injectManifest mode: Workbox config passed to the injection step
      injectManifest: {
        // Precache all build output
        globPatterns: ["**/*.{js,css,html,ico,png,svg,webmanifest}"],
        // en/, nl/: translated static pages (site, legal), read online: no need
        // to download them into every installed app.
        globIgnores:  ["**/*.map", "en/**", "nl/**"],
      },

      // Silence dev-mode logs
      devOptions: {
        enabled: false, // SW disabled in `vite dev` — enable with `true` if needed
      },
    }),
  ],

  build: {
    outDir: native ? NATIVE_OUT_DIR : "dist",
    rollupOptions: {
      // SPA entry is app.html (not index.html) so that "/" is free for the
      // static landing page — Vercel serves real files before applying rewrites.
      input: { app: path.resolve(__dirname, "app.html") },
      output: {
        manualChunks: {
          // React core — almost never changes, longest cache life
          'vendor-react':    ['react', 'react-dom', 'react-router-dom'],
          // Server-state & client-state
          'vendor-query':    ['@tanstack/react-query'],
          'vendor-zustand':  ['zustand'],
          // Supabase SDK — large but infrequently updated
          'vendor-supabase': ['@supabase/supabase-js'],
        },
      },
    },
  },

  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },

  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.js",
    css: false,
    // Other Claude sessions keep their own checkouts in .claude/worktrees:
    // their tests run against this checkout's src (the "@" alias) and fail.
    exclude: ["**/node_modules/**", "**/dist/**", "**/.git/**", ".claude/**"],
    // Force demo mode for tests (avoids real Supabase)
    env: {
      VITE_SUPABASE_URL: "https://VOTRE_PROJET.supabase.co",
      VITE_SUPABASE_ANON_KEY: "VOTRE_CLE_ANON",
    },
  },
};
});

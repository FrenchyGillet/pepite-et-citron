import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Android / iOS app (Capacitor). The app ships its own copy of the SPA
 * (`npm run build:native` → dist-native): no `server.url`, so it is not a
 * window on the website, and it works with no network until it needs data.
 *
 * appId is final once published on a store: never change it.
 */
const config: CapacitorConfig = {
  appId:   'com.pepitecitron.app',
  appName: 'Pépite & Citron',
  webDir:  'dist-native',
  android: {
    // No http:// content. WebView debugging stays at Capacitor's default:
    // on in debug builds only, never in the release build sent to Play.
    allowMixedContent: false,
  },
  server: {
    // Page origin https://localhost (the API allows it: api/_lib/cors.ts)
    androidScheme: 'https',
    // Every other address opens in the system browser
    allowNavigation: [],
  },
  plugins: {
    SplashScreen: {
      launchAutoHide:     false,  // hidden by the app once it has drawn (main.tsx)
      backgroundColor:    '#000000',
      showSpinner:        false,
    },
  },
};

export default config;

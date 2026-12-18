import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import capacitorConfig from '../../capacitor.config';

// Store release guard rails (docs/STORE_COMPLIANCE.md): what Play reviews
// and what must never drift silently.
const root = path.resolve(__dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

const APP_ID = 'com.pepitecitron.app';
const manifest = read('android/app/src/main/AndroidManifest.xml');

/** Permissions the app may ask for, each justified in docs/STORE_COMPLIANCE.md. */
const ALLOWED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.POST_NOTIFICATIONS',
];

describe('store app identity', () => {
  it('uses the same final app id everywhere', () => {
    expect(capacitorConfig.appId).toBe(APP_ID);
    expect(read('android/app/build.gradle')).toContain(`applicationId "${APP_ID}"`);
    const links = JSON.parse(read('public/.well-known/assetlinks.json')) as Array<{ target: { package_name: string } }>;
    expect(links[0].target.package_name).toBe(APP_ID);
  });

  it('ships its own copy of the app, not a window on the website', () => {
    expect(capacitorConfig.server?.url).toBeUndefined();
    expect(capacitorConfig.webDir).toBe('dist-native');
  });

  it('serves assetlinks.json as JSON', () => {
    const vercel = JSON.parse(read('vercel.json')) as { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
    const rule = vercel.headers.find(h => h.source === '/.well-known/assetlinks.json');
    expect(rule?.headers).toContainEqual({ key: 'Content-Type', value: 'application/json' });
  });
});

describe('Android manifest', () => {
  it('keeps the session out of backups and refuses cleartext traffic', () => {
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    expect(manifest).toContain('android:usesCleartextTraffic="false"');
  });

  it('asks for no permission beyond the justified ones', () => {
    const asked = [...manifest.matchAll(/uses-permission android:name="([^"]+)"/g)].map(m => m[1]);
    for (const p of asked) expect(ALLOWED_PERMISSIONS).toContain(p);
  });

  it('verifies its App Links on the production domain only', () => {
    expect(manifest).toContain('android:autoVerify="true"');
    expect(manifest).toContain('android:host="pepite-citron.com"');
    expect(manifest).not.toMatch(/android:scheme="http"/);
  });

  it('never ships a debuggable release', () => {
    expect(read('android/app/build.gradle')).toMatch(/release \{[\s\S]*debuggable false/);
  });
});

describe('repository hygiene', () => {
  it('ignores signing keys and store credentials', () => {
    const ignore = read('.gitignore');
    for (const p of ['*.jks', '*.keystore', 'keystore.properties', 'google-services.json', '*service-account*.json', '.env.*']) {
      expect(ignore).toContain(p);
    }
  });
});

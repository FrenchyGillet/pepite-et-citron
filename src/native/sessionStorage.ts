import { Preferences } from '@capacitor/preferences';

/**
 * Supabase session storage of the store app (src/lib/supabase.ts): Capacitor
 * Preferences, i.e. Android SharedPreferences / iOS UserDefaults, private to
 * the app and excluded from Android backups (data_extraction_rules.xml).
 * Loaded on the web too but never called there.
 */
export const nativeSessionStorage = {
  getItem:    async (key: string): Promise<string | null> => (await Preferences.get({ key })).value,
  setItem:    async (key: string, value: string): Promise<void> => { await Preferences.set({ key, value }); },
  removeItem: async (key: string): Promise<void> => { await Preferences.remove({ key }); },
};

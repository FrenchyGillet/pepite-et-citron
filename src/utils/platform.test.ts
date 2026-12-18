import { describe, expect, it } from 'vitest';
import { apiUrl, appOrigin, IS_NATIVE, PUBLIC_APP_URL } from '@/utils/platform';

describe('platform', () => {
  it('is not native in the browser (and in tests)', () => {
    expect(IS_NATIVE).toBe(false);
  });

  it('keeps the page origin on the web', () => {
    expect(appOrigin(false)).toBe(window.location.origin);
    expect(apiUrl('/api/delete-account', false)).toBe('/api/delete-account');
  });

  it('uses the public site in the app, never localhost', () => {
    const origin = appOrigin(true);
    expect(origin).not.toMatch(/localhost/);
    expect(origin.endsWith('/')).toBe(false);
    expect(apiUrl('/api/delete-account', true)).toBe(`${origin}/api/delete-account`);
  });

  it('defaults to the production site', () => {
    expect(PUBLIC_APP_URL).toBe('https://pepite-citron.com');
  });
});

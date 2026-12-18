import { describe, expect, it } from 'vitest';
import { appLinkAction } from '@/native/deepLinks';

describe('appLinkAction', () => {
  it('opens the vote screen of a team link', () => {
    expect(appLinkAction('https://pepite-citron.com/vote?org=les-castors'))
      .toEqual({ kind: 'navigate', path: '/vote?org=les-castors' });
  });

  it('keeps a guest link', () => {
    expect(appLinkAction('https://pepite-citron.com/vote?guest=abc123'))
      .toEqual({ kind: 'navigate', path: '/vote?guest=abc123' });
  });

  it('sends the bare site to the vote tab', () => {
    expect(appLinkAction('https://pepite-citron.com/?org=x')).toEqual({ kind: 'navigate', path: '/vote?org=x' });
  });

  it('reads the password-reset session from the fragment', () => {
    expect(appLinkAction('https://pepite-citron.com/login#access_token=AT&refresh_token=RT&type=recovery&expires_in=3600'))
      .toEqual({ kind: 'recovery', accessToken: 'AT', refreshToken: 'RT' });
  });

  it('does not treat another fragment as a recovery', () => {
    expect(appLinkAction('https://pepite-citron.com/login#access_token=AT&refresh_token=RT&type=signup'))
      .toEqual({ kind: 'navigate', path: '/login' });
  });

  it.each([
    'https://evil.example/vote?org=x',
    'http://pepite-citron.com/vote',
    'https://pepite-citron.com.evil.example/vote',
    'not a url',
  ])('ignores %s', (url) => {
    expect(appLinkAction(url)).toBeNull();
  });
});

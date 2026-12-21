import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {} }));

import { notificationPath } from '@/native/push';

describe('notificationPath', () => {
  it.each([
    ['https://pepite-citron.com/vote', '/vote'],
    ['https://pepite-citron.com/results', '/results'],
    ['https://pepite-citron.com/admin', '/admin'],
    ['/results', '/results'],
    ['https://evil.example/admin', '/vote'],
    ['//evil.example/x', '/vote'],
    [undefined, '/vote'],
    [42, '/vote'],
  ])('%s → %s', (url, path) => {
    expect(notificationPath(url)).toBe(path);
  });
});

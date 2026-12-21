import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.VITE_SUPABASE_URL         = 'https://test.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  process.env.VAPID_PUBLIC_KEY          = 'test-vapid-public';
  process.env.VAPID_PRIVATE_KEY         = 'test-vapid-private';
});

const { mockFrom, sendNotification, sendFcm, fcmConfigured, deleteIn } = vi.hoisted(() => ({
  mockFrom:         vi.fn(),
  sendNotification: vi.fn(),
  sendFcm:          vi.fn(),
  fcmConfigured:    vi.fn(),
  deleteIn:         vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mockFrom }) }));
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification } }));
vi.mock('./fcm.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./fcm')>()),
  sendFcm,
  fcmConfigured,
}));

import { makeChain } from './testUtils';
import { pushToOrg } from './push';

const CONTENT = { type: 'vote_open', title: 'Vote ouvert', body: 'U12', url: '/vote' };
const ROWS = [
  { endpoint: 'https://push.example/web-1', p256dh: 'k', auth: 'a', user_id: 'u1' },
  { endpoint: 'fcm:token-ok',   p256dh: null, auth: null, user_id: 'u2' },
  { endpoint: 'fcm:token-gone', p256dh: null, auth: null, user_id: 'u3' },
];

describe('pushToOrg: website and store app', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fcmConfigured.mockReturnValue(true);
    sendNotification.mockResolvedValue(undefined);
    sendFcm.mockResolvedValue(['sent', 'gone']);
    mockFrom.mockImplementation(() => {
      const chain = makeChain({ data: ROWS, error: null });
      chain.delete = vi.fn(() => ({ in: deleteIn.mockResolvedValue({ error: null }) }));
      return chain;
    });
  });

  it('sends Web Push to browsers and FCM to app tokens', async () => {
    const reached = await pushToOrg('org-1', CONTENT);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNotification.mock.calls[0][0]).toMatchObject({ endpoint: 'https://push.example/web-1' });
    expect(sendFcm).toHaveBeenCalledWith(['token-ok', 'token-gone'], CONTENT);
    expect(reached).toBe(2);
  });

  it('removes the tokens FCM says are gone', async () => {
    await pushToOrg('org-1', CONTENT);
    expect(deleteIn).toHaveBeenCalledWith('endpoint', ['fcm:token-gone']);
  });

  it('skips FCM rows while Firebase is not configured', async () => {
    fcmConfigured.mockReturnValue(false);
    expect(await pushToOrg('org-1', CONTENT)).toBe(1);
    expect(sendFcm).not.toHaveBeenCalled();
    expect(deleteIn).not.toHaveBeenCalled();
  });
});

import { createVerify, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetFcmCache, fcmEndpoint, readServiceAccount, sendFcm, signedAssertion, tokenFromEndpoint,
} from './fcm';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA = {
  project_id:   'pepite-test',
  client_email: 'push@pepite-test.iam.gserviceaccount.com',
  private_key:  privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};
const MESSAGE = { title: 'Vote ouvert', body: 'U12 vs Uccle', url: '/vote', type: 'vote_open' };

describe('service account', () => {
  it('reads raw JSON and base64 JSON', () => {
    expect(readServiceAccount(JSON.stringify(SA))?.project_id).toBe('pepite-test');
    expect(readServiceAccount(Buffer.from(JSON.stringify(SA)).toString('base64'))?.client_email).toBe(SA.client_email);
  });

  it.each([undefined, '', 'not json', JSON.stringify({ project_id: 'x' })])('rejects %s', (raw) => {
    expect(readServiceAccount(raw)).toBeNull();
  });
});

describe('endpoint', () => {
  it('stores the token behind the fcm: prefix', () => {
    expect(fcmEndpoint('abc')).toBe('fcm:abc');
    expect(tokenFromEndpoint('fcm:abc')).toBe('abc');
    expect(tokenFromEndpoint('https://fcm.googleapis.com/fcm/send/xyz')).toBeNull();
  });
});

describe('signedAssertion', () => {
  it('is an RS256 JWT for the FCM scope, signed by the service account', () => {
    const jwt = signedAssertion(SA, 1_000);
    const [h, p, sig] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toMatchObject({
      iss: SA.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', iat: 1_000, exp: 4_600,
    });
    const verify = createVerify('RSA-SHA256');
    verify.update(`${h}.${p}`);
    expect(verify.verify(publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
  });
});

describe('sendFcm', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    __resetFcmCache();
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_JSON', JSON.stringify(SA));
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it('sends one message per token and tells gone tokens apart', async () => {
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.includes('oauth2')) return json(200, { access_token: 'AT', expires_in: 3600 });
      const { message } = JSON.parse(init.body as string) as { message: { token: string } };
      if (message.token === 'ok') return json(200, { name: 'projects/x/messages/1' });
      if (message.token === 'gone') return json(404, { error: { status: 'UNREGISTERED' } });
      return json(400, { error: { status: 'INVALID_ARGUMENT' } });
    });
    expect(await sendFcm(['ok', 'gone', 'bad'], MESSAGE)).toEqual(['sent', 'gone', 'failed']);

    const send = fetchMock.mock.calls.find(([u]) => String(u).includes('messages:send'));
    expect(send?.[0]).toBe('https://fcm.googleapis.com/v1/projects/pepite-test/messages:send');
    expect((send?.[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer AT' });
    expect(JSON.parse((send?.[1] as RequestInit).body as string).message).toMatchObject({
      notification: { title: 'Vote ouvert', body: 'U12 vs Uccle' }, data: { url: '/vote', type: 'vote_open' },
    });
  });

  it('reuses the access token between sends', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('oauth2') ? json(200, { access_token: 'AT', expires_in: 3600 }) : json(200, {}));
    await sendFcm(['a'], MESSAGE);
    await sendFcm(['b'], MESSAGE);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('oauth2'))).toHaveLength(1);
  });

  it('never throws: failed auth marks every token failed (none removed)', async () => {
    fetchMock.mockResolvedValue(json(401, {}));
    expect(await sendFcm(['a', 'b'], MESSAGE)).toEqual(['failed', 'failed']);
  });

  it('does nothing without credentials', async () => {
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_JSON', '');
    expect(await sendFcm(['a'], MESSAGE)).toEqual(['failed']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

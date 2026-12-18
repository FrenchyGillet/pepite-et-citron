import { describe, expect, it, vi } from 'vitest';
import { applyCors, corsHeaders } from './cors';

function fakeRes() {
  const headers: Record<string, string> = {};
  const end = vi.fn();
  const status = vi.fn(() => ({ end }));
  return { headers, status, end, setHeader: (n: string, v: string) => { headers[n] = v; } };
}

describe('corsHeaders', () => {
  it.each(['https://localhost', 'capacitor://localhost'])('allows the app origin %s', (origin) => {
    expect(corsHeaders(origin)?.['Access-Control-Allow-Origin']).toBe(origin);
  });

  it.each([undefined, null, '', 'https://evil.example', 'http://localhost', 'https://localhost.evil.example'])(
    'refuses %s', (origin) => {
      expect(corsHeaders(origin)).toBeNull();
    });
});

describe('applyCors', () => {
  it('answers the app preflight with 204 and stops the handler', () => {
    const res = fakeRes();
    const done = applyCors({ method: 'OPTIONS', headers: { origin: 'https://localhost' } }, res);
    expect(done).toBe(true);
    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.headers['Access-Control-Allow-Headers']).toContain('Authorization');
  });

  it('refuses a preflight from another origin', () => {
    const res = fakeRes();
    expect(applyCors({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } }, res)).toBe(true);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.headers['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('lets a POST through, with the headers for the app', () => {
    const res = fakeRes();
    expect(applyCors({ method: 'POST', headers: { origin: 'capacitor://localhost' } }, res)).toBe(false);
    expect(res.headers['Access-Control-Allow-Origin']).toBe('capacitor://localhost');
    expect(res.status).not.toHaveBeenCalled();
  });

  it('adds nothing for the website (same origin, no Origin header)', () => {
    const res = fakeRes();
    expect(applyCors({ method: 'POST', headers: {} }, res)).toBe(false);
    expect(res.headers).toEqual({});
  });
});

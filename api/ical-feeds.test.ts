import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.VITE_SUPABASE_URL         = 'https://test.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
});

const { mockGetUser, mockFrom, mockRpc } = vi.hoisted(() => ({
  mockGetUser: vi.fn(), mockFrom: vi.fn(), mockRpc: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: mockGetUser }, from: mockFrom, rpc: mockRpc }),
}));
vi.mock('node:dns/promises', () => {
  const lookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  return { lookup, default: { lookup } };
});

import { makeChain, makeFrom, makeReq, makeRes } from './_lib/testUtils';
import handler from './ical-feeds';

const ICS = 'BEGIN:VCALENDAR\nX-WR-CALNAME:Lions H1\nBEGIN:VEVENT\nUID:m1\nDTSTART:20991010T180000Z\nSUMMARY:Lions - Dragons\nEND:VEVENT\nEND:VCALENDAR';
const EMPTY = 'BEGIN:VCALENDAR\nEND:VCALENDAR';
const TOKEN = 'abcdef1234567890';
/** A Sportlink link is saved and read as this address, rebuilt from its token (20260030). */
const URL = `https://data.sportlink.com/ical-team?token=${TOKEN}`;

const calendarResponse = (body: string) =>
  ({ ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve(body) });

/** ical_feeds: the team's list, the inserted row, one feed by id. */
function feedsTable(opts: { list?: unknown[]; feed?: unknown; insertError?: unknown } = {}) {
  const c = makeChain({ data: opts.list ?? [], error: null });
  c.single = vi.fn().mockResolvedValue(opts.insertError
    ? { data: null, error: opts.insertError }
    : { data: { id: 9, url: URL, calendar_name: 'Lions H1' }, error: null });
  c.maybeSingle = vi.fn().mockResolvedValue({ data: opts.feed ?? null, error: null });
  return c;
}

function setup(opts: { role?: 'admin' | 'captain' | null; feeds?: Parameters<typeof feedsTable>[0]; team?: unknown } = {}) {
  const feeds = feedsTable(opts.feeds);
  const base = makeFrom({ role: opts.role === undefined ? 'admin' : opts.role });
  mockFrom.mockImplementation((table: string) => {
    if (table === 'ical_feeds') return feeds;
    if (table === 'teams') return makeChain({ data: opts.team ?? null, error: null });
    return base(table);
  });
  return feeds;
}

const post = async (body: Record<string, unknown>) => {
  const res = makeRes();
  await handler(makeReq({ body }) as any, res as any);
  return res;
};

describe('POST /api/ical-feeds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
    mockRpc.mockResolvedValue({ data: [{ added: 1, moved: 0, missing: 0 }], error: null });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(calendarResponse(ICS)));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a malformed body and anyone but an admin of the team', async () => {
    setup();
    expect((await post({ action: 'add', orgId: 'org-1' })).statusCode).toBe(400);
    setup({ role: 'captain' });
    expect((await post({ action: 'add', orgId: 'org-1', url: URL })).statusCode).toBe(403);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('adds a calendar: reads it, saves it, schedules its matches', async () => {
    const feeds = setup();
    const res = await post({ action: 'add', orgId: 'org-1', url: `webcal://purl.sportlink.nl/ical/team?token=${TOKEN}`, pepiteCount: 2, locale: 'nl' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ feed: { id: 9 }, added: 1, moved: 0, missing: 0 });
    expect(global.fetch).toHaveBeenCalledWith(URL, expect.anything());
    expect(feeds.insert).toHaveBeenCalledWith(expect.objectContaining({
      org_id: 'org-1', url: URL, pepite_count: 2, locale: 'nl', calendar_name: 'Lions H1', team_id: null,
    }));
    expect(mockRpc).toHaveBeenCalledWith('sync_ical_feed', {
      p_feed_id: 9, p_calendar_name: 'Lions H1',
      p_events: [{ uid: 'm1', starts_at: '2099-10-10T18:00:00.000Z', label: 'Lions - Dragons' }],
    });
  });

  it('says what is wrong with the link before saving anything', async () => {
    const feeds = setup();
    const bad = await post({ action: 'add', orgId: 'org-1', url: 'https://localhost/cal.ics' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toEqual({ error: expect.stringContaining('lien de calendrier') });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(calendarResponse(EMPTY)));
    const empty = await post({ action: 'add', orgId: 'org-1', url: URL });
    expect(empty.statusCode).toBe(422);
    expect(empty.body).toEqual({ error: 'Aucun match à venir dans ce calendrier.' });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(calendarResponse('<html>Login</html>')));
    expect((await post({ action: 'add', orgId: 'org-1', url: URL })).statusCode).toBe(422);
    expect(feeds.insert).not.toHaveBeenCalled();
  });

  it('explains the Sportlink help page link, without reading anything', async () => {
    const feeds = setup();
    const res = await post({ action: 'add', orgId: 'org-1', url: 'https://purl.sportlink.nl/agenda/' });
    expect(res.statusCode).toBe(422);
    expect(res.body).toEqual({ error: expect.stringContaining('Ajouter au Apple Calendar') });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(feeds.insert).not.toHaveBeenCalled();
  });

  it('refuses an invalid Sportlink token, and says when Sportlink refuses it (401)', async () => {
    setup();
    const malformed = await post({ action: 'add', orgId: 'org-1', url: 'https://data.sportlink.com/ical-team?token=NOPE' });
    expect(malformed.statusCode).toBe(422);
    expect(global.fetch).not.toHaveBeenCalled();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, headers: { get: () => null },
      text: () => Promise.resolve('{"error":{"message":"Invalid or expired token","code":4011}}') }));
    const expired = await post({ action: 'add', orgId: 'org-1', url: URL });
    expect(expired.statusCode).toBe(422);
    expect(expired.body).toEqual({ error: expect.stringContaining('a expiré') });
  });

  it('refuses a calendar already followed, a sixth one, or a line-up of another team', async () => {
    setup({ feeds: { list: [{ id: 1, url: URL }] } });
    expect((await post({ action: 'add', orgId: 'org-1', url: URL })).statusCode).toBe(409);

    setup({ feeds: { list: [1, 2, 3, 4, 5].map(id => ({ id, url: `https://cal.example.org/${id}.ics` })) } });
    expect((await post({ action: 'add', orgId: 'org-1', url: URL })).body).toEqual({ error: 'Maximum 5 calendriers par équipe.' });

    setup({ team: null });
    expect((await post({ action: 'add', orgId: 'org-1', url: URL, teamId: 4 })).statusCode).toBe(400);
  });

  it('reads a calendar again on demand', async () => {
    setup({ feeds: { feed: { id: 9, org_id: 'org-1', url: URL } } });
    mockRpc.mockResolvedValue({ data: [{ added: 0, moved: 2, missing: 1 }], error: null });
    const res = await post({ action: 'sync', orgId: 'org-1', feedId: 9 });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ added: 0, moved: 2, missing: 1 });
  });

  it('keeps the season when the calendar comes back empty, and says so', async () => {
    const feeds = setup({ feeds: { feed: { id: 9, org_id: 'org-1', url: URL } } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(calendarResponse(EMPTY)));
    const res = await post({ action: 'sync', orgId: 'org-1', feedId: 9 });
    expect(res.statusCode).toBe(422);
    expect(mockRpc).not.toHaveBeenCalledWith('sync_ical_feed', expect.anything());
    expect(feeds.update).toHaveBeenCalledWith(expect.objectContaining({ last_error: 'Aucun match à venir dans ce calendrier.' }));
  });

  it('keeps every scheduled match when Sportlink is down, and records why', async () => {
    const feeds = setup({ feeds: { feed: { id: 9, org_id: 'org-1', url: URL } } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, headers: { get: () => null }, text: () => Promise.resolve('') }));
    const res = await post({ action: 'sync', orgId: 'org-1', feedId: 9 });
    expect(res.statusCode).toBe(422);
    expect(mockRpc).not.toHaveBeenCalledWith('sync_ical_feed', expect.anything());
    expect(feeds.delete).not.toHaveBeenCalled();
    expect(feeds.update).toHaveBeenCalledWith(expect.objectContaining({ last_error: 'Calendrier injoignable : vérifie le lien.' }));
  });

  it('removes a calendar of the team, and only of the team', async () => {
    let feeds = setup({ feeds: { feed: null } });
    expect((await post({ action: 'remove', orgId: 'org-1', feedId: 9 })).statusCode).toBe(404);
    expect(feeds.delete).not.toHaveBeenCalled();

    feeds = setup({ feeds: { feed: { id: 9, org_id: 'org-1', url: URL } } });
    const res = await post({ action: 'remove', orgId: 'org-1', feedId: 9 });
    expect(res.body).toEqual({ removed: true });
    expect(feeds.eq).toHaveBeenCalledWith('org_id', 'org-1');
  });
});

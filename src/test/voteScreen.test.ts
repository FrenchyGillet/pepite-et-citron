/**
 * Link voters' vote screen (get_vote_screen, 20260033): players and matches
 * are members only, a non-member reads the screen through the RPC.
 *  - realAPI: calls the RPC, falls back to the old reads while it is missing
 *    (deploy order: front first), never shows user_id
 *  - demoAPI: the same answers as the RPC (parity)
 *  - helpers in utils/voteScreen
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from './server';
import { BASE, RPC } from './handlers';
import { demoAPI, demoState, realAPI, isMissingFunction, __resetDemoState as resetDemo } from '@/api';
import {
  pickVoteScreenMatches, screenActiveMatch, screenMatch, screenPlayers, toLinkPlayer,
  voteScreenPollMs, VOTE_SCREEN_POLL_MS,
} from '@/utils/voteScreen';
import type { Match, VoteScreen } from '@/types';

const match = (over: Partial<Match>): Match => ({
  id: 'm', label: 'Match', is_open: false, phase: 'closed', present_ids: [], reveal_order: [],
  revealed_count: 0, season: 1, team_id: null, created_at: '2026-12-01T20:00:00Z', org_id: 'org-1',
  vote_count: 3, ...over,
});

const OPEN    = match({ id: 'open', is_open: true, phase: 'voting', created_at: '2026-12-10T20:00:00Z' });
const CLOSED1 = match({ id: 'c1', created_at: '2026-12-01T20:00:00Z' });
const CLOSED2 = match({ id: 'c2', created_at: '2026-12-05T20:00:00Z' });
const PLAYER  = {
  id: 'p1', name: 'Alice', org_id: 'org-1', user_id: 'user-secret', avatar_url: 'https://x/y.png',
  nickname: 'Ali', avatar_emoji: '🦊', avatar_color: 'gold', archived_at: null,
};

// ── realAPI ──────────────────────────────────────────────────────────────────

describe('realAPI.getVoteScreen', () => {
  it('reads the screen through get_vote_screen with the team link', async () => {
    let body: unknown;
    const screen: VoteScreen = {
      org: { id: 'org-1', name: 'FC Test', slug: 'fc-test', plan: 'free' },
      players: [toLinkPlayer(PLAYER)], matches: [OPEN],
    };
    server.use(http.post(`${RPC}/get_vote_screen`, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(screen);
    }));

    await expect(realAPI.getVoteScreen({ orgId: 'org-1', slug: 'fc-test' })).resolves.toEqual(screen);
    expect(body).toEqual({ p_slug: 'fc-test', p_guest_token: null });
  });

  it('opens due votes before reading, as getActiveMatch does (team link)', async () => {
    const calls: string[] = [];
    server.use(
      http.post(`${RPC}/open_due_scheduled_matches`, () => { calls.push('open'); return HttpResponse.json(null); }),
      http.post(`${RPC}/delete_abandoned_votes`,     () => { calls.push('expire'); return HttpResponse.json(null); }),
      http.post(`${RPC}/get_vote_screen`,            () => { calls.push('screen'); return HttpResponse.json(null); }),
    );
    await realAPI.getVoteScreen({ orgId: 'org-1', slug: 'fc-test' });
    expect(calls).toEqual(['open', 'expire', 'screen']);
  });

  it('passes the guest token, and never reads the tables', async () => {
    let body: unknown;
    let tableRead = false;
    server.use(
      http.post(`${RPC}/get_vote_screen`, async ({ request }) => { body = await request.json(); return HttpResponse.json(null); }),
      http.get(`${BASE}/players`, () => { tableRead = true; return HttpResponse.json([]); }),
      http.get(`${BASE}/matches`, () => { tableRead = true; return HttpResponse.json([]); }),
    );
    await expect(realAPI.getVoteScreen({ guestToken: 'tok' })).resolves.toBeNull();
    expect(body).toEqual({ p_slug: null, p_guest_token: 'tok' });
    expect(tableRead).toBe(false);
  });

  it('throws on any other error (no silent fallback that would hide it)', async () => {
    server.use(http.post(`${RPC}/get_vote_screen`, () =>
      HttpResponse.json({ code: '42501', message: 'permission denied' }, { status: 403 })));
    await expect(realAPI.getVoteScreen({ slug: 'fc-test' })).rejects.toThrow(/permission denied/);
  });

  describe('fallback while the database has no get_vote_screen (front deployed first)', () => {
    beforeEach(() => {
      server.use(http.post(`${RPC}/get_vote_screen`, () => HttpResponse.json(
        { code: 'PGRST202', message: 'Could not find the function public.get_vote_screen(p_guest_token, p_slug) in the schema cache' },
        { status: 404 },
      )));
    });

    it('team link: the old reads, filtered like the RPC, without user_id', async () => {
      const matchQueries: string[] = [];
      server.use(
        http.post(`${RPC}/get_org_public`, () =>
          HttpResponse.json([{ id: 'org-1', name: 'FC Test', slug: 'fc-test', plan: 'pro' }])),
        http.get(`${BASE}/players`, () => HttpResponse.json([PLAYER])),
        http.get(`${BASE}/matches`, ({ request }) => {
          const q = new URL(request.url).search;
          matchQueries.push(q);
          return HttpResponse.json(q.includes('phase=eq.closed') ? [CLOSED2] : [OPEN]);
        }),
      );

      const screen = await realAPI.getVoteScreen({ orgId: 'org-1', slug: 'fc-test' });

      expect(screen?.org).toEqual({ id: 'org-1', name: 'FC Test', slug: 'fc-test', plan: 'pro' });
      expect(screen?.players).toEqual([{
        id: 'p1', name: 'Alice', nickname: 'Ali', avatar_emoji: '🦊', avatar_color: 'gold', archived_at: null,
      }]);
      expect(JSON.stringify(screen)).not.toContain('user-secret');
      expect(screen?.matches.map(m => m.id)).toEqual(['open', 'c2']);
      expect(matchQueries.every(q => q.includes('org_id=eq.org-1'))).toBe(true);
    });

    it('team link: an unknown slug gives null', async () => {
      server.use(http.post(`${RPC}/get_org_public`, () => HttpResponse.json([])));
      await expect(realAPI.getVoteScreen({ slug: 'nope' })).resolves.toBeNull();
    });

    it("guest link: the token's match and its team only", async () => {
      server.use(
        http.post(`${RPC}/validate_guest_token`, () =>
          HttpResponse.json([{ id: 1, token: 'tok', name: 'Tonton', match_id: 'open', used: false, created_at: '' }])),
        http.get(`${BASE}/matches`, () => HttpResponse.json([OPEN])),
        http.get(`${BASE}/players`, () => HttpResponse.json([PLAYER])),
      );
      const screen = await realAPI.getVoteScreen({ guestToken: 'tok' });
      expect(screen?.org).toEqual({ id: 'org-1', name: '' });
      expect(screen?.matches).toEqual([OPEN]);
      expect(screen?.players[0]).not.toHaveProperty('user_id');
    });

    it('guest link: an unknown token gives null', async () => {
      server.use(http.post(`${RPC}/validate_guest_token`, () => HttpResponse.json([])));
      await expect(realAPI.getVoteScreen({ guestToken: 'nope' })).resolves.toBeNull();
    });
  });
});

describe('isMissingFunction', () => {
  it('knows PostgREST and Postgres "no such function"', () => {
    expect(isMissingFunction({ code: 'PGRST202' })).toBe(true);
    expect(isMissingFunction({ code: '42883' })).toBe(true);
    expect(isMissingFunction({ message: 'x' }, 404)).toBe(true);
    expect(isMissingFunction({ code: '42501', message: 'permission denied' }, 403)).toBe(false);
    expect(isMissingFunction(null)).toBe(false);
  });
});

// ── demoAPI parity ───────────────────────────────────────────────────────────

describe('demoAPI.getVoteScreen (mirrors get_vote_screen)', () => {
  beforeEach(() => resetDemo());

  it('team link: roster without accounts, open vote and latest closed one', async () => {
    demoState.players[0] = { ...demoState.players[0], user_id: 'user-secret', avatar_url: 'x' };
    const first  = await demoAPI.createMatch('org', 'First', [1, 2, 3, 4], null, 1);
    await demoAPI.closeMatch(first.id);
    const second = await demoAPI.createMatch('org', 'Second', [1, 2, 3, 4], null, 1);
    await demoAPI.closeMatch(second.id);
    // Created later on purpose: created_at decides, not the insertion order.
    second.created_at = new Date(Date.now() + 1000).toISOString();
    const open = await demoAPI.createMatch('org', 'Open', [1, 2, 3, 4], null, 1);
    open.created_at = new Date(Date.now() + 2000).toISOString();

    const screen = await demoAPI.getVoteScreen({ slug: 'demo' });

    expect(screen?.org).toMatchObject({ id: 'demo-org', slug: 'demo' });
    expect(screen?.players).toHaveLength(10);
    expect(JSON.stringify(screen?.players)).not.toContain('user-secret');
    expect(screen?.players[0]).not.toHaveProperty('user_id');
    expect(screen?.players[0]).not.toHaveProperty('avatar_url');
    expect(screen?.matches.map(m => m.label)).toEqual(['Open', 'Second']);
  });

  it('team link: the active match is the one getActiveMatch gives a member', async () => {
    await demoAPI.createMatch('org', 'Open', [1, 2, 3, 4], null, 1);
    const screen = await demoAPI.getVoteScreen({ slug: 'demo' });
    expect(screenActiveMatch(screen)).toEqual(await demoAPI.getActiveMatch('org'));
  });

  it('guest link: its match only; an unknown link gives null', async () => {
    const other = await demoAPI.createMatch('org', 'Other', [1, 2, 3, 4], null, 1);
    await demoAPI.closeMatch(other.id);
    const m = await demoAPI.createMatch('org', 'Guest match', [1, 2, 3, 4], null, 1);
    const token = await demoAPI.createGuestToken('org', 'Tonton', m.id);

    const screen = await demoAPI.getVoteScreen({ guestToken: token });
    expect(screen?.matches.map(x => x.label)).toEqual(['Guest match']);
    expect(screen?.org).toEqual({ id: 'demo-org', name: 'Demo' });   // no slug: not the team link

    await expect(demoAPI.getVoteScreen({ guestToken: 'nope' })).resolves.toBeNull();
    await expect(demoAPI.getVoteScreen({ slug: 'another-team' })).resolves.toBeNull();
    await expect(demoAPI.getVoteScreen({})).resolves.toBeNull();
  });
});

// ── helpers ──────────────────────────────────────────────────────────────────

describe('utils/voteScreen', () => {
  const screen: VoteScreen = {
    org: { id: 'org-1', name: 'FC' }, players: [toLinkPlayer(PLAYER)], matches: [OPEN, CLOSED2],
  };

  it('pickVoteScreenMatches keeps the active votes and the latest closed one, newest first', () => {
    const counting = match({ id: 'count', phase: 'counting', created_at: '2026-12-08T20:00:00Z' });
    expect(pickVoteScreenMatches([CLOSED1, OPEN, CLOSED2, counting]).map(m => m.id))
      .toEqual(['open', 'count', 'c2']);
    expect(pickVoteScreenMatches([])).toEqual([]);
  });

  it('reads nothing from the screen of another team (stale guest link)', () => {
    expect(screenPlayers(screen, 'org-2')).toEqual([]);
    expect(screenActiveMatch(screen, 'org-2')).toBeNull();
    expect(screenMatch(screen, 'org-2', 'c2')).toBeNull();
    expect(screenPlayers(null, 'org-1')).toEqual([]);
  });

  it('gives the active match and a match by id (results of the latest vote)', () => {
    expect(screenPlayers(screen, 'org-1')).toHaveLength(1);
    expect(screenActiveMatch(screen, 'org-1')?.id).toBe('open');
    expect(screenMatch(screen, 'org-1', 'c2')?.id).toBe('c2');
    expect(screenMatch(screen, 'org-1', 'c1')).toBeNull();
  });

  it('skips an abandoned vote, like getActiveMatch', () => {
    const abandoned = match({ id: 'old', is_open: true, phase: 'voting', vote_count: 0, created_at: '2026-12-01T00:00:00Z' });
    const s = { ...screen, matches: [abandoned] };
    expect(screenActiveMatch(s, 'org-1', Date.parse('2026-12-03T00:00:00Z'))).toBeNull();
  });

  it('polls faster while the podium is revealed', () => {
    expect(voteScreenPollMs(null)).toBe(VOTE_SCREEN_POLL_MS.idle);
    expect(voteScreenPollMs({ phase: 'voting' })).toBe(VOTE_SCREEN_POLL_MS.voting);
    expect(voteScreenPollMs({ phase: 'counting' })).toBe(VOTE_SCREEN_POLL_MS.counting);
  });
});

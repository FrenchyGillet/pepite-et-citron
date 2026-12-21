/**
 * Which read a screen makes (20260033): a team member reads players / matches,
 * a link voter (?org= / ?guest=, not a member) goes through get_vote_screen
 * and polls it, since Realtime events no longer reach them (RLS).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '@/api';
import { useActiveMatch, useMatchById, usePlayers, useVoteLink } from '@/hooks/queries';
import { useAppStore } from '@/store/appStore';
import type { Match, VoteScreen } from '@/types';

// The link path only exists against a real database.
vi.mock('@/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api')>()), DEMO_MODE: false }));

const TEAM = { id: 'org-b', name: 'FC B', slug: 'fc-b', plan: 'free' as const };
const OPEN: Match = {
  id: 'm1', label: 'Match', is_open: true, phase: 'voting', present_ids: [], reveal_order: [],
  revealed_count: 0, season: 1, team_id: null, created_at: new Date().toISOString(), org_id: 'org-b', vote_count: 1,
};
const SCREEN: VoteScreen = {
  org: { id: 'org-b', name: 'FC B', slug: 'fc-b', plan: 'free' },
  players: [{ id: 'p1', name: 'Alice' }],
  matches: [OPEN],
};

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) =>
  <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAppStore.setState({ myOrgs: [], linkOrg: null, currentOrg: null, guestToken: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  client.clear();
});

describe('useVoteLink', () => {
  it('team link of a team they are not in → the slug', () => {
    useAppStore.getState().openLinkOrg(TEAM);
    const { result } = renderHook(() => useVoteLink('org-b'));
    expect(result.current).toEqual({ orgId: 'org-b', slug: 'fc-b' });
  });

  it('guest link → the token', () => {
    useAppStore.setState({ guestToken: 'tok' });
    useAppStore.getState().openLinkOrg({ id: 'org-b', name: 'FC B', slug: '' });
    const { result } = renderHook(() => useVoteLink('org-b'));
    expect(result.current).toEqual({ orgId: 'org-b', guestToken: 'tok' });
  });

  it('a member, even through a link → null (reads the tables)', () => {
    useAppStore.setState({ myOrgs: [{ ...TEAM, role: 'voter' }] });
    useAppStore.getState().openLinkOrg(TEAM);
    const { result } = renderHook(() => useVoteLink('org-b'));
    expect(result.current).toBeNull();
  });

  it('no link at all → null', () => {
    const { result } = renderHook(() => useVoteLink('org-b'));
    expect(result.current).toBeNull();
  });
});

describe('reads of a link voter', () => {
  beforeEach(() => useAppStore.getState().openLinkOrg(TEAM));

  it('players and active match come from get_vote_screen, not the tables', async () => {
    const screen  = vi.spyOn(api, 'getVoteScreen').mockResolvedValue(SCREEN);
    const players = vi.spyOn(api, 'getPlayers');
    const active  = vi.spyOn(api, 'getActiveMatch');

    const p = renderHook(() => usePlayers('org-b'), { wrapper });
    const m = renderHook(() => useActiveMatch('org-b'), { wrapper });

    await waitFor(() => expect(p.result.current.data).toEqual(SCREEN.players));
    await waitFor(() => expect(m.result.current.data?.id).toBe('m1'));
    expect(screen).toHaveBeenCalledWith({ orgId: 'org-b', slug: 'fc-b' });
    expect(players).not.toHaveBeenCalled();
    expect(active).not.toHaveBeenCalled();
  });

  it('the results of the latest vote: match by id through the link', async () => {
    const closed = { ...OPEN, id: 'm0', is_open: false, phase: 'closed' as const };
    vi.spyOn(api, 'getVoteScreen').mockResolvedValue({ ...SCREEN, matches: [closed] });
    const byId = vi.spyOn(api, 'getMatchById');
    const { result } = renderHook(() => useMatchById('m0', 'org-b'), { wrapper });
    await waitFor(() => expect(result.current.data?.id).toBe('m0'));
    expect(byId).not.toHaveBeenCalled();
  });

  it('the active match is polled (no Realtime event reaches a link voter)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const screen = vi.spyOn(api, 'getVoteScreen').mockResolvedValue(SCREEN);
      renderHook(() => useActiveMatch('org-b'), { wrapper });
      await waitFor(() => expect(screen).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => expect(screen).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a member reads the tables and is not polled', async () => {
    useAppStore.setState({ myOrgs: [{ ...TEAM, role: 'admin' }] });
    const screen  = vi.spyOn(api, 'getVoteScreen');
    vi.spyOn(api, 'getPlayers').mockResolvedValue([{ id: 'p1', name: 'Alice', user_id: 'u1' }]);
    vi.spyOn(api, 'getActiveMatch').mockResolvedValue(OPEN);

    const p = renderHook(() => usePlayers('org-b'), { wrapper });
    const m = renderHook(() => useActiveMatch('org-b'), { wrapper });
    await waitFor(() => expect(p.result.current.data?.[0].user_id).toBe('u1'));
    await waitFor(() => expect(m.result.current.data?.id).toBe('m1'));
    expect(screen).not.toHaveBeenCalled();
    expect(client.getQueryCache().find({ queryKey: ['activeMatch', 'org-b'], exact: true })).toBeTruthy();
  });
});

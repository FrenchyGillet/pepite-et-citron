import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { DEMO_MODE } from '@/api';
import { queryKeys, useVoteLink } from '@/hooks/queries';
import type { EntityId, Match } from '@/types';

/**
 * Keeps the vote screen live: Supabase Realtime for team members, polling for
 * link voters.
 *
 * Members: a subscription on matches. votes is not published (no SELECT
 * policy since 20260008). Every vote bumps matches.vote_count through a
 * trigger (20260013), so a matches UPDATE event also means "the vote count
 * changed". On any change the relevant TanStack Query cache keys are
 * invalidated so all components refetch exactly the data they need.
 *
 * Link voters (?org= / ?guest=, not members): Realtime respects RLS and
 * matches is members only since 20260033, so no event reaches them.
 * useActiveMatch polls get_vote_screen for them instead; when the polled
 * match changes (a vote, a phase, a revealed ballot) the counter and the
 * ballots are refetched here, as the matches event did.
 *
 * Skipped entirely in DEMO_MODE (no Supabase project to connect to).
 *
 * Channel lifecycle:
 *  - Re-subscribes when orgId or the active match changes.
 *  - Previous channel is removed before creating the new one (React cleanup).
 */
export function useRealtime(
  orgId: string | null | undefined,
  activeMatch: Match | null | undefined,
) {
  const queryClient = useQueryClient();
  const isLinkVoter = useVoteLink(orgId) != null;
  const activeMatchId: EntityId | null = activeMatch?.id ?? null;

  // ── Link voters: the polled match stands in for the events ────────────────
  const fingerprint = activeMatch
    ? `${activeMatch.id}:${activeMatch.phase}:${activeMatch.vote_count ?? 0}:${activeMatch.revealed_count}`
    : null;
  const previous = useRef<{ fingerprint: string | null; matchId: EntityId | null }>({ fingerprint, matchId: activeMatchId });
  useEffect(() => {
    const before = previous.current;
    previous.current = { fingerprint, matchId: activeMatchId };
    if (DEMO_MODE || !isLinkVoter || before.fingerprint === fingerprint) return;
    // The match that changed, or the one that just closed (its results).
    for (const id of new Set([activeMatchId, before.matchId])) {
      if (id == null) continue;
      void queryClient.invalidateQueries({ queryKey: queryKeys.voteCount(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.votes(id) });
    }
  }, [fingerprint, activeMatchId, isLinkVoter, queryClient]);

  // ── Members: Realtime ──────────────────────────────────────────────────────
  useEffect(() => {
    if (DEMO_MODE || !orgId || isLinkVoter) return;

    // Include activeMatchId in the channel name so React always creates a
    // fresh channel (its handler closes over activeMatchId) when the match changes.
    const channelName = `realtime:${orgId}:${activeMatchId ?? 'idle'}`;

    const channel = supabase
      .channel(channelName)
      // ── Matches ────────────────────────────────────────────────────────────
      // Any INSERT / UPDATE / DELETE on matches for this org invalidates
      // both the "is there an active match?" query and the full match list.
      .on(
        'postgres_changes',
        {
          event:  '*',
          schema: 'public',
          table:  'matches',
          filter: `org_id=eq.${orgId}`,
        },
        () => {
          void queryClient.invalidateQueries({ queryKey: queryKeys.activeMatch(orgId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.matches(orgId) });
          if (activeMatchId != null) {
            // vote_count bumped by a new vote, or reveal_order / revealed_count
            // changed during counting → refetch the counter and the ballots
            // (non-admin watchers only get the revealed ones).
            void queryClient.invalidateQueries({ queryKey: queryKeys.voteCount(activeMatchId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.votes(activeMatchId) });
          }
        },
      );

    // Track whether this is the initial subscribe or a re-subscribe after a drop.
    // On re-subscribe we invalidate to catch up on any DB changes that arrived
    // while the WebSocket was disconnected (e.g. app was backgrounded on iOS).
    let subscribedOnce = false;
    channel.subscribe((status) => {
      if (status !== 'SUBSCRIBED') return;
      if (subscribedOnce) {
        // Re-connection after a drop — fetch fresh data immediately
        void queryClient.invalidateQueries({ queryKey: queryKeys.activeMatch(orgId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.matches(orgId) });
        if (activeMatchId != null) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.votes(activeMatchId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.voteCount(activeMatchId) });
        }
      }
      subscribedOnce = true;
    });

    return () => { void supabase.removeChannel(channel); };
  }, [orgId, activeMatchId, isLinkVoter, queryClient]);
}

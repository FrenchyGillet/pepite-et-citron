import { useQuery, useQueries } from '@tanstack/react-query';
import { api, DEMO_MODE } from '@/api';
import { useAppStore } from '@/store/appStore';
import { screenActiveMatch, screenMatch, screenPlayers, voteScreenPollMs } from '@/utils/voteScreen';
import type { EntityId, Match, VoteLink } from '@/types';

export const queryKeys = {
  players:       (orgId?: string | null)               => ['players',       orgId]    as const,
  activeMatch:   (orgId?: string | null)               => ['activeMatch',   orgId]    as const,
  matchById:     (id: EntityId | null | undefined)     => ['match',         id]       as const,
  votes:         (matchId: EntityId | null | undefined) => ['votes',        matchId]  as const,
  voteCount:     (matchId: EntityId | null | undefined) => ['voteCount',    matchId]  as const,
  allVotes:      (orgId?: string | null)               => ['allVotes',      orgId]    as const,
  matches:       (orgId?: string | null)               => ['matches',       orgId]    as const,
  teams:         (orgId?: string | null)               => ['teams',         orgId]    as const,
  guestTokens:   (matchId: EntityId | null | undefined) => ['guestTokens', matchId]  as const,
  currentSeason: (orgId?: string | null)               => ['currentSeason', orgId]    as const,
  seasonName:    (orgId: string | null | undefined, season: number) => ['seasonName', orgId, season] as const,
  orgMembers:    (orgId: string | null | undefined)    => ['orgMembers',    orgId]    as const,
  emailNotifications: (orgId: string | null | undefined) => ['emailNotifications', orgId] as const,
  schedules:     (orgId?: string | null)               => ['schedules',     orgId]    as const,
  voteOpenDelay: (orgId?: string | null)               => ['voteOpenDelay', orgId]    as const,
  icalFeeds:     (orgId?: string | null)               => ['icalFeeds',     orgId]    as const,
} as const;

const orgEnabled = (orgId?: string | null) => DEMO_MODE || !!orgId;

/**
 * The link a non-member reaches this team's vote screen through (team link
 * or guest link), or null for a member. Players and matches are members only
 * (20260033): a link voter reads them through get_vote_screen instead, and
 * polls it (Realtime respects RLS, so no events reach them).
 */
export function useVoteLink(orgId?: string | null): VoteLink | null {
  const isMember   = useAppStore(s => !!orgId && s.myOrgs.some(o => o.id === orgId));
  const linkSlug   = useAppStore(s => (s.linkOrg && s.linkOrg.id === orgId ? s.linkOrg.slug : null) || null);
  const guestToken = useAppStore(s => s.guestToken);
  if (DEMO_MODE || !orgId || isMember) return null;
  if (guestToken) return { orgId, guestToken };
  if (linkSlug)   return { orgId, slug: linkSlug };
  return null;
}

/** Cache keys of a link voter's reads: apart from a member's (no user_id in them). */
const viaLink = <K extends readonly unknown[]>(key: K, link: VoteLink | null) =>
  link ? [...key, 'link', link.guestToken ?? link.slug] as const : key;
/** The team a query loads: the one in its key, never another (the demo ignores it). */
export const scope = (orgId?: string | null) => orgId ?? '';

export function usePlayers(orgId?: string | null) {
  const link = useVoteLink(orgId);
  return useQuery({
    queryKey: viaLink(queryKeys.players(orgId), link),
    queryFn: () => link
      ? api.getVoteScreen(link).then(s => screenPlayers(s, orgId))
      : api.getPlayers(scope(orgId)),
    enabled: orgEnabled(orgId),
    staleTime: 30_000,
  });
}

export function useActiveMatch(orgId?: string | null) {
  const link = useVoteLink(orgId);
  return useQuery({
    queryKey: viaLink(queryKeys.activeMatch(orgId), link),
    queryFn: () => link
      ? api.getVoteScreen(link).then(s => screenActiveMatch(s, orgId))
      : api.getActiveMatch(scope(orgId)),
    enabled: orgEnabled(orgId),
    // staleTime: 0 — always considered stale so window-focus (or useWakeUp)
    // triggers an immediate refetch.  This is the safety net when Realtime
    // is disconnected (e.g. app was backgrounded on iOS).
    staleTime: 0,
    // Link voters get no Realtime events: poll (in the foreground only).
    refetchInterval: link
      ? (query) => voteScreenPollMs(query.state.data as Match | null | undefined)
      : false,
  });
}

/** `orgId`: the team of the match, so a link voter reads it through their link. */
export function useMatchById(id: EntityId | null | undefined, orgId?: string | null) {
  const link = useVoteLink(orgId);
  return useQuery({
    queryKey: viaLink(queryKeys.matchById(id), link),
    queryFn: () => link
      ? api.getVoteScreen(link).then(s => screenMatch(s, orgId, id!))
      : api.getMatchById(id!),
    enabled: id != null,
    staleTime: 10_000,
  });
}

export function useVotes(matchId: EntityId | null | undefined) {
  // Anonymous ?org= voters are authorised by the org slug (get_match_votes).
  const orgSlug = useAppStore(s => s.currentOrg?.slug);
  return useQuery({
    queryKey: queryKeys.votes(matchId),
    queryFn: () => api.getVotes(matchId!, orgSlug),
    enabled: matchId != null,
    // staleTime: 0 — must always be fresh; triggers refetch on window-focus
    // as backup when Realtime WebSocket is disconnected.
    staleTime: 0,
  });
}

/**
 * Just the number of votes — used by the voting screen's "X / Y ont voté"
 * counter. Non-members can't read vote rows during an open vote (RLS), so the
 * count comes from a dedicated RPC that is safe in every phase.
 */
export function useVoteCount(matchId: EntityId | null | undefined) {
  return useQuery({
    queryKey: queryKeys.voteCount(matchId),
    queryFn: () => api.getVoteCount(matchId!),
    enabled: matchId != null,
    staleTime: 0,
  });
}

export function useAllVotes(orgId?: string | null) {
  return useQuery({
    queryKey: queryKeys.allVotes(orgId),
    queryFn: () => api.getAllVotes(scope(orgId)),
    enabled: orgEnabled(orgId),
  });
}

export function useMatches(orgId?: string | null) {
  return useQuery({
    queryKey: queryKeys.matches(orgId),
    queryFn: () => api.getMatches(scope(orgId)),
    enabled: orgEnabled(orgId),
  });
}

export function useTeams(orgId?: string | null) {
  return useQuery({
    queryKey: queryKeys.teams(orgId),
    queryFn: () => api.getTeams(scope(orgId)),
    enabled: orgEnabled(orgId),
    staleTime: 30_000,
  });
}

export function useGuestTokens(matchId: EntityId | null | undefined) {
  return useQuery({
    queryKey: queryKeys.guestTokens(matchId),
    queryFn: () => api.getGuestTokens(matchId!),
    enabled: matchId != null,
  });
}

export function useCurrentSeason(orgId?: string | null) {
  return useQuery({
    queryKey: queryKeys.currentSeason(orgId),
    queryFn: () => api.getCurrentSeason(scope(orgId)),
    enabled: orgEnabled(orgId),
    staleTime: 60_000,
  });
}

/** Upcoming scheduled matches (20260021), soonest first. Readable by link voters too. */
export function useUpcomingSchedules(orgId?: string | null) {
  return useQuery({
    queryKey: queryKeys.schedules(orgId),
    queryFn: () => api.getUpcomingSchedules(scope(orgId)),
    enabled: orgEnabled(orgId),
    staleTime: 60_000,
  });
}

/** Federation calendars the team follows (20260029). Admins only (`enabled`). */
export function useIcalFeeds(orgId?: string | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.icalFeeds(orgId),
    queryFn: () => api.getIcalFeeds(scope(orgId)),
    enabled: enabled && orgEnabled(orgId),
    staleTime: 60_000,
  });
}

/** Minutes between kick-off and the vote opening; null = never chosen. */
export function useVoteOpenDelay(orgId?: string | null) {
  return useQuery({
    queryKey: queryKeys.voteOpenDelay(orgId),
    queryFn: () => api.getVoteOpenDelay(scope(orgId)),
    enabled: orgEnabled(orgId),
    staleTime: 60_000,
  });
}

export function useEmailNotifications(orgId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.emailNotifications(orgId),
    queryFn: () => api.getEmailNotifications(orgId!),
    enabled: !!orgId,
    staleTime: 60_000,
  });
}

export function useOrgMembers(orgId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.orgMembers(orgId),
    queryFn: () => api.getOrgMembers(orgId!),
    enabled: !!orgId && !DEMO_MODE,
  });
}

export function useSeasonNames(orgId: string | null | undefined, seasons: number[]) {
  const results = useQueries({
    queries: seasons.map(s => ({
      queryKey: queryKeys.seasonName(orgId, s),
      queryFn: () => api.getSeasonName(scope(orgId), s),
      enabled: orgEnabled(orgId),
      staleTime: 60_000,
    })),
  });
  return Object.fromEntries(
    seasons.map((s, i) => [s, results[i]?.data ?? null])
  ) as Record<number, string | null>;
}

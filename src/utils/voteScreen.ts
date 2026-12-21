import { isAbandonedVote } from '@/utils/deadline';
import type { EntityId, Match, Player, VoteScreen } from '@/types';

/**
 * The vote screen of a link voter (get_vote_screen, 20260033): what someone
 * who is not a member of the team may read. Players and matches are members
 * only; the RPC, the demo and the fallback for a database without the
 * migration all give the same shape through these helpers.
 */

/** Poll cadence for link voters, who get no Realtime events (RLS). */
export const VOTE_SCREEN_POLL_MS = {
  /** The podium is revealed live: keep up with the admin's taps. */
  counting: 3_000,
  /** The « X / Y ont voté » counter and the end of the vote. */
  voting: 5_000,
  /** Nothing open: notice a vote opening without hammering the server. */
  idle: 30_000,
} as const;

export function voteScreenPollMs(activeMatch: Pick<Match, 'phase'> | null | undefined): number {
  if (!activeMatch) return VOTE_SCREEN_POLL_MS.idle;
  return activeMatch.phase === 'counting' ? VOTE_SCREEN_POLL_MS.counting : VOTE_SCREEN_POLL_MS.voting;
}

/** A player as a link voter sees them: never the account (user_id) or photo. */
export function toLinkPlayer(p: Player): Player {
  return {
    id: p.id, name: p.name, nickname: p.nickname ?? null,
    avatar_emoji: p.avatar_emoji ?? null, avatar_color: p.avatar_color ?? null,
    archived_at: p.archived_at ?? null,
  };
}

const isActive = (m: Match) => m.is_open || m.phase === 'counting';
const sameId = (a: EntityId | null | undefined, b: EntityId | null | undefined) =>
  a != null && b != null && String(a) === String(b);

/**
 * The matches a team link shows, as get_vote_screen picks them: the open or
 * counting votes and the latest closed one (its results), newest first.
 */
export function pickVoteScreenMatches(matches: Match[]): Match[] {
  const byNewest = [...matches].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const lastClosed = byNewest.find(m => m.phase === 'closed');
  return byNewest.filter(m => isActive(m) || m === lastClosed);
}

/** The screen only counts for the team it was asked for (a stale guest link may point elsewhere). */
function forTeam(screen: VoteScreen | null | undefined, orgId: string | null | undefined): VoteScreen | null {
  if (!screen) return null;
  return !orgId || screen.org.id === orgId ? screen : null;
}

export function screenPlayers(screen: VoteScreen | null | undefined, orgId?: string | null): Player[] {
  return forTeam(screen, orgId)?.players ?? [];
}

/** Same rule as getActiveMatch: the newest open or counting vote not abandoned. */
export function screenActiveMatch(
  screen: VoteScreen | null | undefined, orgId?: string | null, now: number = Date.now(),
): Match | null {
  const matches = forTeam(screen, orgId)?.matches ?? [];
  return [...matches]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .find(m => isActive(m) && !isAbandonedVote(m, m.vote_count ?? 0, now)) ?? null;
}

/** A match of the screen by id (the results of the latest vote), or null. */
export function screenMatch(
  screen: VoteScreen | null | undefined, orgId: string | null | undefined, id: EntityId, now: number = Date.now(),
): Match | null {
  const m = forTeam(screen, orgId)?.matches.find(x => sameId(x.id, id));
  return m && !isAbandonedVote(m, m.vote_count ?? 0, now) ? m : null;
}

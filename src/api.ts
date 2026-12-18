import { SUPABASE_URL } from '@/config';
import { supabase } from '@/lib/supabase';
import { isAbandonedVote, isDeadlinePassed } from '@/utils/deadline';
import { DEFAULT_VOTE_OPEN_DELAY, dueOccurrence, localDateKey, nextOccurrence, votedByHand, type DemoSchedule } from '@/utils/schedule';
import type {
  API, EntityId, Player, Match, MatchSchedule, Vote, GuestToken, Org, OrgMember, Team, UserSession,
  IcalFeed, IcalSyncResult, VoteLink, VoteScreen,
} from '@/types';
import { t } from '@/i18n';
import { UserError } from '@/utils/errors';
import { voterEditProblem } from '@/utils/voters';
import { pickVoteScreenMatches, toLinkPlayer } from '@/utils/voteScreen';
import { fr } from '@/i18n/fr';
import { apiUrl, appOrigin } from '@/utils/platform';

export const DEMO_MODE = SUPABASE_URL.includes("VOTRE_PROJET");

// ─── RPC with timeout ─────────────────────────────────────────────────────────
function rpcWithTimeout<T>(fn: () => PromiseLike<T>, ms = 10000): Promise<T> {
  return Promise.race([
    Promise.resolve(fn()),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Délai dépassé : vérifie ta connexion et réessaie.")), ms)
    ),
  ]);
}

// ─── Retry on transient failures ─────────────────────────────────────────────
// Single retry authority for the whole API layer: the QueryClient is configured
// with `retry: 0`, so every retry decision lives here. Retries network blips,
// aborts/timeouts and 5xx; never retries 4xx (client errors are permanent).
// Reads and idempotent UPDATEs only: an INSERT that times out after the server
// committed it would be inserted twice.
// Each attempt is also capped. supabase-js awaits the auth session (a lock held
// while a token refresh runs) BEFORE it sends the request, so the fetch-level
// abort in lib/supabase.ts cannot fire if a refresh hangs — which can leave a
// screen on « Chargement… » forever instead of erroring.
async function withRetry<T>(fn: () => Promise<T>, retries = 1, attemptTimeoutMs = 12_000): Promise<T> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await rpcWithTimeout(fn, attemptTimeoutMs);
    } catch (err) {
      const error  = err instanceof Error ? err : new Error(String(err));
      const status = (err as { status?: number })?.status;
      const isLast       = attempt === retries;
      const isNetworkErr = error.name === 'AbortError' || error.name === 'TypeError'
        || error.message?.includes('fetch') || error.message?.includes('network')
        || error.message?.toLowerCase().includes('abort')
        || error.message?.toLowerCase().includes('délai dépassé');
      const isServerErr  = typeof status === 'number' && status >= 500;
      const isClientErr  = (typeof status === 'number' && status >= 400 && status < 500)
        || /Erreur 4\d\d/.test(error.message);
      const isRetriable  = (isNetworkErr || isServerErr) && !isClientErr;
      if (isLast || !isRetriable) throw error;
      await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw new Error('withRetry exhausted');
}

// ─── Unwrap SDK { data, error } response ─────────────────────────────────────
async function run<T>(
  builder: PromiseLike<{ data: T | null; error: { message: string } | null; status?: number }>
): Promise<T> {
  const { data, error, status } = await builder;
  if (error) throw Object.assign(new Error(error.message), { status });
  return data as T;
}

// Demo: email preference per team (real API: org_members.email_notifications)
const demoEmailPrefs = new Map<string, boolean>();

/** The team a team-scoped call works on; never empty (see API in types.ts). */
function team(orgId: string): string {
  if (!orgId) throw new UserError(t('errors.noTeam'));
  return orgId;
}

// ─── Demo state ───────────────────────────────────────────────────────────────
export const demoState = {
  players: [
    { id: 1, name: "Antoine" }, { id: 2, name: "Baptiste" },
    { id: 3, name: "Clément" }, { id: 4, name: "David" },
    { id: 5, name: "Étienne" }, { id: 6, name: "Florian" },
    { id: 7, name: "Guillaume" }, { id: 8, name: "Hugo" },
    { id: 9, name: "Julien" }, { id: 10, name: "Kevin" },
  ] as Player[],
  matches:      [] as Match[],
  votes:        [] as Vote[],
  teams:        [] as Team[],
  guestTokens:  [] as GuestToken[],
  nextId:       100,
  currentSeason: 1,
  seasonNames:  {} as Record<number, string>,
  schedules:    [] as DemoSchedule[],
  voteOpenDelay: null as number | null,
  icalFeeds:    [] as IcalFeed[],
};

/** The one team of the demo, as get_org_public would give it. */
const DEMO_ORG = { id: "demo-org", name: "Demo", slug: "demo" } as const;

const demoVoteCount = (matchId: EntityId) => demoState.votes.filter(v => v.match_id === matchId).length;

// When votes were launched by hand ("Maintenant"): they can stand for an occurrence.
const demoHandVotes = () => demoState.matches
  .filter(m => m.schedule_id == null && !m.manual_result).map(m => new Date(m.created_at).getTime());

// Mirrors _close_stuck_counting (20260025): a vote whose podium was never
// shown gives way to the next one.
function demoCloseStuckCounting(kickOff: Date): void {
  for (const m of demoState.matches) {
    if (m.phase === "counting" && new Date(m.created_at).getTime() < kickOff.getTime()) {
      m.is_open = false; m.phase = "closed";
    }
  }
}

// Mirrors open_due_scheduled_matches (20260021): never while a vote is pending,
// never a second vote for a match already voted by hand.
function demoOpenDueSchedules(): void {
  const delay = demoState.voteOpenDelay ?? DEFAULT_VOTE_OPEN_DELAY;
  for (const s of demoState.schedules) {
    const kickOff = dueOccurrence(s, delay);
    if (!kickOff) continue;
    if (votedByHand(kickOff, delay, demoHandVotes())) { s.last_opened_on = localDateKey(kickOff); continue; }
    demoCloseStuckCounting(kickOff);
    if (demoState.matches.some(m => m.is_open || m.phase === "counting")) return;
    demoCreateScheduledMatch(s, kickOff, kickOff);
  }
}

function demoCreateScheduledMatch(s: DemoSchedule, kickOff: Date, dated: Date): Match {
  const present = demoState.players
    .filter(p => !p.archived_at)
    .filter(p => s.team_id == null || (demoState.teams.find(t => t.id === s.team_id)?.player_ids ?? []).includes(p.id))
    .map(p => p.id);
  const day = `${String(kickOff.getDate()).padStart(2, "0")}/${String(kickOff.getMonth() + 1).padStart(2, "0")}`;
  demoState.matches.push({
    id: demoState.nextId++, present_ids: present,
    label: s.label ?? ({ en: `Match of ${day}`, nl: `Match van ${day}`, fr: `Match du ${day}` })[s.locale],
    is_open: true, phase: "voting", reveal_order: [], revealed_count: 0,
    season: demoState.currentSeason, team_id: s.team_id ?? null,
    created_at: dated.toISOString(), pepite_count: present.length >= 4 ? s.pepite_count : 2,
    schedule_id: s.id,
  });
  s.last_opened_on = localDateKey(kickOff);
  return demoState.matches[demoState.matches.length - 1];
}

export const demoAPI: API = {
  // Auth (stubs pour le mode démo)
  signUp:         () => Promise.resolve({ user: { id: "demo" } }),
  signIn:         () => Promise.resolve({ user: { id: "demo" } }),
  signOut:        () => Promise.resolve(),
  getSession:     () => Promise.resolve({ user: { id: "demo", email: "demo@demo.com" } }),
  onAuthChange:   () => ({ unsubscribe: () => {} }),
  resetPassword:  () => Promise.resolve(),
  updatePassword:  () => Promise.resolve(),
  setRecoverySession: () => Promise.resolve(),
  deleteAccount:   () => Promise.resolve(),
  createOrg:    (name, slug) => Promise.resolve({ id: "demo-org", name, slug }),
  getMyOrgs:    () => Promise.resolve([{ id: "demo-org", name: "Demo", slug: "demo", role: "admin" }]),
  getOrgBySlug: () => Promise.resolve({ ...DEMO_ORG }),
  getOrgMembers: () => Promise.resolve([] as OrgMember[]),
  addMember:    () => Promise.resolve(),
  removeMember: () => Promise.resolve(),
  getEmailNotifications: (orgId) => Promise.resolve(demoEmailPrefs.get(orgId) ?? true),
  setEmailNotifications: (orgId, enabled) => { demoEmailPrefs.set(orgId, enabled); return Promise.resolve(); },
  selfJoinOrg:  () => Promise.resolve(),

  // Données
  getPlayers:     () => Promise.resolve([...demoState.players]),
  addPlayer:      (_orgId, name) => {
    const p: Player = { id: demoState.nextId++, name };
    demoState.players.push(p);
    return Promise.resolve(p);
  },
  addPlayers:     (_orgId, names) => {
    const added: Player[] = names.map(name => ({ id: demoState.nextId++, name }));
    demoState.players.push(...added);
    return Promise.resolve(added);
  },
  removePlayer:   (id) => {
    demoState.players = demoState.players.filter(p => p.id !== id);
    return Promise.resolve(true);
  },
  setPlayerArchived: (id, archived) => {
    demoState.players = demoState.players.map(p =>
      p.id === id ? { ...p, archived_at: archived ? new Date().toISOString() : null } : p);
    return Promise.resolve();
  },
  updatePlayer: (id, data) => {
    demoState.players = demoState.players.map(p => p.id === id ? { ...p, ...data } : p);
    return Promise.resolve(true);
  },
  linkPlayer: (_playerId) => Promise.resolve(true),
  getActiveMatch: () => {
    demoOpenDueSchedules();
    // Mirrors delete_abandoned_votes (20260020).
    demoState.matches = demoState.matches.filter(m => !isAbandonedVote(m, demoVoteCount(m.id)));
    return Promise.resolve(demoState.matches.find(m => m.is_open || m.phase === "counting") ?? null);
  },
  getMatches:     () => Promise.resolve([...demoState.matches].reverse()),
  createMatch: (_orgId, label, presentIds, teamId, season, pepiteCount, voteDeadline) => {
    const m: Match = {
      id: demoState.nextId++, label, present_ids: presentIds,
      is_open: true, phase: "voting", reveal_order: [], revealed_count: 0,
      season: season || demoState.currentSeason, team_id: teamId ?? null,
      created_at: new Date().toISOString(),
      pepite_count: pepiteCount ?? 2,
      vote_deadline: voteDeadline ?? null,
    };
    demoState.matches.push(m);
    return Promise.resolve(m);
  },
  createManualMatch: (_orgId, { label, presentIds, teamId, season, pepiteCount, playedAt, result }) => {
    const m: Match = {
      id: demoState.nextId++, label, present_ids: presentIds,
      is_open: false, phase: "closed", reveal_order: [], revealed_count: 0,
      season: season || demoState.currentSeason, team_id: teamId ?? null,
      created_at: playedAt, pepite_count: pepiteCount, manual_result: result,
    };
    demoState.matches.push(m);
    return Promise.resolve(m);
  },
  closeMatch:    (id) => {
    const m = demoState.matches.find(m => m.id === id);
    if (m) { m.is_open = false; m.phase = "closed"; }
    return Promise.resolve(true);
  },
  startCounting: (id, order) => {
    const m = demoState.matches.find(m => m.id === id);
    if (m) { m.is_open = false; m.phase = "counting"; m.reveal_order = order; m.revealed_count = 0; }
    return Promise.resolve(true);
  },
  revealNext:    (id, count) => {
    const m = demoState.matches.find(m => m.id === id);
    if (m) m.revealed_count = count;
    return Promise.resolve(true);
  },
  updateMatch:   (id, data) => {
    const m = demoState.matches.find(m => m.id === id);
    if (m) Object.assign(m, data);
    return Promise.resolve(true);
  },
  // Same rules as set_match_voters (20260026), same French messages.
  setMatchVoters: (id, playerIds) => {
    const m = demoState.matches.find(m => m.id === id);
    if (!m || m.phase !== "voting" || !m.is_open) return Promise.reject(new Error(fr.errors.server.voteClosed));
    const wanted = [...new Set(playerIds)];
    const known = wanted.every(pid => demoState.players.some(p =>
      p.id === pid && (!p.archived_at || m.present_ids.includes(pid))));
    if (!known) return Promise.reject(new Error(fr.errors.server.unknownPlayer));
    const problem = voterEditProblem(wanted, demoState.votes.filter(v => v.match_id === id), m.pepite_count ?? 2);
    if (problem === 'locked') return Promise.reject(new Error(fr.errors.server.voterLocked));
    if (problem === 'tooFew') return Promise.reject(new Error(fr.errors.server.tooFewVoters));
    m.present_ids = wanted;
    return Promise.resolve(wanted);
  },
  deleteMatch:   (id) => {
    demoState.matches = demoState.matches.filter(m => m.id !== id);
    demoState.votes   = demoState.votes.filter(v => v.match_id !== id);
    return Promise.resolve(true);
  },
  getUpcomingSchedules: () => {
    const delay = demoState.voteOpenDelay ?? DEFAULT_VOTE_OPEN_DELAY;
    const upcoming: MatchSchedule[] = demoState.schedules.flatMap(s => {
      const kickOff = nextOccurrence(s, delay, Date.now(), demoHandVotes());
      return kickOff ? [{
        id: s.id, label: s.label, starts_at: s.starts_at, weekday: s.weekday, start_time: s.start_time,
        timezone: s.timezone, team_id: s.team_id, pepite_count: s.pepite_count, interval_weeks: s.interval_weeks,
        next_kick_off: kickOff.toISOString(), opens_at: new Date(kickOff.getTime() + delay * 60_000).toISOString(),
        feed_id: s.feed_id ?? null, missing_since: s.missing_since ?? null,
      }] : [];
    });
    return Promise.resolve(upcoming.sort((a, b) => a.opens_at.localeCompare(b.opens_at)));
  },
  createSchedule: (_orgId, input) => {
    demoState.schedules.push({ ...input, id: demoState.nextId++, created_at: new Date().toISOString(), last_opened_on: null });
    return Promise.resolve();
  },
  deleteSchedule: (id) => {
    demoState.schedules = demoState.schedules.filter(s => s.id !== id);
    return Promise.resolve();
  },
  openScheduleNow: (id) => {
    // Mirrors open_schedule_now (20260021).
    const s = demoState.schedules.find(x => x.id === id);
    if (!s) return Promise.reject(new Error("Match programmé introuvable."));
    const delay = demoState.voteOpenDelay ?? DEFAULT_VOTE_OPEN_DELAY;
    const kickOff = nextOccurrence(s, delay, Date.now(), demoHandVotes());
    if (!kickOff) return Promise.reject(new Error("Match programmé introuvable."));
    const dated = new Date(Math.min(kickOff.getTime(), Date.now()));
    demoCloseStuckCounting(dated);
    if (demoState.matches.some(m => m.is_open || m.phase === "counting")) {
      return Promise.reject(new Error("Un vote est déjà en cours."));
    }
    return Promise.resolve(demoCreateScheduledMatch(s, kickOff, dated));
  },
  skipNextOccurrence: (id) => {
    // Mirrors skip_next_occurrence (20260029): a one-off is kept, marked done.
    const s = demoState.schedules.find(x => x.id === id);
    if (!s) return Promise.reject(new Error("Match programmé introuvable."));
    if (s.starts_at) {
      if (s.last_opened_on) return Promise.reject(new Error("Match programmé introuvable."));
      s.last_opened_on = localDateKey(new Date(s.starts_at));
      return Promise.resolve(null);
    }
    const delay = demoState.voteOpenDelay ?? DEFAULT_VOTE_OPEN_DELAY;
    const kickOff = nextOccurrence(s, delay, Date.now(), demoHandVotes());
    if (!kickOff) return Promise.reject(new Error("Match programmé introuvable."));
    s.last_opened_on = localDateKey(kickOff);
    return Promise.resolve(nextOccurrence(s, delay, Date.now(), demoHandVotes())?.toISOString() ?? null);
  },
  // Federation calendars (20260029): the demo has no network, it plays a
  // calendar of three Saturday matches and applies sync_ical_feed's rules.
  getIcalFeeds: () => Promise.resolve(demoState.icalFeeds.map(f => ({ ...f }))),
  addIcalFeed: (_orgId, input) => {
    // The Sportlink email's « Outlook ou Google » buttons: a help page without token (20260030).
    if (/sportlink\.(com|nl)\//i.test(input.url) && !/[?&]token=/i.test(input.url)) {
      return Promise.reject(new Error(/sportlink\.(com|nl)\/agenda\b/i.test(input.url)
        ? "Ce lien Sportlink ne contient pas ton calendrier : copie le lien du bouton « Ajouter au Apple Calendar », ou un lien qui contient « token= »."
        : "Ce lien Sportlink est incomplet : copie un lien qui contient « token= »."));
    }
    if (!/^(https?|webcals?):\/\/[^\s/]+\.[^\s]+$/i.test(input.url.trim())) {
      return Promise.reject(new Error("Ce lien n'est pas un lien de calendrier (https:// ou webcal://)."));
    }
    if (demoState.icalFeeds.some(f => f.url === input.url.trim())) return Promise.reject(new Error("Ce calendrier est déjà suivi."));
    const feed: IcalFeed = {
      id: demoState.nextId++, url: input.url.trim(), team_id: input.teamId, calendar_name: "Championnat",
      last_synced_at: new Date().toISOString(), last_error: null,
    };
    demoState.icalFeeds.push(feed);
    const day = new Date();
    day.setDate(day.getDate() + ((6 - day.getDay() + 7) % 7 || 7));
    day.setHours(15, 0, 0, 0);
    for (let n = 1; n <= 3; n++) {
      demoState.schedules.push({
        id: demoState.nextId++, created_at: new Date().toISOString(), last_opened_on: null,
        label: `Journée ${n}`, starts_at: day.toISOString(), weekday: null, start_time: null, first_on: null,
        timezone: "Europe/Brussels", team_id: input.teamId, pepite_count: input.pepiteCount, locale: input.locale,
        interval_weeks: 1, feed_id: feed.id as number, source_uid: `demo-${n}`,
      });
      day.setDate(day.getDate() + 7);
    }
    return Promise.resolve({ added: 3, moved: 0, missing: 0 });
  },
  syncIcalFeed: (_orgId, feedId) => {
    const feed = demoState.icalFeeds.find(f => f.id === feedId);
    if (!feed) return Promise.reject(new Error("Calendrier introuvable."));
    feed.last_synced_at = new Date().toISOString();
    return Promise.resolve({ added: 0, moved: 0, missing: 0 });
  },
  removeIcalFeed: (_orgId, feedId) => {
    demoState.icalFeeds = demoState.icalFeeds.filter(f => f.id !== feedId);
    demoState.schedules = demoState.schedules.filter(s => s.feed_id !== feedId);
    return Promise.resolve();
  },
  getVoteOpenDelay: () => Promise.resolve(demoState.voteOpenDelay),
  setVoteOpenDelay: (_orgId, minutes) => { demoState.voteOpenDelay = minutes; return Promise.resolve(); },
  getCurrentSeason: () => Promise.resolve(demoState.currentSeason),
  advanceSeason:    () => { demoState.currentSeason++; return Promise.resolve(demoState.currentSeason); },
  getSeasonName:    (_orgId, season) => Promise.resolve(demoState.seasonNames[season] ?? null),
  setSeasonName:    (_orgId, season, name) => { demoState.seasonNames[season] = name; return Promise.resolve(); },
  hasVoted:         (matchId, voterName, voterPlayerId) => Promise.resolve(
    demoState.votes.some(v => v.match_id === matchId && (
      voterPlayerId != null
        // own prior vote (chip selected) OR own legacy name-only vote
        ? v.voter_player_id === voterPlayerId || (v.voter_player_id == null && v.voter_name === voterName)
        : v.voter_name === voterName
    ))
  ),
  getVoteCount:     (matchId) => Promise.resolve(demoState.votes.filter(v => v.match_id === matchId).length),
  submitVote:       (vote) => {
    // Mirrors submit_vote: refused after the deadline; the guest link is
    // consumed with the vote.
    const { guest_token, ...row } = vote;
    const match = demoState.matches.find(m => m.id === row.match_id);
    if (isDeadlinePassed(match?.vote_deadline)) {
      return Promise.reject(new Error("Le vote est clôturé : l'heure limite est passée."));
    }
    if (match && isAbandonedVote(match, demoVoteCount(match.id))) {
      return Promise.reject(new Error("Le vote est clôturé pour ce match."));
    }
    if (guest_token) {
      const t = demoState.guestTokens.find(t => t.token === guest_token);
      if (t) t.used = true;
    }
    demoState.votes.push({ ...row, id: demoState.nextId++ });
    return Promise.resolve();
  },
  getVotes:         (matchId) => Promise.resolve(demoState.votes.filter(v => v.match_id === matchId)),
  getAllVotes:       () => Promise.resolve([...demoState.votes]),
  deleteVote:        (voteId) => {
    demoState.votes = demoState.votes.filter(v => v.id !== voteId);
    return Promise.resolve();
  },
  reportVoteDispute: (matchId, voterPlayerId) => {
    // Mirrors report_vote_dispute (20260028): voting phase only, first date kept.
    const match = demoState.matches.find(m => m.id === matchId);
    if (!match || (match.phase ?? 'voting') !== 'voting' || !match.is_open) {
      return Promise.reject(new Error("Le vote est clôturé pour ce match."));
    }
    for (const v of demoState.votes) {
      if (v.match_id === matchId && v.voter_player_id === voterPlayerId) v.disputed_at ??= new Date().toISOString();
    }
    return Promise.resolve();
  },
  getTeams:         () => Promise.resolve([...demoState.teams]),
  createTeam:       (_orgId, name, playerIds) => {
    const t: Team = { id: demoState.nextId++, name, player_ids: playerIds };
    demoState.teams.push(t);
    return Promise.resolve(t);
  },
  updateTeam: (id, playerIds) => {
    demoState.teams = demoState.teams.map(t => t.id === id ? { ...t, player_ids: playerIds } : t);
    return Promise.resolve(true);
  },
  deleteTeam:       (id) => {
    demoState.teams = demoState.teams.filter(t => t.id !== id);
    return Promise.resolve(true);
  },
  createGuestToken: (_orgId, name, matchId) => {
    const token = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    demoState.guestTokens.push({ id: demoState.nextId++, token, name, match_id: matchId, used: false, created_at: new Date().toISOString() });
    return Promise.resolve(token);
  },
  getGuestTokens:     (matchId) => Promise.resolve(demoState.guestTokens.filter(t => t.match_id === matchId)),
  validateGuestToken: (token)   => Promise.resolve(demoState.guestTokens.find(t => t.token === token) ?? null),
  deleteGuestToken:   (id) => {
    demoState.guestTokens = demoState.guestTokens.filter(t => t.id !== id);
    return Promise.resolve(true);
  },
  getMatchById: (id) => {
    const m = demoState.matches.find(m => m.id === id);
    return Promise.resolve(m && !isAbandonedVote(m, demoVoteCount(m.id)) ? m : null);
  },
  // Mirrors get_vote_screen (20260033): a guest link sees its own match, the
  // team link the open / counting votes and the latest closed one; never an
  // account (user_id). Unknown link → null.
  getVoteScreen: (link) => {
    const players = demoState.players.map(toLinkPlayer);
    if (link.guestToken) {
      const token = demoState.guestTokens.find(g => g.token === link.guestToken);
      const match = token && demoState.matches.find(m => m.id === token.match_id);
      if (!match) return Promise.resolve(null);
      return Promise.resolve({ org: { id: DEMO_ORG.id, name: DEMO_ORG.name }, players, matches: [match] });
    }
    if (!link.slug || link.slug !== DEMO_ORG.slug) return Promise.resolve(null);
    // The front opens due votes and drops abandoned ones first (as getActiveMatch).
    demoOpenDueSchedules();
    demoState.matches = demoState.matches.filter(m => !isAbandonedVote(m, demoVoteCount(m.id)));
    return Promise.resolve({ org: { ...DEMO_ORG }, players, matches: pickVoteScreenMatches(demoState.matches) });
  },

  // Push notifications (no-op stubs in demo mode)
  subscribePush:   () => Promise.resolve(),
  unsubscribePush: () => Promise.resolve(),
  subscribeNativePush: () => Promise.resolve(),
};

// ─── Real API ─────────────────────────────────────────────────────────────────

/**
 * Scheduled votes that are due open first (20260021), and an open vote left
 * without a ballot for 24 h is deleted (20260020). Best effort: without these
 * migrations the reads that follow still answer.
 */
async function openDueAndExpireVotes(orgId: string): Promise<void> {
  const { error: openErr } = await supabase.rpc("open_due_scheduled_matches", { p_org_id: orgId });
  if (openErr) console.warn("open_due_scheduled_matches:", openErr.message);
  const { error: expireErr } = await supabase.rpc("delete_abandoned_votes", { p_org_id: orgId });
  if (expireErr) console.warn("delete_abandoned_votes:", expireErr.message);
}

/** PostgREST's answer for a function the database does not have (yet). */
export function isMissingFunction(error: { code?: string; message?: string } | null, status?: number): boolean {
  if (!error) return false;
  return error.code === "PGRST202" || error.code === "42883" || status === 404
    || /could not find the function/i.test(error.message ?? "");
}

/**
 * The vote screen read the way it was before get_vote_screen (20260033):
 * players and matches were readable by anyone. Only used while the database
 * lacks the function, so the front can be deployed first. Same shape and the
 * same filtering as the RPC (no user_id, same matches).
 */
async function legacyVoteScreen(link: VoteLink): Promise<VoteScreen | null> {
  let org: VoteScreen["org"];
  let guestMatch: Match | null = null;
  if (link.guestToken) {
    const token = await realAPI.validateGuestToken(link.guestToken);
    if (!token) return null;
    guestMatch = (await run<Match[]>(supabase.from("matches").select("*").eq("id", token.match_id)))?.[0] ?? null;
    if (!guestMatch?.org_id) return null;
    org = { id: guestMatch.org_id, name: "" };
  } else if (link.slug) {
    const found = await realAPI.getOrgBySlug(link.slug);
    if (!found) return null;
    org = { id: found.id, name: found.name, slug: found.slug, plan: found.plan };
  } else {
    return null;
  }

  const players = (await run<Player[]>(
    supabase.from("players").select("*").eq("org_id", org.id).order("name"),
  ) ?? []).map(toLinkPlayer);

  if (guestMatch) return { org, players, matches: [guestMatch] };
  const active = await run<Match[]>(supabase.from("matches").select("*").eq("org_id", org.id)
    .or("is_open.eq.true,phase.eq.counting").order("created_at", { ascending: false }));
  const lastClosed = await run<Match[]>(supabase.from("matches").select("*").eq("org_id", org.id)
    .eq("phase", "closed").order("created_at", { ascending: false }).limit(1));
  return { org, players, matches: pickVoteScreenMatches([...(active ?? []), ...(lastClosed ?? [])]) };
}
/** POST /api/ical-feeds (20260029): the calendar is read server-side. */
async function callIcalFeeds<T = unknown>(body: Record<string, unknown>): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error('Non connecté');
  const res = await fetch(apiUrl('/api/ical-feeds'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(json.error || `Erreur ${res.status}`);
  return json;
}

export const realAPI: API = {
  // ── Auth ──────────────────────────────────────────────────────────────────
  signUp: async (email, password) => {
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) throw error;
    return data;
  },
  signIn: async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  },
  signOut: async () => {
    // Can hang forever (not just reject) if the request is silently swallowed —
    // an ad/tracker blocker (Brave Shields, uBlock…) is the common case. Bound
    // it so useAuth.handleSignOut's try/catch always gets a settled promise and
    // can proceed with local cleanup.
    await rpcWithTimeout(() => supabase.auth.signOut(), 5000);
  },
  getSession: async (): Promise<UserSession | null> => {
    const { data: { session } } = await supabase.auth.getSession();
    return session as UserSession | null;
  },
  onAuthChange: (callback) => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => callback(event, session as UserSession | null)
    );
    return subscription;
  },
  resetPassword: async (email) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${appOrigin()}/login`,
    });
    if (error) throw new Error(error.message);
  },
  updatePassword: async (password) => {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw new Error(error.message);
  },
  setRecoverySession: async (accessToken, refreshToken) => {
    const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    if (error) throw new Error(error.message);
  },
  deleteAccount: async () => {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Non connecté');
    const res = await fetch(apiUrl('/api/delete-account'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error || `Erreur ${res.status}`);
    }
    // Sign out locally after deletion — bounded for the same reason as
    // realAPI.signOut (a blocked request must not hang this indefinitely,
    // the account is already deleted server-side at this point).
    await rpcWithTimeout(() => supabase.auth.signOut(), 5000).catch(() => {});
  },

  // ── Organisations ─────────────────────────────────────────────────────────
  createOrg: async (name, slug) => {
    const suffix = () => Math.random().toString(36).slice(2, 6);
    const candidates = [slug, `${slug}-${suffix()}`, `${slug}-${suffix()}`];

    let finalSlug: string | null = null;
    for (const s of candidates) {
      const { error } = await rpcWithTimeout(() =>
        supabase.rpc("create_organization", { org_name: name, org_slug: s })
      );
      if (!error) { finalSlug = s; break; }
      const isDuplicate = error.message?.includes("unique") || error.message?.includes("duplicate") || (error as { code?: string }).code === "23505";
      if (!isDuplicate) throw new Error(error.message);
    }
    if (!finalSlug) throw new UserError(t('errors.teamCreateFailed'));

    const { data: rows, error: fetchErr } = await supabase.from("organizations").select("*").eq("slug", finalSlug);
    if (fetchErr) throw new Error(fetchErr.message);
    const org = rows?.[0] as Org | undefined;
    if (!org?.id) throw new Error("Erreur création organisation");
    return org;
  },
  getMyOrgs: async (): Promise<Org[]> => {
    // 1. Try the RPC (fastest path — single round-trip, includes role)
    try {
      const { data, error } = await rpcWithTimeout(() => supabase.rpc("get_my_orgs"), 8000);
      if (!error) return (data as Org[]) || [];
      // RPC exists but returned a PostgREST error → fall through to REST
      console.warn("get_my_orgs RPC error, fallback REST:", error.message);
    } catch (rpcErr) {
      // Timeout / network error / function not found → fall through to REST
      console.warn("get_my_orgs RPC indisponible, fallback REST:", (rpcErr as Error).message);
    }

    // 2. REST fallback — 1 retry (2 attempts × 10 s = 20 s max), designed to
    //    fit inside the 30 s hard-timeout in useAuth so a cold-start wake-up has
    //    a real chance to succeed on the second attempt.
    return withRetry(async () => {
      // 2a. Fetch memberships (try with role column, fall back to without)
      let members: Array<{ org_id: string; role?: string }>;
      const { data: m1, error: e1 } = await supabase.from("org_members").select("org_id,role");
      if (!e1 && m1) {
        members = m1 as typeof members;
      } else {
        const { data: m2, error: e2 } = await supabase.from("org_members").select("org_id");
        if (e2) throw new Error(e2.message);
        members = (m2 || []).map((r: { org_id: string }) => ({ org_id: r.org_id, role: "admin" }));
      }

      if (!members.length) return [];

      // 2b. Fetch org details
      const { data: orgs, error: orgsErr } = await supabase
        .from("organizations").select("*").in("id", members.map(m => m.org_id));
      if (orgsErr) throw new Error(orgsErr.message);

      return members.map(m => {
        const org = (orgs || []).find((o: Org) => o.id === m.org_id);
        return org ? { ...org, role: (m.role || "admin") as 'admin' | 'voter' } as Org : null;
      }).filter((o): o is Org => o != null);
    }, 1);   // 1 retry = 2 attempts max
  },
  getOrgMembers: (orgId) =>
    withRetry(async () => {
      const { data, error } = await rpcWithTimeout(() =>
        supabase.rpc("get_org_members", { target_org_id: orgId })
      );
      if (error) throw new Error(error.message);
      return (data as OrgMember[]) || [];
    }),
  addMember: async (email, orgId, role = "voter") => {
    const { error } = await rpcWithTimeout(() =>
      supabase.rpc("add_org_member", { member_email: email, target_org_id: orgId, member_role: role })
    );
    if (error) throw new Error(error.message);
  },
  getEmailNotifications: (orgId) =>
    withRetry(async () => {
      const { data, error } = await supabase.rpc("get_email_notifications", { p_org_id: orgId });
      if (error) throw new Error(error.message);
      return data !== false;
    }),
  // Idempotent UPDATE (sets the value): safe to retry.
  setEmailNotifications: (orgId, enabled) =>
    withRetry(async () => {
      const { error } = await supabase.rpc("set_email_notifications", { p_org_id: orgId, p_enabled: enabled });
      if (error) throw new Error(error.message);
    }),
  removeMember: async (userId, orgId) => {
    const { error } = await supabase.from("org_members").delete().eq("user_id", userId).eq("org_id", orgId);
    if (error) throw new Error(error.message);
    return true;
  },
  selfJoinOrg: async (orgId) => {
    // Called when an anonymous voter signs up via the ?org= link.
    // Inserts the current user as a voter member of the org they just voted in.
    // Requires an RLS policy: "authenticated users can insert their own voter membership".
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('Non authentifié');
    const { error } = await supabase.from('org_members').insert({
      org_id:  orgId,
      user_id: user.id,
      role:    'voter',
    });
    // Ignore duplicate-membership errors (already a member is fine)
    if (error && !error.message.includes('duplicate') && !error.message.includes('unique')) {
      throw new Error(error.message);
    }
  },
  getOrgBySlug: async (slug) => {
    // organizations is members-only since 20260014: anonymous ?org= visitors
    // resolve their link through get_org_public (id, name, slug, plan only).
    const { data, error } = await supabase.rpc("get_org_public", { p_slug: slug });
    if (error) throw new Error(error.message);
    return ((data as Org[] | null)?.[0]) ?? null;
  },

  // ── Joueurs ───────────────────────────────────────────────────────────────
  getPlayers: (orgId) =>
    withRetry(async () => {
      return await run<Player[]>(supabase.from("players").select("*").eq("org_id", team(orgId)).order("name"));
    }),
  // No withRetry: a retried INSERT after a timeout would duplicate the player.
  addPlayer: async (orgId, name) => {
    const rows = await run<Player[]>(supabase.from("players").insert({ name, org_id: team(orgId) }).select());
    return rows[0];
  },
  // One INSERT for a pasted roster. No withRetry (INSERT — see addPlayer).
  addPlayers: async (orgId, names) => {
    return await run<Player[]>(
      supabase.from("players").insert(names.map(name => ({ name, org_id: team(orgId) }))).select(),
    );
  },
  removePlayer: async (id) => {
    const { error } = await supabase.from("players").delete().eq("id", id);
    if (error) throw new Error(error.message);
    return true;
  },
  // Admin-checked RPC (20260016): players has no admin UPDATE policy.
  setPlayerArchived: async (id, archived) => {
    const { error } = await supabase.rpc("set_player_archived", { p_player_id: id, p_archived: archived });
    if (error) throw new Error(error.message);
  },
  updatePlayer: (id, data) =>
    withRetry(async () => {
      const { error } = await supabase.from("players").update(data).eq("id", id);
      if (error) throw new Error(error.message);
      return true;
    }),
  linkPlayer: (playerId) =>
    withRetry(async () => {
      // Links the current authenticated user to a player record they claim is them.
      // RLS policy on players ensures user_id must be null (unclaimed) first.
      const { error } = await supabase.from("players").update({ user_id: (await supabase.auth.getUser()).data.user?.id ?? null }).eq("id", playerId).is("user_id", null);
      if (error) throw new Error(error.message);
      return true;
    }),

  // ── Matchs ────────────────────────────────────────────────────────────────
  getActiveMatch: (orgId) =>
    withRetry(async () => {
      await openDueAndExpireVotes(team(orgId));
      const { data, error } = await supabase.from("matches").select("*")
        .or("is_open.eq.true,phase.eq.counting")
        .eq("org_id", team(orgId))
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      const matches = (data as Match[] | null) ?? [];
      return matches.find(m => !isAbandonedVote(m, m.vote_count ?? 0)) ?? null;
    }),
  getMatches: (orgId) =>
    withRetry(async () => {
      return await run<Match[]>(
        supabase.from("matches").select("*").eq("org_id", team(orgId)).order("created_at", { ascending: false })
      );
    }),
  // No withRetry: a retried INSERT after a timeout would open a second match.
  createMatch: async (orgId, label, presentIds, teamId, season, pepiteCount, voteDeadline) => {
    const rows = await run<Match[]>(
      supabase.from("matches").insert({
        label, present_ids: presentIds, is_open: true, phase: "voting",
        team_id: teamId ?? null, season: season || 1, org_id: team(orgId),
        ...(pepiteCount === 3 ? { pepite_count: 3 } : {}),
        ...(voteDeadline ? { vote_deadline: voteDeadline } : {}),
      }).select()
    );
    return rows[0];
  },
  // Closed from the start: matches_manual_result_check (20260019) forbids
  // reopening it. No withRetry (INSERT — see createMatch).
  createManualMatch: async (orgId, { label, presentIds, teamId, season, pepiteCount, playedAt, result }) => {
    const rows = await run<Match[]>(
      supabase.from("matches").insert({
        label, present_ids: presentIds, is_open: false, phase: "closed",
        team_id: teamId ?? null, season: season || 1, org_id: team(orgId),
        pepite_count: pepiteCount, created_at: playedAt, manual_result: result,
      }).select()
    );
    return rows[0];
  },
  closeMatch: (id) =>
    withRetry(async () => {
      const { error } = await supabase.from("matches").update({ is_open: false, phase: "closed" }).eq("id", id);
      if (error) throw new Error(error.message);
      return true;
    }),
  startCounting: (id, order) =>
    withRetry(async () => {
      const { error } = await supabase.from("matches")
        .update({ is_open: false, phase: "counting", reveal_order: order, revealed_count: 0 })
        .eq("id", id);
      if (error) throw new Error(error.message);
      return true;
    }),
  revealNext: (id, count) =>
    withRetry(async () => {
      const { error } = await supabase.from("matches").update({ revealed_count: count }).eq("id", id);
      if (error) throw new Error(error.message);
      return true;
    }),
  updateMatch: async (id, data) => {
    const { error } = await supabase.from("matches").update(data).eq("id", id);
    if (error) throw new Error(error.message);
    return true;
  },
  // Server-side checks (set_match_voters, 20260026). Idempotent: retry is safe.
  setMatchVoters: (id, playerIds) =>
    withRetry(async () => {
      const { data, error } = await supabase.rpc("set_match_voters", { p_match_id: id, p_player_ids: playerIds });
      if (error) throw new Error(error.message);
      return data;
    }),
  deleteMatch: async (id) => {
    const { error: e1 } = await supabase.from("votes").delete().eq("match_id", id);
    if (e1) throw new Error(e1.message);
    const { error: e2 } = await supabase.from("matches").delete().eq("id", id);
    if (e2) throw new Error(e2.message);
    return true;
  },
  getMatchById: (id) =>
    withRetry(async () => {
      const { data, error } = await supabase.from("matches").select("*").eq("id", id);
      if (error) throw new Error(error.message);
      const m = (data?.[0] as Match) ?? null;
      return m && !isAbandonedVote(m, m.vote_count ?? 0) ? m : null;
    }),
  // Link voters cannot read players / matches (members only, 20260033).
  // Reads only: safe to retry. Falls back to the old direct reads while the
  // database does not have get_vote_screen yet (deploy order: front first).
  getVoteScreen: (link) =>
    withRetry(async () => {
      if (!link.guestToken && link.slug && link.orgId) await openDueAndExpireVotes(link.orgId);
      const { data, error, status } = await supabase.rpc("get_vote_screen", {
        p_slug: link.slug || null, p_guest_token: link.guestToken || null,
      });
      if (error) {
        if (isMissingFunction(error, status)) return legacyVoteScreen(link);
        throw Object.assign(new Error(error.message), { status });
      }
      return (data as VoteScreen | null) ?? null;
    }),

  // ── Saison ────────────────────────────────────────────────────────────────
  // Le compteur de saison vit sur organizations.current_season ; les noms de
  // saison sur la table season_names (org_id, season, name). Cf. migration
  // 20260004_seasons.sql.
  // ── Matchs programmés (20260021) ──────────────────────────────────────────
  getUpcomingSchedules: (orgId) =>
    withRetry(async () => {
      const { data, error } = await supabase.rpc("get_upcoming_schedules", { p_org_id: team(orgId) });
      if (error) throw new Error(error.message);
      return ((data as MatchSchedule[] | null) ?? [])
        .map(s => ({ ...s, start_time: s.start_time ? s.start_time.slice(0, 5) : null, interval_weeks: s.interval_weeks ?? 1 }))
        .sort((a, b) => a.opens_at.localeCompare(b.opens_at));
    }),
  // No withRetry: a retried INSERT after a timeout would schedule it twice.
  createSchedule: async (orgId, input) => {
    const { error } = await supabase.from("match_schedules").insert({ ...input, org_id: team(orgId) });
    if (error) throw new Error(error.message);
  },
  deleteSchedule: async (id) => {
    const { error } = await supabase.from("match_schedules").delete().eq("id", id);
    if (error) throw new Error(error.message);
  },
  // No withRetry: it opens a vote (the unique occurrence index would refuse a
  // replay, but the retry would then fail with a confusing error).
  openScheduleNow: async (id) => {
    const { data, error } = await rpcWithTimeout(() => supabase.rpc("open_schedule_now", { p_schedule_id: id }));
    if (error) throw new Error(error.message);
    const match = (data as Match[] | null)?.[0];
    if (!match) throw new Error("Match programmé introuvable.");
    return match;
  },
  // No withRetry: a replay would skip the occurrence after.
  skipNextOccurrence: async (id) => {
    const { data, error } = await rpcWithTimeout(() => supabase.rpc("skip_next_occurrence", { p_schedule_id: id }));
    if (error) throw new Error(error.message);
    return (data as string | null) ?? null;
  },
  // ── Calendriers de la fédération (20260029) ───────────────────────────────
  getIcalFeeds: (orgId) =>
    withRetry(async () => {
      const { data, error } = await supabase.from("ical_feeds")
        .select("id, url, team_id, calendar_name, last_synced_at, last_error")
        .eq("org_id", team(orgId)).order("created_at");
      if (error) throw new Error(error.message);
      return (data as IcalFeed[] | null) ?? [];
    }),
  // No withRetry on these: reading the calendar is slow, a replay would add it twice.
  addIcalFeed: async (orgId, input) =>
    callIcalFeeds<IcalSyncResult>({ action: "add", orgId: team(orgId), url: input.url,
      teamId: input.teamId == null ? null : Number(input.teamId), pepiteCount: input.pepiteCount, locale: input.locale }),
  syncIcalFeed: async (orgId, feedId) =>
    callIcalFeeds<IcalSyncResult>({ action: "sync", orgId: team(orgId), feedId: Number(feedId) }),
  removeIcalFeed: async (orgId, feedId) => {
    await callIcalFeeds({ action: "remove", orgId: team(orgId), feedId: Number(feedId) });
  },
  getVoteOpenDelay: (orgId) =>
    withRetry(async () => {
      const { data, error } = await supabase.from("organizations")
        .select("vote_open_delay_minutes").eq("id", team(orgId)).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as { vote_open_delay_minutes?: number | null } | null)?.vote_open_delay_minutes ?? null;
    }),
  // Idempotent UPDATE: safe to retry.
  setVoteOpenDelay: (orgId, minutes) =>
    withRetry(async () => {
      const { error } = await supabase.rpc("set_vote_open_delay", { p_org_id: team(orgId), p_minutes: minutes });
      if (error) throw new Error(error.message);
    }),
  getCurrentSeason: (orgId) =>
    withRetry(async () => {
      const { data, error } = await supabase.from("organizations")
        .select("current_season").eq("id", team(orgId)).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as { current_season: number } | null)?.current_season ?? 1;
    }).catch((err) => {
      // Lecture best-effort : ne doit pas casser le rendu, mais une panne réelle
      // doit être visible (sinon indistinguable d'une saison 1 légitime).
      console.error("getCurrentSeason failed, defaulting to 1:", (err as Error).message);
      return 1;
    }),
  advanceSeason: (orgId) =>
    withRetry(async () => {
      // Un seul admin fait avancer une saison quelques fois par an :
      // read-modify-write acceptable (pas de contention réaliste).
      const cur  = await realAPI.getCurrentSeason(orgId);
      const rows = await run<{ current_season: number }[]>(
        supabase.from("organizations")
          .update({ current_season: cur + 1 })
          .eq("id", team(orgId))
          .select("current_season"),
      );
      return rows[0]?.current_season ?? cur + 1;
    }),
  getSeasonName: (orgId, season) =>
    withRetry(async () => {
      const { data, error } = await supabase.from("season_names")
        .select("name").eq("org_id", team(orgId)).eq("season", season).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as { name: string } | null)?.name ?? null;
    }).catch((err) => {
      console.error("getSeasonName failed:", (err as Error).message);
      return null;
    }),
  setSeasonName: (orgId, season, name) =>
    withRetry(async () => {
      await run(
        supabase.from("season_names")
          .upsert({ org_id: team(orgId), season, name }, { onConflict: "org_id,season" }),
      );
    }),

  // ── Votes ─────────────────────────────────────────────────────────────────
  // The votes table is not directly selectable (RLS) — reads go through
  // SECURITY DEFINER RPCs. See migration 20260008.
  hasVoted: (matchId, voterName, voterPlayerId) =>
    withRetry(() => run<boolean>(supabase.rpc("has_voted", {
      target_match_id:   matchId,
      p_voter_name:      voterName,
      p_voter_player_id: voterPlayerId ?? null,
    }))),
  getVoteCount: (matchId) =>
    withRetry(() => run<number>(
      supabase.rpc("get_match_vote_count", { target_match_id: matchId }),
    )),
  submitVote: async (vote) => {
    // submit_vote (20260014) validates phase, presence, identity and uniqueness
    // server-side and consumes the guest link in the same transaction. Its
    // errors are French, user-facing messages ("Tu as déjà voté pour ce match.").
    const { error } = await supabase.rpc("submit_vote", {
      p_match_id:        vote.match_id,
      p_voter_name:      vote.voter_name,
      p_voter_player_id: vote.voter_player_id ?? null,
      p_best1_id:        vote.best1_id ?? null,
      p_best2_id:        vote.best2_id ?? null,
      p_best3_id:        vote.best3_id ?? null,
      p_lemon_id:        vote.lemon_id ?? null,
      p_best1_comment:   vote.best1_comment ?? null,
      p_best2_comment:   vote.best2_comment ?? null,
      p_best3_comment:   vote.best3_comment ?? null,
      p_lemon_comment:   vote.lemon_comment ?? null,
      p_guest_token:     vote.guest_token ?? null,
    });
    if (error) {
      throw Object.assign(new Error(error.message), { code: (error as { code?: string }).code });
    }
  },
  // The org slug authorises anonymous ?org= voters (migration 20260010);
  // members are authorised by their membership and may omit it.
  getVotes: (matchId, orgSlug) =>
    withRetry(() => run<Vote[]>(
      supabase.rpc("get_match_votes", { target_match_id: matchId, p_org_slug: orgSlug || null }),
    ).then(v => v ?? [])),
  getAllVotes: (orgId) =>
    withRetry(() => run<Vote[]>(
      supabase.rpc("get_all_votes", { target_org_id: team(orgId) }),
    ).then(v => v ?? [])),
  // Admin-only, voting phase only (delete_vote, 20260014): undo a vote cast
  // under someone else's name so the real player can vote.
  deleteVote: async (voteId) => {
    const { error } = await supabase.rpc("delete_vote", { p_vote_id: voteId });
    if (error) throw new Error(error.message);
  },
  // Anyone who can vote on the match (20260028). Only sets a flag: an UPDATE
  // that keeps the first date, safe to retry.
  reportVoteDispute: (matchId, voterPlayerId, orgSlug) =>
    withRetry(async () => {
      const { error } = await supabase.rpc("report_vote_dispute", {
        p_match_id: matchId, p_voter_player_id: voterPlayerId, p_org_slug: orgSlug || null,
      });
      if (error) throw new Error(error.message);
    }),

  // ── Équipes ───────────────────────────────────────────────────────────────
  getTeams: (orgId) =>
    withRetry(() => run<Team[]>(
      supabase.from("teams").select("*").eq("org_id", team(orgId)).order("name")
    )),
  createTeam: async (orgId, name, playerIds) => {
    const rows = await run<Team[]>(
      supabase.from("teams").insert({ name, player_ids: playerIds, org_id: team(orgId) }).select()
    );
    return rows[0];
  },
  updateTeam: async (id, playerIds) => {
    const { error } = await supabase.from("teams").update({ player_ids: playerIds }).eq("id", id);
    if (error) throw new Error(error.message);
    return true;
  },
  deleteTeam: async (id) => {
    const { error } = await supabase.from("teams").delete().eq("id", id);
    if (error) throw new Error(error.message);
    return true;
  },

  // ── Guest tokens ──────────────────────────────────────────────────────────
  createGuestToken: async (orgId, name, matchId) => {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const token = Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
    await run(supabase.from("guest_tokens").insert({ token, name, match_id: matchId, org_id: team(orgId) }));
    return token;
  },
  getGuestTokens: (matchId) =>
    withRetry(() => run<GuestToken[]>(
      supabase.from("guest_tokens").select("*").eq("match_id", matchId).order("created_at")
    )),
  validateGuestToken: async (token) => {
    // guest_tokens is no longer directly selectable by non-members (RLS) — a
    // guest validating their own link isn't an org member, so this goes
    // through a SECURITY DEFINER RPC scoped to the exact token they hold.
    // See migration 20260011.
    const { data, error } = await supabase.rpc("validate_guest_token", { p_token: token });
    if (error) throw new Error(error.message);
    return ((data as GuestToken[] | null)?.[0]) ?? null;
  },
  deleteGuestToken: async (id) => {
    const { error } = await supabase.from("guest_tokens").delete().eq("id", id);
    if (error) throw new Error(error.message);
    return true;
  },

  // ── Push subscriptions ────────────────────────────────────────────────────
  subscribePush: async (orgId, sub) => {
    const keys = sub.keys as { p256dh?: string; auth?: string } | undefined;
    if (!sub.endpoint || !keys?.p256dh || !keys?.auth) {
      throw new Error('Subscription invalide');
    }
    // user_id is NOT NULL and the unique key is (user_id, org_id, endpoint) —
    // both were missing, so every insert failed (23502 then 42P10).
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('Non authentifié');
    const { error } = await supabase.from('push_subscriptions').upsert(
      { user_id: user.id, org_id: orgId, endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth },
      { onConflict: 'user_id,org_id,endpoint' },
    );
    if (error) throw new Error(error.message);
  },
  unsubscribePush: async (orgId, endpoint) => {
    const { error } = await supabase.from('push_subscriptions')
      .delete()
      .eq('org_id', orgId)
      .eq('endpoint', endpoint);
    if (error) throw new Error(error.message);
  },
  subscribeNativePush: async (orgId, token) => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('Non authentifié');
    const { error } = await supabase.from('push_subscriptions').upsert(
      { user_id: user.id, org_id: orgId, kind: 'fcm', endpoint: `fcm:${token}`, p256dh: null, auth: null },
      { onConflict: 'user_id,org_id,endpoint' },
    );
    if (error) throw new Error(error.message);
  },
};

export const api: API = DEMO_MODE ? demoAPI : realAPI;

// ─── Reset pour les tests ─────────────────────────────────────────────────────
export function __resetDemoState(): void {
  demoState.players = [
    { id: 1, name: "Antoine" }, { id: 2, name: "Baptiste" },
    { id: 3, name: "Clément" }, { id: 4, name: "David" },
    { id: 5, name: "Étienne" }, { id: 6, name: "Florian" },
    { id: 7, name: "Guillaume" }, { id: 8, name: "Hugo" },
    { id: 9, name: "Julien" }, { id: 10, name: "Kevin" },
  ];
  demoState.matches       = [];
  demoState.votes         = [];
  demoState.teams         = [];
  demoState.guestTokens   = [];
  demoState.nextId        = 100;
  demoState.currentSeason = 1;
  demoState.seasonNames   = {};
  demoState.schedules     = [];
  demoState.voteOpenDelay = null;
  demoState.icalFeeds     = [];
}

export { demoAPI as __demoAPI };
export { withRetry as __withRetry };

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { copyToClipboard } from '@/utils/clipboard';
import { humanizeError } from '@/utils/errors';
import { shuffleRevealOrder } from '@/utils/vote';
import { extendDeadline, formatDeadline, isDeadlinePassed, DEADLINE_EXTENSION_MINUTES } from '@/utils/deadline';
import { buildReminderMessage } from '@/utils/reminder';
import { track, EVENTS } from '@/utils/analytics';
import { useNow } from '@/hooks/useNow';
import { useVotes } from '@/hooks/queries';
import { useCloseMatch, useStartCounting, useUpdateMatch, useSendVoteReminder, useDeleteVote } from '@/hooks/mutations';
import type { Match, Org, Player } from '@/types';
import { QrCode } from '@/components/QrCode';
import { NotifyTeamButton } from './NotifyTeamButton';
import { VoterEditor } from './VoterEditor';
import type { ConfirmFn, Notify } from './shared';
import { t } from '@/i18n';
import { appOrigin } from '@/utils/platform';

interface ActiveMatchPanelProps {
  activeMatch: Match;
  players: Player[];
  currentOrg: Org | null;
  notify: Notify;
  confirm: ConfirmFn;
  onCopyOrgLink: () => void;
  onLinkShared?: () => void;
  onGoToResults?: () => void;
  /**
   * Admin only: « Qui a voté ? », reminders and vote cancelling need the
   * voter identity, which get_match_votes never gives a captain.
   */
  canManageVoters?: boolean;
  /** Just opened from /start: show the QR code straight away. */
  firstVote?: boolean;
}

/**
 * The match being voted on: live count, deadline, vote link, reveal button,
 * who voted (with reminders and vote cancelling) and the discreet close link.
 */
export function ActiveMatchPanel({ activeMatch, players, currentOrg, notify, confirm, onCopyOrgLink, onLinkShared, onGoToResults, canManageVoters = true, firstVote = false }: ActiveMatchPanelProps) {
  const navigate = useNavigate();
  const [voterTrackingOpen, setVoterTrackingOpen] = useState(false);
  const [qrOpen,            setQrOpen]            = useState(firstVote);
  const [votersEditOpen,    setVotersEditOpen]    = useState(false);

  const { data: matchVotes = [] } = useVotes(activeMatch.id);
  const voteCount = matchVotes.length;
  const phase     = activeMatch.phase || 'voting';

  const closeMatchMutation    = useCloseMatch(currentOrg?.id);
  const startCountingMutation = useStartCounting(currentOrg?.id, activeMatch.label);
  const deleteVoteMutation    = useDeleteVote(activeMatch.id);
  const updateMatchMutation   = useUpdateMatch(currentOrg?.id);
  const sendReminderMutation  = useSendVoteReminder(currentOrg?.id);

  // Voter tracking: match each present player against cast votes — by
  // voter_player_id (reliable, no first-name collisions), falling back to the
  // name for legacy / guest votes. Guest votes are still excluded because a
  // guest has no player id and their name isn't in the present roster.
  const presentPlayers = players.filter(p => activeMatch.present_ids.includes(p.id));
  const votedPlayerIds = new Set(matchVotes.map(v => v.voter_player_id).filter(id => id != null));
  const voterNameSet   = new Set(matchVotes.map(v => v.voter_name));
  const hasPlayerVoted = (p: Player) => votedPlayerIds.has(p.id) || voterNameSet.has(p.name);
  const votedPlayers   = presentPlayers.filter(hasPlayerVoted);
  const pendingPlayers = presentPlayers.filter(p => !hasPlayerVoted(p));
  // « Ce n'était pas moi » (20260028): the player says someone voted in their name.
  const disputedIds    = new Set(matchVotes.filter(v => v.disputed_at && v.voter_player_id != null).map(v => v.voter_player_id));
  const disputedPlayers = votedPlayers.filter(p => disputedIds.has(p.id));

  const voteDeadline = phase === 'voting' ? activeMatch.vote_deadline ?? null : null;
  const now = useNow(30_000, !!voteDeadline);
  const voteUrl = currentOrg?.slug ? `${appOrigin()}/vote?org=${currentOrg.slug}` : null;

  const extendVoteDeadline = () => {
    if (!voteDeadline) return;
    updateMatchMutation.mutate(
      { id: activeMatch.id, data: { vote_deadline: extendDeadline(voteDeadline, Date.now()) } },
      {
        onSuccess: () => {
          track(EVENTS.VOTE_DEADLINE_EXTENDED);
          notify(t('activeMatch.extended', { minutes: DEADLINE_EXTENSION_MINUTES }));
        },
        onError: (err) => notify(humanizeError(err)),
      },
    );
  };

  // F1: nudge the players who have not voted — a message for the team chat
  // (reaches everyone, account or not) plus a push to those with the app.
  const remindPendingPlayers = async () => {
    if (!voteUrl || pendingPlayers.length === 0) return;
    track(EVENTS.VOTE_REMINDER_SENT, {
      pending: pendingPlayers.length,
      present: presentPlayers.length,
      method:  'share' in navigator ? 'share' : 'copy',
    });
    sendReminderMutation.mutate(
      { matchId: activeMatch.id, matchLabel: activeMatch.label },
      { onSuccess: (sent) => { if (sent) notify(t('activeMatch.pushSent', { count: sent })); } },
    );
    const text = buildReminderMessage({
      matchLabel: activeMatch.label,
      pendingNames: pendingPlayers.map(p => p.name),
      voteUrl,
      deadline: voteDeadline,
    });
    if (navigator.share) {
      try { await navigator.share({ text }); } catch { /* user cancelled */ }
    } else {
      await copyToClipboard(text);
      notify(t('activeMatch.messageCopied'));
    }
  };

  // Undo a vote cast under a player's name (someone tapped the wrong first
  // name) so the real player can vote. Voting phase only (delete_vote).
  const cancelVote = async (p: Player) => {
    const vote = matchVotes.find(v => v.voter_player_id === p.id)
      ?? matchVotes.find(v => v.voter_player_id == null && v.voter_name === p.name);
    if (vote?.id == null) return;
    if (!(await confirm({
      message: t('activeMatch.cancelVoteConfirm', { name: p.name }),
      confirmLabel: t('activeMatch.cancelVote'), danger: true,
    }))) return;
    deleteVoteMutation.mutate(vote.id, {
      onSuccess: () => { track(EVENTS.VOTE_CANCELLED_BY_ADMIN); notify(t('activeMatch.voteCancelled', { name: p.name })); },
      onError: (err) => notify(humanizeError(err)),
    });
  };

  const closeMatch = async () => {
    const votes = t('activeMatch.received', { count: voteCount });
    if (!(await confirm({
      message: t('activeMatch.closeConfirm', { match: activeMatch.label, votes }),
      confirmLabel: t('activeMatch.closeWithoutCount'), danger: true,
    }))) return;
    closeMatchMutation.mutate(activeMatch.id, {
      onSuccess: () => { track(EVENTS.MATCH_CLOSED_WITHOUT_COUNT, { votes: voteCount }); notify(t('activeMatch.closed')); },
      onError:   (err) => notify(humanizeError(err)),
    });
  };

  const startCounting = () => {
    startCountingMutation.mutate({ id: activeMatch.id, order: shuffleRevealOrder(matchVotes) }, {
      onSuccess: () => {
        track(EVENTS.COUNTING_STARTED, {
          votes:        voteCount,
          present:      activeMatch.present_ids.length,
          participation: activeMatch.present_ids.length ? Math.round(100 * voteCount / activeMatch.present_ids.length) : 0,
        });
        onGoToResults?.();
      },
    });
  };

  return (
    <div className="group">
      <div className="row">
        <div className="row-icon green" style={{ position: 'relative' }}>
          <div style={{
            width: 8, height: 8, borderRadius: '50%',
            background: 'var(--green)',
            animation: 'livePulse 1.8s ease-in-out infinite',
          }} />
        </div>
        <div className="row-body">
          <div className="row-title">{activeMatch.label}</div>
          <div className="row-sub" aria-live="polite" aria-atomic="true">
            {phase === 'voting'   && t('activeMatch.receivedOf', { count: voteCount, present: activeMatch.present_ids.length })}
            {phase === 'counting' && t('activeMatch.countingProgress', { n: activeMatch.revealed_count || 0, total: (activeMatch.reveal_order || []).length })}
          </div>
        </div>
      </div>
      {phase === 'voting' && (
        <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {voteDeadline && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: 10,
              background: 'var(--bg3)', borderRadius: 'var(--radius-sm)', padding: '8px 12px',
            }}>
              <span style={{
                flex: 1, fontSize: 13, fontWeight: 600,
                color: isDeadlinePassed(voteDeadline, now) ? 'var(--red)' : 'var(--label2)',
              }}>
                ⏱ {formatDeadline(voteDeadline, now)}
              </span>
              <button
                className="btn btn-secondary"
                style={{ padding: '6px 12px', fontSize: 13, whiteSpace: 'nowrap', flexShrink: 0 }}
                disabled={updateMatchMutation.isPending}
                onClick={extendVoteDeadline}>
                +{DEADLINE_EXTENSION_MINUTES} min
              </button>
            </div>
          )}
          {currentOrg?.slug && voteUrl && (
            <>
              <div style={{
                background: 'var(--bg3)', borderRadius: 'var(--radius-sm)',
                padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 10,
              }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--label3)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 2 }}>
                    {t('activeMatch.voteLink')}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--label2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {voteUrl}
                  </div>
                </div>
                <button
                  className="btn btn-secondary"
                  style={{ padding: '6px 12px', fontSize: 13, whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={onCopyOrgLink}>
                  {t('activeMatch.copy')}
                </button>
              </div>
              <NotifyTeamButton voteUrl={voteUrl} matchLabel={activeMatch.label} onFallback={onCopyOrgLink} onShared={onLinkShared} />
              {/* In the locker room, everyone scanning one phone beats a link. */}
              <button className="btn btn-secondary btn-full" style={{ fontSize: 14 }} aria-expanded={qrOpen}
                onClick={() => { if (!qrOpen) { track(EVENTS.VOTE_QR_SHOWN); onLinkShared?.(); } setQrOpen(o => !o); }}>
                {qrOpen ? t('activeMatch.hideQr') : t('activeMatch.showQr')}
              </button>
              {qrOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '8px 0' }}>
                  <QrCode value={voteUrl} label={t('activeMatch.qrLabel')} />
                  <p style={{ fontSize: 13, color: 'var(--label3)', textAlign: 'center' }}>
                    {t('activeMatch.qrHint')}
                  </p>
                </div>
              )}
              <button className="btn btn-secondary btn-full" style={{ fontSize: 14 }} onClick={() => navigate('/vote')}>
                {t('activeMatch.voteToo')}
              </button>
            </>
          )}
          <button className="btn btn-primary btn-full" onClick={startCounting} disabled={startCountingMutation.isPending || voteCount === 0}>
            {startCountingMutation.isPending ? t('activeMatch.preparing') : t('activeMatch.startCounting', { count: voteCount })}
          </button>
          {/* ── Voter tracking toggle ───────────────────────── */}
          {canManageVoters && disputedPlayers.length > 0 && (
            <div role="alert" style={{
              padding: '10px 12px', borderRadius: 12, fontSize: 13, lineHeight: 1.45,
              background: 'var(--bg3)', border: '1px solid var(--red)', color: 'var(--label)',
            }}>
              {t('activeMatch.disputed', { count: disputedPlayers.length, names: disputedPlayers.map(p => p.name).join(', ') })}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {disputedPlayers.map(p => (
                  <button key={String(p.id)} className="btn btn-secondary"
                    style={{ fontSize: 13, padding: '6px 12px', minHeight: 0 }}
                    onClick={() => void cancelVote(p)}>
                    {t('activeMatch.cancelVoteOf', { name: p.name })}
                  </button>
                ))}
              </div>
            </div>
          )}
          {canManageVoters && presentPlayers.length > 0 && (
            <div>
              <button
                onClick={() => setVoterTrackingOpen(o => !o)}
                style={{
                  width: '100%', background: 'none', border: 'none',
                  padding: '6px 0', display: 'flex', alignItems: 'center',
                  justifyContent: 'space-between', cursor: 'pointer',
                }}
              >
                <span style={{ fontSize: 13, color: 'var(--label3)' }}>
                  {t('activeMatch.whoVoted')}{' '}
                  <span style={{ color: pendingPlayers.length === 0 ? 'var(--green)' : 'var(--label2)', fontWeight: 600 }}>
                    {votedPlayers.length}/{presentPlayers.length}
                  </span>
                </span>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none"
                  stroke="var(--label3)" strokeWidth="2" strokeLinecap="round"
                  style={{ transition: 'transform 0.2s', transform: voterTrackingOpen ? 'rotate(90deg)' : 'rotate(0deg)', flexShrink: 0 }}
                >
                  <polyline points="5 3 11 8 5 13" />
                </svg>
              </button>
              {voteUrl && pendingPlayers.length > 0 && (
                <button
                  className="btn btn-secondary btn-full"
                  style={{ marginBottom: 8, fontSize: 14 }}
                  onClick={() => void remindPendingPlayers()}>
                  {t('activeMatch.remind', { count: pendingPlayers.length })}
                </button>
              )}
              {voterTrackingOpen && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingBottom: 8 }}>
                  {[...pendingPlayers, ...votedPlayers].map(p => {
                    const hasVoted = hasPlayerVoted(p);
                    return (
                      <span key={String(p.id)} style={{
                        display: 'inline-flex', alignItems: 'center', gap: 5,
                        padding: '5px 10px', borderRadius: 20, fontSize: 13,
                        background: hasVoted ? 'rgba(48,209,88,0.12)' : 'var(--bg3)',
                        color: hasVoted ? 'var(--green)' : 'var(--label2)',
                        border: `1px solid ${hasVoted ? 'rgba(48,209,88,0.3)' : 'transparent'}`,
                      }}>
                        {disputedIds.has(p.id) ? '⚠️' : hasVoted ? '✓' : '⏳'} {p.name}
                        {hasVoted && (
                          <button
                            onClick={() => void cancelVote(p)}
                            aria-label={t('activeMatch.cancelVoteOf', { name: p.name })}
                            title={t('activeMatch.cancelThisVote')}
                            style={{
                              background: 'none', border: 'none', cursor: 'pointer',
                              color: 'inherit', fontSize: 12, lineHeight: 1,
                              padding: '2px 2px 2px 6px', minHeight: 0,
                            }}
                          >✕</button>
                        )}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ── Edit voters: absents out, latecomers in ─────── */}
          <button className="btn btn-secondary btn-full" style={{ fontSize: 14 }} aria-expanded={votersEditOpen}
            onClick={() => setVotersEditOpen(o => !o)}>
            {t('activeMatch.editVoters')}
          </button>
          {votersEditOpen && (
            <VoterEditor key={String(activeMatch.id)} match={activeMatch} players={players} votes={matchVotes}
              orgId={currentOrg?.id} notify={notify} onDone={() => setVotersEditOpen(false)} />
          )}

          {/* Kept discreet, away from the main action: closing skips the
              reveal for good (confirmation dialog). */}
          <button
            onClick={() => void closeMatch()}
            disabled={closeMatchMutation.isPending}
            style={{
              alignSelf: 'center', marginTop: 12, padding: '8px 12px',
              background: 'none', border: 'none', cursor: 'pointer',
              fontSize: 13, color: 'var(--label3)', textDecoration: 'underline',
            }}>
            {closeMatchMutation.isPending ? t('activeMatch.closing') : t('activeMatch.closeLink')}
          </button>
        </div>
      )}
      {phase === 'counting' && (
        <div style={{ padding: '12px 16px' }}>
          <p style={{ fontSize: 13, color: 'var(--label3)', textAlign: 'center' }}>
            {t('activeMatch.countingInResults')}
          </p>
        </div>
      )}
    </div>
  );
}

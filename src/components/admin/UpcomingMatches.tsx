import { useState } from 'react';
import { t } from '@/i18n';
import { formatClockTime } from '@/utils/deadline';
import { humanizeError } from '@/utils/errors';
import { formatKickOff, weekdayName } from '@/utils/schedule';
import { useUpcomingSchedules } from '@/hooks/queries';
import { useDeleteSchedule, useOpenScheduleNow, useSkipNextOccurrence } from '@/hooks/mutations';
import { track, EVENTS } from '@/utils/analytics';
import type { MatchSchedule } from '@/types';
import { sectionLabelStyle, sectionTitleStyle, type ConfirmFn, type Notify } from './shared';

interface UpcomingMatchesProps {
  orgId?: string;
  notify: Notify;
  confirm: ConfirmFn;
  /** Admins and captains cancel; others only see the list. */
  canManage: boolean;
  /** No vote in progress: a match that ended early can open now. */
  canOpenNow: boolean;
  /** A vote was opened now (feeds the setup checklist). */
  onOpened?: () => void;
  /** During a vote: shown after the vote panel instead of on top. */
  below?: boolean;
}

/**
 * The next scheduled match (20260021), on top of the Admin so nobody
 * schedules it twice; the others behind « + N autres », still cancellable.
 */
export function UpcomingMatches({ orgId, notify, confirm, canManage, canOpenNow, onOpened, below = false }: UpcomingMatchesProps) {
  const [showOthers, setShowOthers] = useState(false);
  const { data: schedules = [] } = useUpcomingSchedules(orgId);
  const deleteSchedule = useDeleteSchedule(orgId);
  const openNow = useOpenScheduleNow(orgId);
  const skipNext = useSkipNextOccurrence(orgId);
  if (schedules.length === 0) return null;

  const linkStyle = {
    background: 'none', border: 'none', cursor: 'pointer', padding: '8px 4px',
    fontSize: 13, color: 'var(--label3)', textDecoration: 'underline',
  } as const;

  // Winter break, school holidays: no match that day, the next ones stay.
  const skip = async (s: MatchSchedule) => {
    const when = formatKickOff(s.next_kick_off);
    if (!(await confirm({
      message: t('schedule.skipConfirm', { when }),
      confirmLabel: t('schedule.skipMatch'), cancelLabel: t('schedule.keep'),
    }))) return;
    skipNext.mutate(s.id, {
      onSuccess: (next) => {
        track(EVENTS.SCHEDULE_SKIPPED, { every_weeks: s.weekday != null ? s.interval_weeks : 0 });
        notify(next ? t('schedule.skippedNext', { when: formatKickOff(next) }) : t('schedule.skipped'));
      },
      onError: (err) => notify(humanizeError(err)),
    });
  };

  const open = (s: MatchSchedule) => openNow.mutate(s.id, {
    onSuccess: () => {
      track(EVENTS.SCHEDULE_OPENED_NOW, { weekly: s.weekday != null });
      notify(t('launcher.opened'));
      onOpened?.();
    },
    onError: (err) => notify(humanizeError(err)),
  });

  // Gone from its federation calendar (20260030): cancelled, most likely.
  // Removed for good: if it comes back in the calendar, it is scheduled again.
  const removeMissing = async (s: MatchSchedule) => {
    if (!(await confirm({
      message: t('ical.missingRemoveConfirm'),
      confirmLabel: t('ical.missingRemove'), cancelLabel: t('schedule.keep'), danger: true,
    }))) return;
    deleteSchedule.mutate(s.id, {
      onSuccess: () => { track(EVENTS.ICAL_MATCH_REMOVED); notify(t('ical.missingRemoved')); },
      onError: (err) => notify(humanizeError(err)),
    });
  };

  const cancel = async (s: MatchSchedule) => {
    const weekly = s.weekday != null;
    if (!(await confirm({
      message: t(weekly ? 'schedule.stopConfirm' : 'schedule.cancelConfirm'),
      confirmLabel: t(weekly ? 'schedule.stopMatch' : 'schedule.cancelMatch'),
      cancelLabel: t('schedule.keep'), danger: true,
    }))) return;
    deleteSchedule.mutate(s.id, {
      onSuccess: () => notify(t('schedule.cancelled')),
      onError: (err) => notify(humanizeError(err)),
    });
  };

  // The next match, plus any match gone from its calendar: the organiser must see it.
  const shown = showOthers ? schedules : schedules.filter((s, i) => i === 0 || !!s.missing_since);
  const hidden = schedules.length - schedules.filter((s, i) => i === 0 || !!s.missing_since).length;

  return (
    <div style={below ? { marginTop: 16 } : { marginBottom: 20 }}>
      {below
        ? <p style={sectionLabelStyle}>{t('schedule.nextMatch')}</p>
        : <h2 style={sectionTitleStyle}>{t('schedule.nextMatch')}</h2>}
      <div className="group">
        {shown.map(s => {
          const weekly = s.weekday != null && s.start_time != null;
          // From a federation calendar (20260029): skipped, never deleted, or
          // the next read of the calendar would bring it back.
          const fromCalendar = s.feed_id != null;
          const every = weekly
            ? t(s.interval_weeks === 2 ? 'schedule.everyOther' : 'schedule.weeklyEvery',
                { day: weekdayName(s.weekday as number), time: s.start_time as string })
            : null;
          const title = s.label ?? every ?? formatKickOff(s.next_kick_off);
          const sub = [
            s.label ? every : null,
            weekly || s.label ? t('schedule.next', { when: formatKickOff(s.next_kick_off) }) : null,
            t('schedule.voteAt', { time: formatClockTime(s.opens_at) }),
          ].filter(Boolean).join(' · ');
          return (
            // Text on its own line, one main action, the rest as discreet links.
            <div key={String(s.id)} style={{ padding: '14px 16px' }}>
              <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--label)' }}>{weekly ? '🔁 ' : fromCalendar ? '🔗 ' : '📅 '}{title}</div>
              <div style={{ fontSize: 13, color: 'var(--label3)', marginTop: 2 }}>{sub}</div>
              {s.missing_since && (
                <div role="status" style={{ fontSize: 13, color: 'var(--red)', marginTop: 6, lineHeight: 1.4 }}>
                  ⚠️ {t('ical.missing', { when: formatKickOff(s.missing_since) })}
                </div>
              )}
              {canManage && (
                <>
                  {canOpenNow && (
                    <button className="btn btn-primary btn-full" style={{ marginTop: 12 }}
                      disabled={openNow.isPending} onClick={() => open(s)}>
                      {t('schedule.openNow')}
                    </button>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 20, marginTop: 8 }}>
                    {(weekly || fromCalendar) && (
                      <button style={linkStyle} disabled={skipNext.isPending} onClick={() => void skip(s)}>
                        {t('schedule.skip')}
                      </button>
                    )}
                    {!fromCalendar && (
                      <button style={linkStyle} disabled={deleteSchedule.isPending} onClick={() => void cancel(s)}>
                        {t(weekly ? 'schedule.stopSeries' : 'schedule.cancel')}
                      </button>
                    )}
                    {fromCalendar && s.missing_since && (
                      <button style={{ ...linkStyle, color: 'var(--red)' }} disabled={deleteSchedule.isPending}
                        onClick={() => void removeMissing(s)}>
                        {t('ical.missingRemove')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      {hidden > 0 && (
        <button aria-expanded={showOthers} onClick={() => setShowOthers(o => !o)} style={{
          display: 'block', margin: '-4px auto 0', padding: '8px 12px',
          background: 'none', border: 'none', cursor: 'pointer',
          fontSize: 13, color: 'var(--label3)', textDecoration: 'underline',
        }}>
          {showOthers ? t('schedule.hideOthers') : t('schedule.moreScheduled', { count: hidden })}
        </button>
      )}
    </div>
  );
}

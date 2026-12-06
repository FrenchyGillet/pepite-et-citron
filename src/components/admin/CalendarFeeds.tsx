import { useState } from 'react';
import { getLang, t } from '@/i18n';
import { track, EVENTS } from '@/utils/analytics';
import { humanizeError } from '@/utils/errors';
import { formatKickOff } from '@/utils/schedule';
import { useIcalFeeds, useUpcomingSchedules } from '@/hooks/queries';
import { useAddIcalFeed, useRemoveIcalFeed, useSyncIcalFeed } from '@/hooks/mutations';
import type { IcalFeed, IcalSyncResult, Team } from '@/types';
import type { ConfirmFn, Notify } from './shared';

interface CalendarFeedsProps {
  orgId?: string;
  teams: Team[];
  notify: Notify;
  confirm: ConfirmFn;
}

const fieldLabel = { display: 'block', fontSize: 13, color: 'var(--label3)', marginBottom: 8 } as const;
const smallLink = {
  background: 'none', border: 'none', cursor: 'pointer', padding: '6px 0',
  fontSize: 13, fontWeight: 600, color: 'var(--label2)',
} as const;

function syncMessage({ added, moved, missing }: IcalSyncResult): string {
  return added + moved + missing === 0 ? t('ical.upToDate') : t('ical.synced', { added, moved, missing });
}

/**
 * « Importer le calendrier de la fédération » (20260029), on top of
 * « Programmer »: one tap opens the link field; once followed, each calendar
 * is one row with its state. Admins only: the link holds a private token.
 */
export function CalendarFeeds({ orgId, teams, notify, confirm }: CalendarFeedsProps) {
  const { data: feeds = [] } = useIcalFeeds(orgId);
  // Matches gone from a calendar (20260030), shown in « Prochain match ».
  const { data: schedules = [] } = useUpcomingSchedules(orgId);
  const missingIn = (feed: IcalFeed) => schedules.filter(s => s.feed_id === feed.id && s.missing_since).length;
  const addFeed = useAddIcalFeed(orgId);
  const syncFeed = useSyncIcalFeed(orgId);
  const removeFeed = useRemoveIcalFeed(orgId);

  const [url, setUrl] = useState('');
  const [teamId, setTeamId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => { setOpen(false); setError(null); setUrl(''); };

  const submit = () => {
    if (!url.trim()) { setError(t('ical.urlMissing')); return; }
    setError(null);
    const team = teams.find(tm => String(tm.id) === teamId);
    addFeed.mutate({ url: url.trim(), teamId: team?.id ?? null, pepiteCount: 3, locale: getLang() }, {
      onSuccess: (result) => {
        track(EVENTS.ICAL_FEED_ADDED, { matches: result.added, lineup: !!team });
        notify(result.added > 0 ? t('ical.added', { count: result.added }) : t('ical.addedNone'));
        close();
      },
      onError: (err) => setError(humanizeError(err)),
    });
  };

  const sync = (feed: IcalFeed) => syncFeed.mutate(feed.id, {
    onSuccess: (result) => {
      track(EVENTS.ICAL_FEED_SYNCED, { changes: result.added + result.moved + result.missing });
      notify(syncMessage(result));
    },
    onError: (err) => notify(humanizeError(err)),
  });

  const remove = async (feed: IcalFeed) => {
    if (!(await confirm({
      message: t('ical.removeConfirm'), confirmLabel: t('ical.remove'), cancelLabel: t('schedule.keep'), danger: true,
    }))) return;
    removeFeed.mutate(feed.id, {
      onSuccess: () => { track(EVENTS.ICAL_FEED_REMOVED); notify(t('ical.removed')); },
      onError: (err) => notify(humanizeError(err)),
    });
  };

  return (
    <div className="group" style={{ marginBottom: 12 }}>
      {feeds.map(feed => (
        <div key={String(feed.id)} className="row" style={{ alignItems: 'flex-start' }}>
          <div className={`row-icon ${feed.last_error ? 'red' : 'green'}`} aria-hidden>📆</div>
          <div className="row-body">
            <div className="row-title" style={{ fontWeight: 600 }}>{feed.calendar_name ?? t('ical.untitled')}</div>
            {feed.last_error ? (
              <div role="status" className="row-sub" style={{ color: 'var(--red)' }}>
                {t('ical.lastError', { error: humanizeError(feed.last_error) })}
              </div>
            ) : (
              <div className="row-sub">
                {feed.last_synced_at ? t('ical.lastSync', { when: formatKickOff(feed.last_synced_at) }) : t('ical.autoSync')}
              </div>
            )}
            {missingIn(feed) > 0 && (
              <div role="status" className="row-sub" style={{ color: 'var(--red)' }}>
                {t('ical.missingCount', { count: missingIn(feed) })}
              </div>
            )}
            <div style={{ display: 'flex', gap: 18, marginTop: 4 }}>
              <button style={smallLink} disabled={syncFeed.isPending} onClick={() => sync(feed)}>
                {syncFeed.isPending && syncFeed.variables === feed.id ? t('ical.syncing') : t('ical.syncNow')}
              </button>
              <button style={{ ...smallLink, color: 'var(--label3)' }} disabled={removeFeed.isPending} onClick={() => void remove(feed)}>
                {t('ical.remove')}
              </button>
            </div>
          </div>
        </div>
      ))}

      {open ? (
        <div style={{ padding: '14px 16px', borderTop: feeds.length ? '0.5px solid var(--separator)' : undefined }}>
          <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--label)', marginBottom: 4 }}>{t('ical.cardTitle')}</p>
          <p style={{ fontSize: 13, color: 'var(--label3)', lineHeight: 1.45, marginBottom: 14 }}>{t('ical.intro')}</p>

          <label htmlFor="ical-url" style={fieldLabel}>{t('ical.urlLabel')}</label>
          <input id="ical-url" type="url" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false}
            placeholder={t('ical.urlPlaceholder')} value={url} maxLength={2000} aria-describedby="ical-where"
            onChange={e => { setUrl(e.target.value); setError(null); }} style={{ marginBottom: 6 }} />
          <p id="ical-where" style={{ fontSize: 12, color: 'var(--label3)', marginBottom: 14 }}>{t('ical.where')}</p>

          {teams.length > 0 && (
            <>
              <label htmlFor="ical-team" style={fieldLabel}>{t('schedule.present')}</label>
              <select className="field-select" id="ical-team" value={teamId ?? ''} onChange={e => setTeamId(e.target.value || null)} style={{ marginBottom: 14 }}>
                <option value="">{t('schedule.allSquad')}</option>
                {teams.map(tm => <option key={String(tm.id)} value={String(tm.id)}>{tm.name}</option>)}
              </select>
            </>
          )}

          {error && <p role="alert" style={{ fontSize: 13, color: 'var(--red)', marginBottom: 10 }}>{error}</p>}

          <button className="btn btn-primary btn-full" onClick={submit} disabled={addFeed.isPending}>
            {addFeed.isPending ? t('ical.submitting') : t('ical.submit')}
          </button>
          <button onClick={close} disabled={addFeed.isPending}
            style={{ ...smallLink, display: 'block', margin: '8px auto 0', color: 'var(--label3)', fontWeight: 500 }}>
            {t('common.cancel')}
          </button>
        </div>
      ) : (
        <button className="row" onClick={() => setOpen(true)} aria-expanded={false} style={{
          width: '100%', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', color: 'inherit',
          borderTop: feeds.length ? '0.5px solid var(--separator)' : undefined,
        }}>
          <div className="row-icon gold" aria-hidden>{feeds.length ? '＋' : '📆'}</div>
          <div className="row-body">
            <div className="row-title" style={{ fontWeight: 600 }}>{feeds.length ? t('ical.addAnother') : t('ical.cardTitle')}</div>
            {feeds.length === 0 && <div className="row-sub">{t('ical.cardSub')}</div>}
          </div>
          <span aria-hidden style={{ color: 'var(--label4)', fontSize: 20 }}>›</span>
        </button>
      )}
    </div>
  );
}

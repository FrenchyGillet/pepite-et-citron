import { useState } from 'react';
import { getLang, t } from '@/i18n';
import { track, EVENTS } from '@/utils/analytics';
import { humanizeError } from '@/utils/errors';
import { formatKickOff } from '@/utils/schedule';
import { useIcalFeeds } from '@/hooks/queries';
import { useAddIcalFeed, useRemoveIcalFeed, useSyncIcalFeed } from '@/hooks/mutations';
import type { IcalFeed, IcalSyncResult, Team } from '@/types';
import { sectionLabelStyle, type ConfirmFn, type Notify } from './shared';

interface CalendarFeedsProps {
  orgId?: string;
  teams: Team[];
  notify: Notify;
  confirm: ConfirmFn;
}

const fieldLabel = { display: 'block', fontSize: 13, color: 'var(--label3)', marginBottom: 8 } as const;
const linkStyle = {
  background: 'none', border: 'none', cursor: 'pointer', padding: '8px 4px',
  fontSize: 13, color: 'var(--label3)', textDecoration: 'underline',
} as const;

function syncMessage({ added, moved, removed }: IcalSyncResult): string {
  return added + moved + removed === 0 ? t('ical.upToDate') : t('ical.synced', { added, moved, removed });
}

/**
 * « Toute la saison d'un coup » (20260029): the team's federation calendar
 * (iCal) schedules every match, and is read again twice a day. Admins only:
 * the link holds a private token.
 */
export function CalendarFeeds({ orgId, teams, notify, confirm }: CalendarFeedsProps) {
  const { data: feeds = [] } = useIcalFeeds(orgId);
  const addFeed = useAddIcalFeed(orgId);
  const syncFeed = useSyncIcalFeed(orgId);
  const removeFeed = useRemoveIcalFeed(orgId);

  const [url, setUrl] = useState('');
  const [teamId, setTeamId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (!url.trim()) { setError(t('ical.urlMissing')); return; }
    setError(null);
    const team = teams.find(tm => String(tm.id) === teamId);
    addFeed.mutate({ url: url.trim(), teamId: team?.id ?? null, pepiteCount: 3, locale: getLang() }, {
      onSuccess: (result) => {
        track(EVENTS.ICAL_FEED_ADDED, { matches: result.added, lineup: !!team });
        notify(result.added > 0 ? t('ical.added', { count: result.added }) : t('ical.addedNone'));
        setUrl('');
        setShowForm(false);
      },
      onError: (err) => setError(humanizeError(err)),
    });
  };

  const sync = (feed: IcalFeed) => syncFeed.mutate(feed.id, {
    onSuccess: (result) => {
      track(EVENTS.ICAL_FEED_SYNCED, { changes: result.added + result.moved + result.removed });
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

  const formOpen = feeds.length === 0 || showForm;

  return (
    <div style={{ marginTop: 16 }}>
      <p style={sectionLabelStyle}>{feeds.length > 0 ? t('ical.followed') : t('ical.title')}</p>

      {feeds.length > 0 && (
        <div className="group">
          {feeds.map(feed => (
            <div key={String(feed.id)} style={{ padding: '14px 16px' }}>
              <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--label)' }}>🔗 {feed.calendar_name ?? t('ical.untitled')}</div>
              {feed.last_error ? (
                <div role="status" style={{ fontSize: 13, color: 'var(--red)', marginTop: 2 }}>
                  {t('ical.lastError', { error: humanizeError(feed.last_error) })}
                </div>
              ) : feed.last_synced_at && (
                <div style={{ fontSize: 13, color: 'var(--label3)', marginTop: 2 }}>
                  {t('ical.lastSync', { when: formatKickOff(feed.last_synced_at) })}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'center', gap: 20, marginTop: 8 }}>
                <button style={linkStyle} disabled={syncFeed.isPending} onClick={() => sync(feed)}>{t('ical.syncNow')}</button>
                <button style={linkStyle} disabled={removeFeed.isPending} onClick={() => void remove(feed)}>{t('ical.remove')}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {formOpen ? (
        <div className="group" style={{ padding: '14px 16px' }}>
          <p style={{ fontSize: 13, color: 'var(--label2)', lineHeight: 1.5, marginBottom: 14 }}>{t('ical.intro')}</p>

          <label htmlFor="ical-url" style={fieldLabel}>{t('ical.urlLabel')}</label>
          <input id="ical-url" type="url" inputMode="url" autoComplete="off" spellCheck={false}
            placeholder={t('ical.urlPlaceholder')} value={url} maxLength={2000}
            onChange={e => { setUrl(e.target.value); setError(null); }} style={{ marginBottom: 6 }} />
          <p style={{ fontSize: 12, color: 'var(--label3)', marginBottom: 14 }}>{t('ical.where')}</p>

          {teams.length > 0 && (
            <>
              <label htmlFor="ical-team" style={fieldLabel}>{t('schedule.present')}</label>
              <select className="field-select" id="ical-team" value={teamId ?? ''} onChange={e => setTeamId(e.target.value || null)} style={{ marginBottom: 14 }}>
                <option value="">{t('schedule.allSquad')}</option>
                {teams.map(tm => <option key={String(tm.id)} value={String(tm.id)}>{tm.name}</option>)}
              </select>
            </>
          )}

          {error && <p role="alert" style={{ fontSize: 12, color: 'var(--red)', marginBottom: 10 }}>{error}</p>}

          <button className="btn btn-secondary btn-full" onClick={submit} disabled={addFeed.isPending}>
            {addFeed.isPending ? t('ical.submitting') : t('ical.submit')}
          </button>
        </div>
      ) : (
        <button onClick={() => setShowForm(true)} style={{ ...linkStyle, display: 'block', margin: '0 auto' }}>
          {t('ical.addAnother')}
        </button>
      )}
    </div>
  );
}

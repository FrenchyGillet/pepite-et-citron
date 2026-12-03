import { supabaseAdmin as supabase } from './supabaseAdmin.js';
import { CalendarError, ICAL_ERRORS, fetchCalendar, type Calendar } from './ical.js';

export interface FeedRow {
  id: number;
  org_id: string;
  url: string;
}

export interface SyncCounts {
  added: number;
  moved: number;
  removed: number;
}

/** Applies a calendar already read to its feed (sync_ical_feed, 20260029). */
export async function applyCalendar(feedId: number, calendar: Calendar): Promise<SyncCounts> {
  const { data, error } = await supabase.rpc('sync_ical_feed', {
    p_feed_id: feedId, p_events: calendar.events, p_calendar_name: calendar.name,
  });
  if (error) throw new Error(`sync_ical_feed: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as Partial<SyncCounts> | null;
  return { added: row?.added ?? 0, moved: row?.moved ?? 0, removed: row?.removed ?? 0 };
}

/**
 * Reads a feed again and applies it. A calendar that suddenly holds no match
 * is not applied (a federation site having a bad day must not cancel the
 * season): the error is kept on the feed for the organiser to see.
 */
export async function syncFeed(feed: FeedRow): Promise<SyncCounts> {
  try {
    const calendar = await fetchCalendar(feed.url);
    if (calendar.events.length === 0) throw new CalendarError(ICAL_ERRORS.empty);
    return await applyCalendar(feed.id, calendar);
  } catch (err) {
    const message = err instanceof CalendarError ? err.message : 'Mise à jour impossible pour le moment.';
    if (!(err instanceof CalendarError)) console.error(`ical feed ${feed.id}:`, err);
    const { error } = await supabase.from('ical_feeds').update({ last_error: message, last_synced_at: new Date().toISOString() }).eq('id', feed.id);
    if (error) console.error('ical_feeds update:', error);
    throw err instanceof CalendarError ? err : new CalendarError(message);
  }
}

/** The cron's share: the calendars not read for 12 h (a few per run). */
export async function syncDueFeeds(limit = 5): Promise<{ synced: number; failed: number }> {
  const { data, error } = await supabase.rpc('ical_feeds_due', { p_limit: limit });
  if (error) {
    console.error('ical_feeds_due:', error);
    return { synced: 0, failed: 0 };
  }
  // In parallel: the run stays within one read's timeout (8 s).
  const results = await Promise.allSettled(((data ?? []) as FeedRow[]).map(feed => syncFeed(feed)));
  const synced = results.filter(r => r.status === 'fulfilled').length;
  return { synced, failed: results.length - synced };
}

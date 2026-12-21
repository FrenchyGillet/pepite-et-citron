/**
 * POST /api/ical-feeds
 *
 * Federation calendars (20260029): the organiser follows the team's iCal
 * link, and every match of the season is scheduled (one-off schedules,
 * 20260021). The cron reads each calendar again every 3 h, every 30 min on
 * a match day (20260030).
 *
 * Body (one of):
 *   { action: 'add',    orgId, url, teamId?, pepiteCount?, locale? }
 *       → 200 { feed, added, moved, missing }
 *   { action: 'sync',   orgId, feedId } → 200 { added, moved, missing }
 *   { action: 'remove', orgId, feedId } → 200 { removed: true }
 * Auth: Bearer <user JWT>, admin of the team (the link holds a private token).
 *
 * The calendar is read here, not in the browser: federation sites do not
 * allow cross-origin reads. A Sportlink link is saved as the address rebuilt
 * from its token (20260030).
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { supabaseAdmin as supabase } from './_lib/supabaseAdmin.js';
import { requireOrgAdmin } from './_lib/auth.js';
import { icalFeedSchema } from './_lib/validation.js';
import { CalendarError, ICAL_ERRORS, fetchCalendar, parseFeedLink } from './_lib/ical.js';
import { applyCalendar, syncFeed, type FeedRow } from './_lib/icalSync.js';
import { applyCors } from './_lib/cors.js';

/** More than this is a mistake (a pasted link list), not a league and a cup. */
const MAX_FEEDS_PER_TEAM = 5;

export const ICAL_FEED_ERRORS = {
  duplicate: 'Ce calendrier est déjà suivi.',
  tooMany:   'Maximum 5 calendriers par équipe.',
  notFound:  'Calendrier introuvable.',
  badTeam:   'Composition introuvable.',
} as const;

const FEED_COLUMNS = 'id, url, team_id, calendar_name, last_synced_at, last_error, created_at';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applyCors(req, res)) return; // the Android / iOS app is cross-origin
  if (req.method !== 'POST') return res.status(405).end();

  const parsed = icalFeedSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Requête invalide' });
  const body = parsed.data;

  const auth = await requireOrgAdmin(req, body.orgId);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

  try {
    if (body.action === 'add') {
      // A Sportlink link is rebuilt from its token (or says what is wrong with it).
      const url = parseFeedLink(body.url);
      if (!url) return res.status(400).json({ error: ICAL_ERRORS.badUrl });

      const { data: existing, error: listErr } = await supabase
        .from('ical_feeds').select('id, url').eq('org_id', body.orgId);
      if (listErr) throw listErr;
      const feeds = (existing ?? []) as Array<{ id: number; url: string }>;
      if (feeds.some(f => f.url === url)) return res.status(409).json({ error: ICAL_FEED_ERRORS.duplicate });
      if (feeds.length >= MAX_FEEDS_PER_TEAM) return res.status(409).json({ error: ICAL_FEED_ERRORS.tooMany });

      if (body.teamId != null) {
        const { data: team } = await supabase.from('teams').select('id')
          .eq('id', body.teamId).eq('org_id', body.orgId).maybeSingle();
        if (!team) return res.status(400).json({ error: ICAL_FEED_ERRORS.badTeam });
      }

      // Read it before saving anything: a wrong link is said at once.
      const calendar = await fetchCalendar(url);
      if (calendar.events.length === 0) return res.status(422).json({ error: ICAL_ERRORS.empty });

      const { data: feed, error: insertErr } = await supabase.from('ical_feeds').insert({
        org_id: body.orgId, url, team_id: body.teamId ?? null,
        pepite_count: body.pepiteCount ?? 3, locale: body.locale ?? 'fr',
        calendar_name: calendar.name,
      }).select(FEED_COLUMNS).single();
      if (insertErr || !feed) {
        if (insertErr?.code === '23505') return res.status(409).json({ error: ICAL_FEED_ERRORS.duplicate });
        throw insertErr ?? new Error('ical_feeds insert returned nothing');
      }
      const counts = await applyCalendar((feed as { id: number }).id, calendar);
      return res.status(200).json({ feed, ...counts });
    }

    const { data: feed, error: feedErr } = await supabase.from('ical_feeds').select('id, org_id, url')
      .eq('id', body.feedId).eq('org_id', body.orgId).maybeSingle();
    if (feedErr) throw feedErr;
    if (!feed) return res.status(404).json({ error: ICAL_FEED_ERRORS.notFound });

    if (body.action === 'sync') {
      const counts = await syncFeed(feed as FeedRow);
      return res.status(200).json(counts);
    }

    // Its schedules go with it (on delete cascade); votes already held stay.
    const { error: deleteErr } = await supabase.from('ical_feeds').delete().eq('id', body.feedId).eq('org_id', body.orgId);
    if (deleteErr) throw deleteErr;
    return res.status(200).json({ removed: true });
  } catch (err) {
    if (err instanceof CalendarError) return res.status(422).json({ error: err.message });
    console.error('ical-feeds:', err);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

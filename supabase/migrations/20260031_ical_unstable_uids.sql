-- ─── Federation calendars: one match per game, even when its UID changes ────
-- Builds on 20260029 (ical_feeds, sync_ical_feed) and 20260030 (missing_since).
--
-- Sportlink gives its events a new UID at every read. sync_ical_feed knew a
-- match by its UID only: each read flagged the match as gone from the
-- calendar and added a copy of it, every 30 min to 3 h.
--
--  H1  Clean-up: of the matches not opened yet that share a calendar, a title
--      and a kick-off, only one is kept (the one not flagged, else the most
--      recent). Opened matches are not touched.
--  H2  Guard: a calendar can hold only one match not opened yet per title and
--      kick-off (unique index).
--  H3  sync_ical_feed: an event with a UID it does not know first takes over
--      the match of the same calendar, not opened yet and no longer in the
--      calendar, that has the same title and kick-off; failing that, the only
--      such match with the same title, moved to the new kick-off (a match
--      put off whose UID changed). It is added only when nothing matches.
--      A match the organiser removed by hand (skip_next_occurrence: kept,
--      marked done) also takes the new UID, at the same title and kick-off
--      only, so it does not come back at the next read. Given another date,
--      it is added again: better a match to remove twice than one nobody
--      sees.
--      Same signature and result (added, moved, missing).
--
-- Deploy order: either (the /api does not change). Can be run again in full:
-- every step gives the same result the second time.

-- ── H1 ──────────────────────────────────────────────────────────────────────
delete from match_schedules ms
 using (select id,
               row_number() over (partition by feed_id, coalesce(label, ''), starts_at
                                  order by (missing_since is null) desc, id desc) as rn
          from match_schedules
         where feed_id is not null and last_opened_on is null and starts_at is not null) d
 where ms.id = d.id and d.rn > 1;

-- ── H2 ──────────────────────────────────────────────────────────────────────
create unique index if not exists match_schedules_feed_match
  on match_schedules (feed_id, coalesce(label, ''), starts_at)
  where feed_id is not null and last_opened_on is null;

-- ── H3 ──────────────────────────────────────────────────────────────────────
-- p_events: [{ "uid": text, "starts_at": timestamptz, "label": text | null }]
create or replace function sync_ical_feed(p_feed_id bigint, p_events jsonb, p_calendar_name text default null)
returns table (added integer, moved integer, missing integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  f ical_feeds%rowtype;
  n integer;
begin
  select * into f from ical_feeds where id = p_feed_id for update;
  if not found then
    raise exception 'Calendrier introuvable.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(p_events) is distinct from 'array' then
    raise exception 'Calendrier illisible.' using errcode = 'P0001';
  end if;

  -- Re-keyed, same kick-off: a match no longer known by its UID takes the UID
  -- of an unknown event with the same title and kick-off (one to one). Those
  -- removed by hand come last: they take the UID only when no other match does.
  with ev as (
    select e.uid, e.starts_at, nullif(left(btrim(e.label), 100), '') as label
      from jsonb_to_recordset(p_events) as e(uid text, starts_at timestamptz, label text)
     where e.uid is not null and char_length(e.uid) between 1 and 500 and e.starts_at > now()
  ), fresh as (
    select ev.*, row_number() over (partition by coalesce(ev.label, ''), ev.starts_at order by ev.uid) as rn
      from ev
     where not exists (select 1 from match_schedules ms where ms.feed_id = f.id and ms.source_uid = ev.uid)
  ), orphan as (
    select ms.id, ms.label, ms.starts_at,
           row_number() over (partition by coalesce(ms.label, ''), ms.starts_at
                              order by (ms.last_opened_on is null) desc, (ms.missing_since is null) desc, ms.id desc) as rn
      from match_schedules ms
     where ms.feed_id = f.id and ms.starts_at > now()
       and not exists (select 1 from ev where ev.uid = ms.source_uid)
  )
  update match_schedules ms set source_uid = fr.uid, missing_since = null
    from orphan o
    join fresh fr on coalesce(fr.label, '') = coalesce(o.label, '') and fr.starts_at = o.starts_at and fr.rn = o.rn
   where ms.id = o.id;

  -- Re-keyed and moved: the only such match with this title takes the only
  -- unknown event with this title, and its kick-off.
  with ev as (
    select e.uid, e.starts_at, nullif(left(btrim(e.label), 100), '') as label
      from jsonb_to_recordset(p_events) as e(uid text, starts_at timestamptz, label text)
     where e.uid is not null and char_length(e.uid) between 1 and 500 and e.starts_at > now()
  ), fresh as (
    select ev.*, count(*) over (partition by ev.label) as n
      from ev
     where ev.label is not null
       and not exists (select 1 from match_schedules ms where ms.feed_id = f.id and ms.source_uid = ev.uid)
  ), orphan as (
    select ms.id, ms.label, count(*) over (partition by ms.label) as n
      from match_schedules ms
     where ms.feed_id = f.id and ms.last_opened_on is null and ms.starts_at > now()
       and ms.label is not null
       and not exists (select 1 from ev where ev.uid = ms.source_uid)
  )
  update match_schedules ms
     set source_uid = fr.uid, starts_at = fr.starts_at, missing_since = null
    from orphan o
    join fresh fr on fr.label = o.label and fr.n = 1 and o.n = 1
   where ms.id = o.id
     and not exists (select 1 from match_schedules x
                      where x.feed_id = f.id and x.id <> o.id and x.last_opened_on is null
                        and x.label = fr.label and x.starts_at = fr.starts_at);
  get diagnostics n = row_count;
  moved := n;

  -- Back in the calendar: no longer missing.
  update match_schedules ms set missing_since = null
   where ms.feed_id = f.id and ms.missing_since is not null
     and exists (select 1 from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
                 where ev.uid = ms.source_uid);

  -- Moved, same UID.
  update match_schedules ms
     set starts_at = ev.starts_at, label = nullif(left(btrim(ev.label), 100), '')
    from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
   where ms.feed_id = f.id and ms.source_uid = ev.uid
     and ms.last_opened_on is null and ms.starts_at > now() and ev.starts_at > now()
     and (ms.starts_at is distinct from ev.starts_at
          or ms.label is distinct from nullif(left(btrim(ev.label), 100), ''))
     and not exists (select 1 from match_schedules x
                      where x.feed_id = f.id and x.id <> ms.id and x.last_opened_on is null
                        and coalesce(x.label, '') = coalesce(nullif(left(btrim(ev.label), 100), ''), '')
                        and x.starts_at = ev.starts_at);
  get diagnostics n = row_count;
  moved := moved + n;

  -- Gone from the calendar before kick-off: flagged, kept (20260030).
  update match_schedules ms set missing_since = now()
   where ms.feed_id = f.id and ms.last_opened_on is null and ms.starts_at > now()
     and ms.missing_since is null
     and not exists (select 1 from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
                     where ev.uid = ms.source_uid);
  get diagnostics n = row_count;
  missing := n;

  -- New: no conflict target, so the UID index and the guard (H2) both skip.
  insert into match_schedules (org_id, starts_at, timezone, label, team_id, pepite_count, locale, feed_id, source_uid)
  select distinct on (ev.uid)
         f.org_id, ev.starts_at, 'Europe/Brussels', nullif(left(btrim(ev.label), 100), ''),
         f.team_id, f.pepite_count, f.locale, f.id, ev.uid
    from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
   where ev.uid is not null and char_length(ev.uid) between 1 and 500
     and ev.starts_at > now()
  on conflict do nothing;
  get diagnostics n = row_count;
  added := n;

  update ical_feeds
     set last_synced_at = now(), last_error = null,
         calendar_name = coalesce(nullif(left(btrim(p_calendar_name), 100), ''), calendar_name)
   where id = f.id;
  return next;
end;
$$;

revoke execute on function sync_ical_feed(bigint, jsonb, text) from public, anon, authenticated;
grant  execute on function sync_ical_feed(bigint, jsonb, text) to service_role;

-- Verification (one statement): expect guard_ok and sync_ok true, duplicates_left 0.
-- select exists (select 1 from pg_indexes where indexname = 'match_schedules_feed_match') as guard_ok,
--        (select prosrc like '%removed by hand come last%' from pg_proc where proname = 'sync_ical_feed') as sync_ok,
--        (select count(*) from (select 1 from match_schedules
--                                where feed_id is not null and last_opened_on is null
--                                group by feed_id, coalesce(label, ''), starts_at having count(*) > 1) d) as duplicates_left;

insert into schema_migrations (version) values ('20260031') on conflict (version) do nothing;

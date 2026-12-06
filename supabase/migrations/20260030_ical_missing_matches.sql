-- ─── Federation calendars: matches gone from the feed, read more often ─────
-- Builds on 20260029 (ical_feeds, sync_ical_feed).
--
--  G1  match_schedules.missing_since: a match still to come that is no longer
--      in its calendar is kept and flagged, never removed on its own (a feed
--      read half-way, a federation site having a bad day). The Admin shows
--      it; the organiser removes it by hand. If it comes back in the
--      calendar, the flag goes. Left alone, its vote opens as planned.
--  G2  sync_ical_feed returns (added, moved, missing): `missing` counts the
--      matches flagged by this read (dropped and recreated: new column name).
--  G3  ical_feeds_due: a calendar is read again every 3 h, and every 30 min
--      on the day of one of its matches (a match moved the same day).
--  G4  get_upcoming_schedules also returns missing_since (dropped and
--      recreated, as in 20260029).
--
-- Deploy order: either. The deployed /api reads `removed` (now absent: 0)
-- and ignores the new column of get_upcoming_schedules; the new /api reads
-- `missing` (absent before this migration: 0).

-- ── G1 ──────────────────────────────────────────────────────────────────────
alter table match_schedules add column if not exists missing_since timestamptz;

-- ── G2 ──────────────────────────────────────────────────────────────────────
drop function if exists sync_ical_feed(bigint, jsonb, text);
-- p_events: [{ "uid": text, "starts_at": timestamptz, "label": text | null }]
create function sync_ical_feed(p_feed_id bigint, p_events jsonb, p_calendar_name text default null)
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

  -- Back in the calendar: no longer missing.
  update match_schedules ms set missing_since = null
   where ms.feed_id = f.id and ms.missing_since is not null
     and exists (select 1 from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
                 where ev.uid = ms.source_uid);

  update match_schedules ms
     set starts_at = ev.starts_at, label = nullif(left(btrim(ev.label), 100), '')
    from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
   where ms.feed_id = f.id and ms.source_uid = ev.uid
     and ms.last_opened_on is null and ms.starts_at > now() and ev.starts_at > now()
     and (ms.starts_at is distinct from ev.starts_at
          or ms.label is distinct from nullif(left(btrim(ev.label), 100), ''));
  get diagnostics n = row_count;
  moved := n;

  -- Gone from the calendar before kick-off: flagged, kept (G1).
  update match_schedules ms set missing_since = now()
   where ms.feed_id = f.id and ms.last_opened_on is null and ms.starts_at > now()
     and ms.missing_since is null
     and not exists (select 1 from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
                     where ev.uid = ms.source_uid);
  get diagnostics n = row_count;
  missing := n;

  insert into match_schedules (org_id, starts_at, timezone, label, team_id, pepite_count, locale, feed_id, source_uid)
  select distinct on (ev.uid)
         f.org_id, ev.starts_at, 'Europe/Brussels', nullif(left(btrim(ev.label), 100), ''),
         f.team_id, f.pepite_count, f.locale, f.id, ev.uid
    from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
   where ev.uid is not null and char_length(ev.uid) between 1 and 500
     and ev.starts_at > now()
  on conflict (feed_id, source_uid) where feed_id is not null do nothing;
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

-- ── G3 ──────────────────────────────────────────────────────────────────────
create or replace function ical_feeds_due(p_limit integer default 5)
returns setof ical_feeds
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select * from ical_feeds f
   where f.last_synced_at is null
      or f.last_synced_at < now() - interval '3 hours'
      or (f.last_synced_at < now() - interval '30 minutes'
          and exists (select 1 from match_schedules ms
                      where ms.feed_id = f.id and ms.last_opened_on is null
                        and (ms.starts_at at time zone ms.timezone)::date
                            = (now() at time zone ms.timezone)::date))
   order by f.last_synced_at nulls first
   limit greatest(1, least(p_limit, 20));
$$;

revoke execute on function ical_feeds_due(integer) from public, anon, authenticated;
grant  execute on function ical_feeds_due(integer) to service_role;

-- ── G4 ──────────────────────────────────────────────────────────────────────
drop function if exists get_upcoming_schedules(uuid);
create function get_upcoming_schedules(p_org_id uuid)
returns table (id bigint, label text, weekday smallint, start_time time, timezone text,
               team_id bigint, pepite_count integer, interval_weeks smallint,
               next_kick_off timestamptz, opens_at timestamptz, feed_id bigint,
               missing_since timestamptz)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  delay interval;
  s     match_schedules%rowtype;
  base  timestamp;
  day   date;
  kick  timestamptz;
begin
  select make_interval(mins => coalesce(o.vote_open_delay_minutes, 90)) into delay
    from organizations o where o.id = p_org_id;
  if delay is null then return; end if;

  for s in select * from match_schedules ms where ms.org_id = p_org_id loop
    if s.starts_at is not null then
      continue when s.last_opened_on is not null or s.starts_at + delay <= now()
        or _manual_vote_in_window(p_org_id, s.starts_at, extract(epoch from delay)::integer / 60);
      kick := s.starts_at;
    else
      -- Next match day whose vote has not opened yet.
      base := now() at time zone s.timezone;
      day  := base::date + ((s.weekday - extract(dow from base)::int + 7) % 7);
      kick := (day + s.start_time) at time zone s.timezone;
      while kick + delay <= now()
            or not _is_schedule_day(s, day)
            or (s.last_opened_on is not null and day <= s.last_opened_on)
            or _manual_vote_in_window(p_org_id, kick, extract(epoch from delay)::integer / 60) loop
        day  := day + 7;
        kick := (day + s.start_time) at time zone s.timezone;
      end loop;
    end if;
    id := s.id; label := s.label; weekday := s.weekday; start_time := s.start_time;
    timezone := s.timezone; team_id := s.team_id; pepite_count := s.pepite_count;
    interval_weeks := s.interval_weeks; feed_id := s.feed_id; missing_since := s.missing_since;
    next_kick_off := kick; opens_at := kick + delay;
    return next;
  end loop;
end;
$$;

revoke execute on function get_upcoming_schedules(uuid) from public;
grant  execute on function get_upcoming_schedules(uuid) to anon, authenticated;

-- Verification (one statement): expect column_ok, sync_returns_missing and
-- upcoming_returns_missing all true.
-- select exists (select 1 from information_schema.columns where table_name = 'match_schedules'
--          and column_name = 'missing_since') as column_ok,
--        (select pg_get_function_result(oid) like '%missing integer%' from pg_proc
--          where proname = 'sync_ical_feed') as sync_returns_missing,
--        (select pg_get_function_result(oid) like '%missing_since%' from pg_proc
--          where proname = 'get_upcoming_schedules') as upcoming_returns_missing;

insert into schema_migrations (version) values ('20260030') on conflict (version) do nothing;

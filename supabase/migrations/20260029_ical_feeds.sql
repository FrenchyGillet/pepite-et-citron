-- ─── Federation calendars (iCal) ────────────────────────────────────────────
-- The organiser pastes the team's iCal link (Sportlink « Agenda », a
-- federation, a club site): every match of the season becomes a one-off
-- scheduled match (20260021), and the calendar is read again every day, so a
-- match the federation moves or cancels follows on its own.
--
--  F1  ical_feeds: one row per calendar (a team can follow several: league,
--      cup). The link holds a private token: only admins read it. Rows are
--      written by /api/ical-feeds and the cron (service role): no insert or
--      update policy.
--  F2  match_schedules.feed_id / source_uid: the calendar and the event (UID)
--      a scheduled match comes from. Removing the calendar removes its
--      schedules (the votes already held stay, schedule_id set null).
--  F3  sync_ical_feed(feed, events, name): service role only. Applies the
--      events read from the calendar, for kick-offs still to come:
--        - a new event becomes a one-off schedule;
--        - an event whose time or title changed moves its schedule;
--        - a schedule whose event is gone (or cancelled) is removed;
--      never touching a schedule already opened or skipped (last_opened_on):
--      « Pas de match ce jour-là » stays even if the calendar keeps the match.
--  F4  ical_feeds_due(limit): the calendars not read for 12 h, for the cron.
--  F5  skip_next_occurrence now also takes a one-off schedule: « Pas de match
--      ce jour-là » on a calendar match (deleting it would bring it back at
--      the next read).
--  F6  get_upcoming_schedules also returns feed_id (dropped and recreated).
--
-- Deploy order: this migration first, then the front and /api/ical-feeds.
-- The deployed front ignores the new column of get_upcoming_schedules.

-- ── F1 ──────────────────────────────────────────────────────────────────────
create table if not exists ical_feeds (
  id             bigint generated always as identity primary key,
  org_id         uuid not null references organizations(id) on delete cascade,
  url            text not null check (char_length(url) between 10 and 2000),
  team_id        bigint references teams(id) on delete set null,
  pepite_count   integer not null default 3 check (pepite_count in (2, 3)),
  locale         text not null default 'fr' check (locale in ('fr', 'en', 'nl')),
  calendar_name  text check (calendar_name is null or char_length(calendar_name) <= 100),
  last_synced_at timestamptz,
  last_error     text check (last_error is null or char_length(last_error) <= 200),
  created_at     timestamptz not null default now(),
  unique (org_id, url)
);

alter table ical_feeds enable row level security;

drop policy if exists "ical_feeds_select" on ical_feeds;
create policy "ical_feeds_select" on ical_feeds
  for select using (is_org_admin(org_id));

-- ── F2 ──────────────────────────────────────────────────────────────────────
alter table match_schedules add column if not exists feed_id bigint references ical_feeds(id) on delete cascade;
alter table match_schedules add column if not exists source_uid text;
alter table match_schedules drop constraint if exists match_schedules_source_uid_check;
alter table match_schedules add constraint match_schedules_source_uid_check
  check (source_uid is null or char_length(source_uid) between 1 and 500);
create unique index if not exists match_schedules_feed_event
  on match_schedules (feed_id, source_uid) where feed_id is not null;

-- ── F3 ──────────────────────────────────────────────────────────────────────
-- p_events: [{ "uid": text, "starts_at": timestamptz, "label": text | null }]
create or replace function sync_ical_feed(p_feed_id bigint, p_events jsonb, p_calendar_name text default null)
returns table (added integer, moved integer, removed integer)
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

  update match_schedules ms
     set starts_at = ev.starts_at, label = nullif(left(btrim(ev.label), 100), '')
    from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
   where ms.feed_id = f.id and ms.source_uid = ev.uid
     and ms.last_opened_on is null and ms.starts_at > now() and ev.starts_at > now()
     and (ms.starts_at is distinct from ev.starts_at
          or ms.label is distinct from nullif(left(btrim(ev.label), 100), ''));
  get diagnostics n = row_count;
  moved := n;

  delete from match_schedules ms
   where ms.feed_id = f.id and ms.last_opened_on is null and ms.starts_at > now()
     and not exists (select 1 from jsonb_to_recordset(p_events) as ev(uid text, starts_at timestamptz, label text)
                      where ev.uid = ms.source_uid);
  get diagnostics n = row_count;
  removed := n;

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

-- ── F4 ──────────────────────────────────────────────────────────────────────
create or replace function ical_feeds_due(p_limit integer default 5)
returns setof ical_feeds
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select * from ical_feeds
   where last_synced_at is null or last_synced_at < now() - interval '12 hours'
   order by last_synced_at nulls first
   limit greatest(1, least(p_limit, 20));
$$;

revoke execute on function ical_feeds_due(integer) from public, anon, authenticated;
grant  execute on function ical_feeds_due(integer) to service_role;

-- ── F5 ──────────────────────────────────────────────────────────────────────
create or replace function skip_next_occurrence(p_schedule_id bigint)
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  s    match_schedules%rowtype;
  kick timestamptz;
begin
  select * into s from match_schedules ms where ms.id = p_schedule_id for update;
  if not found then
    raise exception 'Match programmé introuvable.' using errcode = 'P0002';
  end if;
  if not can_run_matches(s.org_id) then
    raise exception 'Réservé aux administrateurs et capitaines' using errcode = '42501';
  end if;
  if s.starts_at is not null then
    -- A one-off: done, kept so that its calendar does not bring it back.
    if s.last_opened_on is not null then
      raise exception 'Match programmé introuvable.' using errcode = 'P0002';
    end if;
    update match_schedules set last_opened_on = (s.starts_at at time zone s.timezone)::date where id = s.id;
    return null;
  end if;
  select u.next_kick_off into kick from get_upcoming_schedules(s.org_id) u where u.id = s.id;
  if kick is null then
    raise exception 'Match programmé introuvable.' using errcode = 'P0002';
  end if;

  update match_schedules set last_opened_on = (kick at time zone s.timezone)::date where id = s.id;
  select u.next_kick_off into kick from get_upcoming_schedules(s.org_id) u where u.id = s.id;
  return kick;
end;
$$;

revoke execute on function skip_next_occurrence(bigint) from public, anon;
grant  execute on function skip_next_occurrence(bigint) to authenticated;

-- ── F6 ──────────────────────────────────────────────────────────────────────
drop function if exists get_upcoming_schedules(uuid);
create function get_upcoming_schedules(p_org_id uuid)
returns table (id bigint, label text, weekday smallint, start_time time, timezone text,
               team_id bigint, pepite_count integer, interval_weeks smallint,
               next_kick_off timestamptz, opens_at timestamptz, feed_id bigint)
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
    interval_weeks := s.interval_weeks; feed_id := s.feed_id;
    next_kick_off := kick; opens_at := kick + delay;
    return next;
  end loop;
end;
$$;

revoke execute on function get_upcoming_schedules(uuid) from public;
grant  execute on function get_upcoming_schedules(uuid) to anon, authenticated;

-- Verification (one statement): expect table_ok, columns = 2, functions = 4.
-- select to_regclass('public.ical_feeds') is not null as table_ok,
--        (select count(*) from information_schema.columns where table_name = 'match_schedules'
--           and column_name in ('feed_id', 'source_uid')) as columns,
--        (select count(*) from pg_proc where proname in ('sync_ical_feed', 'ical_feeds_due',
--           'skip_next_occurrence', 'get_upcoming_schedules')) as functions;

insert into schema_migrations (version) values ('20260029') on conflict (version) do nothing;

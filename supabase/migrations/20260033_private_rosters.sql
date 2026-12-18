-- ─── Private rosters: players and matches readable by team members only ─────
--
-- DEPLOY ORDER: the frontend FIRST, then this migration.
--   1. Deploy the frontend that calls get_vote_screen (it falls back to the
--      old direct reads of players / matches while the function is missing).
--   2. Apply this migration.
--   Applied before that frontend is live, link voters (?org= and ?guest=) see
--   an empty roster and no match: the old frontend reads the tables directly.
--   The front needs no second deploy afterwards.
--
-- Builds on 20260014 (organizations members-only, get_org_public) and
-- 20260015 / 20260019 (anonymous ballots, get_match_votes).
--
--  P1  players_select and matches_select were `using (true)` (created outside
--      the repo, kept on purpose by 20260011 and 20260014 for the anonymous
--      vote screen). Anyone holding the public anon key could list every
--      team's first names, nicknames, avatars and user_id, some of them
--      minors', and every match. SELECT is now `is_org_member(org_id)`.
--      Any other permissive SELECT policy left at `true` on these two tables
--      is dropped as well (it would OR the new one back to public), and anon
--      loses the SELECT privilege: it is never a member.
--  P2  get_vote_screen(p_slug, p_guest_token): what a link voter needs, and
--      nothing more. Authorised like get_match_votes: the team link (slug) or
--      a guest link (token, used or not, for its own match only).
--        org      id, name (+ slug, plan for a team link; a guest link does
--                 not give away the team link)
--        players  id, name, nickname, avatar_emoji, avatar_color, archived_at
--                 (never user_id, avatar_url, org_id)
--        matches  team link: the open / counting votes, and the latest closed
--                 one (its results); guest link: its match only. Columns the
--                 vote and results screens read (no notified_at, no ical data).
--      Returns null when neither key matches.
--  P3  Realtime respects RLS: link voters no longer receive the matches
--      events. The frontend polls get_vote_screen for them instead (members
--      keep Realtime).
--
-- Not changed: votes stay readable through the RPCs only (20260008);
-- get_org_public, get_match_votes, has_voted, submit_vote are unchanged.
--
-- Can be run again in full.

-- ── P2: the vote screen of a link voter ─────────────────────────────────────
create or replace function get_vote_screen(p_slug text default null, p_guest_token text default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = public, pg_temp
as $$
declare
  v_org      organizations%rowtype;
  v_match_id bigint;
  v_by_guest boolean := nullif(trim(p_guest_token), '') is not null;
  v_players  jsonb;
  v_matches  jsonb;
  -- The match columns the vote and results screens read.
  c_match_keys constant text[] := array[
    'id', 'org_id', 'label', 'is_open', 'phase', 'present_ids', 'reveal_order',
    'revealed_count', 'season', 'team_id', 'created_at', 'tiebreakers',
    'pepite_count', 'vote_deadline', 'vote_count', 'schedule_id', 'manual_result'];
begin
  if v_by_guest then
    select g.match_id into v_match_id from guest_tokens g where g.token = p_guest_token;
    select o.* into v_org
    from   matches m join organizations o on o.id = m.org_id
    where  m.id = v_match_id;
  elsif nullif(trim(p_slug), '') is not null then
    select o.* into v_org from organizations o where o.slug = p_slug;
  end if;

  if v_org.id is null then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'name', p.name, 'nickname', p.nickname,
           'avatar_emoji', p.avatar_emoji, 'avatar_color', p.avatar_color,
           'archived_at', p.archived_at)
         order by p.name), '[]'::jsonb)
  into   v_players
  from   players p
  where  p.org_id = v_org.id;

  select coalesce(jsonb_agg(
           (select jsonb_object_agg(e.key, e.value)
            from   jsonb_each(to_jsonb(m)) e
            where  e.key = any(c_match_keys))
         order by m.created_at desc), '[]'::jsonb)
  into   v_matches
  from   matches m
  where  m.org_id = v_org.id
    and  (case
            when v_by_guest then m.id = v_match_id
            else m.is_open or m.phase = 'counting'
                 or m.id = (select l.id from matches l
                            where  l.org_id = v_org.id and l.phase = 'closed'
                            order  by l.created_at desc limit 1)
          end);

  return jsonb_build_object(
    'org', case when v_by_guest
                then jsonb_build_object('id', v_org.id, 'name', v_org.name)
                else jsonb_build_object('id', v_org.id, 'name', v_org.name,
                                        'slug', v_org.slug, 'plan', v_org.plan)
           end,
    'players', v_players,
    'matches', v_matches);
end;
$$;

revoke execute on function get_vote_screen(text, text) from public, anon;
grant  execute on function get_vote_screen(text, text) to anon, authenticated;

-- ── P1: members only ────────────────────────────────────────────────────────
alter table players enable row level security;
alter table matches enable row level security;

do $$
declare
  p record;
begin
  -- Permissive SELECT (or ALL) policies open to everyone, whatever their name.
  for p in
    select tablename, policyname from pg_policies
    where  schemaname = 'public' and tablename in ('players', 'matches')
      and  permissive = 'PERMISSIVE' and cmd in ('SELECT', 'ALL')
      and  coalesce(trim(qual), 'true') in ('true', '(true)')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end;
$$;

drop policy if exists players_select on players;
create policy players_select on players
  for select
  using (is_org_member(org_id));

drop policy if exists matches_select on matches;
create policy matches_select on matches
  for select
  using (is_org_member(org_id));

revoke select on players from anon;
revoke select on matches from anon;

-- Verification (one statement): expect rpc_ok true, open_policies 0,
-- anon_select false, players_policy and matches_policy 'is_org_member(org_id)'.
-- select exists (select 1 from pg_proc where proname = 'get_vote_screen' and prosecdef) as rpc_ok,
--        (select count(*) from pg_policies
--          where schemaname = 'public' and tablename in ('players', 'matches')
--            and cmd in ('SELECT', 'ALL') and coalesce(trim(qual), 'true') in ('true', '(true)')) as open_policies,
--        has_table_privilege('anon', 'public.players', 'select')
--          or has_table_privilege('anon', 'public.matches', 'select') as anon_select,
--        (select qual from pg_policies where tablename = 'players' and policyname = 'players_select') as players_policy,
--        (select qual from pg_policies where tablename = 'matches' and policyname = 'matches_select') as matches_policy;

insert into schema_migrations (version) values ('20260033') on conflict (version) do nothing;

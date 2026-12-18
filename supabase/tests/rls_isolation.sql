-- ─── RLS isolation checks (after 20260033_private_rosters) ──────────────────
--
-- Run the whole file in the Supabase SQL Editor (as postgres). It changes
-- nothing: every check runs inside a sub-transaction that is rolled back, and
-- the helper lives in pg_temp (gone with the session).
--
-- The editor shows the last statement only: one row per check, `ok` must be
-- true everywhere. Expected values separated by | are alternatives (an empty
-- result or a permission error both mean "refused").
--
-- It plays two real identities taken from the data, without changing them:
--   A  a user who is a member of team X
--   B  a team A is not in, that has players and matches
-- and the anonymous visitor (anon key, no account).
-- Without such a pair (a single team in the base), one row says so.

-- ── Helper: run p_sql as p_role / p_uid, roll it back, return its scalar ───
create or replace function pg_temp.rls_try(p_role text, p_uid uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v_out text;
begin
  begin
    perform set_config('request.jwt.claims',
      json_build_object('sub', p_uid, 'role', p_role)::text, true);
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('role', p_role, true);
    execute p_sql into v_out;
    raise exception using errcode = 'P0001', message = 'rls_try_rollback';
  exception when others then
    if sqlerrm = 'rls_try_rollback' then
      return coalesce(v_out, 'null');
    end if;
    return 'error:' || sqlstate;
  end;
end;
$$;

-- ── The checks (one statement) ──────────────────────────────────────────────
with ctx as (
  select a.user_id as a_uid, a.org_id as x_org, b.id as b_org, b.slug as b_slug,
         (select count(*) from players p where p.org_id = a.org_id)                  as x_players,
         (select count(*) from players p where p.org_id = b.id)                      as b_players,
         (select p.id from players p where p.org_id = b.id order by p.id limit 1)    as b_player,
         (select m.id from matches m where m.org_id = b.id
           order by m.created_at desc limit 1)                                       as b_match
  from   org_members a
  join   lateral (
           select o.id, o.slug from organizations o
           where  not exists (select 1 from org_members x where x.org_id = o.id and x.user_id = a.user_id)
             and  exists (select 1 from players p where p.org_id = o.id)
             and  exists (select 1 from matches m where m.org_id = o.id)
           limit 1) b on true
  limit 1
),
checks(n, name, expected, actual) as (
  -- Positive control: impersonation works (A sees their own team).
  select 1, 'A reads the players of their own team', x_players::text,
         pg_temp.rls_try('authenticated', a_uid, format('select count(*) from players where org_id = %L', x_org)) from ctx
  -- A cannot read team B.
  union all select 2, 'A cannot list B players', '0',
         pg_temp.rls_try('authenticated', a_uid, format('select count(*) from players where org_id = %L', b_org)) from ctx
  union all select 3, 'A cannot list B matches', '0',
         pg_temp.rls_try('authenticated', a_uid, format('select count(*) from matches where org_id = %L', b_org)) from ctx
  union all select 4, 'A cannot read B votes', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format('select count(*) from votes where match_id = %L', b_match)) from ctx
  union all select 5, 'A sees no player outside their teams', '0',
         pg_temp.rls_try('authenticated', a_uid, 'select count(*) from players p where not is_org_member(p.org_id)') from ctx
  union all select 6, 'A gets no B ballot from get_match_votes (no slug)', '0',
         pg_temp.rls_try('authenticated', a_uid, format('select count(*) from get_match_votes(%L, null)', b_match)) from ctx
  union all select 7, 'A gets no B ballot from get_all_votes', '0',
         pg_temp.rls_try('authenticated', a_uid, format('select count(*) from get_all_votes(%L)', b_org)) from ctx
  -- A cannot write team B.
  union all select 8, 'A cannot rename a B player', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with u as (update players set name = name where id = %L returning 1) select count(*) from u', b_player)) from ctx
  union all select 9, 'A cannot claim a B player (user_id)', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with u as (update players set user_id = %L where id = %L returning 1) select count(*) from u', a_uid, b_player)) from ctx
  union all select 10, 'A cannot delete a B player', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with d as (delete from players where id = %L returning 1) select count(*) from d', b_player)) from ctx
  union all select 11, 'A cannot add a player to B', 'error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with i as (insert into players (name, org_id) values (%L, %L) returning 1) select count(*) from i', 'rls-test', b_org)) from ctx
  union all select 12, 'A cannot change a B match', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with u as (update matches set label = label where id = %L returning 1) select count(*) from u', b_match)) from ctx
  union all select 13, 'A cannot delete a B match', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with d as (delete from matches where id = %L returning 1) select count(*) from d', b_match)) from ctx
  union all select 14, 'A cannot open a match in B', 'error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with i as (insert into matches (label, present_ids, is_open, phase, org_id) values (%L, %L, true, %L, %L) returning 1) select count(*) from i',
           'rls-test', '{}', 'voting', b_org)) from ctx
  union all select 15, 'A cannot insert a vote in B', 'error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with i as (insert into votes (match_id, voter_name) values (%L, %L) returning 1) select count(*) from i', b_match, 'rls-test')) from ctx
  union all select 16, 'A cannot change B votes', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with u as (update votes set voter_name = voter_name where match_id = %L returning 1) select count(*) from u', b_match)) from ctx
  union all select 17, 'A cannot delete B votes', '0|error:42501',
         pg_temp.rls_try('authenticated', a_uid, format(
           'with d as (delete from votes where match_id = %L returning 1) select count(*) from d', b_match)) from ctx
  -- Anonymous visitor (anon key): nothing without a link.
  union all select 20, 'anon cannot list players', '0|error:42501',
         pg_temp.rls_try('anon', null, 'select count(*) from players') from ctx
  union all select 21, 'anon cannot list matches', '0|error:42501',
         pg_temp.rls_try('anon', null, 'select count(*) from matches') from ctx
  union all select 22, 'anon cannot list votes', '0|error:42501',
         pg_temp.rls_try('anon', null, 'select count(*) from votes') from ctx
  union all select 23, 'anon cannot add a player', 'error:42501',
         pg_temp.rls_try('anon', null, format(
           'with i as (insert into players (name, org_id) values (%L, %L) returning 1) select count(*) from i', 'rls-test', b_org)) from ctx
  union all select 24, 'anon: get_vote_screen without a link gives nothing', 'true',
         pg_temp.rls_try('anon', null, 'select get_vote_screen(null, null) is null') from ctx
  union all select 25, 'anon: get_vote_screen with an unknown slug gives nothing', 'true',
         pg_temp.rls_try('anon', null, 'select get_vote_screen(''rls-no-such-team-' || md5(random()::text) || ''', null) is null') from ctx
  union all select 26, 'anon: get_vote_screen with an unknown guest token gives nothing', 'true',
         pg_temp.rls_try('anon', null, 'select get_vote_screen(null, ''rls-no-such-token'') is null') from ctx
  -- With the team link: the roster, never the accounts.
  union all select 27, 'anon with the B link gets the B roster', b_players::text,
         pg_temp.rls_try('anon', null, format(
           'select jsonb_array_length(get_vote_screen(%L, null) -> %L)', b_slug, 'players')) from ctx
  union all select 28, 'the B link roster has no user_id, avatar_url or org_id', '0',
         pg_temp.rls_try('anon', null, format(
           'select count(*) from jsonb_array_elements(get_vote_screen(%L, null) -> %L) p
             where p ?| array[%L, %L, %L]', b_slug, 'players', 'user_id', 'avatar_url', 'org_id')) from ctx
  union all select 29, 'the B link shows only B matches', '0',
         pg_temp.rls_try('anon', null, format(
           'select count(*) from jsonb_array_elements(get_vote_screen(%L, null) -> %L) m
             where m ->> %L is distinct from %L', b_slug, 'matches', 'org_id', b_org)) from ctx
)
select n, name, expected, actual, actual = any(string_to_array(expected, '|')) as ok
from   checks
union all
select 0, 'fixture: a user and a team they are not in (with players and matches)', 'found',
       'missing: needs two teams', false
where  not exists (select 1 from ctx)
order  by n;

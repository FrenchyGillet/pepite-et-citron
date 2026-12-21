-- ─── Native push notifications (Android / iOS app) ──────────────────────────
-- The store app cannot use Web Push (no service worker in the WebView): it
-- registers a Firebase Cloud Messaging token instead. Same table, one row per
-- (user, org, device), told apart by `kind`:
--   webpush  endpoint = push service URL, p256dh + auth set (unchanged)
--   fcm      endpoint = 'fcm:' || FCM registration token, no keys
--
-- Additive only: the deployed front and api/ keep working before and after.
-- DEPLOY ORDER: this migration first, then the front + api/ that send FCM.

alter table push_subscriptions
  add column if not exists kind text not null default 'webpush';

alter table push_subscriptions drop constraint if exists push_subscriptions_kind_check;
alter table push_subscriptions add constraint push_subscriptions_kind_check
  check (kind in ('webpush', 'fcm'));

alter table push_subscriptions alter column p256dh drop not null;
alter table push_subscriptions alter column auth   drop not null;

-- A Web Push row must keep its keys; an FCM row has none and its endpoint
-- carries the token.
alter table push_subscriptions drop constraint if exists push_subscriptions_keys_check;
alter table push_subscriptions add constraint push_subscriptions_keys_check
  check (
    (kind = 'webpush' and p256dh is not null and auth is not null)
    or (kind = 'fcm' and endpoint like 'fcm:%')
  );

-- RLS unchanged: "Users manage their own push subscriptions" (auth.uid() = user_id).

-- Check (one statement): expect kind_column = 1, fcm_rows = 0 right after.
-- select (select count(*) from information_schema.columns
--          where table_name = 'push_subscriptions' and column_name = 'kind') as kind_column,
--        (select count(*) from push_subscriptions where kind = 'fcm') as fcm_rows;

insert into schema_migrations (version) values ('20260032') on conflict (version) do nothing;

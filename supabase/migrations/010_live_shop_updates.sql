-- ============================================================================
-- KIVU 010 — A payment shows at once on every open device (owner's request, December 2026)
--
-- When a shop pays (MoMo confirmed by kivu_confirm_momo_payment, or a bank transfer confirmed by
-- Platinum Tech with duka_confirm_subscription_payment), or its plan changes, the shops row
-- changes. Adding that table to Supabase Realtime lets every open Kivu app (owner and staff,
-- phone or computer) hear about it and unlock straight away, without a refresh.
--
-- Realtime only sends a change to someone who could read that row under the table's rules (RLS
-- "shops member read": people of that shop, and its owner), so no shop hears about another.
-- The app also re-checks when it is reopened, when it comes back online, and every 15 seconds
-- while locked (60 seconds otherwise), so this is the fast path, not the only one.
--
-- Changes no data. Safe to run again. To undo:
--   alter publication supabase_realtime drop table public.shops;
-- ============================================================================

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'shops'
  ) then
    alter publication supabase_realtime add table public.shops;
  end if;
end $$;

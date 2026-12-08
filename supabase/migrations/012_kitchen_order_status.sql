-- ============================================================================
-- KIVU 012 — Kitchen order status: seen, ready, served (owner's request, December 2026)
--
-- An order item now moves Sent → Seen → Ready → Served, and every step records who did it and when:
--   * the kitchen / bar confirms it has seen a new order  (hospitality_mark_seen)
--   * the kitchen / bar says it is ready to take to the table  (hospitality_mark_ready)
--   * the waiter marks it served once it is on the table  (hospitality_mark_served, waiters may now do it)
-- hospitality_tab_items joins Supabase Realtime, so the kitchen hears about a new order and the waiter
-- hears that it is ready the moment it happens. Realtime applies the same read rule (RLS) as the app,
-- so a device only hears about its own shop.
--
-- Nothing is deleted. Existing items keep their sent / served times; seen and ready start empty.
-- Undo (at the bottom) puts back the old hospitality_mark_served.
-- ============================================================================

alter table public.hospitality_tab_items add column if not exists seen_at timestamptz;
alter table public.hospitality_tab_items add column if not exists seen_by uuid;
alter table public.hospitality_tab_items add column if not exists seen_by_name text;
alter table public.hospitality_tab_items add column if not exists ready_at timestamptz;
alter table public.hospitality_tab_items add column if not exists ready_by uuid;
alter table public.hospitality_tab_items add column if not exists ready_by_name text;
alter table public.hospitality_tab_items add column if not exists served_by uuid;
alter table public.hospitality_tab_items add column if not exists served_by_name text;

-- The kitchen / bar confirms it has seen these orders. Returns how many changed.
create or replace function public.hospitality_mark_seen(p_item_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_shop uuid := public.current_shop_id(); v_n integer;
begin
  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.hospitality_access_allowed() then raise exception 'Hospitality requires an active Kivu Business plan or higher'; end if;
  if public.current_role() not in ('owner','manager','cashier','kitchen') then
    raise exception 'Only kitchen/bar prep, cashier, manager or owner can confirm orders';
  end if;
  update public.hospitality_tab_items i
     set seen_at = now(), seen_by = auth.uid(), seen_by_name = public.current_full_name()
   where i.id = any(p_item_ids) and i.shop_id = v_shop
     and i.sent_at is not null and i.seen_at is null and i.served_at is null
     and exists(select 1 from public.hospitality_tabs t where t.id = i.tab_id and t.shop_id = v_shop and t.status = 'open');
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- The kitchen / bar says these orders are ready to take to the table. Marks them seen too if that
-- step was skipped. Returns how many changed.
create or replace function public.hospitality_mark_ready(p_item_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_shop uuid := public.current_shop_id(); v_n integer;
begin
  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.hospitality_access_allowed() then raise exception 'Hospitality requires an active Kivu Business plan or higher'; end if;
  if public.current_role() not in ('owner','manager','cashier','kitchen') then
    raise exception 'Only kitchen/bar prep, cashier, manager or owner can mark orders ready';
  end if;
  update public.hospitality_tab_items i
     set ready_at = now(), ready_by = auth.uid(), ready_by_name = public.current_full_name(),
         seen_at = coalesce(i.seen_at, now()), seen_by = coalesce(i.seen_by, auth.uid()),
         seen_by_name = coalesce(i.seen_by_name, public.current_full_name())
   where i.id = any(p_item_ids) and i.shop_id = v_shop
     and i.sent_at is not null and i.ready_at is null and i.served_at is null
     and exists(select 1 from public.hospitality_tabs t where t.id = i.tab_id and t.shop_id = v_shop and t.status = 'open');
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Served: waiters may now mark it (they carry the order to the table), and who served it is kept.
create or replace function public.hospitality_mark_served(p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.hospitality_access_allowed() then raise exception 'Hospitality requires an active Kivu Business plan or higher'; end if;
  if public.current_role() not in ('owner','manager','cashier','kitchen','waiter') then
    raise exception 'Only waiters, kitchen/bar prep, cashier, manager or owner can mark an order served';
  end if;
  update public.hospitality_tab_items i
     set served_at = now(), served_by = auth.uid(), served_by_name = public.current_full_name()
   where i.id = p_item_id and i.shop_id = public.current_shop_id()
     and i.sent_at is not null and i.served_at is null
     and exists(select 1 from public.hospitality_tabs t where t.id = i.tab_id and t.shop_id = i.shop_id and t.status = 'open');
  if not found then raise exception 'Pending order item not found'; end if;
end $$;

revoke all on function public.hospitality_mark_seen(uuid[]) from public, anon;
revoke all on function public.hospitality_mark_ready(uuid[]) from public, anon;
revoke all on function public.hospitality_mark_served(uuid) from public, anon;
grant execute on function public.hospitality_mark_seen(uuid[]) to authenticated;
grant execute on function public.hospitality_mark_ready(uuid[]) to authenticated;
grant execute on function public.hospitality_mark_served(uuid) to authenticated;

-- Live updates for orders (the shops table joined in 010).
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'hospitality_tab_items') then
    alter publication supabase_realtime add table public.hospitality_tab_items;
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- Undo (run by hand only if needed; nothing above deletes data):
--   alter publication supabase_realtime drop table public.hospitality_tab_items;
--   drop function if exists public.hospitality_mark_seen(uuid[]);
--   drop function if exists public.hospitality_mark_ready(uuid[]);
--   then restore hospitality_mark_served from the backup taken before 012.
--   The new columns can stay; the app ignores them without this migration.
-- ----------------------------------------------------------------------------

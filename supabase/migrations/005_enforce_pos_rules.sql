-- ============================================================================
-- KIVU 005 — Enforce the stock and cash rules in the database
-- Run ONLY AFTER 004 has been run AND the new app (v6) is live on main.
-- The old app writes products and shifts directly; this file makes the database refuse that,
-- so running it while the old app is still in use would break product creation and shifts there.
-- Safe to run again. To undo, drop the three triggers at the bottom of each section.
--
--   1. A product cannot be created with stock, and the app cannot change a product's quantity
--      directly: stock changes only through the recorded-movement functions
--      (sales, receive_stock, request_or_adjust_stock, voids, returns …).
--   2. Shifts can only be opened through kivu_open_shift().
--   3. A cashier cannot record a sale outside an open cash shift (when the plan has shifts).
--
-- All three check current_user: requests from the app run as "authenticated", while the Kivu
-- database functions (security definer) run as their owner, so they are not affected.
-- These trigger functions must NOT be security definer.
-- ============================================================================

-- 1. Product quantities only change through a recorded movement ---------------
create or replace function public.kivu_guard_product_qty()
returns trigger
language plpgsql
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' and coalesce(new.qty, 0) <> 0 then
      raise exception 'New products start with 0 in stock. Record the opening stock as a stock movement.';
    end if;
    if tg_op = 'UPDATE' and new.qty is distinct from old.qty then
      raise exception 'Stock can only change through a recorded movement (delivery, adjustment, sale or return).';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists kivu_guard_product_qty on public.products;
create trigger kivu_guard_product_qty before insert or update on public.products for each row execute function public.kivu_guard_product_qty();

-- 2. Shifts are opened only by kivu_open_shift() --------------------------------
create or replace function public.kivu_guard_shift_insert()
returns trigger
language plpgsql
as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'Open a shift from the Cash shifts page (kivu_open_shift).';
  end if;
  return new;
end;
$$;
drop trigger if exists kivu_guard_shift_insert on public.shifts;
create trigger kivu_guard_shift_insert before insert on public.shifts for each row execute function public.kivu_guard_shift_insert();

-- 3. Cashiers sell inside an open shift ----------------------------------------
-- Applies when the shop's plan includes shifts and the platform has not switched shifts off.
-- Checks the seller's open shift directly (not new.shift_id), so it does not depend on when the
-- sale functions fill in shift_id.
create or replace function public.kivu_guard_cashier_shift()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.current_role() = 'cashier'
     and not exists (select 1 from public.shifts s where s.shop_id = new.shop_id and s.user_id = auth.uid() and s.status = 'open')
     and public.plan_allows('business')
     and not exists (select 1 from public.shop_feature_flags f where f.shop_id = new.shop_id and f.feature_key = 'shifts' and f.enabled = false)
  then
    raise exception 'Open your cash shift before selling, so the sale counts toward your drawer.';
  end if;
  return new;
end;
$$;
drop trigger if exists kivu_guard_cashier_shift on public.sales;
create trigger kivu_guard_cashier_shift before insert on public.sales for each row execute function public.kivu_guard_cashier_shift();

-- ============================================================================
-- KIVU 008 — Clear differences between the plans (owner's decision, December 2026)
--
--   Kivu Business (5,000)  point of sale, stock, expenses, cash shifts, tables;
--                          up to 3 staff accounts; sales history of the last 30 days.
--   Kivu Control (10,000)  + up to 10 staff accounts, suppliers / purchases / supplier debts,
--                          approvals, audit log, returns and refunds, profit reports, full history.
--   Kivu Pro (20,000)      + unlimited staff accounts, Ask for features (007), priority support.
--
-- What this file makes the database enforce (the app shows the same rules):
--   1. Staff accounts per plan: a new invite, a new staff member or re-enabling one is refused
--      once the shop has its plan's number of staff (active staff + unused invites).
--   2. Suppliers, purchases and supplier debts need Kivu Control (was Business).
--   3. Returns and refunds need Kivu Control.
--   4. Below Kivu Control, sales older than 31 days are not readable. Nothing is deleted: the
--      full history shows again as soon as the shop moves to Kivu Control or Pro.
-- Profit reports and CSV exports are hidden in the app below Kivu Control; the cost of each sale
-- stays readable to the owner, because the app needs it for the stock value on every plan.
--
-- Needs 004. Safe to run again. No shop was over its staff limit when this was written, and no
-- Business shop had suppliers or returns. To undo, run the "undo" block at the bottom.
-- ============================================================================

-- 1. Staff accounts per plan ---------------------------------------------------
create or replace function public.kivu_staff_limit(p_plan text)
returns integer
language sql
immutable
as $$
  select case p_plan
    when 'business' then 3
    when 'control'  then 10
    when 'pro'      then null  -- unlimited
    else 0
  end
$$;

create or replace function public.kivu_enforce_staff_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan  text;
  v_limit integer;
  v_used  integer;
begin
  -- Only adding someone counts: a new invite, a new staff row, or re-enabling a disabled one.
  if tg_table_name = 'employees' then
    if tg_op = 'UPDATE' and not (coalesce(new.active, true) and old.active is false) then return new; end if;
    if tg_op = 'INSERT' and new.active is false then return new; end if;
  end if;

  select plan into v_plan from public.shops where id = new.shop_id;
  v_limit := public.kivu_staff_limit(v_plan);
  if v_limit is null then return new; end if;

  select count(*) into v_used from public.employees
   where shop_id = new.shop_id and active and (tg_op = 'INSERT' or id <> new.id);
  -- Unused invites hold a place too, but not when the invite itself is being claimed.
  if tg_table_name = 'staff_invites' then
    v_used := v_used + (select count(*) from public.staff_invites
                         where shop_id = new.shop_id and used_at is null and expires_at > now());
  end if;

  if v_used >= v_limit then
    raise exception '%', case v_plan
      when 'business' then 'Kivu Business includes up to 3 staff accounts. Move to Kivu Control for up to 10, or Kivu Pro for unlimited staff.'
      when 'control'  then 'Kivu Control includes up to 10 staff accounts. Move to Kivu Pro for unlimited staff.'
      else 'Staff accounts need Kivu Business or higher.'
    end;
  end if;
  return new;
end;
$$;

drop trigger if exists kivu_staff_limit_invites on public.staff_invites;
create trigger kivu_staff_limit_invites
  before insert on public.staff_invites
  for each row execute function public.kivu_enforce_staff_limit();

drop trigger if exists kivu_staff_limit_employees on public.employees;
create trigger kivu_staff_limit_employees
  before insert or update of active on public.employees
  for each row execute function public.kivu_enforce_staff_limit();

-- 2. Suppliers need Kivu Control -------------------------------------------------
-- Same guard the database already had on the four supplier tables, with Control instead of Business.
create or replace function public.enforce_kivu_business_supplier_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_access_allowed() then
    raise exception 'Your Kivu Solutions subscription is not active';
  end if;
  if not public.plan_allows('control') then
    raise exception 'Suppliers, purchases and supplier debts need Kivu Control or higher';
  end if;
  if public.current_role() not in ('owner','manager') then
    raise exception 'Only an owner or manager can manage suppliers and purchases';
  end if;
  if tg_op='DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- Reading them too. Restrictive policies are added on top of the existing ones (which stay).
drop policy if exists "kivu suppliers need control" on public.suppliers;
create policy "kivu suppliers need control" on public.suppliers as restrictive for select using (public.plan_allows('control'));
drop policy if exists "kivu suppliers need control" on public.supplier_purchases;
create policy "kivu suppliers need control" on public.supplier_purchases as restrictive for select using (public.plan_allows('control'));
drop policy if exists "kivu suppliers need control" on public.supplier_purchase_items;
create policy "kivu suppliers need control" on public.supplier_purchase_items as restrictive for select using (public.plan_allows('control'));
drop policy if exists "kivu suppliers need control" on public.supplier_payments;
create policy "kivu suppliers need control" on public.supplier_payments as restrictive for select using (public.plan_allows('control'));

-- 3. Returns and refunds need Kivu Control --------------------------------------
create or replace function public.kivu_returns_need_control()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.shops where id = new.shop_id and plan in ('control', 'pro')) then
    raise exception 'Returns and refunds need Kivu Control or higher.';
  end if;
  return new;
end;
$$;

drop trigger if exists kivu_returns_need_control on public.sale_returns;
create trigger kivu_returns_need_control
  before insert on public.sale_returns
  for each row execute function public.kivu_returns_need_control();

-- 4. Sales history: 31 days below Kivu Control ------------------------------------
drop policy if exists "kivu sales history by plan" on public.sales;
create policy "kivu sales history by plan" on public.sales as restrictive for select
  using (public.plan_allows('control') or created_at >= now() - interval '31 days');

-- Undo --------------------------------------------------------------------------
-- drop trigger kivu_staff_limit_invites on public.staff_invites;
-- drop trigger kivu_staff_limit_employees on public.employees;
-- drop trigger kivu_returns_need_control on public.sale_returns;
-- drop policy "kivu sales history by plan" on public.sales;
-- drop policy "kivu suppliers need control" on public.suppliers;  (and the other three supplier tables)
-- then restore enforce_kivu_business_supplier_write from the 2026-12-08 backup (plan_allows('business')).

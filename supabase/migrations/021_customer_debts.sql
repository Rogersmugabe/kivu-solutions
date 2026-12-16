-- ============================================================================
-- KIVU 021 — Customer debts on every plan: sell on credit, track who owes what, take repayments
-- (client feedback, December 2026; decided by the owner on 2026-12-16).
--
-- Owners, managers and cashiers can sell on credit and record repayments. Every credit sale and
-- repayment records who did it and when.
--
-- Credit sales already go through record_sale_cart_v48 / v45 with payment 'Credit' (they write a
-- row in public.credits). This migration adds what was missing:
--   1. shops.customer_credit_limit: the most one customer may owe (empty = no limit). Only the
--      owner sets it (kivu_set_customer_credit_limit).
--   2. A check on every new credit row, whichever function writes it: a customer is required,
--      and the shop's limit is enforced. The row also records who sold and its receipt number.
--   3. Credits can no longer be written directly by the app (RLS insert/update removed); only
--      database functions change them.
--   4. kivu_save_customer: finds or adds the customer (by phone, else by name).
--   5. credit_payments + kivu_record_credit_payment: a repayment (cash, Mobile Money or bank) is
--      applied to the customer's oldest debts first. Cash needs an open shift and counts in
--      that shift's drawer.
--   6. Voiding a credit sale line lowers the debt (refused if the customer already paid back
--      more than what would be left). Returns are refused on credit sales: void the line instead,
--      so no money is paid out for something that was never paid for.
--   7. close_shift_controlled (from 004) also counts cash repayments in the expected cash.
--
-- Safe to run again. Undo notes at the bottom.
-- ============================================================================

-- 1. Columns -------------------------------------------------------------------------------
alter table public.shops add column if not exists customer_credit_limit numeric;

alter table public.credits add column if not exists amount_paid numeric not null default 0;
alter table public.credits add column if not exists receipt_no text;
alter table public.credits add column if not exists created_by uuid;
alter table public.credits add column if not exists created_by_name text;

-- Older rows: settled debts count as fully paid, and the receipt comes from the note v45 writes.
update public.credits set amount_paid = amount where paid and amount_paid < amount;
update public.credits set receipt_no = substring(note from '^Kivu sale (\S+) \(')
where receipt_no is null and note like 'Kivu sale %';

create index if not exists credits_shop_customer_idx on public.credits (shop_id, customer_id) where not paid;
create index if not exists credits_shop_receipt_idx on public.credits (shop_id, receipt_no);

-- 2. Only database functions write credits ----------------------------------------------------
drop policy if exists "credits insert" on public.credits;
drop policy if exists "credits update" on public.credits;

-- What one customer still owes. Customers are matched by id, or by name for older rows without one.
create or replace function public.kivu_customer_owed(p_shop uuid, p_customer_id uuid, p_customer text)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(greatest(amount - amount_paid, 0)), 0)
  from public.credits
  where shop_id = p_shop and not paid
    and (case when p_customer_id is not null then customer_id = p_customer_id
              else customer_id is null and lower(trim(customer)) = lower(trim(coalesce(p_customer, ''))) end);
$$;
revoke execute on function public.kivu_customer_owed(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.kivu_credit_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit numeric;
  v_owed  numeric;
begin
  if coalesce(trim(new.customer), '') = '' and new.customer_id is not null then
    select name into new.customer from public.customers where id = new.customer_id and shop_id = new.shop_id;
  end if;
  if coalesce(trim(new.customer), '') = '' then raise exception 'Choose the customer for a credit sale'; end if;
  if coalesce(new.amount, 0) <= 0 then raise exception 'A credit must be more than zero'; end if;

  new.amount_paid := 0;
  new.paid := false;
  new.paid_at := null;
  new.created_by := coalesce(new.created_by, auth.uid());
  new.created_by_name := coalesce(new.created_by_name, public.current_full_name());
  if new.receipt_no is null and new.note like 'Kivu sale %' then
    new.receipt_no := substring(new.note from '^Kivu sale (\S+) \(');
  end if;

  -- One credit sale at a time per customer, so two tills cannot both pass the limit.
  perform pg_advisory_xact_lock(hashtext('kivu-credit:' || new.shop_id::text || ':' || coalesce(new.customer_id::text, lower(trim(new.customer)))));
  select customer_credit_limit into v_limit from public.shops where id = new.shop_id;
  if v_limit is not null then
    v_owed := public.kivu_customer_owed(new.shop_id, new.customer_id, new.customer);
    if v_owed + new.amount > v_limit then
      raise exception '% already owes % RWF. This shop allows at most % RWF per customer, so this credit sale of % RWF is refused.',
        new.customer, round(v_owed), round(v_limit), round(new.amount);
    end if;
  end if;
  return new;
end $$;

drop trigger if exists kivu_credit_before_insert on public.credits;
create trigger kivu_credit_before_insert before insert on public.credits
for each row execute function public.kivu_credit_before_insert();

-- 3. The owner sets the maximum debt per customer ----------------------------------------------
create or replace function public.kivu_set_customer_credit_limit(p_limit numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_shop uuid := public.current_shop_id();
begin
  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if public.current_role() <> 'owner' then raise exception 'Only the owner can set the maximum debt per customer'; end if;
  if p_limit is not null and (p_limit <= 0 or p_limit <> round(p_limit)) then
    raise exception 'Enter the maximum in whole Rwandan Francs, above zero, or leave it empty for no limit';
  end if;
  update public.shops set customer_credit_limit = p_limit where id = v_shop;
  insert into public.audit_logs (shop_id, user_id, user_name, action, entity, details)
  values (v_shop, auth.uid(), public.current_full_name(), 'set maximum debt per customer', 'shop', jsonb_build_object('limit', p_limit));
end $$;
revoke execute on function public.kivu_set_customer_credit_limit(numeric) from public, anon;
grant execute on function public.kivu_set_customer_credit_limit(numeric) to authenticated;

-- 4. Find or add a customer --------------------------------------------------------------------
create or replace function public.kivu_save_customer(p_name text, p_phone text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop  uuid := public.current_shop_id();
  v_name  text := nullif(trim(coalesce(p_name, '')), '');
  v_phone text := nullif(trim(coalesce(p_phone, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
  v_id    uuid;
begin
  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if public.current_role() not in ('owner', 'manager', 'cashier') then raise exception 'Your role cannot add customers'; end if;
  if v_name is null or length(v_name) < 2 then raise exception 'Enter the customer''s name'; end if;
  if length(v_name) > 80 then raise exception 'The customer name is too long'; end if;
  if v_digits is not null and length(v_digits) < 9 then raise exception 'Enter a full phone number, or leave it empty'; end if;

  if v_digits is not null then
    -- Same last 9 digits = same phone (0788… and +250788… match).
    select id into v_id from public.customers
    where shop_id = v_shop and coalesce(active, true)
      and right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) = right(v_digits, 9)
    order by created_at limit 1;
  else
    select id into v_id from public.customers
    where shop_id = v_shop and coalesce(active, true) and lower(trim(name)) = lower(v_name)
    order by created_at limit 1;
  end if;
  if v_id is not null then return v_id; end if;

  insert into public.customers (shop_id, name, phone, active) values (v_shop, v_name, v_phone, true) returning id into v_id;
  insert into public.audit_logs (shop_id, user_id, user_name, action, entity, details)
  values (v_shop, auth.uid(), public.current_full_name(), 'added customer', 'customer', jsonb_build_object('customer_id', v_id, 'name', v_name, 'phone', v_phone));
  return v_id;
end $$;
revoke execute on function public.kivu_save_customer(text, text) from public, anon;
grant execute on function public.kivu_save_customer(text, text) to authenticated;

-- 5. Repayments --------------------------------------------------------------------------------
create table if not exists public.credit_payments (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  customer_id uuid,
  customer text not null,
  amount numeric not null check (amount > 0),
  method text not null check (method in ('Cash', 'Mobile Money', 'Bank')),
  reference text,
  note text,
  shift_id uuid,
  allocations jsonb not null default '[]'::jsonb,
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists credit_payments_shop_idx on public.credit_payments (shop_id, created_at desc);
create index if not exists credit_payments_shift_idx on public.credit_payments (shift_id) where shift_id is not null;
alter table public.credit_payments enable row level security;
drop policy if exists "credit payments read" on public.credit_payments;
create policy "credit payments read" on public.credit_payments for select
using (public.account_access_allowed() and shop_id = public.current_shop_id() and public.current_role() in ('owner', 'manager', 'cashier'));
-- No insert / update / delete policies: only kivu_record_credit_payment writes here.

create or replace function public.kivu_record_credit_payment(
  p_customer_id uuid, p_customer_name text, p_amount numeric, p_method text,
  p_reference text default null, p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_shop  uuid := public.current_shop_id();
  v_name  text := public.current_full_name();
  v_ref   text := nullif(trim(coalesce(p_reference, '')), '');
  v_cust  text;
  v_shift uuid;
  v_owed  numeric;
  v_left  numeric;
  v_take  numeric;
  v_alloc jsonb := '[]'::jsonb;
  v_row   public.credits%rowtype;
  v_id    uuid;
begin
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if public.current_role() not in ('owner', 'manager', 'cashier') then raise exception 'Your role cannot record debt payments'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount) then raise exception 'Enter the amount paid in whole Rwandan Francs'; end if;
  if p_method not in ('Cash', 'Mobile Money', 'Bank') then raise exception 'Choose how the customer paid'; end if;
  if p_method <> 'Cash' and (v_ref is null or length(v_ref) < 4) then
    raise exception 'Enter the % transaction reference', case when p_method = 'Bank' then 'bank' else 'Mobile Money' end;
  end if;
  if v_ref is not null and length(v_ref) > 60 then raise exception 'The payment reference is too long'; end if;

  if p_customer_id is not null then
    select name into v_cust from public.customers where id = p_customer_id and shop_id = v_shop;
    if v_cust is null then raise exception 'Customer not found'; end if;
  else
    v_cust := nullif(trim(coalesce(p_customer_name, '')), '');
    if v_cust is null then raise exception 'Choose the customer'; end if;
  end if;

  select id into v_shift from public.shifts where shop_id = v_shop and user_id = v_uid and status = 'open' order by opened_at desc limit 1;
  if p_method = 'Cash' and v_shift is null and public.plan_allows('business') then
    raise exception 'Open your cash shift first: cash paid back goes into your drawer';
  end if;

  perform pg_advisory_xact_lock(hashtext('kivu-credit:' || v_shop::text || ':' || coalesce(p_customer_id::text, lower(v_cust))));
  v_owed := public.kivu_customer_owed(v_shop, p_customer_id, v_cust);
  if v_owed <= 0 then raise exception '% owes nothing', v_cust; end if;
  if p_amount > v_owed then raise exception '% owes only % RWF', v_cust, round(v_owed); end if;

  -- Oldest debts are paid first.
  v_left := p_amount;
  for v_row in
    select * from public.credits
    where shop_id = v_shop and not paid
      and (case when p_customer_id is not null then customer_id = p_customer_id
                else customer_id is null and lower(trim(customer)) = lower(v_cust) end)
    order by created_at, id
    for update
  loop
    exit when v_left <= 0;
    v_take := least(v_left, greatest(v_row.amount - v_row.amount_paid, 0));
    continue when v_take <= 0;
    update public.credits
    set amount_paid = amount_paid + v_take,
        paid = (amount_paid + v_take >= amount),
        paid_at = case when amount_paid + v_take >= amount then now() else null end
    where id = v_row.id;
    v_alloc := v_alloc || jsonb_build_object('credit_id', v_row.id, 'receipt_no', v_row.receipt_no, 'amount', v_take);
    v_left := v_left - v_take;
  end loop;

  insert into public.credit_payments (shop_id, customer_id, customer, amount, method, reference, note, shift_id, allocations, created_by, created_by_name)
  values (v_shop, p_customer_id, v_cust, p_amount, p_method, v_ref, nullif(trim(coalesce(p_note, '')), ''), v_shift, v_alloc, v_uid, v_name)
  returning id into v_id;

  insert into public.audit_logs (shop_id, user_id, user_name, action, entity, details)
  values (v_shop, v_uid, v_name, 'customer paid debt', 'credit',
          jsonb_build_object('payment_id', v_id, 'customer', v_cust, 'customer_id', p_customer_id, 'amount', p_amount,
                             'method', p_method, 'reference', v_ref, 'still_owed', v_owed - p_amount, 'shift_id', v_shift));
  return v_id;
end $$;
revoke execute on function public.kivu_record_credit_payment(uuid, text, numeric, text, text, text) from public, anon;
grant execute on function public.kivu_record_credit_payment(uuid, text, numeric, text, text, text) to authenticated;

-- 6. Voids lower the debt; returns are refused on credit sales -------------------------------------
create or replace function public.kivu_credit_on_void()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_credit public.credits%rowtype;
begin
  if old.status is distinct from 'voided' and new.status = 'voided' and old.payment = 'Credit' and old.receipt_no is not null then
    select * into v_credit from public.credits where shop_id = old.shop_id and receipt_no = old.receipt_no order by created_at limit 1 for update;
    if found then
      if v_credit.amount - v_credit.amount_paid < coalesce(old.total, 0) then
        raise exception '% has already paid back % RWF of this credit sale, so this line cannot be voided.',
          v_credit.customer, round(v_credit.amount_paid);
      end if;
      update public.credits
      set amount = amount - coalesce(old.total, 0),
          paid = (amount - coalesce(old.total, 0) <= amount_paid),
          paid_at = case when amount - coalesce(old.total, 0) <= amount_paid then now() else paid_at end
      where id = v_credit.id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists kivu_credit_on_void on public.sales;
create trigger kivu_credit_on_void before update of status on public.sales
for each row execute function public.kivu_credit_on_void();

create or replace function public.kivu_no_return_on_credit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.sales where id = new.sale_id and payment = 'Credit') then
    raise exception 'This was a credit sale. Void the line instead, so the customer''s debt goes down; no money is paid out.';
  end if;
  return new;
end $$;

drop trigger if exists kivu_no_return_on_credit on public.sale_returns;
create trigger kivu_no_return_on_credit before insert on public.sale_returns
for each row execute function public.kivu_no_return_on_credit();

-- 7. Cash repayments count in the drawer (004's close_shift_controlled, plus v_debt) ---------------
create or replace function public.close_shift_controlled(p_shift_id uuid, p_actual_cash numeric, p_variance_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid(); v_shop uuid := public.current_shop_id(); v_role text := public.current_role(); v_name text := public.current_full_name();
  v_shift public.shifts%rowtype; v_cash numeric := 0; v_scash numeric := 0; v_hcash numeric := 0; v_exp numeric := 0; v_refunds numeric := 0;
  v_debt numeric := 0; v_expected numeric := 0; v_diff numeric := 0; v_request uuid;
begin
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if v_role not in ('owner','manager','cashier') then raise exception 'Your role does not use cash shifts'; end if;
  if p_actual_cash is null or p_actual_cash < 0 then raise exception 'Actual cash cannot be negative'; end if;
  select * into v_shift from public.shifts where id = p_shift_id and shop_id = v_shop for update;
  if not found then raise exception 'Shift not found'; end if;
  if v_shift.status <> 'open' then raise exception 'Shift is already closed'; end if;
  if v_shift.user_id <> v_uid and v_role not in ('owner','manager') then raise exception 'You can only close your own shift'; end if;

  select coalesce(sum(total),0) into v_cash from public.sales where shop_id = v_shop and shift_id = p_shift_id and status <> 'voided' and payment = 'Cash';
  with r as (
    select receipt_no, sum(total) filter (where status <> 'voided') as live_total, sum(total) as all_total
    from public.sales where shop_id = v_shop and payment = 'Split'
      and receipt_no in (select receipt_no from public.sale_payments where shop_id = v_shop and shift_id = p_shift_id)
    group by receipt_no
  )
  select coalesce(round(sum(sp.amount * case when r.all_total > 0 then coalesce(r.live_total, 0) / r.all_total else 0 end)), 0)
  into v_scash
  from public.sale_payments sp join r on r.receipt_no = sp.receipt_no
  where sp.shop_id = v_shop and sp.shift_id = p_shift_id and sp.method = 'Cash';
  select coalesce(sum(amount),0) into v_hcash from public.hospitality_payments where shop_id = v_shop and shift_id = p_shift_id and method = 'Cash';
  select coalesce(sum(amount),0) into v_exp from public.expenses where shop_id = v_shop and shift_id = p_shift_id and coalesce(approval_status,'approved') <> 'rejected';
  select coalesce(sum(refund_amount),0) into v_refunds from public.sale_returns where shop_id = v_shop and shift_id = p_shift_id and refund_method = 'Cash';
  select coalesce(sum(amount),0) into v_debt from public.credit_payments where shop_id = v_shop and shift_id = p_shift_id and method = 'Cash';

  v_expected := coalesce(v_shift.opening_cash,0) + v_cash + v_scash + v_hcash + v_debt - v_exp - v_refunds; v_diff := p_actual_cash - v_expected;
  if abs(v_diff) > 0.001 and nullif(trim(coalesce(p_variance_reason,'')),'') is null then raise exception 'A reason is required when actual cash does not match expected cash'; end if;
  update public.shifts set status='closed', closed_at=now(), expected_cash=v_expected, actual_cash=p_actual_cash, difference=v_diff,
    variance_reason=nullif(trim(coalesce(p_variance_reason,'')),''),
    review_status=case when abs(v_diff)>0.001 and v_role='cashier' then 'pending' when abs(v_diff)>0.001 then 'reviewed' else 'not_required' end,
    reviewed_by=case when abs(v_diff)>0.001 and v_role in ('owner','manager') then v_uid else null end,
    reviewed_at=case when abs(v_diff)>0.001 and v_role in ('owner','manager') then now() else null end
  where id = p_shift_id;
  if abs(v_diff) > 0.001 and v_role = 'cashier' and public.control_plan_allowed() then
    insert into public.approval_requests(shop_id,request_type,entity_id,reason,payload,requested_by,requested_by_name)
    values(v_shop,'cash_variance_review',p_shift_id,trim(p_variance_reason),jsonb_build_object('expected_cash',v_expected,'actual_cash',p_actual_cash,'difference',v_diff),v_uid,v_name) returning id into v_request;
  end if;
  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
  values(v_shop,v_uid,v_name,'closed shift','shift',jsonb_build_object('shift_id',p_shift_id,'expected_cash',v_expected,'actual_cash',p_actual_cash,'difference',v_diff,'split_cash',v_scash,'hospitality_cash',v_hcash,'debt_cash',v_debt,'cash_refunds',v_refunds,'variance_reason',p_variance_reason,'approval_request_id',v_request));
end $$;

-- ============================================================================
-- Undo (run by hand if needed):
--   drop trigger if exists kivu_credit_before_insert on public.credits;
--   drop trigger if exists kivu_credit_on_void on public.sales;
--   drop trigger if exists kivu_no_return_on_credit on public.sale_returns;
--   drop function if exists public.kivu_record_credit_payment(uuid, text, numeric, text, text, text);
--   drop function if exists public.kivu_save_customer(text, text);
--   drop function if exists public.kivu_set_customer_credit_limit(numeric);
--   Re-run close_shift_controlled from 004_pos_integrity.sql.
--   (Keep credit_payments and the new columns: they hold real repayments.)
-- ============================================================================

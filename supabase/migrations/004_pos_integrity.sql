-- ============================================================================
-- KIVU 004 — Stock and money integrity (additive: safe to run while the old app is live)
-- Run once in Supabase → SQL Editor, after 001–003. Safe to run again.
--
-- Adds, without taking anything away:
--   1. kivu_create_products()   products start at 0 and opening stock is a recorded movement
--                               (through the existing request_or_adjust_stock()).
--   2. kivu_open_shift()        shifts are opened by the database (one open shift per person).
--   3. Audit log you can trust  every row carries the real signed-in person and time, rows can
--                               never be edited or deleted, and key changes are written by the
--                               database itself (products, prices, shifts, suppliers, staff).
--   4. Returns and refunds      sale_returns + kivu_record_sale_return(), on every plan, for owners
--                               and managers. Cash refunds come out of the drawer at shift close.
--   5. Payment references       record_sale_cart_v61(): Mobile Money and Bank payments carry the
--                               transaction reference, stored on the sale (sales.payment_ref).
--
-- Rules that BLOCK the old ways of writing (direct product quantities, direct shift inserts,
-- cashier sales without a shift) are in 005. Run 005 only after the new app is live on main.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Products: opening stock is a recorded movement
-- ----------------------------------------------------------------------------
-- p_products: [{ name, price, cost, low_stock, category, barcode, base_unit, bulk_unit,
--               units_per_bulk, expiry_date, preferred_supplier_id, opening_qty }]
-- Returns { created, opening_applied, opening_requested }.
create or replace function public.kivu_create_products(p_products jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_row  jsonb;
  v_id   uuid;
  v_qty  numeric;
  v_res  text;
  v_created int := 0; v_applied int := 0; v_requested int := 0;
begin
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if v_role not in ('owner', 'manager') then raise exception 'Only an owner or manager can add products'; end if;
  if p_products is null or jsonb_typeof(p_products) <> 'array' or jsonb_array_length(p_products) = 0 then raise exception 'No products to add'; end if;
  if jsonb_array_length(p_products) > 2000 then raise exception 'Add at most 2,000 products at a time'; end if;

  for v_row in select * from jsonb_array_elements(p_products) loop
    if coalesce(trim(v_row ->> 'name'), '') = '' then raise exception 'Every product needs a name'; end if;
    if coalesce((v_row ->> 'price')::numeric, 0) <= 0 then raise exception 'Enter a selling price for %', v_row ->> 'name'; end if;
    v_qty := round(coalesce((v_row ->> 'opening_qty')::numeric, 0));
    if v_qty < 0 then raise exception 'Opening stock cannot be negative (%)', v_row ->> 'name'; end if;

    insert into public.products (shop_id, name, category, qty, cost, price, low_stock, base_unit, bulk_unit, units_per_bulk, barcode, expiry_date, preferred_supplier_id)
    values (
      v_shop, trim(v_row ->> 'name'), nullif(trim(coalesce(v_row ->> 'category', '')), ''), 0,
      round(greatest(coalesce((v_row ->> 'cost')::numeric, 0), 0)), round((v_row ->> 'price')::numeric),
      greatest(coalesce((v_row ->> 'low_stock')::numeric, 0), 0),
      coalesce(nullif(trim(coalesce(v_row ->> 'base_unit', '')), ''), 'Piece'),
      coalesce(nullif(trim(coalesce(v_row ->> 'bulk_unit', '')), ''), 'Carton'),
      greatest(coalesce((v_row ->> 'units_per_bulk')::numeric, 1), 1),
      nullif(trim(coalesce(v_row ->> 'barcode', '')), ''),
      nullif(v_row ->> 'expiry_date', '')::date,
      nullif(v_row ->> 'preferred_supplier_id', '')::uuid
    ) returning id into v_id;
    v_created := v_created + 1;

    if v_qty > 0 then
      -- The same function the Stock page uses: recorded in stock_adjustments and the audit log.
      v_res := trim(both '"' from public.request_or_adjust_stock(v_id, v_qty::integer, 'Opening stock')::text);
      if v_res = 'applied' then v_applied := v_applied + 1; else v_requested := v_requested + 1; end if;
    end if;
  end loop;

  return jsonb_build_object('created', v_created, 'opening_applied', v_applied, 'opening_requested', v_requested);
end;
$$;
grant execute on function public.kivu_create_products(jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 2. Shifts are opened by the database
-- ----------------------------------------------------------------------------
create or replace function public.kivu_open_shift(p_opening_cash numeric)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_id   uuid;
begin
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if v_role not in ('owner', 'manager', 'cashier') then raise exception 'Your role does not use cash shifts'; end if;
  if not public.plan_allows('business') then raise exception 'Cash shifts need Kivu Business or higher'; end if;
  if p_opening_cash is null or p_opening_cash < 0 then raise exception 'The opening float cannot be negative'; end if;

  perform pg_advisory_xact_lock(hashtext('kivu-shift:' || v_uid::text));
  if exists (select 1 from public.shifts where shop_id = v_shop and user_id = v_uid and status = 'open') then
    raise exception 'You already have an open shift. Close it before opening a new one.';
  end if;

  insert into public.shifts (shop_id, user_id, employee_name, opening_cash, status)
  values (v_shop, v_uid, coalesce(nullif(public.current_full_name(), ''), initcap(v_role)), round(p_opening_cash), 'open')
  returning id into v_id;
  -- The audit entry is written by the shifts trigger below.
  return v_id;
end;
$$;
grant execute on function public.kivu_open_shift(numeric) to authenticated;

-- ----------------------------------------------------------------------------
-- 3. Audit log you can trust
-- ----------------------------------------------------------------------------
alter table public.audit_logs add column if not exists source text not null default 'database';

-- Rows written straight from the app (role "authenticated") cannot claim to be someone else or
-- another time: the database fills in who, which shop and when. Rows written inside database
-- functions (which run as the function owner) are kept as written.
-- Not security definer: current_user must be the caller's role for this check to work.
create or replace function public.kivu_audit_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if auth.uid() is null then raise exception 'Not authenticated'; end if;
    new.user_id    := auth.uid();
    new.shop_id    := public.current_shop_id();
    new.user_name  := coalesce(nullif(public.current_full_name(), ''), new.user_name);
    new.created_at := now();
    new.source     := 'app';
  end if;
  return new;
end;
$$;
drop trigger if exists kivu_audit_stamp on public.audit_logs;
create trigger kivu_audit_stamp before insert on public.audit_logs for each row execute function public.kivu_audit_stamp();

-- Append-only: nobody signed in to the app can change or remove history.
create or replace function public.kivu_audit_append_only()
returns trigger
language plpgsql
as $$
begin
  if current_user in ('authenticated', 'anon') then raise exception 'The activity log cannot be changed or deleted'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
drop trigger if exists kivu_audit_append_only on public.audit_logs;
create trigger kivu_audit_append_only before update or delete on public.audit_logs for each row execute function public.kivu_audit_append_only();

-- Shared writer for the change triggers below.
create or replace function public.kivu_audit_write(p_shop uuid, p_action text, p_entity text, p_details jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.audit_logs (shop_id, user_id, user_name, action, entity, details, source)
  values (p_shop, auth.uid(), coalesce(nullif(public.current_full_name(), ''), 'System'), p_action, p_entity, coalesce(p_details, '{}'::jsonb), 'database');
end;
$$;
revoke execute on function public.kivu_audit_write(uuid, text, text, jsonb) from public, anon, authenticated;

create or replace function public.kivu_audit_products()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    perform public.kivu_audit_write(new.shop_id, 'created product', 'product',
      jsonb_build_object('product_id', new.id, 'name', new.name, 'price', new.price, 'cost', new.cost, 'opening_qty', new.qty));
  -- Movements (sales, deliveries, adjustments) change qty and are logged by their own functions;
  -- this records edits of the price, cost or name made without a movement.
  elsif new.qty is not distinct from old.qty
        and (new.price is distinct from old.price or new.cost is distinct from old.cost or new.name is distinct from old.name) then
    perform public.kivu_audit_write(new.shop_id, 'changed product price or name', 'product',
      jsonb_build_object('product_id', new.id, 'name', new.name, 'old_name', old.name,
                         'price', new.price, 'old_price', old.price, 'cost', new.cost, 'old_cost', old.cost));
  end if;
  return new;
end;
$$;
drop trigger if exists kivu_audit_products on public.products;
create trigger kivu_audit_products after insert or update on public.products for each row execute function public.kivu_audit_products();

create or replace function public.kivu_audit_shifts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.kivu_audit_write(new.shop_id, 'opened shift', 'shift',
    jsonb_build_object('shift_id', new.id, 'employee_name', new.employee_name, 'opening_cash', new.opening_cash));
  return new;
end;
$$;
drop trigger if exists kivu_audit_shifts on public.shifts;
create trigger kivu_audit_shifts after insert on public.shifts for each row execute function public.kivu_audit_shifts();

create or replace function public.kivu_audit_suppliers()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.kivu_audit_write(new.shop_id, 'created supplier', 'supplier', jsonb_build_object('supplier_id', new.id, 'name', new.name));
  return new;
end;
$$;
drop trigger if exists kivu_audit_suppliers on public.suppliers;
create trigger kivu_audit_suppliers after insert on public.suppliers for each row execute function public.kivu_audit_suppliers();

create or replace function public.kivu_audit_employees()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.active is distinct from old.active or new.role is distinct from old.role then
    perform public.kivu_audit_write(new.shop_id, case when new.active is distinct from old.active
                                                      then case when new.active then 'enabled staff account' else 'disabled staff account' end
                                                      else 'changed staff role' end, 'staff account',
      jsonb_build_object('employee_id', new.id, 'name', new.name, 'role', new.role, 'old_role', old.role, 'active', new.active));
  end if;
  return new;
end;
$$;
drop trigger if exists kivu_audit_employees on public.employees;
create trigger kivu_audit_employees after update on public.employees for each row execute function public.kivu_audit_employees();

-- ----------------------------------------------------------------------------
-- 4. Returns and refunds (every plan; owners and managers)
-- ----------------------------------------------------------------------------
create table if not exists public.sale_returns (
  id               uuid primary key default gen_random_uuid(),
  shop_id          uuid not null references public.shops(id) on delete cascade,
  sale_id          uuid not null references public.sales(id) on delete restrict,
  receipt_no       text,
  product_id       uuid,
  product_name     text not null,
  qty              numeric not null check (qty > 0),            -- base units
  refund_amount    numeric not null check (refund_amount >= 0), -- whole RWF
  refund_method    text not null check (refund_method in ('Cash', 'Mobile Money', 'Bank')),
  refund_reference text,
  restocked        boolean not null default true,
  returned_cost    numeric not null default 0,                  -- cost of goods put back in stock
  reason           text not null,
  shift_id         uuid references public.shifts(id) on delete set null,
  created_by       uuid not null,
  created_by_name  text,
  created_at       timestamptz not null default now()
);
create index if not exists sale_returns_shop_idx on public.sale_returns (shop_id, created_at desc);
create index if not exists sale_returns_sale_idx on public.sale_returns (sale_id);
create index if not exists sale_returns_shift_idx on public.sale_returns (shift_id);

alter table public.sale_returns enable row level security;
drop policy if exists "sale returns read" on public.sale_returns;
create policy "sale returns read" on public.sale_returns for select using (
  public.account_access_allowed() and shop_id = public.current_shop_id()
  and (public.current_role() in ('owner', 'manager') or created_by = auth.uid())
);
-- No insert / update / delete policies: rows are written only by kivu_record_sale_return().

create or replace function public.kivu_record_sale_return(
  p_sale_id uuid, p_qty numeric, p_reason text, p_refund_method text,
  p_refund_reference text default null, p_restock boolean default true)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_name text := public.current_full_name();
  v_sale public.sales%rowtype;
  v_done numeric;
  v_qty  numeric := round(coalesce(p_qty, 0));
  v_refund numeric;
  v_cost numeric := 0;
  v_shift uuid;
  v_ref text := nullif(trim(coalesce(p_refund_reference, '')), '');
  v_res text;
  v_id uuid;
begin
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if v_role not in ('owner', 'manager') then raise exception 'Only an owner or manager can record a return'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for the return'; end if;
  if p_refund_method not in ('Cash', 'Mobile Money', 'Bank') then raise exception 'Choose how the money was refunded'; end if;
  if p_refund_method <> 'Cash' and (v_ref is null or length(v_ref) < 4) then raise exception 'Enter the Mobile Money or bank reference of the refund'; end if;

  select * into v_sale from public.sales where id = p_sale_id and shop_id = v_shop for update;
  if not found then raise exception 'Sale not found'; end if;
  if v_sale.status = 'voided' then raise exception 'This line was voided; there is nothing to return'; end if;

  select coalesce(sum(qty), 0) into v_done from public.sale_returns where sale_id = p_sale_id;
  if v_qty <= 0 then raise exception 'Enter how many came back'; end if;
  if v_qty > coalesce(v_sale.qty, 0) - v_done then
    raise exception 'Only % of this line can still be returned', greatest(coalesce(v_sale.qty, 0) - v_done, 0);
  end if;

  -- Refund the share of what the customer actually paid for the line (after discount).
  v_refund := round(coalesce(v_sale.total, 0) * v_qty / nullif(v_sale.qty, 0));
  if coalesce(p_restock, true) then v_cost := round(coalesce(v_sale.cost, 0) * v_qty / nullif(v_sale.qty, 0)); end if;

  -- A cash refund leaves the drawer of the person giving it.
  if p_refund_method = 'Cash' and public.plan_allows('business') then
    select id into v_shift from public.shifts where shop_id = v_shop and user_id = v_uid and status = 'open' order by opened_at desc limit 1;
    if v_shift is null then raise exception 'Open your cash shift first: a cash refund comes out of your drawer'; end if;
  end if;

  insert into public.sale_returns (shop_id, sale_id, receipt_no, product_id, product_name, qty, refund_amount, refund_method, refund_reference,
                                   restocked, returned_cost, reason, shift_id, created_by, created_by_name)
  values (v_shop, p_sale_id, v_sale.receipt_no, v_sale.product_id, v_sale.product_name, v_qty, v_refund, p_refund_method, v_ref,
          coalesce(p_restock, true), v_cost, trim(p_reason), v_shift, v_uid, v_name)
  returning id into v_id;

  -- Goods put back go through the normal stock movement, so the ledger shows them.
  if coalesce(p_restock, true) and v_sale.product_id is not null then
    v_res := trim(both '"' from public.request_or_adjust_stock(v_sale.product_id, v_qty::integer, 'Customer return ' || coalesce(v_sale.receipt_no, '') || ': ' || trim(p_reason))::text);
    if v_res is distinct from 'applied' then raise exception 'The item could not be put back in stock (%). Nothing was recorded.', v_res; end if;
  end if;

  insert into public.audit_logs (shop_id, user_id, user_name, action, entity, details)
  values (v_shop, v_uid, v_name, 'recorded return', 'sale',
          jsonb_build_object('return_id', v_id, 'sale_id', p_sale_id, 'receipt_no', v_sale.receipt_no, 'product', v_sale.product_name,
                             'qty', v_qty, 'refund', v_refund, 'method', p_refund_method, 'reference', v_ref, 'restocked', coalesce(p_restock, true), 'reason', trim(p_reason)));
  return v_id;
end;
$$;
grant execute on function public.kivu_record_sale_return(uuid, numeric, text, text, text, boolean) to authenticated;

-- A line that has returns cannot then be voided: the void would put the returned goods back in
-- stock a second time and cancel money that was already refunded.
create or replace function public.kivu_guard_void_after_return()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'voided' and old.status is distinct from 'voided'
     and exists (select 1 from public.sale_returns r where r.sale_id = new.id) then
    raise exception 'Part of this line was already returned. Record a return for the rest instead of voiding it.';
  end if;
  return new;
end;
$$;
drop trigger if exists kivu_guard_void_after_return on public.sales;
create trigger kivu_guard_void_after_return before update on public.sales for each row execute function public.kivu_guard_void_after_return();

-- close_shift_controlled: as in 002, minus cash refunds given during the shift (v_refunds).
create or replace function public.close_shift_controlled(p_shift_id uuid, p_actual_cash numeric, p_variance_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid(); v_shop uuid := public.current_shop_id(); v_role text := public.current_role(); v_name text := public.current_full_name();
  v_shift public.shifts%rowtype; v_cash numeric := 0; v_scash numeric := 0; v_hcash numeric := 0; v_exp numeric := 0; v_refunds numeric := 0;
  v_expected numeric := 0; v_diff numeric := 0; v_request uuid;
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

  v_expected := coalesce(v_shift.opening_cash,0) + v_cash + v_scash + v_hcash - v_exp - v_refunds; v_diff := p_actual_cash - v_expected;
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
  values(v_shop,v_uid,v_name,'closed shift','shift',jsonb_build_object('shift_id',p_shift_id,'expected_cash',v_expected,'actual_cash',p_actual_cash,'difference',v_diff,'split_cash',v_scash,'hospitality_cash',v_hcash,'cash_refunds',v_refunds,'variance_reason',p_variance_reason,'approval_request_id',v_request));
end $$;

-- ----------------------------------------------------------------------------
-- 5. Payment references on Mobile Money and Bank sales
-- ----------------------------------------------------------------------------
alter table public.sales add column if not exists payment_ref text;
alter table public.sale_payments add column if not exists reference text;

-- Like record_sale_cart_v60(), plus: every Mobile Money / Bank part must carry the transaction
-- reference ({ method, amount, reference }). It is stored on each line of the receipt (payment_ref)
-- and, for split sales, on each part in sale_payments.
create or replace function public.record_sale_cart_v61(p_items jsonb, p_payments jsonb, p_discount numeric default 0, p_client_ref text default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_shop    uuid := public.current_shop_id();
  v_ref     text := nullif(trim(coalesce(p_client_ref, '')), '');
  v_receipt text;
  v_total   numeric;
  v_paid    numeric := 0;
  v_shift   uuid;
  v_pay     jsonb;
  v_method  text;
  v_amount  numeric;
  v_pref    text;
  v_label   text;
  v_refs    text := null;
  v_methods int;
begin
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Kivu Solutions access is not active'; end if;
  if public.current_role() not in ('owner', 'manager', 'cashier') then raise exception 'Your role cannot record retail sales'; end if;
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) = 0 then
    raise exception 'Add at least one payment';
  end if;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    v_method := v_pay ->> 'method';
    v_amount := (v_pay ->> 'amount')::numeric;
    v_pref   := nullif(trim(coalesce(v_pay ->> 'reference', '')), '');
    if v_method not in ('Cash', 'Mobile Money', 'Bank') then raise exception 'Invalid payment method: %', v_method; end if;
    if v_amount is null or v_amount <= 0 then raise exception 'Every payment amount must be greater than zero'; end if;
    if v_method <> 'Cash' then
      if v_pref is null or length(v_pref) < 4 then raise exception 'Enter the % transaction reference', case when v_method = 'Bank' then 'bank' else 'Mobile Money' end; end if;
      if length(v_pref) > 60 then raise exception 'The payment reference is too long'; end if;
      v_label := case when v_method = 'Bank' then 'Bank ' else 'MoMo ' end || v_pref;
      v_refs := case when v_refs is null then v_label else v_refs || ' · ' || v_label end;
    end if;
    v_paid := v_paid + v_amount;
  end loop;
  select count(distinct value ->> 'method') into v_methods from jsonb_array_elements(p_payments);

  if v_ref is null then v_ref := gen_random_uuid()::text; end if;
  if length(v_ref) > 120 then raise exception 'Invalid offline sale reference'; end if;
  perform pg_advisory_xact_lock(hashtext(v_shop::text || ':' || v_ref));
  select receipt_no into v_receipt from public.offline_sale_sync where shop_id = v_shop and client_ref = v_ref;
  if v_receipt is not null then return v_receipt; end if;

  if v_methods = 1 then
    v_receipt := public.record_sale_cart_v45(p_items, (p_payments -> 0 ->> 'method'), p_discount, null, null);
    select coalesce(sum(total), 0) into v_total from public.sales where shop_id = v_shop and receipt_no = v_receipt;
    if abs(v_paid - v_total) > 0.01 then raise exception 'Payments (%) must equal the sale total (%)', v_paid, v_total; end if;
    if v_refs is not null then update public.sales set payment_ref = v_refs where shop_id = v_shop and receipt_no = v_receipt; end if;
  else
    v_receipt := public.record_sale_cart_v45(p_items, 'Cash', p_discount, null, null);
    select coalesce(sum(total), 0) into v_total from public.sales where shop_id = v_shop and receipt_no = v_receipt;
    if abs(v_paid - v_total) > 0.01 then raise exception 'Payments (%) must equal the sale total (%)', v_paid, v_total; end if;

    update public.sales set payment = 'Split', payment_ref = v_refs where shop_id = v_shop and receipt_no = v_receipt;
    select shift_id into v_shift from public.sales where shop_id = v_shop and receipt_no = v_receipt limit 1;
    for v_pay in select * from jsonb_array_elements(p_payments) loop
      insert into public.sale_payments (shop_id, receipt_no, method, amount, shift_id, created_by, reference)
      values (v_shop, v_receipt, v_pay ->> 'method', (v_pay ->> 'amount')::numeric, v_shift, v_uid, nullif(trim(coalesce(v_pay ->> 'reference', '')), ''));
    end loop;

    insert into public.audit_logs (shop_id, user_id, user_name, action, entity, details)
    values (v_shop, v_uid, public.current_full_name(), 'recorded split payment', 'sale',
            jsonb_build_object('receipt_no', v_receipt, 'total', v_total, 'payments', p_payments));
  end if;

  insert into public.offline_sale_sync (shop_id, client_ref, receipt_no, created_by) values (v_shop, v_ref, v_receipt, v_uid);
  return v_receipt;
end;
$$;
grant execute on function public.record_sale_cart_v61(jsonb, jsonb, numeric, text) to authenticated;

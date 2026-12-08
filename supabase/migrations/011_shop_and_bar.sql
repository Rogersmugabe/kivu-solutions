-- ============================================================================
-- KIVU 011 — "Shop & bar": one business with two sections (owner's decision, December 2026)
--
-- A new business type, shop_bar, for a retail shop and a bar run as one business:
--   * Every product is in the Shop section, the Bar section or Both. Stock stays one stock.
--   * Every sale records the section it was made in (sales.section), so sales, reports and
--     receipts show the totals of each section. Old sales and other business types keep null.
--   * The owner can limit a staff member to one section (employees.section). The database
--     refuses a sale of the other section's items by that person, and keeps shop-only staff out
--     of table service (bar tabs).
--   * Available on every plan (Business, Control and Pro).
--
-- How a sale's section is decided (trigger on sales, so the sale functions need no change):
--   1. a product that belongs to one section is sold in that section;
--   2. otherwise (product in Both) the seller's section, if they are limited to one;
--   3. otherwise the section the till was set to, sent by the app as the x-kivu-section request
--      header (Point of sale: Shop or Bar; Tables & orders: Bar);
--   4. otherwise Shop.
--
-- Nothing is deleted. New columns default to 'both' / null. Safe to run again.
-- To undo, see the block at the bottom.
-- ============================================================================

-- 1. The new business type ------------------------------------------------------
alter table public.shops drop constraint if exists shops_business_type_check;
alter table public.shops add constraint shops_business_type_check
  check (business_type = any (array['retail','bar','restaurant','bar_restaurant','shop_bar']));

-- 2. Sections on products, staff and sales -----------------------------------------
alter table public.products  add column if not exists section text not null default 'both';
alter table public.employees add column if not exists section text not null default 'both';
alter table public.sales     add column if not exists section text;

alter table public.products  drop constraint if exists products_section_check;
alter table public.products  add constraint products_section_check  check (section in ('shop','bar','both'));
alter table public.employees drop constraint if exists employees_section_check;
alter table public.employees add constraint employees_section_check check (section in ('shop','bar','both'));
alter table public.sales     drop constraint if exists sales_section_check;
alter table public.sales     add constraint sales_section_check     check (section is null or section in ('shop','bar'));

-- Section a user works in: 'shop', 'bar' or 'both' (owners, and staff not limited).
create or replace function public.kivu_staff_section(p_shop uuid, p_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select e.section from public.employees e
    where e.shop_id = p_shop and e.user_id = p_user and e.active
    order by e.created_at desc limit 1
  ), 'both')
$$;
revoke execute on function public.kivu_staff_section(uuid, uuid) from public, anon;
grant execute on function public.kivu_staff_section(uuid, uuid) to authenticated;

-- Section the app says the till is in (x-kivu-section header), or null.
create or replace function public.kivu_requested_section()
returns text
language plpgsql
stable
as $$
declare v text;
begin
  begin
    v := lower(nullif(current_setting('request.headers', true), '')::json ->> 'x-kivu-section');
  exception when others then v := null;
  end;
  return case when v in ('shop','bar') then v end;
end $$;

-- 3. Every sale gets its section, and limited staff stay in theirs ---------------------
create or replace function public.kivu_sale_section()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
  v_product text;
  v_staff text;
begin
  select business_type into v_type from public.shops where id = new.shop_id;
  if coalesce(v_type, 'retail') <> 'shop_bar' then
    new.section := null;
    return new;
  end if;

  select section into v_product from public.products where id = new.product_id and shop_id = new.shop_id;
  v_staff := public.kivu_staff_section(new.shop_id, coalesce(new.user_id, auth.uid()));

  new.section := coalesce(
    case when v_product in ('shop','bar') then v_product end,
    case when v_staff in ('shop','bar') then v_staff end,
    public.kivu_requested_section(),
    'shop');

  if v_staff in ('shop','bar') and new.section <> v_staff then
    raise exception '% is sold in the % section. You work in the % section only.',
      coalesce(new.product_name, 'This item'), initcap(new.section), initcap(v_staff);
  end if;
  return new;
end $$;

drop trigger if exists kivu_sale_section on public.sales;
create trigger kivu_sale_section before insert on public.sales
  for each row execute function public.kivu_sale_section();

-- 4. Table service (bar tabs) is the Bar section -------------------------------------
create or replace function public.kivu_tab_section_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
  v_product text;
begin
  select business_type into v_type from public.shops where id = new.shop_id;
  if coalesce(v_type, 'retail') <> 'shop_bar' then return new; end if;

  if public.kivu_staff_section(new.shop_id, auth.uid()) = 'shop' then
    raise exception 'You work in the Shop section only. Tables and bar orders are for the Bar section.';
  end if;
  if tg_table_name = 'hospitality_tab_items' then
    select section into v_product from public.products where id = new.product_id and shop_id = new.shop_id;
    if v_product = 'shop' then
      raise exception '% is sold in the Shop section only, not at tables.', coalesce(new.product_name, 'This item');
    end if;
  end if;
  return new;
end $$;

drop trigger if exists kivu_tab_section_guard on public.hospitality_tabs;
create trigger kivu_tab_section_guard before insert on public.hospitality_tabs
  for each row execute function public.kivu_tab_section_guard();
drop trigger if exists kivu_tab_section_guard on public.hospitality_tab_items;
create trigger kivu_tab_section_guard before insert on public.hospitality_tab_items
  for each row execute function public.kivu_tab_section_guard();

-- 5. Setting sections (owner or manager) ------------------------------------------------
create or replace function public.kivu_set_product_section(p_product_ids uuid[], p_section text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.current_shop_id();
  v_count integer;
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if public.current_role() not in ('owner','manager') then
    raise exception 'Only the owner or a manager can change product sections.';
  end if;
  if p_section not in ('shop','bar','both') then raise exception 'Choose Shop, Bar or Both.'; end if;

  update public.products set section = p_section
  where shop_id = v_shop and id = any(p_product_ids) and section is distinct from p_section;
  get diagnostics v_count = row_count;

  if v_count > 0 then
    insert into public.audit_logs(shop_id, user_id, user_name, action, entity, details)
    values (v_shop, auth.uid(), public.current_full_name(), 'changed product section', 'product',
            jsonb_build_object('section', p_section, 'products', v_count));
  end if;
  return v_count;
end $$;
revoke execute on function public.kivu_set_product_section(uuid[], text) from public, anon;
grant execute on function public.kivu_set_product_section(uuid[], text) to authenticated;

create or replace function public.kivu_set_staff_section(p_employee_id uuid, p_section text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.current_shop_id();
  v_emp public.employees%rowtype;
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if public.current_role() not in ('owner','manager') then
    raise exception 'Only the owner or a manager can change where staff work.';
  end if;
  if p_section not in ('shop','bar','both') then raise exception 'Choose Shop, Bar or Both.'; end if;

  select * into v_emp from public.employees where id = p_employee_id and shop_id = v_shop for update;
  if not found then raise exception 'Staff member not found.'; end if;
  if v_emp.section = p_section then return; end if;

  update public.employees set section = p_section where id = p_employee_id;
  insert into public.audit_logs(shop_id, user_id, user_name, action, entity, details)
  values (v_shop, auth.uid(), public.current_full_name(), 'changed staff section', 'employee',
          jsonb_build_object('employee_id', p_employee_id, 'name', v_emp.name, 'from', v_emp.section, 'to', p_section));
end $$;
revoke execute on function public.kivu_set_staff_section(uuid, text) from public, anon;
grant execute on function public.kivu_set_staff_section(uuid, text) to authenticated;

-- 6. Functions that list the bar business types also accept shop_bar ------------------------
-- claim_staff_invite: live definition (2026-12-08); the only change is 'shop_bar' added to the list of business types.
CREATE OR REPLACE FUNCTION public.claim_staff_invite(p_code text, p_full_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_inv public.staff_invites%rowtype;
  v_name text;
  v_staff_phone text := coalesce(auth.jwt() -> 'user_metadata' ->> 'staff_phone','');
  v_login_method text := coalesce(auth.jwt() -> 'user_metadata' ->> 'login_method','');
  v_type text;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if exists(select 1 from public.profiles where id=v_uid) then
    return (select shop_id from public.profiles where id=v_uid);
  end if;

  select * into v_inv
  from public.staff_invites
  where upper(code)=upper(trim(p_code))
  for update;

  if not found then raise exception 'Invalid staff invite code'; end if;
  if v_inv.used_at is not null then raise exception 'This invite code has already been used'; end if;
  if v_inv.expires_at < now() then raise exception 'This invite code has expired'; end if;

  if not exists (
    select 1 from public.shops s
    where s.id=v_inv.shop_id
      and s.plan in ('business','control','pro')
      and coalesce(s.platform_suspended,false)=false
      and (
        (s.subscription_status='trial' and s.trial_ends_at > now())
        or (s.subscription_status='active' and (s.current_period_end is null or s.current_period_end > now() or s.grace_ends_at > now()))
        or (s.subscription_status='grace' and s.grace_ends_at > now())
      )
  ) then
    raise exception 'This business needs active Kivu Business access or higher before staff can join';
  end if;

  select business_type into v_type from public.shops where id=v_inv.shop_id;
  if v_inv.role in ('waiter','kitchen') and coalesce(v_type,'retail') not in ('bar','restaurant','bar_restaurant','shop_bar') then
    raise exception 'This hospitality staff role is not enabled for this business type';
  end if;

  if coalesce(trim(v_staff_phone),'')='' then
    raise exception 'Staff phone number is missing from account registration';
  end if;
  if coalesce(trim(v_inv.phone),'')<>''
     and public.normalize_rw_phone(v_inv.phone)<>public.normalize_rw_phone(v_staff_phone) then
    raise exception 'This phone number does not match the staff invite';
  end if;
  if exists (
    select 1 from public.employees e
    where e.user_id is not null
      and public.normalize_rw_phone(e.phone)=public.normalize_rw_phone(v_staff_phone)
  ) then
    raise exception 'This phone number is already linked to a staff account';
  end if;

  v_name := coalesce(nullif(trim(p_full_name),''),v_inv.employee_name);
  insert into public.profiles(id,full_name,shop_id,role)
  values(v_uid,v_name,v_inv.shop_id,v_inv.role);

  insert into public.employees(shop_id,user_id,name,phone,role,active)
  values(
    v_inv.shop_id,v_uid,v_name,public.normalize_rw_phone(v_staff_phone),
    case v_inv.role
      when 'stock_clerk' then 'Stock Clerk'
      when 'manager' then 'Manager'
      when 'waiter' then 'Waiter'
      when 'kitchen' then 'Kitchen'
      else 'Cashier'
    end,
    true
  );

  update public.staff_invites set used_by=v_uid,used_at=now() where id=v_inv.id;
  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
  values(v_inv.shop_id,v_uid,v_name,'joined business','staff account',jsonb_build_object('role',v_inv.role,'login_method',coalesce(nullif(v_login_method,''),'phone_pin_no_sms')));
  return v_inv.shop_id;
end;
$function$;

-- create_staff_invite: live definition (2026-12-08); the only change is 'shop_bar' added to the list of business types.
CREATE OR REPLACE FUNCTION public.create_staff_invite(p_employee_name text, p_phone text, p_role text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_uid   uuid := auth.uid();
  v_shop  uuid;
  v_role  text;
  v_type  text;
  v_phone text := public.normalize_rw_phone(coalesce(p_phone, ''));
  v_new_role text := lower(trim(coalesce(p_role, '')));
  v_code  text;
  v_try   int := 0;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  select shop_id, role into v_shop, v_role from public.profiles where id = v_uid;
  if v_role is distinct from 'owner' then raise exception 'Only the shop owner can create staff invites.'; end if;

  if not public.account_access_allowed() then
    raise exception 'Your Kivu subscription is not active. Renew it before inviting staff.';
  end if;
  if not public.plan_allows('business') then
    raise exception 'Staff accounts need Kivu Business or higher. Upgrade your plan to invite staff.';
  end if;

  if coalesce(trim(p_employee_name), '') = '' then raise exception 'Employee name is required.'; end if;
  if v_new_role not in ('manager', 'cashier', 'stock_clerk', 'waiter', 'kitchen') then
    raise exception 'Choose a valid role: manager, cashier, stock clerk, waiter or kitchen.';
  end if;

  select business_type into v_type from public.shops where id = v_shop;
  if v_new_role in ('waiter', 'kitchen') and coalesce(v_type, 'retail') not in ('bar', 'restaurant', 'bar_restaurant', 'shop_bar') then
    raise exception 'Waiter and kitchen roles are only for bars and restaurants. Change the business type in Settings first.';
  end if;

  if v_phone !~ '^\+2507[0-9]{8}$' then raise exception 'Enter a valid Rwanda phone number, for example 0788 123 456.'; end if;
  if exists (select 1 from public.employees e where e.user_id is not null and public.normalize_rw_phone(e.phone) = v_phone) then
    raise exception 'This phone number already has a staff account.';
  end if;

  -- Six-character code from the built-in gen_random_uuid() (no pgcrypto needed); retry on the rare clash.
  loop
    v_try := v_try + 1;
    v_code := upper(substring(md5(gen_random_uuid()::text || clock_timestamp()::text) from 1 for 6));
    exit when not exists (select 1 from public.staff_invites where upper(code) = v_code and used_at is null);
    if v_try >= 5 then raise exception 'Could not generate a unique invite code. Try again.'; end if;
  end loop;

  insert into public.staff_invites (shop_id, code, employee_name, phone, role, created_by, expires_at)
  values (v_shop, v_code, trim(p_employee_name), v_phone, v_new_role, v_uid, now() + interval '14 days');

  insert into public.audit_logs (shop_id, user_id, user_name, action, entity, details)
  values (v_shop, v_uid, public.current_full_name(), 'created staff invite', 'staff account',
          jsonb_build_object('employee_name', trim(p_employee_name), 'role', v_new_role, 'phone', v_phone));

  return v_code;
end;
$function$;

-- hospitality_access_allowed: live definition (2026-12-08); the only change is 'shop_bar' added to the list of business types.
CREATE OR REPLACE FUNCTION public.hospitality_access_allowed()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.account_access_allowed()
    and public.current_plan() in ('business','control','pro')
    and exists(
      select 1 from public.shops s
      where s.id=public.current_shop_id()
        and s.business_type in ('bar','restaurant','bar_restaurant','shop_bar')
    )
    and coalesce(
      (select f.enabled from public.shop_feature_flags f where f.shop_id=public.current_shop_id() and f.feature_key='hospitality' limit 1),
      (select f.enabled from public.shop_feature_flags f where f.shop_id is null and f.feature_key='hospitality' limit 1),
      true
    );
$function$;

-- update_shop_settings_v486: live definition (2026-12-08); the only change is 'shop_bar' added to the list of business types.
CREATE OR REPLACE FUNCTION public.update_shop_settings_v486(p_name text, p_phone text, p_receipt_footer text, p_business_type text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_shop uuid := public.current_shop_id();
begin
  if auth.uid() is null or v_shop is null or public.current_role() <> 'owner' then
    raise exception 'Only the shop owner can change business settings';
  end if;
  if not public.account_access_allowed() then
    raise exception 'Kivu Solutions access is not active';
  end if;
  if coalesce(trim(p_name),'') = '' then raise exception 'Business name is required'; end if;
  if p_business_type not in ('retail','bar','restaurant','bar_restaurant','shop_bar') then
    raise exception 'Invalid business type';
  end if;
  update public.shops set
    name = trim(p_name),
    phone = nullif(trim(coalesce(p_phone,'')),''),
    receipt_footer = nullif(trim(coalesce(p_receipt_footer,'')),''),
    business_type = p_business_type
  where id = v_shop and owner_id = auth.uid();
  if not found then raise exception 'Shop not found'; end if;
end $function$;

-- 7. New products can be created straight into a section ---------------------------------
-- kivu_create_products: live definition (2026-12-08); the only change is the new product's section (Shop, Bar or Both).
CREATE OR REPLACE FUNCTION public.kivu_create_products(p_products jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

    insert into public.products (shop_id, name, category, qty, cost, price, low_stock, base_unit, bulk_unit, units_per_bulk, barcode, expiry_date, preferred_supplier_id, section)
    values (
      v_shop, trim(v_row ->> 'name'), nullif(trim(coalesce(v_row ->> 'category', '')), ''), 0,
      round(greatest(coalesce((v_row ->> 'cost')::numeric, 0), 0)), round((v_row ->> 'price')::numeric),
      greatest(coalesce((v_row ->> 'low_stock')::numeric, 0), 0),
      coalesce(nullif(trim(coalesce(v_row ->> 'base_unit', '')), ''), 'Piece'),
      coalesce(nullif(trim(coalesce(v_row ->> 'bulk_unit', '')), ''), 'Carton'),
      greatest(coalesce((v_row ->> 'units_per_bulk')::numeric, 1), 1),
      nullif(trim(coalesce(v_row ->> 'barcode', '')), ''),
      nullif(v_row ->> 'expiry_date', '')::date,
      nullif(v_row ->> 'preferred_supplier_id', '')::uuid,
      case when v_row ->> 'section' in ('shop','bar') then v_row ->> 'section' else 'both' end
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
$function$;

-- Undo (run by hand; keeps every sale):
--   drop trigger if exists kivu_sale_section on public.sales;
--   drop trigger if exists kivu_tab_section_guard on public.hospitality_tabs;
--   drop trigger if exists kivu_tab_section_guard on public.hospitality_tab_items;
--   update public.shops set business_type = 'bar' where business_type = 'shop_bar';
--   then restore the five functions above and the old shops_business_type_check from supabase/backups.

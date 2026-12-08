-- ============================================================================
-- KIVU 009 — No access once a subscription has ended (owner's decision, December 2026)
--
-- When a shop's subscription (or free trial) has ended, after its 3 days of grace, nobody in the
-- shop can see or change anything until the owner renews. There is no free "Lite" fallback any
-- more. The owner can still sign in, see Plan & billing, pay, and read Help.
--
-- Already true before this file: every table rule (RLS) and the sale, stock, expense, shift,
-- supplier and bar functions check account_access_allowed(), which is false once the
-- subscription has ended. This file closes the gaps that were left:
--   1. Eight functions changed data without that check (customer, supplier and staff edits,
--      barcodes, business profile, tax settings). Each is the live definition of 2026-12-08 with
--      the check added as its first step; nothing else in them changes.
--   2. apply_sale_void and apply_stock_adjustment are inner steps of request_or_void_sale,
--      request_or_adjust_stock and review_control_request, which check the role, the plan and
--      approvals first. Any signed-in user could call them directly and skip all of that, so
--      they can now only be called from those functions.
-- Still open on purpose, so the owner can renew and staff can be told why: request_plan_change,
-- the MoMo payment functions, register_app_device, duka_create_ticket (support) and reading
-- the shop, the profile and subscription_payments.
--
-- Safe to run again. Nothing is deleted. To undo part 1, run the matching CREATE OR REPLACE from
-- supabase/backups (local); to undo part 2, run the GRANT lines at the bottom.
-- ============================================================================

-- 1. Subscription check on the functions that lacked it ------------------------
-- remove_customer_safe: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.remove_customer_safe(p_customer_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_name text := public.current_full_name();
  v_customer public.customers%rowtype;
  v_has_history boolean;
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if v_role not in ('owner','manager') then raise exception 'Only an owner or manager can delete customers'; end if;

  select * into v_customer
  from public.customers
  where id=p_customer_id and shop_id=v_shop
  for update;

  if not found then raise exception 'Customer not found'; end if;

  select (
    exists(select 1 from public.credits c where c.shop_id=v_shop and c.customer_id=p_customer_id)
    or exists(select 1 from public.sales s where s.shop_id=v_shop and s.customer_id=p_customer_id)
  ) into v_has_history;

  if v_has_history then
    update public.customers set active=false where id=p_customer_id;
    insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
    values(v_shop,v_uid,v_name,'archived customer','customer',jsonb_build_object('customer_id',p_customer_id,'name',v_customer.name));
    return 'archived';
  else
    delete from public.customers where id=p_customer_id and shop_id=v_shop;
    insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
    values(v_shop,v_uid,v_name,'deleted customer','customer',jsonb_build_object('customer_id',p_customer_id,'name',v_customer.name));
    return 'deleted';
  end if;
end;
$function$;

-- remove_supplier_safe: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.remove_supplier_safe(p_supplier_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_name text := public.current_full_name();
  v_supplier public.suppliers%rowtype;
  v_has_history boolean;
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if v_role not in ('owner','manager') then raise exception 'Only an owner or manager can delete suppliers'; end if;

  select * into v_supplier
  from public.suppliers
  where id=p_supplier_id and shop_id=v_shop
  for update;

  if not found then raise exception 'Supplier not found'; end if;

  select (
    exists(select 1 from public.supplier_purchases p where p.shop_id=v_shop and p.supplier_id=p_supplier_id)
    or exists(select 1 from public.supplier_payments p where p.shop_id=v_shop and p.supplier_id=p_supplier_id)
  ) into v_has_history;

  -- Always detach as preferred supplier before deletion/archive.
  update public.products
  set preferred_supplier_id=null
  where shop_id=v_shop and preferred_supplier_id=p_supplier_id;

  if v_has_history then
    update public.suppliers set active=false where id=p_supplier_id;
    insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
    values(v_shop,v_uid,v_name,'archived supplier','supplier',jsonb_build_object('supplier_id',p_supplier_id,'name',v_supplier.name));
    return 'archived';
  else
    delete from public.suppliers where id=p_supplier_id and shop_id=v_shop;
    insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
    values(v_shop,v_uid,v_name,'deleted supplier','supplier',jsonb_build_object('supplier_id',p_supplier_id,'name',v_supplier.name));
    return 'deleted';
  end if;
end;
$function$;

-- set_employee_active: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.set_employee_active(p_employee_id uuid, p_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_name text := public.current_full_name();

  v_emp public.employees%rowtype;
begin

  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if v_uid is null or v_shop is null then
    raise exception 'Not authenticated';
  end if;


  if v_role not in ('owner','manager') then
    raise exception 'Only an owner or manager can change staff access';
  end if;


  select *
  into v_emp
  from public.employees
  where id = p_employee_id
    and shop_id = v_shop
  for update;


  if not found then
    raise exception 'Employee not found';
  end if;


  if v_emp.user_id = v_uid then
    raise exception 'You cannot disable your own account';
  end if;


  update public.employees
  set active = p_active
  where id = v_emp.id;


  insert into public.audit_logs(
    shop_id,
    user_id,
    user_name,
    action,
    entity,
    details
  )
  values(
    v_shop,
    v_uid,
    v_name,

    case
      when p_active
        then 'reactivated staff'
      else 'disabled staff'
    end,

    'employee',

    jsonb_build_object(
      'employee_id', v_emp.id,
      'employee_name', v_emp.name,
      'employee_user_id', v_emp.user_id,
      'active', p_active
    )
  );

end;
$function$;

-- update_customer_details: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.update_customer_details(p_customer_id uuid, p_name text, p_phone text DEFAULT NULL::text, p_email text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_name text := public.current_full_name();
  v_old public.customers%rowtype;
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if v_role not in ('owner','manager') then raise exception 'Only an owner or manager can edit customers'; end if;
  if nullif(trim(p_name),'') is null then raise exception 'Customer name is required'; end if;

  select * into v_old
  from public.customers
  where id=p_customer_id and shop_id=v_shop
  for update;

  if not found then raise exception 'Customer not found'; end if;

  update public.customers
  set name=trim(p_name), phone=nullif(trim(coalesce(p_phone,'')),''), email=nullif(trim(coalesce(p_email,'')),'')
  where id=p_customer_id and shop_id=v_shop;

  -- Keep outstanding credit display names synchronized.
  update public.credits
  set customer=trim(p_name)
  where shop_id=v_shop and customer_id=p_customer_id;

  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
  values(v_shop,v_uid,v_name,'updated customer','customer',jsonb_build_object(
    'customer_id',p_customer_id,'old_name',v_old.name,'new_name',trim(p_name),
    'old_phone',v_old.phone,'new_phone',p_phone,'old_email',v_old.email,'new_email',p_email
  ));
end;
$function$;

-- update_product_barcode: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.update_product_barcode(p_product_id uuid, p_barcode text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_shop uuid:=public.current_shop_id(); v_code text:=nullif(trim(coalesce(p_barcode,'')),'');
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if public.current_role() not in ('owner','manager') then raise exception 'Only an owner or manager can edit product barcodes'; end if;
  if v_code is not null and exists(select 1 from public.products where shop_id=v_shop and barcode=v_code and id<>p_product_id) then
    raise exception 'That barcode is already assigned to another product';
  end if;
  update public.products set barcode=v_code where id=p_product_id and shop_id=v_shop;
  if not found then raise exception 'Product not found'; end if;
  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
  values(v_shop,auth.uid(),public.current_full_name(),'updated product barcode','product',jsonb_build_object('product_id',p_product_id,'barcode',v_code));
end $function$;

-- update_shop_profile_v41: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.update_shop_profile_v41(p_name text, p_province text, p_district text, p_sector text, p_cell text, p_language text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_shop uuid:=public.current_shop_id(); v_role text:=public.current_role();
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if v_role<>'owner' then raise exception 'Only the owner can update business profile'; end if;
  if p_language not in ('en','rw','fr') then raise exception 'Invalid language'; end if;
  update public.shops
  set name=trim(p_name),province=nullif(trim(coalesce(p_province,'')),''),district=nullif(trim(coalesce(p_district,'')),''),sector=nullif(trim(coalesce(p_sector,'')),''),cell=nullif(trim(coalesce(p_cell,'')),''),preferred_language=p_language
  where id=v_shop;
end $function$;

-- update_shop_tax_settings: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.update_shop_tax_settings(p_tax_rate numeric, p_tax_label text, p_tax_number text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if public.current_role()<>'owner' then raise exception 'Only the owner can change tax settings'; end if;
  if p_tax_rate is null or p_tax_rate<0 or p_tax_rate>100 then raise exception 'Tax rate must be between 0 and 100'; end if;
  update public.shops set tax_rate=p_tax_rate,tax_label=coalesce(nullif(trim(p_tax_label),''),'VAT'),tax_number=nullif(trim(coalesce(p_tax_number,'')),'') where id=public.current_shop_id();
end $function$;

-- update_supplier_details: live definition (2026-12-08) with the subscription check added at the top.
CREATE OR REPLACE FUNCTION public.update_supplier_details(p_supplier_id uuid, p_name text, p_phone text DEFAULT NULL::text, p_address text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_shop uuid := public.current_shop_id();
  v_role text := public.current_role();
  v_name text := public.current_full_name();
  v_old public.suppliers%rowtype;
begin
  if not public.account_access_allowed() then
    raise exception 'This Kivu subscription has ended. Renew it in Plan & billing to continue.';
  end if;
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if v_role not in ('owner','manager') then raise exception 'Only an owner or manager can edit suppliers'; end if;
  if nullif(trim(p_name),'') is null then raise exception 'Supplier name is required'; end if;

  select * into v_old
  from public.suppliers
  where id=p_supplier_id and shop_id=v_shop
  for update;

  if not found then raise exception 'Supplier not found'; end if;

  update public.suppliers
  set name=trim(p_name), phone=nullif(trim(coalesce(p_phone,'')),''),
      address=nullif(trim(coalesce(p_address,'')),''), notes=nullif(trim(coalesce(p_notes,'')),'')
  where id=p_supplier_id and shop_id=v_shop;

  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
  values(v_shop,v_uid,v_name,'updated supplier','supplier',jsonb_build_object(
    'supplier_id',p_supplier_id,'old_name',v_old.name,'new_name',trim(p_name),
    'old_phone',v_old.phone,'new_phone',p_phone,'old_address',v_old.address,'new_address',p_address
  ));
end;
$function$;

-- 2. Inner void / stock steps: callable only from the checked functions --------
revoke execute on function public.apply_sale_void(uuid, text, uuid, text) from public, anon, authenticated;
revoke execute on function public.apply_stock_adjustment(uuid, numeric, text, uuid, text, uuid, text, uuid) from public, anon, authenticated;

-- Undo part 2:
-- grant execute on function public.apply_sale_void(uuid, text, uuid, text) to anon, authenticated;
-- grant execute on function public.apply_stock_adjustment(uuid, numeric, text, uuid, text, uuid, text, uuid) to anon, authenticated;

-- ============================================================================
-- KIVU 018 — The business type is chosen at registration and then locked
-- (client feedback, December 2026: "someone can change his profile as he wishes; when registering,
-- all must be done there"). The owner decided the business type is the risky field: only a Kivu
-- platform admin may change it after registration, with a reason, and the change is logged.
--
-- How it works:
--   * create_owner_shop now also takes the business type, phone and location chosen on the
--     registration form. The extra arguments have defaults, so an older app that sends only the
--     business name and owner name still works (its shop starts as 'retail', the safest type).
--   * update_shop_settings_v486 (owner, Settings → Business) still saves name, phone and receipt
--     footer, but refuses a different business type.
--   * A trigger on shops refuses any change of business_type unless it comes from the new admin
--     function duka_set_business_type, so no other function or path can change it either.
--   * duka_set_business_type: platform admins who can open the shop (not billing-only admins);
--     a reason is required and the change goes to the platform audit log.
--
-- Changes three functions and adds one function and one trigger. No data is changed.
-- Safe to run again. Undo at the bottom.
-- ============================================================================

-- 1. Registration: the owner's shop is created with everything chosen on the form ----------
drop function if exists public.create_owner_shop(text, text);

create or replace function public.create_owner_shop(
  p_shop_name text,
  p_full_name text,
  p_business_type text default 'retail',
  p_phone text default null,
  p_province text default null,
  p_district text default null
)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_shop uuid;
  v_type text := lower(trim(coalesce(p_business_type, 'retail')));
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  if exists (select 1 from public.profiles where id = v_uid) then
    select shop_id into v_shop from public.profiles where id = v_uid;
    return v_shop;
  end if;

  if coalesce(trim(p_shop_name), '') = '' then
    raise exception 'Business name is required';
  end if;
  if v_type = '' then v_type := 'retail'; end if;
  if v_type not in ('retail','bar','restaurant','bar_restaurant','shop_bar') then
    raise exception 'Invalid business type';
  end if;

  insert into public.shops(
    name, owner_id, plan, subscription_status, subscription_started_at, trial_ends_at,
    business_type, phone, province, district
  )
  values(
    trim(p_shop_name), v_uid, 'control', 'trial', now(), now() + interval '7 days',
    v_type,
    nullif(trim(coalesce(p_phone, '')), ''),
    nullif(trim(coalesce(p_province, '')), ''),
    nullif(trim(coalesce(p_district, '')), '')
  )
  returning id into v_shop;

  insert into public.profiles(id, full_name, shop_id, role)
  values(v_uid, coalesce(trim(p_full_name), ''), v_shop, 'owner');

  return v_shop;
end;
$function$;

-- 2. Only the admin function may change a business type -----------------------------------
create or replace function public.kivu_lock_business_type()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if new.business_type is distinct from old.business_type
     and coalesce(current_setting('kivu.business_type_change', true), '') <> 'admin' then
    raise exception 'The business type is fixed after registration. Contact Kivu support to change it.';
  end if;
  return new;
end;
$function$;

drop trigger if exists kivu_lock_business_type on public.shops;
create trigger kivu_lock_business_type
  before update of business_type on public.shops
  for each row execute function public.kivu_lock_business_type();

-- 3. Settings → Business: the owner can no longer change the type -------------------------
-- update_shop_settings_v486: definition from 011; the only change is that a different
-- business type is refused (the app sends the current one).
create or replace function public.update_shop_settings_v486(p_name text, p_phone text, p_receipt_footer text, p_business_type text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_shop uuid := public.current_shop_id(); v_type text;
begin
  if auth.uid() is null or v_shop is null or public.current_role() <> 'owner' then
    raise exception 'Only the shop owner can change business settings';
  end if;
  if not public.account_access_allowed() then
    raise exception 'Kivu Solutions access is not active';
  end if;
  if coalesce(trim(p_name),'') = '' then raise exception 'Business name is required'; end if;
  select business_type into v_type from public.shops where id = v_shop and owner_id = auth.uid();
  if not found then raise exception 'Shop not found'; end if;
  if p_business_type is not null and p_business_type is distinct from coalesce(v_type, 'retail') then
    raise exception 'The business type is fixed after registration. Contact Kivu support to change it.';
  end if;
  update public.shops set
    name = trim(p_name),
    phone = nullif(trim(coalesce(p_phone,'')),''),
    receipt_footer = nullif(trim(coalesce(p_receipt_footer,'')),'')
  where id = v_shop and owner_id = auth.uid();
end $function$;

-- 4. Platform admin: change a shop's business type, with a reason --------------------------
create or replace function public.duka_set_business_type(p_shop_id uuid, p_business_type text, p_reason text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_old text;
  v_type text := lower(trim(coalesce(p_business_type, '')));
begin
  if not public.duka_admin_can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if exists (select 1 from public.duka_admins where user_id = auth.uid() and active = true and admin_role = 'billing') then
    raise exception 'Billing access is limited to billing workflows';
  end if;
  if v_type not in ('retail','bar','restaurant','bar_restaurant','shop_bar') then
    raise exception 'Invalid business type';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Reason is required'; end if;

  select business_type into v_old from public.shops where id = p_shop_id;
  if not found then raise exception 'Shop not found'; end if;
  if v_old is not distinct from v_type then return; end if;

  perform set_config('kivu.business_type_change', 'admin', true);
  update public.shops set
    business_type = v_type,
    -- Only a Shop & bar business keeps a separate bar MoMo code (same rule as 015).
    bar_momo_merchant_code = case when v_type = 'shop_bar' then bar_momo_merchant_code else null end
  where id = p_shop_id;
  perform set_config('kivu.business_type_change', '', true);

  perform public.log_platform_action('changed business type', p_shop_id, trim(p_reason),
    jsonb_build_object('from', v_old, 'to', v_type));
end;
$function$;

revoke all on function public.duka_set_business_type(uuid, text, text) from public, anon;
grant execute on function public.duka_set_business_type(uuid, text, text) to authenticated;
revoke all on function public.create_owner_shop(text, text, text, text, text, text) from public, anon;
grant execute on function public.create_owner_shop(text, text, text, text, text, text) to authenticated;

-- ============================================================================
-- UNDO (run by hand if needed):
--   drop trigger if exists kivu_lock_business_type on public.shops;
--   drop function if exists public.kivu_lock_business_type();
--   drop function if exists public.duka_set_business_type(uuid, text, text);
--   drop function if exists public.create_owner_shop(text, text, text, text, text, text);
--   then re-run create_owner_shop(text, text) from supabase/backups/2026-12-09-before-017.sql
--   and update_shop_settings_v486 from supabase/migrations/011_shop_and_bar.sql.
-- ============================================================================

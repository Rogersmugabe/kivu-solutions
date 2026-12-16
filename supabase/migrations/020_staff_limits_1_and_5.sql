-- ============================================================================
-- KIVU 020 — Fewer staff accounts: Kivu Business 1, Kivu Control 5, Kivu Pro unlimited
-- (client feedback, December 2026; decided by the owner on 2026-12-16).
--
-- The owner never counts. Active staff and unused invites each take a place (same as 008).
--
-- A shop with more staff than its plan allows has the extra switched off, now and whenever its
-- plan changes later (for example Control -> Business):
--   1. Unused invites are cancelled first (newest first): they stop working at once.
--   2. Then active staff are switched off, newest first; the earliest added stay on.
--   Switched-off staff are not deleted: their sales and history stay, and the owner can switch
--   them back on after an upgrade, or swap who is on (switch one off, another on).
--   Each switch-off goes to the shop's activity log, and the owner gets a notification.
--   A switched-off staff member can no longer do anything (account_access_allowed needs an
--   active staff row), as when an owner disables someone today.
--
-- Only Kivu Business and Kivu Control shops are switched off this way. Retired plans (Lite,
-- One-Time) keep the 008 rule: no new staff, nobody switched off.
--
-- Replaces two functions from 008, adds two functions and one trigger, and switches off extra
-- staff in shops that are over the new limits. Safe to run again. Undo at the bottom.
-- ============================================================================

-- 1. The new limits ----------------------------------------------------------------------
create or replace function public.kivu_staff_limit(p_plan text)
returns integer
language sql
immutable
as $$
  select case p_plan
    when 'business' then 1
    when 'control'  then 5
    when 'pro'      then null  -- unlimited
    else 0
  end
$$;

-- 2. Adding staff: definition from 008, with the new numbers, and the owner never counted --
create or replace function public.kivu_enforce_staff_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan  text;
  v_owner uuid;
  v_limit integer;
  v_used  integer;
begin
  -- Only adding someone counts: a new invite, a new staff row, or re-enabling a disabled one.
  if tg_table_name = 'employees' then
    if tg_op = 'UPDATE' and not (coalesce(new.active, true) and old.active is false) then return new; end if;
    if tg_op = 'INSERT' and new.active is false then return new; end if;
    -- The owner's own row (if any) never takes a place.
    if lower(coalesce(new.role, '')) = 'owner' then return new; end if;
  end if;

  select plan, owner_id into v_plan, v_owner from public.shops where id = new.shop_id;
  v_limit := public.kivu_staff_limit(v_plan);
  if v_limit is null then return new; end if;
  if tg_table_name = 'employees' and new.user_id is not null and new.user_id = v_owner then return new; end if;

  select count(*) into v_used from public.employees e
   where e.shop_id = new.shop_id and e.active
     and lower(coalesce(e.role, '')) <> 'owner'
     and (e.user_id is null or e.user_id <> v_owner)
     and (tg_op = 'INSERT' or e.id <> new.id);
  -- Unused invites hold a place too, but not when the invite itself is being claimed.
  if tg_table_name = 'staff_invites' then
    v_used := v_used + (select count(*) from public.staff_invites
                         where shop_id = new.shop_id and used_at is null and expires_at > now());
  end if;

  if v_used >= v_limit then
    raise exception '%', case v_plan
      when 'business' then 'Kivu Business includes 1 staff account. Move to Kivu Control for up to 5, or Kivu Pro for unlimited staff.'
      when 'control'  then 'Kivu Control includes up to 5 staff accounts. Move to Kivu Pro for unlimited staff.'
      else 'Staff accounts need Kivu Business or higher.'
    end;
  end if;
  return new;
end;
$$;

-- 3. Switch off the extra staff of one shop -----------------------------------------------
create or replace function public.kivu_apply_staff_limit(p_shop_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan  text;
  v_owner uuid;
  v_limit integer;
  v_active integer;
  v_invites integer;
  v_over integer;
  v_done integer := 0;
  v_names text[] := '{}';
  r record;
begin
  select plan, owner_id into v_plan, v_owner from public.shops where id = p_shop_id;
  if not found or v_plan not in ('business', 'control') then return 0; end if;
  v_limit := public.kivu_staff_limit(v_plan);

  select count(*) into v_active from public.employees e
   where e.shop_id = p_shop_id and e.active
     and lower(coalesce(e.role, '')) <> 'owner' and (e.user_id is null or e.user_id <> v_owner);
  select count(*) into v_invites from public.staff_invites
   where shop_id = p_shop_id and used_at is null and expires_at > now();
  v_over := v_active + v_invites - v_limit;
  if v_over <= 0 then return 0; end if;

  -- Unused invites go first, newest first.
  for r in select id, employee_name from public.staff_invites
            where shop_id = p_shop_id and used_at is null and expires_at > now()
            order by created_at desc, id desc limit v_over loop
    update public.staff_invites set expires_at = now() where id = r.id;
    insert into public.audit_logs (shop_id, user_name, action, entity, details)
    values (p_shop_id, 'Kivu', 'Invite cancelled: plan staff limit', 'staff_invites',
            jsonb_build_object('invite_id', r.id, 'name', r.employee_name, 'plan', v_plan, 'limit', v_limit));
    v_over := v_over - 1;
  end loop;

  -- Then staff, newest first: the earliest added stay on.
  if v_over > 0 then
    for r in select e.id, e.name from public.employees e
              where e.shop_id = p_shop_id and e.active
                and lower(coalesce(e.role, '')) <> 'owner' and (e.user_id is null or e.user_id <> v_owner)
              order by e.created_at desc nulls last, e.id desc limit v_over loop
      update public.employees set active = false where id = r.id;
      insert into public.audit_logs (shop_id, user_name, action, entity, details)
      values (p_shop_id, 'Kivu', 'Staff switched off: plan staff limit', 'employees',
              jsonb_build_object('employee_id', r.id, 'name', r.name, 'plan', v_plan, 'limit', v_limit));
      v_names := v_names || r.name;
      v_done := v_done + 1;
    end loop;
  end if;

  insert into public.shop_notifications (shop_id, notification_type, title, message)
  values (p_shop_id, 'subscription', 'Staff accounts switched off',
          case v_plan when 'business' then 'Kivu Business includes 1 staff account.' else 'Kivu Control includes up to 5 staff accounts.' end
          || case when v_done > 0 then ' Switched off: ' || array_to_string(v_names, ', ') || '.' else '' end
          || ' Unused invites were cancelled. The staff added first stay on. You can swap who is on in Staff & roles, or upgrade to switch everyone back on.');
  return v_done;
end;
$$;

revoke all on function public.kivu_apply_staff_limit(uuid) from public, anon, authenticated;

-- 4. Whenever a shop's plan changes, apply the new limit -----------------------------------
create or replace function public.kivu_staff_limit_on_plan_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.plan is distinct from old.plan then
    perform public.kivu_apply_staff_limit(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists kivu_staff_limit_on_plan_change on public.shops;
create trigger kivu_staff_limit_on_plan_change
  after update of plan on public.shops
  for each row execute function public.kivu_staff_limit_on_plan_change();

-- 5. Shops over the new limits today --------------------------------------------------------
do $$
declare s record;
begin
  for s in select id from public.shops where plan in ('business', 'control') loop
    perform public.kivu_apply_staff_limit(s.id);
  end loop;
end $$;

-- ============================================================================
-- UNDO (run by hand if needed):
--   drop trigger if exists kivu_staff_limit_on_plan_change on public.shops;
--   drop function if exists public.kivu_staff_limit_on_plan_change();
--   drop function if exists public.kivu_apply_staff_limit(uuid);
--   then re-run kivu_staff_limit and kivu_enforce_staff_limit from 008_plan_packaging.sql.
-- Staff switched off by step 5 stay off: the activity log ("Staff switched off: plan staff
-- limit") lists them; the owner, or an update by hand, can switch them back on.
-- ============================================================================

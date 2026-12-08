-- ============================================================================
-- KIVU 006 — Stop selling Kivu Lite and Kivu One-Time
-- Owner's decision (December 2026): the plans on sale are Kivu Business (5,000 RWF / month),
-- Kivu Control (10,000) and Kivu Pro (20,000).
--   * Shops already on Kivu Lite keep it until their paid month ends. They cannot renew it;
--     after that they choose one of the three plans.
--   * Shops on Kivu One-Time paid once and keep it.
-- Safe to run at any time and safe to run again. It changes no existing shop or payment.
--
--   1. kivu_plan_price() no longer prices basic or one_time, so the momo-pay function refuses
--      them ("Could not price this plan").
--   2. No new subscription payment can be recorded for basic or one_time, by any route
--      (Mobile Money, or Platinum Tech recording a payment by hand).
--   4. request_plan_change() (the "Request this plan" button) refuses basic and one_time. The rest
--      of the function is unchanged from the live version of 2026-12-08.
--   3. The app cannot move a shop onto basic or one_time. A shop already on it can stay on it.
--      Like 005, this checks current_user, so Kivu's own database functions and scheduled jobs
--      (which run as their owner) are not blocked; they cannot record a retired-plan payment (2).
--
-- Also redeploy the momo-pay Edge Function (supabase/functions/momo-pay), which now lists only
-- business, control and pro, so the app gets a clear "Choose a plan" message.
-- To undo: run the kivu_plan_price() from 003 again and drop the two triggers at the bottom.
-- ============================================================================

-- 1. Prices in whole RWF. Keep in step with OFFERED_PLANS in src/lib/access.ts.
create or replace function public.kivu_plan_price(p_plan text)
returns integer
language sql
immutable
as $$
  select case p_plan
    when 'business' then 5000
    when 'control'  then 10000
    when 'pro'      then 20000
  end
$$;

grant execute on function public.kivu_plan_price(text) to authenticated, service_role;

-- 2. No new payments for retired plans ----------------------------------------
create or replace function public.kivu_refuse_retired_plan_payment()
returns trigger
language plpgsql
as $$
begin
  if new.plan in ('basic', 'one_time') then
    raise exception 'Kivu Lite and Kivu One-Time are no longer sold. Choose Kivu Business, Kivu Control or Kivu Pro.';
  end if;
  return new;
end;
$$;

drop trigger if exists kivu_refuse_retired_plan_payment on public.subscription_payments;
create trigger kivu_refuse_retired_plan_payment
  before insert on public.subscription_payments
  for each row execute function public.kivu_refuse_retired_plan_payment();

-- 3. No shop moves onto a retired plan ----------------------------------------
create or replace function public.kivu_refuse_retired_plan_switch()
returns trigger
language plpgsql
as $$
begin
  if current_user in ('authenticated', 'anon')
     and new.plan in ('basic', 'one_time') and new.plan is distinct from old.plan then
    raise exception 'Kivu Lite and Kivu One-Time are no longer sold. Choose Kivu Business, Kivu Control or Kivu Pro.';
  end if;
  return new;
end;
$$;

drop trigger if exists kivu_refuse_retired_plan_switch on public.shops;
create trigger kivu_refuse_retired_plan_switch
  before update of plan on public.shops
  for each row execute function public.kivu_refuse_retired_plan_switch();

-- 4. Plan requests only for plans on sale -----------------------------------------
CREATE OR REPLACE FUNCTION public.request_plan_change(p_plan text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

declare v_shop uuid:=public.current_shop_id(); v_id uuid; v_name text:=public.current_full_name();

begin

  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;

  if public.current_role()<>'owner' then raise exception 'Only the business owner can request a plan change'; end if;

  if p_plan in ('basic','one_time') then raise exception 'Kivu Lite and Kivu One-Time are no longer sold. Choose Kivu Business, Kivu Control or Kivu Pro.'; end if;
  if p_plan not in ('business','control','pro') then raise exception 'Invalid plan'; end if;

  if exists(select 1 from public.support_tickets where shop_id=v_shop and status in ('open','in_progress','waiting_customer') and subject='Plan change request: '||p_plan) then

    select id into v_id from public.support_tickets where shop_id=v_shop and status in ('open','in_progress','waiting_customer') and subject='Plan change request: '||p_plan order by created_at desc limit 1;

    return v_id;

  end if;

  insert into public.support_tickets(shop_id,subject,description,priority,status,created_by,created_by_name)

  values(v_shop,'Plan change request: '||p_plan,'Owner requested plan change from '||coalesce(public.current_plan(),'unknown')||' to '||p_plan||'. Payment/activation must be confirmed by Platinum Tech.','normal','open',auth.uid(),v_name)

  returning id into v_id;

  insert into public.shop_notifications(shop_id,notification_type,title,message)

  values(v_shop,'subscription','Plan request received','Platinum Tech received your request for the '||p_plan||' plan. Your current plan remains active until payment/activation is confirmed.');

  return v_id;

end $function$
;

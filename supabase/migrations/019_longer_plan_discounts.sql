-- ============================================================================
-- KIVU 019 — Cheaper prices for paying 6 or 12 months ahead
-- (client feedback, December 2026; prices decided by the owner on 2026-12-16).
--
--   Plan        1 month   3 months   6 months   12 months
--   Business      5,000     15,000     27,500      50,000
--   Control      10,000     30,000     55,000     100,000
--   Pro          20,000     60,000    110,000     200,000
--
-- 1 and 3 months stay at the monthly price x months. 6 months saves half a month;
-- 12 months is 10 months' price (2 months free).
--
-- How it works:
--   * New function kivu_plan_total(plan, months) holds the table above. It is the only place
--     the database works out what an owner pays.
--   * kivu_submit_manual_payment (016) now records kivu_plan_total instead of price x months.
--     Its only change; every check stays the same.
--   * Payments already recorded keep their amounts.
--
-- Adds one function and replaces one. No data is changed. Safe to run again. Undo at the bottom.
-- ============================================================================

-- 1. What an owner pays for a plan and a number of months -----------------------------------
create or replace function public.kivu_plan_total(p_plan text, p_months integer)
returns integer
language sql
immutable
as $$
  select case
    when p_months in (1, 3) then public.kivu_plan_price(p_plan) * p_months
    when p_months = 6 then case p_plan when 'business' then 27500 when 'control' then 55000 when 'pro' then 110000 end
    when p_months = 12 then case p_plan when 'business' then 50000 when 'control' then 100000 when 'pro' then 200000 end
  end
$$;

grant execute on function public.kivu_plan_total(text, integer) to authenticated, service_role;

-- 2. The owner sends the transaction ID: definition from 016, now charging kivu_plan_total ---
create or replace function public.kivu_submit_manual_payment(p_plan text, p_months integer, p_method text, p_reference text, p_payer_phone text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_shop uuid := public.current_shop_id();
  v_ref text := upper(regexp_replace(coalesce(p_reference, ''), '\s', '', 'g'));
  v_price integer;
  v_id uuid;
begin
  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if public.current_role() <> 'owner' then raise exception 'Only the business owner can pay for the plan'; end if;
  if p_plan not in ('business', 'control', 'pro') then raise exception 'Choose Kivu Business, Kivu Control or Kivu Pro.'; end if;
  if p_months is null or p_months not in (1, 3, 6, 12) then raise exception 'Choose 1, 3, 6 or 12 months.'; end if;
  if p_method not in ('MTN MoMo', 'Airtel Money', 'Bank') then raise exception 'Choose how you paid.'; end if;
  if v_ref !~ '^[A-Z0-9][A-Z0-9./-]{4,39}$' then
    raise exception 'Enter the transaction ID from the payment message (5 to 40 letters or numbers).';
  end if;

  -- Same transaction ID sent twice at the same moment: the second one waits here, then is refused.
  perform pg_advisory_xact_lock(hashtext('kivu_pay_ref:' || v_ref));
  if exists (select 1 from public.subscription_payments
              where upper(reference) = v_ref and status in ('pending', 'confirmed')) then
    raise exception 'This transaction ID has already been sent. Each payment can be used once.';
  end if;
  if exists (select 1 from public.subscription_payments
              where shop_id = v_shop and provider = 'manual' and status = 'pending') then
    raise exception 'A payment is already waiting for confirmation. Wait for it to be confirmed or rejected.';
  end if;
  if (select count(*) from public.subscription_payments
       where shop_id = v_shop and provider = 'manual' and created_at > now() - interval '1 day') >= 5 then
    raise exception 'Too many payments sent today. Contact Platinum Tech.';
  end if;

  v_price := public.kivu_plan_total(p_plan, p_months);
  if v_price is null then raise exception 'Could not price this plan.'; end if;

  insert into public.subscription_payments (shop_id, plan, months, amount, status, payment_method, provider, reference, payer_phone, requested_by, note)
  values (v_shop, p_plan, p_months, v_price, 'pending', p_method, 'manual', v_ref,
          nullif(left(regexp_replace(coalesce(p_payer_phone, ''), '[^0-9+]', '', 'g'), 20), ''),
          auth.uid(), p_method || ' · ' || p_months || ' month' || case when p_months = 1 then '' else 's' end || ' · waiting for confirmation')
  returning id into v_id;

  insert into public.shop_notifications (shop_id, notification_type, title, message)
  values (v_shop, 'subscription', 'Payment received for checking',
          'Platinum Tech will check your payment (' || v_ref || ') and unlock your plan as soon as it is confirmed.');
  return v_id;
end;
$$;

revoke all on function public.kivu_submit_manual_payment(text, integer, text, text, text) from public, anon;
grant execute on function public.kivu_submit_manual_payment(text, integer, text, text, text) to authenticated;

-- ============================================================================
-- UNDO (run by hand if needed):
--   re-run kivu_submit_manual_payment from supabase/migrations/016_pay_by_code.sql, then
--   drop function if exists public.kivu_plan_total(text, integer);
-- ============================================================================

-- ============================================================================
-- KIVU 016 — Pay for a plan with Kivu's MoMo Pay code, then enter the transaction ID
-- (owner's request, December 2026: the automatic Mobile Money prompt was not working; every
-- Relworx request was refused with "API disabled for this account").
--
-- How it works:
--   1. Platinum Tech saves Kivu's own payment details once (MTN MoMo Pay merchant code, or an MTN
--      MoMo number until the code is ready, Airtel Money number, bank details) with duka_set_pay_settings. Every signed-in owner can read them.
--   2. The owner pays from their own phone (*182*8*1*<code>#) or by Airtel / bank, then sends the
--      transaction ID with kivu_submit_manual_payment. The price is set here, never by the phone.
--      The payment is 'pending' (provider 'manual'): nothing unlocks yet.
--   3. Platinum Tech checks it against the MoMo / bank statement and confirms or rejects it with
--      duka_review_manual_payment. Confirming extends the plan exactly like an automatic MoMo
--      payment (kivu_confirm_momo_payment, from 003); the shops row changes, so every open app of
--      that shop unlocks at once (010).
--
-- Rules the database enforces:
--   * Only the shop owner submits; it works after the subscription has ended (that is when it is
--     needed), like request_plan_change.
--   * Only Kivu Business, Control and Pro, for 1, 3, 6 or 12 months.
--   * A transaction ID can be used once: it is refused while another payment with the same ID is
--     waiting or confirmed (any shop). A rejected one can be sent again.
--   * One waiting payment per shop at a time, and at most 5 submissions per shop per day.
--   * Only billing admins (super_admin, national_admin, billing) review, and the same transaction
--     ID cannot be confirmed twice. Every review is in the platform audit log.
--
-- Additive: one new table and four functions. Nothing is deleted or changed in existing payments.
-- Safe to run again. Undo at the bottom.
-- ============================================================================

-- 1. Kivu's own payment details: one row.
create table if not exists public.kivu_pay_settings (
  id boolean primary key default true check (id),
  momo_merchant_code text check (momo_merchant_code is null or momo_merchant_code ~ '^[0-9]{4,12}$'),
  momo_name text,
  momo_number text,
  airtel_number text,
  airtel_name text,
  bank_details text,
  updated_at timestamptz default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.kivu_pay_settings add column if not exists momo_number text;
insert into public.kivu_pay_settings (id) values (true) on conflict (id) do nothing;

alter table public.kivu_pay_settings enable row level security;
drop policy if exists "pay settings read" on public.kivu_pay_settings;
create policy "pay settings read" on public.kivu_pay_settings for select to authenticated using (true);
revoke insert, update, delete on public.kivu_pay_settings from public, anon, authenticated;
grant select on public.kivu_pay_settings to authenticated;

-- 2. Platinum Tech saves the payment details.
create or replace function public.duka_set_pay_settings(p_momo_code text, p_momo_number text, p_momo_name text, p_airtel_number text, p_airtel_name text, p_bank_details text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  a public.duka_admins%rowtype;
  v_code text := nullif(regexp_replace(coalesce(p_momo_code, ''), '\D', '', 'g'), '');
  v_momo_number text := nullif(regexp_replace(coalesce(p_momo_number, ''), '[^0-9+]', '', 'g'), '');
  v_airtel text := nullif(regexp_replace(coalesce(p_airtel_number, ''), '[^0-9+]', '', 'g'), '');
begin
  select * into a from public.duka_admins where user_id = auth.uid() and active = true;
  if not found or a.admin_role not in ('super_admin', 'national_admin', 'billing') then raise exception 'Billing permission required'; end if;
  if v_code is not null and v_code !~ '^[0-9]{4,12}$' then raise exception 'The MoMo Pay merchant code must be 4 to 12 digits.'; end if;
  if v_momo_number is not null and v_momo_number !~ '^\+?[0-9]{9,15}$' then raise exception 'Enter the MTN MoMo number as a phone number, e.g. 0788123456.'; end if;

  update public.kivu_pay_settings
     set momo_merchant_code = v_code,
         momo_number = v_momo_number,
         momo_name = nullif(left(trim(coalesce(p_momo_name, '')), 80), ''),
         airtel_number = v_airtel,
         airtel_name = nullif(left(trim(coalesce(p_airtel_name, '')), 80), ''),
         bank_details = nullif(left(trim(coalesce(p_bank_details, '')), 500), ''),
         updated_at = now(),
         updated_by = auth.uid()
   where id;

  perform public.log_platform_action('updated Kivu payment details', null, 'pay by code settings',
    jsonb_build_object('momo_merchant_code', v_code, 'momo_number', v_momo_number, 'airtel_number', v_airtel));
end;
$$;

-- 3. The owner sends the transaction ID of a payment they made.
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

  v_price := public.kivu_plan_price(p_plan);
  if v_price is null then raise exception 'Could not price this plan.'; end if;

  insert into public.subscription_payments (shop_id, plan, months, amount, status, payment_method, provider, reference, payer_phone, requested_by, note)
  values (v_shop, p_plan, p_months, v_price * p_months, 'pending', p_method, 'manual', v_ref,
          nullif(left(regexp_replace(coalesce(p_payer_phone, ''), '[^0-9+]', '', 'g'), 20), ''),
          auth.uid(), p_method || ' · ' || p_months || ' month' || case when p_months = 1 then '' else 's' end || ' · waiting for confirmation')
  returning id into v_id;

  insert into public.shop_notifications (shop_id, notification_type, title, message)
  values (v_shop, 'subscription', 'Payment received for checking',
          'Platinum Tech will check your payment (' || v_ref || ') and unlock your plan as soon as it is confirmed.');
  return v_id;
end;
$$;

-- 4. Platinum Tech's list of payments waiting for confirmation.
create or replace function public.duka_pending_manual_payments()
returns table (id uuid, shop_id uuid, shop_name text, shop_phone text, plan text, months integer, amount numeric,
               payment_method text, reference text, payer_phone text, requested_by_name text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare a public.duka_admins%rowtype;
begin
  select * into a from public.duka_admins d where d.user_id = auth.uid() and d.active = true;
  if not found or a.admin_role not in ('super_admin', 'national_admin', 'billing') then raise exception 'Billing permission required'; end if;
  return query
    select p.id, p.shop_id, s.name, s.phone, p.plan, p.months, p.amount, p.payment_method, p.reference, p.payer_phone,
           coalesce(pr.full_name, 'Owner'), p.created_at
      from public.subscription_payments p
      join public.shops s on s.id = p.shop_id
      left join public.profiles pr on pr.id = p.requested_by
     where p.provider = 'manual' and p.status = 'pending'
     order by p.created_at;
end;
$$;

-- 5. Platinum Tech confirms (the plan is extended) or rejects (with a reason the owner sees).
create or replace function public.duka_review_manual_payment(p_payment_id uuid, p_approve boolean, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  a public.duka_admins%rowtype;
  pay public.subscription_payments%rowtype;
  v_name text;
  v_result jsonb;
begin
  select * into a from public.duka_admins where user_id = auth.uid() and active = true;
  if not found or a.admin_role not in ('super_admin', 'national_admin', 'billing') then raise exception 'Billing permission required'; end if;
  v_name := coalesce(a.display_name, auth.jwt() ->> 'email', 'Platinum Tech');

  select * into pay from public.subscription_payments where id = p_payment_id for update;
  if not found or pay.provider is distinct from 'manual' then raise exception 'Payment not found'; end if;
  if pay.status <> 'pending' then raise exception 'This payment was already %.', pay.status; end if;

  if p_approve then
    if exists (select 1 from public.subscription_payments
                where upper(reference) = upper(pay.reference) and status = 'confirmed' and id <> pay.id) then
      raise exception 'This transaction ID was already confirmed for another payment.';
    end if;
    v_result := public.kivu_confirm_momo_payment(pay.id, pay.reference);
    update public.subscription_payments
       set confirmed_by = auth.uid(), confirmed_by_name = v_name,
           note = pay.payment_method || ' · ' || pay.months || ' month' || case when pay.months = 1 then '' else 's' end || ' · confirmed',
           updated_at = now()
     where id = pay.id;
    insert into public.shop_notifications (shop_id, notification_type, title, message)
    values (pay.shop_id, 'subscription', 'Kivu payment confirmed', 'Your payment ' || pay.reference || ' was confirmed. Plan: ' || pay.plan || '.');
    perform public.log_platform_action('confirmed manual payment', pay.shop_id, 'pay by code',
      jsonb_build_object('payment_id', pay.id, 'amount', pay.amount, 'plan', pay.plan, 'months', pay.months, 'reference', pay.reference));
    return v_result;
  end if;

  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Give the reason, so the owner knows what to do.'; end if;
  update public.subscription_payments
     set status = 'rejected', failure_reason = left(trim(p_reason), 300), confirmed_by = auth.uid(), confirmed_by_name = v_name, updated_at = now()
   where id = pay.id;
  insert into public.shop_notifications (shop_id, notification_type, title, message)
  values (pay.shop_id, 'subscription', 'Kivu payment not confirmed', 'Your payment ' || pay.reference || ' could not be confirmed: ' || left(trim(p_reason), 300));
  perform public.log_platform_action('rejected manual payment', pay.shop_id, left(trim(p_reason), 300),
    jsonb_build_object('payment_id', pay.id, 'amount', pay.amount, 'reference', pay.reference));
  return jsonb_build_object('status', 'rejected');
end;
$$;

revoke all on function public.duka_set_pay_settings(text, text, text, text, text, text) from public, anon;
revoke all on function public.kivu_submit_manual_payment(text, integer, text, text, text) from public, anon;
revoke all on function public.duka_pending_manual_payments() from public, anon;
revoke all on function public.duka_review_manual_payment(uuid, boolean, text) from public, anon;
grant execute on function public.duka_set_pay_settings(text, text, text, text, text, text) to authenticated;
grant execute on function public.kivu_submit_manual_payment(text, integer, text, text, text) to authenticated;
grant execute on function public.duka_pending_manual_payments() to authenticated;
grant execute on function public.duka_review_manual_payment(uuid, boolean, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Undo (nothing else depends on these):
--   drop function if exists public.duka_review_manual_payment(uuid, boolean, text);
--   drop function if exists public.duka_pending_manual_payments();
--   drop function if exists public.kivu_submit_manual_payment(text, integer, text, text, text);
--   drop function if exists public.duka_set_pay_settings(text, text, text, text, text, text);
--   drop table if exists public.kivu_pay_settings;
-- Manual payments already recorded stay in subscription_payments (provider 'manual').
-- ----------------------------------------------------------------------------

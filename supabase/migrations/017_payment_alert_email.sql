-- ============================================================================
-- KIVU 017 — Email Platinum Tech when an owner sends a plan payment to confirm
-- (owner's request, December 2026: admins should hear about a waiting payment even when Kivu is closed).
--
-- How it works:
--   * When kivu_submit_manual_payment (016) records a waiting payment (provider 'manual', status
--     'pending'), the trigger below asks the Edge Function payment-alert to email the billing admins.
--     The request goes through pg_net (Supabase's built-in web requests), after the payment is saved;
--     if the transaction is undone, nothing is sent.
--   * The function trusts nothing but the payment id: it re-reads the payment, only acts on one that is
--     still waiting, and emails each payment once (table kivu_payment_alerts).
--   * Sending an email can never block or undo a payment: any problem only raises a warning.
--
-- Also needed (outside SQL): deploy supabase/functions/payment-alert and set its RESEND_API_KEY secret.
-- Until then the trigger's calls are simply answered "not set up" and the in-app alerts still work.
--
-- Additive: one extension, one table, one function, one trigger. Nothing existing is changed.
-- Safe to run again. Undo at the bottom.
-- ============================================================================

create extension if not exists pg_net with schema extensions;

-- 1. Which payments were emailed (only the Edge Function, with the service role, writes here).
create table if not exists public.kivu_payment_alerts (
  payment_id uuid primary key references public.subscription_payments(id) on delete cascade,
  created_at timestamptz not null default now(),
  emailed_to text,
  provider_id text,
  error text
);
alter table public.kivu_payment_alerts enable row level security;
revoke all on public.kivu_payment_alerts from public, anon, authenticated;

-- 2. Ask the Edge Function to send the email.
create or replace function public.kivu_payment_alert_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
begin
  if new.provider = 'manual' and new.status = 'pending' then
    begin
      perform net.http_post(
        url := 'https://frduolsneevyndnebxvy.supabase.co/functions/v1/payment-alert',
        body := jsonb_build_object('payment_id', new.id),
        headers := '{"Content-Type": "application/json"}'::jsonb,
        timeout_milliseconds := 10000
      );
    exception when others then
      raise warning 'Kivu payment alert email not queued: %', sqlerrm;
    end;
  end if;
  return new;
end;
$$;
revoke all on function public.kivu_payment_alert_notify() from public, anon, authenticated;

drop trigger if exists kivu_payment_alert on public.subscription_payments;
create trigger kivu_payment_alert
  after insert on public.subscription_payments
  for each row execute function public.kivu_payment_alert_notify();

-- ----------------------------------------------------------------------------
-- Undo (nothing else depends on these):
--   drop trigger if exists kivu_payment_alert on public.subscription_payments;
--   drop function if exists public.kivu_payment_alert_notify();
--   drop table if exists public.kivu_payment_alerts;
-- (pg_net can stay installed; it does nothing on its own.)
-- ----------------------------------------------------------------------------

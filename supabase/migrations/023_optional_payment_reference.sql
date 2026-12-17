-- ============================================================================
-- KIVU 023 — Mobile Money and bank references are optional at the till (client feedback point 15,
-- December 2026)
--
-- Until now record_sale_cart_v61 refused a Mobile Money or Bank payment without a transaction
-- reference of at least 4 characters. Decided by the owner on 2026-12-17: the reference is not
-- required for either, but the till still asks for it, and when it is entered it is stored on the
-- sale (sales.payment_ref) and printed on the receipt exactly as before.
--
-- This is the definition from 004_pos_integrity.sql (no later migration changed it) with only the
-- reference check relaxed. Changes no data. Safe to run again.
-- Not changed: refunds (kivu_record_sale_return) and customer debt repayments
-- (kivu_record_credit_payment) still need a reference when paid by Mobile Money or Bank.
-- To undo: run the record_sale_cart_v61 definition from 004_pos_integrity.sql again.
-- ============================================================================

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
    -- 023: the reference is optional. When the cashier enters one it is kept on the sale as before.
    if v_method <> 'Cash' and v_pref is not null then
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

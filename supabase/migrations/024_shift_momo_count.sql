-- ============================================================================
-- KIVU 024 — Count Mobile Money at the end of a shift (client feedback point 16, December 2026)
--
-- Until now closing a shift checked only the cash drawer. Decided by the owner on 2026-12-17:
-- the person closing also enters the Mobile Money received during the shift (read from the
-- shop's MoMo phone or statement). Kivu works out the MoMo expected, keeps both figures and the
-- difference on the shift, and a reason is required when the cash or the MoMo does not match,
-- exactly like cash. Bank / card is not counted (it does not arrive during the shift).
--
-- MoMo expected = sales paid by Mobile Money + the MoMo part of split sales (scaled by the share
-- of each receipt not voided, as for cash) + MoMo table-bill payments + debts paid back by MoMo
-- − MoMo refunds, all linked to the shift.
--
-- close_shift_controlled gets a fourth argument, p_actual_momo (default null). The old
-- three-argument version is dropped first so the two cannot clash; an app still sending three
-- arguments keeps working and closes without a MoMo count (actual_momo stays empty).
-- The rest of the function is 021's definition unchanged.
--
-- Adds three columns, changes no existing data. Safe to run again.
-- To undo: drop the 4-argument function, run close_shift_controlled from 021 again, and keep
-- the columns (they hold real counts).
-- ============================================================================

alter table public.shifts add column if not exists expected_momo numeric;
alter table public.shifts add column if not exists actual_momo numeric;
alter table public.shifts add column if not exists momo_difference numeric;

drop function if exists public.close_shift_controlled(uuid, numeric, text);

create or replace function public.close_shift_controlled(p_shift_id uuid, p_actual_cash numeric, p_variance_reason text default null, p_actual_momo numeric default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid(); v_shop uuid := public.current_shop_id(); v_role text := public.current_role(); v_name text := public.current_full_name();
  v_shift public.shifts%rowtype; v_cash numeric := 0; v_scash numeric := 0; v_hcash numeric := 0; v_exp numeric := 0; v_refunds numeric := 0;
  v_debt numeric := 0; v_expected numeric := 0; v_diff numeric := 0; v_request uuid;
  v_momo numeric := 0; v_smomo numeric := 0; v_hmomo numeric := 0; v_dmomo numeric := 0; v_rmomo numeric := 0;
  v_mexpected numeric := 0; v_mdiff numeric := null; v_off boolean;
begin
  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if v_role not in ('owner','manager','cashier') then raise exception 'Your role does not use cash shifts'; end if;
  if p_actual_cash is null or p_actual_cash < 0 then raise exception 'Actual cash cannot be negative'; end if;
  if p_actual_momo is not null and p_actual_momo < 0 then raise exception 'Mobile Money received cannot be negative'; end if;
  select * into v_shift from public.shifts where id = p_shift_id and shop_id = v_shop for update;
  if not found then raise exception 'Shift not found'; end if;
  if v_shift.status <> 'open' then raise exception 'Shift is already closed'; end if;
  if v_shift.user_id <> v_uid and v_role not in ('owner','manager') then raise exception 'You can only close your own shift'; end if;

  -- Cash (021, unchanged)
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
  select coalesce(sum(amount),0) into v_debt from public.credit_payments where shop_id = v_shop and shift_id = p_shift_id and method = 'Cash';

  -- Mobile Money (024): the same sources, method 'Mobile Money'
  select coalesce(sum(total),0) into v_momo from public.sales where shop_id = v_shop and shift_id = p_shift_id and status <> 'voided' and payment = 'Mobile Money';
  with r as (
    select receipt_no, sum(total) filter (where status <> 'voided') as live_total, sum(total) as all_total
    from public.sales where shop_id = v_shop and payment = 'Split'
      and receipt_no in (select receipt_no from public.sale_payments where shop_id = v_shop and shift_id = p_shift_id)
    group by receipt_no
  )
  select coalesce(round(sum(sp.amount * case when r.all_total > 0 then coalesce(r.live_total, 0) / r.all_total else 0 end)), 0)
  into v_smomo
  from public.sale_payments sp join r on r.receipt_no = sp.receipt_no
  where sp.shop_id = v_shop and sp.shift_id = p_shift_id and sp.method = 'Mobile Money';
  select coalesce(sum(amount),0) into v_hmomo from public.hospitality_payments where shop_id = v_shop and shift_id = p_shift_id and method = 'Mobile Money';
  select coalesce(sum(amount),0) into v_dmomo from public.credit_payments where shop_id = v_shop and shift_id = p_shift_id and method = 'Mobile Money';
  select coalesce(sum(refund_amount),0) into v_rmomo from public.sale_returns where shop_id = v_shop and shift_id = p_shift_id and refund_method = 'Mobile Money';

  v_expected := coalesce(v_shift.opening_cash,0) + v_cash + v_scash + v_hcash + v_debt - v_exp - v_refunds; v_diff := p_actual_cash - v_expected;
  v_mexpected := v_momo + v_smomo + v_hmomo + v_dmomo - v_rmomo;
  if p_actual_momo is not null then v_mdiff := p_actual_momo - v_mexpected; end if;
  v_off := abs(v_diff) > 0.001 or abs(coalesce(v_mdiff, 0)) > 0.001;
  if v_off and nullif(trim(coalesce(p_variance_reason,'')),'') is null then
    raise exception 'A reason is required when the cash or Mobile Money counted does not match what was expected';
  end if;
  update public.shifts set status='closed', closed_at=now(), expected_cash=v_expected, actual_cash=p_actual_cash, difference=v_diff,
    expected_momo=v_mexpected, actual_momo=p_actual_momo, momo_difference=v_mdiff,
    variance_reason=nullif(trim(coalesce(p_variance_reason,'')),''),
    review_status=case when v_off and v_role='cashier' then 'pending' when v_off then 'reviewed' else 'not_required' end,
    reviewed_by=case when v_off and v_role in ('owner','manager') then v_uid else null end,
    reviewed_at=case when v_off and v_role in ('owner','manager') then now() else null end
  where id = p_shift_id;
  if v_off and v_role = 'cashier' and public.control_plan_allowed() then
    insert into public.approval_requests(shop_id,request_type,entity_id,reason,payload,requested_by,requested_by_name)
    values(v_shop,'cash_variance_review',p_shift_id,trim(p_variance_reason),jsonb_build_object('expected_cash',v_expected,'actual_cash',p_actual_cash,'difference',v_diff,
      'expected_momo',v_mexpected,'actual_momo',p_actual_momo,'momo_difference',v_mdiff),v_uid,v_name) returning id into v_request;
  end if;
  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)
  values(v_shop,v_uid,v_name,'closed shift','shift',jsonb_build_object('shift_id',p_shift_id,'expected_cash',v_expected,'actual_cash',p_actual_cash,'difference',v_diff,'split_cash',v_scash,'hospitality_cash',v_hcash,'debt_cash',v_debt,'cash_refunds',v_refunds,
    'expected_momo',v_mexpected,'actual_momo',p_actual_momo,'momo_difference',v_mdiff,'variance_reason',p_variance_reason,'approval_request_id',v_request));
end $$;

grant execute on function public.close_shift_controlled(uuid, numeric, text, numeric) to authenticated;

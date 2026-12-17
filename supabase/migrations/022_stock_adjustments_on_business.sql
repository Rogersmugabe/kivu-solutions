-- ============================================================================
-- KIVU 022 — Stock adjustments on Kivu Business (client feedback point 14, December 2026)
--
-- Until now request_or_adjust_stock refused every shop that is not on Kivu Control or Pro
-- ("Controlled stock adjustments require the Control plan"). So on Kivu Business stock could not
-- be corrected at all after damage, expiry, theft or a count, and adding a product with opening
-- stock failed too (kivu_create_products uses this function for the opening stock).
--
-- Decided by the owner on 2026-12-17:
--   * Kivu Business: the owner and managers adjust stock directly, with a reason. Nobody else can.
--   * Kivu Control and Pro: unchanged. Stock clerks send a request; the owner or a manager approves.
-- Every adjustment still goes through apply_stock_adjustment: a stock_adjustments row and the
-- audit log, with who did it, when and why.
--
-- This is the live definition of 2026-12-09 (supabase/backups/2026-12-09-before-017.sql; no later
-- migration changed it) with only the plan check replaced. Changes no data. Safe to run again.
-- To undo: run that CREATE OR REPLACE from the backup again.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.request_or_adjust_stock(p_product_id uuid, p_qty_delta numeric, p_reason text)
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

  v_product public.products%rowtype;
  v_request uuid;
begin

  if v_uid is null or v_shop is null then
    raise exception 'Not authenticated';
  end if;

  if not public.account_access_allowed() then
    raise exception 'Your Duka subscription is not active';
  end if;

  -- 022: Kivu Control and Pro keep the approval step (a stock clerk asks, the owner or a manager
  -- approves). On every other plan (Kivu Business) the owner and managers adjust directly and
  -- nobody else can; each adjustment is still recorded with who, when and why.
  if public.control_plan_allowed() then
    if v_role not in ('owner','manager','stock_clerk') then
      raise exception 'You do not have permission to adjust stock';
    end if;
  elsif v_role not in ('owner','manager') then
    raise exception 'On Kivu Business only the owner or a manager can adjust stock';
  end if;

  if p_qty_delta is null or p_qty_delta = 0 then
    raise exception 'Adjustment quantity cannot be zero';
  end if;

  if nullif(trim(p_reason),'') is null then
    raise exception 'An adjustment reason is required';
  end if;


  select *
  into v_product
  from public.products
  where id = p_product_id
    and shop_id = v_shop;


  if not found then
    raise exception 'Product not found';
  end if;


  if coalesce(v_product.qty,0) + p_qty_delta < 0 then
    raise exception 'Adjustment would make stock negative';
  end if;


  if v_role in ('owner','manager') then

    perform public.apply_stock_adjustment(
      p_product_id,
      p_qty_delta,
      trim(p_reason),
      v_uid,
      v_name,
      v_uid,
      v_name,
      null
    );

    return 'applied';

  end if;


  insert into public.approval_requests(
    shop_id,
    request_type,
    entity_id,
    reason,
    payload,
    requested_by,
    requested_by_name
  )
  values(
    v_shop,
    'stock_adjustment',
    p_product_id,
    trim(p_reason),
    jsonb_build_object(
      'product',v_product.name,
      'qty_delta',p_qty_delta,
      'qty_before',v_product.qty
    ),
    v_uid,
    v_name
  )
  returning id into v_request;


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
    'requested stock adjustment',
    'inventory',
    jsonb_build_object(
      'request_id',v_request,
      'product_id',p_product_id,
      'delta',p_qty_delta,
      'reason',trim(p_reason)
    )
  );


  return 'requested';

end;
$function$;

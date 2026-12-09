-- ============================================================================
-- KIVU 014 — Stock batches: stock bought at different prices (owner's request, December 2026)
--
-- Until now a delivery either overwrote a product's cost with the newest price (Receive stock) or
-- blended everything into one average (supplier purchases), so the owner could not see which stock
-- came at which price and profit per sale was an estimate. From this migration:
--
--   * Every delivery becomes a batch: its quantity, price per base unit, date, supplier and expiry.
--   * Stock is sold oldest batch first (FIFO). Each sale's cost is what the stock it used really
--     cost: selling 25 when 20 are left at 700 and 30 at 750 costs 20×700 + 5×750 = 17,750.
--   * A product's cost becomes the average of what is left, so stock value (qty × cost) is the
--     exact sum of its batches and every existing screen and report stays right.
--   * Stock that comes back (a voided sale, a refund, a count that finds more) goes back into the
--     batch it most recently came out of; extra stock with no batch to return to becomes a new
--     batch at the current average cost.
--   * Wastage, stock counts that find less and recipe ingredients also use the oldest batch first.
--   * Batches change only through these database rules; nobody can edit them directly. While a
--     product has stock in batches its cost comes from them, so an edit of the cost is ignored.
--   * Portions (migration 013) keep their stock on the whole item, so batches are kept there too.
--
-- Existing stock becomes one batch per product, "Stock before batches", at today's cost.
-- Available on every plan. Nothing is deleted. Undo at the bottom.
-- ============================================================================

create table if not exists public.stock_batches (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  shop_id uuid not null,
  product_id uuid not null references public.products(id) on delete cascade deferrable initially deferred,
  received_at timestamptz not null default clock_timestamp(),
  qty_in numeric not null check (qty_in >= 0),
  qty_left numeric not null check (qty_left >= 0),
  unit_cost numeric not null default 0 check (unit_cost >= 0),
  source text not null default 'Stock received',
  supplier_id uuid,
  purchase_id uuid,
  expiry_date date,
  created_by uuid default auth.uid(),
  created_by_name text,
  constraint stock_batches_left_check check (qty_left <= qty_in)
);
create index if not exists stock_batches_open_idx on public.stock_batches (product_id, received_at, seq) where qty_left > 0;
create index if not exists stock_batches_shop_idx on public.stock_batches (shop_id, product_id);

alter table public.stock_batches enable row level security;
drop policy if exists "stock batches read" on public.stock_batches;
create policy "stock batches read" on public.stock_batches for select using (
  public.account_access_allowed() and shop_id = public.current_shop_id()
  and public.current_role() = any (array['owner','manager','stock_clerk'])
);
revoke all on public.stock_batches from anon;
revoke insert, update, delete on public.stock_batches from authenticated;
grant select on public.stock_batches to authenticated;

-- Existing stock: one opening batch per product (not for portions, whose stock is their whole item).
insert into public.stock_batches (shop_id, product_id, received_at, qty_in, qty_left, unit_cost, source)
select p.shop_id, p.id, now(), p.qty, p.qty, greatest(coalesce(p.cost, 0), 0), 'Stock before batches'
from public.products p
where p.portion_of is null and coalesce(p.qty, 0) > 0
  and not exists (select 1 from public.stock_batches b where b.product_id = p.id);

-- ---------------------------------------------------------------------------
-- Moving stock in and out of batches. Runs before every product insert or update, after the
-- quantity guard and the portion rule (triggers run in name order: guard, portion, stock).
-- ---------------------------------------------------------------------------
create or replace function public.kivu_batch_move()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_delta numeric;
  v_need numeric;
  v_take numeric;
  v_cost numeric := 0;
  v_in jsonb;
  v_unit numeric;
  b record;
  v_left numeric;
  v_value numeric;
begin
  if tg_op = 'INSERT' then
    if new.portion_of is null and coalesce(new.qty, 0) > 0 then
      insert into public.stock_batches (shop_id, product_id, qty_in, qty_left, unit_cost, source, expiry_date, created_by_name)
      values (new.shop_id, new.id, new.qty, new.qty, greatest(coalesce(new.cost, 0), 0), 'Opening stock', new.expiry_date, public.current_full_name());
    end if;
    return new;
  end if;

  -- Portions keep no stock of their own; a product being linked or unlinked has none either.
  if new.portion_of is not null or old.portion_of is not null then return new; end if;

  v_delta := coalesce(new.qty, 0) - coalesce(old.qty, 0);

  if v_delta = 0 then
    -- The cost of stock in batches is what it was bought for; a plain edit cannot change it.
    if new.cost is distinct from old.cost
       and exists (select 1 from public.stock_batches where product_id = new.id and qty_left > 0) then
      new.cost := old.cost;
    end if;
    return new;
  end if;

  if v_delta < 0 then
    -- Out: oldest batch first.
    v_need := -v_delta;
    for b in select id, qty_left, unit_cost from public.stock_batches
             where product_id = new.id and qty_left > 0 order by received_at, seq for update loop
      exit when v_need <= 0;
      v_take := least(b.qty_left, v_need);
      update public.stock_batches set qty_left = qty_left - v_take where id = b.id;
      v_cost := v_cost + v_take * b.unit_cost;
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then v_cost := v_cost + v_need * greatest(coalesce(old.cost, 0), 0); end if;
    -- The sale row written next picks this up as its cost (kivu_sale_batch_cost).
    perform set_config('kivu.fifo_' || replace(new.id::text, '-', ''),
      jsonb_build_object('qty', -v_delta, 'cost', v_cost)::text, true);
  else
    v_in := nullif(current_setting('kivu.batch_in', true), '')::jsonb;
    if v_in is not null then
      -- A delivery (Receive stock or a supplier purchase): a new batch at its price.
      insert into public.stock_batches (shop_id, product_id, qty_in, qty_left, unit_cost, source, supplier_id, purchase_id, expiry_date, created_by_name)
      values (new.shop_id, new.id, v_delta, v_delta, round(greatest(coalesce((v_in->>'cost')::numeric, 0), 0), 4),
              coalesce(v_in->>'source', 'Stock received'), nullif(v_in->>'supplier_id', '')::uuid,
              nullif(v_in->>'purchase_id', '')::uuid, nullif(v_in->>'expiry', '')::date, public.current_full_name());
      perform set_config('kivu.batch_in', '', true);
    elsif new.cost is distinct from old.cost then
      -- An older purchase function that averages the cost itself: recover the delivery's price.
      v_unit := greatest((coalesce(new.qty, 0) * coalesce(new.cost, 0) - coalesce(old.qty, 0) * coalesce(old.cost, 0)) / v_delta, 0);
      insert into public.stock_batches (shop_id, product_id, qty_in, qty_left, unit_cost, source, created_by_name)
      values (new.shop_id, new.id, v_delta, v_delta, round(v_unit, 4), 'Supplier purchase', public.current_full_name());
    else
      -- Stock coming back: into the batch it most recently left, then older ones.
      v_need := v_delta;
      for b in select id, qty_in - qty_left as room from public.stock_batches
               where product_id = new.id and qty_left < qty_in order by received_at desc, seq desc for update loop
        exit when v_need <= 0;
        v_take := least(b.room, v_need);
        update public.stock_batches set qty_left = qty_left + v_take where id = b.id;
        v_need := v_need - v_take;
      end loop;
      if v_need > 0 then
        insert into public.stock_batches (shop_id, product_id, qty_in, qty_left, unit_cost, source, created_by_name)
        values (new.shop_id, new.id, v_need, v_need, greatest(coalesce(old.cost, 0), 0), 'Stock added', public.current_full_name());
      end if;
    end if;
  end if;

  -- The product's cost is the average of what is left, so qty × cost is the batches' value.
  select coalesce(sum(qty_left), 0), coalesce(sum(qty_left * unit_cost), 0) into v_left, v_value
  from public.stock_batches where product_id = new.id and qty_left > 0;
  if v_left > 0 then new.cost := round(v_value / v_left, 4); end if;
  return new;
end;
$$;

drop trigger if exists kivu_stock_batches on public.products;
create trigger kivu_stock_batches before insert or update on public.products
for each row execute function public.kivu_batch_move();

-- ---------------------------------------------------------------------------
-- A sale's cost is the real cost of the batches it used. Every sale function takes the stock off
-- just before writing the sale row, so the cost worked out above is waiting for it. A portion's
-- stock comes off its whole item, so it is looked up there.
-- ---------------------------------------------------------------------------
create or replace function public.kivu_sale_batch_cost()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_of uuid;
  v_n numeric;
  v_key text;
  v_qty numeric;
  v_set jsonb;
begin
  if new.product_id is null or coalesce(new.qty, 0) <= 0 then return new; end if;
  select portion_of, portions_per_parent into v_of, v_n from public.products where id = new.product_id;
  if v_of is not null and coalesce(v_n, 0) > 0 then
    v_key := 'kivu.fifo_' || replace(v_of::text, '-', '');
    v_qty := trunc(new.qty / v_n, 6);
  else
    v_key := 'kivu.fifo_' || replace(new.product_id::text, '-', '');
    v_qty := new.qty;
  end if;
  v_set := nullif(current_setting(v_key, true), '')::jsonb;
  if v_set is not null and abs((v_set->>'qty')::numeric - v_qty) < 0.000001 then
    new.cost := round((v_set->>'cost')::numeric);
    perform set_config(v_key, '', true);
  end if;
  return new;
end;
$$;

drop trigger if exists kivu_sale_batch_cost on public.sales;
create trigger kivu_sale_batch_cost before insert on public.sales
for each row execute function public.kivu_sale_batch_cost();

revoke all on function public.kivu_batch_move() from public, anon, authenticated;
revoke all on function public.kivu_sale_batch_cost() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Deliveries say what they cost. The two delivery functions the app uses are the same as before,
-- with one line added before the stock update: the price, supplier and expiry of the new batch.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.receive_stock(p_product_id uuid, p_qty numeric, p_total_cost numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

declare

  v_uid uuid := auth.uid();

  v_shop uuid := public.current_shop_id();

  v_role text := public.current_role();

  v_product public.products%rowtype;

  v_unit numeric;

begin

  if v_role not in ('owner','manager','stock_clerk') then raise exception 'You do not have permission to receive stock'; end if;

  if v_role <> 'owner' and not public.plan_allows('business') then raise exception 'Staff access requires the Business plan or higher'; end if;

  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;

  if p_total_cost is null or p_total_cost < 0 then raise exception 'Invalid stock cost'; end if;



  select * into v_product from public.products where id=p_product_id and shop_id=v_shop for update;

  if not found then raise exception 'Product not found'; end if;

  v_unit := case when p_qty>0 then round(p_total_cost/p_qty) else v_product.cost end;



  perform set_config('kivu.batch_in', jsonb_build_object('cost', p_total_cost/p_qty, 'source', 'Stock received')::text, true);
  update public.products set qty=qty+p_qty,cost=v_unit where id=v_product.id;
  perform set_config('kivu.batch_in', '', true);

  insert into public.stock_purchases(shop_id,product_id,product_name,qty,total_cost)

  values(v_shop,v_product.id,v_product.name,p_qty,p_total_cost);



  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)

  values(v_shop,v_uid,public.current_full_name(),'received stock','inventory',jsonb_build_object('product',v_product.name,'qty',p_qty,'total_cost',p_total_cost));

end;

$function$;

CREATE OR REPLACE FUNCTION public.record_supplier_purchase_v44(p_supplier_id uuid, p_items jsonb, p_amount_paid numeric DEFAULT 0, p_payment_method text DEFAULT 'Cash'::text, p_invoice_no text DEFAULT NULL::text, p_due_date date DEFAULT NULL::date, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

declare

  v_uid uuid := auth.uid();

  v_shop uuid := public.current_shop_id();

  v_role text := public.current_role();

  v_name text := public.current_full_name();

  v_purchase uuid;

  v_item jsonb;

  v_product public.products%rowtype;

  v_product_id uuid;

  v_entered_qty numeric;

  v_mode text;

  v_entered_cost numeric;

  v_base_qty numeric;

  v_base_unit_cost numeric;

  v_line_total numeric;

  v_total numeric := 0;

  v_paid numeric := coalesce(p_amount_paid,0);

  v_old_value numeric;

  v_new_qty numeric;

  v_new_cost numeric;

  v_status text;

  v_purchase_unit text;

  v_expiry date;

  v_stock_added numeric := 0;

begin

  if v_uid is null or v_shop is null then raise exception 'Not authenticated'; end if;

  if not public.account_access_allowed() then raise exception 'Your Kivu Solutions access is not active'; end if;

  if not public.plan_allows('business') then raise exception 'Supplier purchases require Kivu Business or higher'; end if;

  if v_role not in ('owner','manager') then raise exception 'Only an owner or manager can record supplier purchases'; end if;

  if not exists(select 1 from public.suppliers where id=p_supplier_id and shop_id=v_shop and coalesce(active,true)) then raise exception 'Supplier not found'; end if;

  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Add at least one product'; end if;

  if v_paid<0 then raise exception 'Amount paid cannot be negative'; end if;

  if coalesce(p_payment_method,'') not in ('Cash','Mobile Money','Bank','Other') then raise exception 'Invalid payment method'; end if;



  -- Validate and total first.

  for v_item in select * from jsonb_array_elements(p_items) loop

    v_product_id := (v_item->>'product_id')::uuid;

    v_entered_qty := (v_item->>'entered_qty')::numeric;

    v_mode := coalesce(v_item->>'unit_mode','base');

    v_entered_cost := (v_item->>'entered_unit_cost')::numeric;

    if v_entered_qty<=0 or v_entered_cost<0 then raise exception 'Invalid purchase item'; end if;

    select * into v_product from public.products where id=v_product_id and shop_id=v_shop;

    if not found then raise exception 'A selected product was not found'; end if;

    if v_mode='bulk' then

      if coalesce(v_product.units_per_bulk,1)<=1 then raise exception 'Product % has no bulk conversion',v_product.name; end if;

      v_base_qty := v_entered_qty*v_product.units_per_bulk;

    elsif v_mode='base' then

      v_base_qty:=v_entered_qty;

    else

      raise exception 'Invalid purchase unit';

    end if;

    v_line_total := v_entered_qty*v_entered_cost;

    v_total := v_total+v_line_total;

  end loop;



  if v_total<=0 then raise exception 'Purchase total must be greater than zero'; end if;

  if v_paid>v_total then raise exception 'Amount paid cannot be greater than purchase total'; end if;

  v_status:=case when v_paid=0 then 'unpaid' when v_paid>=v_total then 'paid' else 'partial' end;



  insert into public.supplier_purchases(shop_id,supplier_id,invoice_no,total_amount,paid_amount,balance_due,status,due_date,note,created_by,created_by_name)

  values(v_shop,p_supplier_id,nullif(trim(p_invoice_no),''),v_total,v_paid,v_total-v_paid,v_status,p_due_date,nullif(trim(p_note),''),v_uid,v_name)

  returning id into v_purchase;



  for v_item in select * from jsonb_array_elements(p_items) loop

    v_product_id := (v_item->>'product_id')::uuid;

    v_entered_qty := (v_item->>'entered_qty')::numeric;

    v_mode := coalesce(v_item->>'unit_mode','base');

    v_entered_cost := (v_item->>'entered_unit_cost')::numeric;

    v_expiry := nullif(v_item->>'expiry_date','')::date;



    select * into v_product from public.products where id=v_product_id and shop_id=v_shop for update;



    if v_mode='bulk' then

      v_base_qty := v_entered_qty*v_product.units_per_bulk;

      v_base_unit_cost := v_entered_cost/v_product.units_per_bulk;

      v_purchase_unit := coalesce(nullif(v_product.bulk_unit,''),'Carton');

    else

      v_base_qty := v_entered_qty;

      v_base_unit_cost := v_entered_cost;

      v_purchase_unit := coalesce(nullif(v_product.base_unit,''),'Piece');

    end if;



    v_line_total := v_entered_qty*v_entered_cost;

    v_old_value := coalesce(v_product.qty,0)*coalesce(v_product.cost,0);

    v_new_qty := coalesce(v_product.qty,0)+v_base_qty;

    v_new_cost := case when v_new_qty>0 then (v_old_value+v_line_total)/v_new_qty else v_base_unit_cost end;



    perform set_config('kivu.batch_in', jsonb_build_object('cost', v_base_unit_cost, 'source', 'Supplier purchase', 'supplier_id', p_supplier_id, 'purchase_id', v_purchase, 'expiry', v_expiry)::text, true);
    update public.products

    set qty=v_new_qty,

        cost=v_new_cost,

        expiry_date=case

          when v_expiry is null then expiry_date

          when expiry_date is null then v_expiry

          else least(expiry_date,v_expiry)

        end

    where id=v_product.id and shop_id=v_shop;
    perform set_config('kivu.batch_in', '', true);



    insert into public.supplier_purchase_items(

      purchase_id,shop_id,product_id,product_name,qty,unit_cost,total_cost,

      entered_qty,purchase_unit,units_per_purchase,entered_unit_cost,expiry_date

    ) values(

      v_purchase,v_shop,v_product.id,v_product.name,v_base_qty,v_base_unit_cost,v_line_total,

      v_entered_qty,v_purchase_unit,

      case when v_mode='bulk' then v_product.units_per_bulk else 1 end,

      v_entered_cost,v_expiry

    );



    insert into public.stock_purchases(shop_id,product_id,product_name,qty,total_cost)

    values(v_shop,v_product.id,v_product.name,v_base_qty,v_line_total);



    v_stock_added := v_stock_added + v_base_qty;

  end loop;



  if v_paid>0 then

    insert into public.supplier_payments(shop_id,supplier_id,amount,payment_method,note,created_by,created_by_name)

    values(v_shop,p_supplier_id,v_paid,p_payment_method,'Payment recorded with purchase '||coalesce(nullif(trim(p_invoice_no),''),v_purchase::text),v_uid,v_name);

  end if;



  insert into public.audit_logs(shop_id,user_id,user_name,action,entity,details)

  values(v_shop,v_uid,v_name,'recorded supplier purchase','supplier_purchase',jsonb_build_object(

    'purchase_id',v_purchase,'supplier_id',p_supplier_id,'total',v_total,'paid',v_paid,

    'balance',v_total-v_paid,'stock_added',v_stock_added

  ));



  return jsonb_build_object('purchase_id',v_purchase,'total',v_total,'new_stock_total',v_stock_added);

end;

$function$;

-- Run with the migration's own owner rights, as before.
revoke all on function public.receive_stock(uuid, numeric, numeric) from public, anon;
grant execute on function public.receive_stock(uuid, numeric, numeric) to authenticated;
revoke all on function public.record_supplier_purchase_v44(uuid, jsonb, numeric, text, text, date, text) from public, anon;
grant execute on function public.record_supplier_purchase_v44(uuid, jsonb, numeric, text, text, date, text) to authenticated;

-- ============================================================================
-- UNDO (only if needed; batches are kept as history, nothing is lost):
--   drop trigger if exists kivu_stock_batches on public.products;
--   drop trigger if exists kivu_sale_batch_cost on public.sales;
--   then restore receive_stock and record_supplier_purchase_v44 from the backup taken before 014.
-- ============================================================================

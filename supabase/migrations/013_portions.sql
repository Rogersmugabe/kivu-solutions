-- ============================================================================
-- KIVU 013 — Portions: sell part of a product (owner's request, December 2026)
--
-- A whole chicken or a bottle of spirits is bought and counted whole, but sold in parts: a chicken
-- leg, a half chicken, a tot of whisky. A portion is a product of its own (its own name, price and
-- barcode) linked to the whole item it comes from: "Chicken leg — 1 Whole chicken makes 4".
--
--   * Stock lives on the whole item only. Selling one leg takes 1/4 chicken off its stock (3 → 2.75).
--   * A portion's qty shows how many portions are left (parent stock × N) and is kept in step
--     automatically, so the existing sale, table bill, void, refund and wastage functions work
--     unchanged: whatever stock change they make to a portion is moved onto the whole item.
--   * A portion's cost is the whole item's cost ÷ N (kept in step), so profit is right.
--   * Stock can never go below zero through a portion.
--   * Only owners and managers link or unlink portions (kivu_set_portion), and only through that
--     function; the link cannot be changed by a plain edit. Every change is in the audit log.
--
-- Available on every plan. Nothing is deleted; existing products are not portions.
-- Undo at the bottom.
-- ============================================================================

alter table public.products add column if not exists portion_of uuid references public.products(id) on delete restrict;
alter table public.products add column if not exists portions_per_parent numeric;
alter table public.products drop constraint if exists products_portion_check;
alter table public.products add constraint products_portion_check check (
  (portion_of is null and portions_per_parent is null)
  or (portion_of is not null and portions_per_parent > 0 and portion_of <> id)
);
create index if not exists products_portion_of_idx on public.products (portion_of) where portion_of is not null;

-- Before a product row changes.
--  * A portion's stock change (from a sale, void, refund, adjustment, wastage …) is moved onto the
--    whole item; the portion then shows the whole item's stock × N.
--  * A portion's cost always follows the whole item.
--  * The portion link itself can only be changed by kivu_set_portion.
create or replace function public.kivu_portion_stock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent public.products%rowtype;
  v_delta numeric;
begin
  -- Keeping portions in step with their whole item (below): nothing more to do.
  if current_setting('kivu.portion_mirror', true) = '1' then return new; end if;

  if tg_op = 'UPDATE' and current_setting('kivu.portion_link', true) is distinct from '1'
     and (new.portion_of is distinct from old.portion_of or new.portions_per_parent is distinct from old.portions_per_parent) then
    raise exception 'Use "Sold as a portion" on the product to link or unlink a portion.';
  end if;
  if tg_op = 'INSERT' and new.portion_of is not null and current_setting('kivu.portion_link', true) is distinct from '1' then
    raise exception 'Create the product first, then set it as a portion.';
  end if;

  if new.portion_of is null then return new; end if;

  if tg_op = 'UPDATE' and new.qty is distinct from old.qty and current_setting('kivu.portion_link', true) is distinct from '1' then
    -- Rounded down to 6 decimals so repeated thirds or sixths never leave less than a portion behind.
    v_delta := trunc((coalesce(new.qty, 0) - coalesce(old.qty, 0)) / new.portions_per_parent, 6);
    perform set_config('kivu.portion_skip', new.id::text, true);
    update public.products set qty = coalesce(qty, 0) + v_delta where id = new.portion_of and shop_id = new.shop_id
      returning * into v_parent;
    perform set_config('kivu.portion_skip', '', true);
    if not found then raise exception 'The whole item for % was not found', new.name; end if;
    if v_parent.qty < 0 then
      raise exception 'Not enough stock for % (% left of %)', new.name, round(greatest(old.qty, 0), 2), v_parent.name;
    end if;
  else
    select * into v_parent from public.products where id = new.portion_of and shop_id = new.shop_id;
    if not found then raise exception 'The whole item for % was not found', new.name; end if;
  end if;

  new.qty := round(coalesce(v_parent.qty, 0) * new.portions_per_parent, 4);
  new.cost := round(coalesce(v_parent.cost, 0) / new.portions_per_parent);
  return new;
end $$;

drop trigger if exists kivu_portion_stock on public.products;
create trigger kivu_portion_stock before insert or update on public.products
  for each row execute function public.kivu_portion_stock();

-- After a whole item's stock or cost changes: bring its portions into step.
create or replace function public.kivu_portion_follow()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_was text := current_setting('kivu.portion_mirror', true);
begin
  if new.portion_of is not null then return new; end if;
  if new.qty is not distinct from old.qty and new.cost is not distinct from old.cost then return new; end if;
  if not exists (select 1 from public.products where portion_of = new.id) then return new; end if;
  perform set_config('kivu.portion_mirror', '1', true);
  update public.products p
     set qty = round(coalesce(new.qty, 0) * p.portions_per_parent, 4),
         cost = round(coalesce(new.cost, 0) / p.portions_per_parent)
   where p.portion_of = new.id and p.shop_id = new.shop_id
     and p.id::text is distinct from nullif(current_setting('kivu.portion_skip', true), '');
  perform set_config('kivu.portion_mirror', coalesce(v_was, ''), true);
  return new;
end $$;

drop trigger if exists kivu_portion_follow on public.products;
create trigger kivu_portion_follow after update of qty, cost on public.products
  for each row execute function public.kivu_portion_follow();

-- Link a product to the whole item it is a portion of, or unlink it (p_parent_id null).
-- p_per_parent: how many of this portion one whole item makes (a chicken makes 4 legs).
create or replace function public.kivu_set_portion(p_product_id uuid, p_parent_id uuid, p_per_parent numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.current_shop_id();
  p public.products%rowtype;
  parent public.products%rowtype;
begin
  if auth.uid() is null or v_shop is null then raise exception 'Not authenticated'; end if;
  if not public.account_access_allowed() then raise exception 'Your Kivu subscription is not active'; end if;
  if public.current_role() not in ('owner', 'manager') then raise exception 'Only the owner or a manager can set portions'; end if;

  select * into p from public.products where id = p_product_id and shop_id = v_shop for update;
  if not found then raise exception 'Product not found'; end if;

  perform set_config('kivu.portion_link', '1', true);

  if p_parent_id is null then
    if p.portion_of is null then perform set_config('kivu.portion_link', '', true); return; end if;
    -- The portion never held stock of its own: it goes back to 0.
    update public.products set portion_of = null, portions_per_parent = null, qty = 0 where id = p.id;
    perform set_config('kivu.portion_link', '', true);
    perform public.kivu_audit_write(v_shop, 'unlinked portion', 'product',
      jsonb_build_object('product_id', p.id, 'name', p.name, 'was_portion_of', p.portion_of));
    return;
  end if;

  if p_per_parent is null or p_per_parent <= 0 or p_per_parent > 1000 then
    raise exception 'Say how many of % one whole item makes (for example 4)', p.name;
  end if;
  if p_parent_id = p.id then raise exception 'A product cannot be a portion of itself'; end if;
  select * into parent from public.products where id = p_parent_id and shop_id = v_shop for update;
  if not found then raise exception 'Whole item not found'; end if;
  if parent.portion_of is not null then raise exception '% is itself a portion. Choose the whole item.', parent.name; end if;
  if exists (select 1 from public.products where portion_of = p.id) then
    raise exception '% has portions of its own, so it cannot be a portion.', p.name;
  end if;
  if p.portion_of is null and coalesce(p.qty, 0) <> 0 then
    raise exception '% still has % in stock of its own. Bring its stock to 0 with a stock adjustment first, so nothing is counted twice.', p.name, p.qty;
  end if;

  update public.products
     set portion_of = parent.id, portions_per_parent = p_per_parent,
         qty = round(coalesce(parent.qty, 0) * p_per_parent, 4), cost = round(coalesce(parent.cost, 0) / p_per_parent)
   where id = p.id;
  perform set_config('kivu.portion_link', '', true);
  perform public.kivu_audit_write(v_shop, 'set portion', 'product',
    jsonb_build_object('product_id', p.id, 'name', p.name, 'portion_of', parent.id, 'whole_item', parent.name, 'per_whole', p_per_parent));
end $$;

revoke all on function public.kivu_set_portion(uuid, uuid, numeric) from public, anon;
grant execute on function public.kivu_set_portion(uuid, uuid, numeric) to authenticated;
revoke all on function public.kivu_portion_stock() from public, anon, authenticated;
revoke all on function public.kivu_portion_follow() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Undo (run by hand only if needed). First unlink every portion so no product keeps a mirrored qty:
--   select set_config('kivu.portion_link','1',true);
--   update public.products set portion_of = null, portions_per_parent = null, qty = 0 where portion_of is not null;
--   drop trigger if exists kivu_portion_follow on public.products;
--   drop trigger if exists kivu_portion_stock on public.products;
--   drop function if exists public.kivu_set_portion(uuid, uuid, numeric);
--   drop function if exists public.kivu_portion_follow();
--   drop function if exists public.kivu_portion_stock();
--   alter table public.products drop constraint if exists products_portion_check;
--   (the two columns can stay; they are empty)
-- ----------------------------------------------------------------------------

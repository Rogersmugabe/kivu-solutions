-- ============================================================================
-- KIVU 015 — MoMo Pay merchant code on receipts (owner's request, December 2026)
--
-- Each shop can save its MTN MoMo Pay merchant code. Receipts and table bills (Payment Request)
-- then print the code to dial: MOMOPAY: *182*8*1*<code>#. A shop & bar business can give its bar
-- its own code; bar sales and table bills print the bar's code, shop sales the shop's code.
--
--   * shops.momo_merchant_code       the shop's code (digits only, 4–12), or empty.
--   * shops.bar_momo_merchant_code   the bar's own code for shop & bar businesses, or empty
--                                    (then the bar prints the shop's code).
--   * update_shop_momo_codes()       only the owner can change them, like the other settings.
--
-- Every shop's receipt already prints that shop's own name, phone and footer.
-- Available on every plan. Nothing is deleted. Undo at the bottom.
-- ============================================================================

alter table public.shops add column if not exists momo_merchant_code text;
alter table public.shops add column if not exists bar_momo_merchant_code text;

do $$ begin
  alter table public.shops add constraint shops_momo_merchant_code_digits
    check (momo_merchant_code is null or momo_merchant_code ~ '^[0-9]{4,12}$');
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.shops add constraint shops_bar_momo_merchant_code_digits
    check (bar_momo_merchant_code is null or bar_momo_merchant_code ~ '^[0-9]{4,12}$');
exception when duplicate_object then null; end $$;

create or replace function public.update_shop_momo_codes(p_code text, p_bar_code text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_shop uuid := public.current_shop_id();
  v_code text := nullif(regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g'), '');
  v_bar text := nullif(regexp_replace(coalesce(p_bar_code, ''), '[^0-9]', '', 'g'), '');
begin
  if auth.uid() is null or v_shop is null or public.current_role() <> 'owner' then
    raise exception 'Only the shop owner can change the MoMo Pay code';
  end if;
  if not public.account_access_allowed() then
    raise exception 'Kivu Solutions access is not active';
  end if;
  if v_code is not null and length(v_code) not between 4 and 12 then
    raise exception 'The MoMo Pay merchant code must be 4 to 12 digits';
  end if;
  if v_bar is not null and length(v_bar) not between 4 and 12 then
    raise exception 'The bar''s MoMo Pay merchant code must be 4 to 12 digits';
  end if;
  update public.shops set
    momo_merchant_code = v_code,
    -- Only a shop & bar business has a separate bar code.
    bar_momo_merchant_code = case when business_type = 'shop_bar' then v_bar else null end
  where id = v_shop and owner_id = auth.uid();
  if not found then raise exception 'Shop not found'; end if;
end $function$;

revoke all on function public.update_shop_momo_codes(text, text) from public, anon;
grant execute on function public.update_shop_momo_codes(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Undo (run by hand only if this migration must be taken back):
--   drop function if exists public.update_shop_momo_codes(text, text);
--   alter table public.shops drop constraint if exists shops_momo_merchant_code_digits;
--   alter table public.shops drop constraint if exists shops_bar_momo_merchant_code_digits;
--   alter table public.shops drop column if exists bar_momo_merchant_code;
--   alter table public.shops drop column if exists momo_merchant_code;
-- ---------------------------------------------------------------------------

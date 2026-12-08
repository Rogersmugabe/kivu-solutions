-- ============================================================================
-- KIVU 007 — "Ask for features": Kivu Pro shops ask Platinum Tech for new features or changes
-- Owner's decision (December 2026): only the 20,000 RWF plan (Kivu Pro) can send requests.
-- Additive and safe to run at any time, and safe to run again. Needs 004 (account_access_allowed
-- and current_shop_id are used the same way there).
--
--   * feature_requests: one row per request. The shop owner reads their own shop's requests;
--     Platinum Tech (is_duka_admin) reads all of them. Nobody writes the table directly.
--   * kivu_submit_feature_request(): the shop owner sends a request. Refused unless the shop is on
--     Kivu Pro with a valid subscription. At most 10 requests per shop per day.
--   * kivu_reply_feature_request(): Platinum Tech sets the status and writes a reply.
--
-- To undo: drop the two functions and the table.
-- ============================================================================

create table if not exists public.feature_requests (
  id               uuid primary key default gen_random_uuid(),
  shop_id          uuid not null references public.shops(id) on delete cascade,
  created_by       uuid not null default auth.uid(),
  created_by_name  text,
  kind             text not null default 'new_feature' check (kind in ('new_feature', 'change')),
  title            text not null check (char_length(btrim(title)) between 3 and 120),
  details          text check (details is null or char_length(details) <= 4000),
  status           text not null default 'new' check (status in ('new', 'planned', 'in_progress', 'done', 'declined')),
  platform_reply   text check (platform_reply is null or char_length(platform_reply) <= 4000),
  replied_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists feature_requests_shop_idx on public.feature_requests (shop_id, created_at desc);
create index if not exists feature_requests_status_idx on public.feature_requests (status, created_at desc);

alter table public.feature_requests enable row level security;

drop policy if exists "feature requests owner or platform read" on public.feature_requests;
create policy "feature requests owner or platform read" on public.feature_requests
  for select using (
    public.is_duka_admin()
    or exists (select 1 from public.shops s where s.id = shop_id and s.owner_id = auth.uid())
  );
-- No insert / update / delete policies: writes only go through the functions below.

-- The shop owner sends a request -----------------------------------------------
create or replace function public.kivu_submit_feature_request(p_title text, p_details text default null, p_kind text default 'new_feature')
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop  public.shops%rowtype;
  v_name  text;
  v_id    uuid;
begin
  select * into v_shop from public.shops where id = public.current_shop_id();
  if not found or v_shop.owner_id is distinct from auth.uid() then
    raise exception 'Only the shop owner can ask for new features.';
  end if;
  if not public.account_access_allowed() then
    raise exception 'Your Kivu subscription has ended. Renew it to ask for new features.';
  end if;
  if v_shop.plan is distinct from 'pro' then
    raise exception 'Asking for new features is part of Kivu Pro. Upgrade on the Plans page.';
  end if;
  if coalesce(char_length(btrim(p_title)), 0) < 3 then
    raise exception 'Give your request a short title.';
  end if;
  if (select count(*) from public.feature_requests
       where shop_id = v_shop.id and created_at > now() - interval '1 day') >= 10 then
    raise exception 'You have sent 10 requests today. Platinum Tech will reply to those first.';
  end if;

  select coalesce(nullif(btrim(p.full_name), ''), v_shop.name) into v_name
    from public.profiles p where p.id = auth.uid();

  insert into public.feature_requests (shop_id, created_by, created_by_name, kind, title, details)
  values (v_shop.id, auth.uid(), coalesce(v_name, v_shop.name),
          case when p_kind = 'change' then 'change' else 'new_feature' end,
          btrim(p_title), nullif(btrim(coalesce(p_details, '')), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- Platinum Tech replies --------------------------------------------------------
create or replace function public.kivu_reply_feature_request(p_id uuid, p_status text, p_reply text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_duka_admin() then
    raise exception 'Only Platinum Tech can reply to feature requests.';
  end if;
  if p_status not in ('new', 'planned', 'in_progress', 'done', 'declined') then
    raise exception 'Unknown status %', p_status;
  end if;
  update public.feature_requests
     set status = p_status,
         platform_reply = nullif(btrim(coalesce(p_reply, '')), ''),
         replied_at = case when nullif(btrim(coalesce(p_reply, '')), '') is null then replied_at else now() end,
         updated_at = now()
   where id = p_id;
  if not found then raise exception 'Request not found'; end if;
end;
$$;

revoke all on function public.kivu_submit_feature_request(text, text, text) from public, anon;
revoke all on function public.kivu_reply_feature_request(uuid, text, text) from public, anon;
grant execute on function public.kivu_submit_feature_request(text, text, text) to authenticated;
grant execute on function public.kivu_reply_feature_request(uuid, text, text) to authenticated;
grant select on public.feature_requests to authenticated;

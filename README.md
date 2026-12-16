# Kivu POS

Simple point of sale, stock control and cash control for shops, bars and restaurants in Rwanda.
The owner sees every movement of stock and money; staff sign in with their own role.

**Stack:** React 19 · TypeScript · Vite · Tailwind CSS v4 · TanStack Query · Supabase (Postgres, Auth, RLS) · PWA (works offline) · hosted on GitHub Pages.

---

## What it does

| Area | Pages | Who |
|---|---|---|
| Overview | Dashboard — today's sales, profit, expenses and receipts vs this time yesterday, 7-day trend, payment channels, stock alerts, recent receipts, approvals waiting | Owner, manager |
| Sell | Point of sale (search / barcode / camera scan, base & bulk units, discounts (not for cashiers), Cash / MoMo / Bank / Split (part cash, part MoMo or bank — needs migration 002), change due, parked sales, offline selling, receipts) · Sales history (filters, receipts, voids, CSV) · Tables & orders (bars and restaurants only) | Owner, manager, cashier · waiter & kitchen for tables |
| Stock | Products · **Stock movements** (one ledger of sales, voids, deliveries, adjustments and wastage) · Suppliers & purchases (supplier debts and payments) | Owner, manager · stock clerk for products & movements |
| Money | Expenses · Cash shifts (float, blind count for cashiers, pay-outs, Z-reports) · Reports (profit, products, staff, payment methods, accountant export) | Owner, manager · cashiers run their own shift |
| Team | Staff & roles (invites, enable / disable) · Approvals & activity (void / adjustment requests, exceptions, audit log) | Owner (invites), manager |
| Account | Plan & billing (pay Kivu's MTN MoMo number or MoMo Pay code, Airtel Money or bank and send the transaction ID, confirmed by Platinum Tech — migration 016) · Settings (business, tax, location, signed-in devices) · Platform admin (Platinum Tech only) | Owner · platform admins |
| Help | Help & user guide — role-aware guides with search and printing, written in Markdown in `src/help/en/` | Everyone |

### Roles
| Role | Can |
|---|---|
| Owner | Everything, including billing, settings and staff invites |
| Manager | Run the shop: stock, suppliers, expenses, approvals, reports, staff access. No billing or settings |
| Cashier | Sell, run their own cash shift, see sales, request voids |
| Stock clerk | Receive stock, manage the catalogue view, request adjustments. No money totals |
| Waiter | Open table bills and send orders |
| Kitchen / bar prep | See the order queue and mark items served |

Roles are defined in `src/lib/access.ts`. The database must enforce the same rules (RLS and function checks) — the UI alone is not security.

### Removed in v6 (did not fit a POS)
- Customer credit ("Amadeni") and the Customers page.
- Terminal lock and supervisor PIN override (the owner never had a PIN, and the override signed the browser in as the manager). Staff switch by signing out and in with their own PIN.
- Role simulator, notification centre, local-storage backup / restore, partial language switcher.

---

## Develop

```bash
npm install
npm run dev          # http://localhost:5180
```

Open **http://localhost:5180/?mock** to use built-in sample data instead of the real database
(development only — it is not included in production builds). Add `&role=cashier` (or `manager`,
`stock_clerk`, `waiter`, `kitchen`) and `&type=bar` to test other roles and business types.
`&shift=none` starts with no open cash shift; `&db=old` behaves like the live database before
migration 004 (returns and payment references hidden, old fallbacks used).

```bash
npm run typecheck    # TypeScript
npm test             # unit tests (money, Kigali dates, roles, cart, split payments, CSV, shift maths)
npm run build        # production build in dist/
npm run preview      # serve the production build
```

## Deploy (GitHub Pages)

1. GitHub → repository **Settings → Pages → Source: GitHub Actions** (one time).
2. Push to `main`. `.github/workflows/deploy.yml` runs the tests, builds and publishes `dist/`.

The app uses relative paths and hash routing, so it works under `https://<user>.github.io/<repo>/`
and at the root of its own domain.

### Custom domain: kivusolutions.com

1. At the domain registrar, add these DNS records for `kivusolutions.com`:
   - four `A` records for `@`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - (optional, IPv6) four `AAAA` records for `@`: `2606:50c0:8000::153`, `2606:50c0:8001::153`,
     `2606:50c0:8002::153`, `2606:50c0:8003::153`
   - one `CNAME` record for `www` pointing to `rogersmugabe.github.io`
2. GitHub → **Settings → Pages → Custom domain**: `kivusolutions.com` → Save. When the DNS check
   passes, tick **Enforce HTTPS**. (With the Actions workflow no `CNAME` file is needed in the repo.)
3. Recommended: GitHub → your profile **Settings → Pages → Add a domain** to verify
   `kivusolutions.com`, so no one else can point it at their own Pages site.
4. Supabase → **Authentication → URL Configuration**: Site URL `https://kivusolutions.com/`, and add
   `https://kivusolutions.com/**` and `https://www.kivusolutions.com/**` to Redirect URLs (password-reset
   emails go back to the address the user is on).
5. Supabase → **Edge Functions → Secrets**: set `APP_URL` to `https://kivusolutions.com/` (or redeploy
   `payment-alert`, whose default is now that address).

The old `github.io` address redirects to the new domain automatically once it is set. Phones that
installed the app from the old address keep it, but it is best to reinstall from the new one: sign-ins
and offline data are stored per address.

## Database (Supabase)

The app uses the existing Supabase project and its functions (`record_sale_cart_v48`, `receive_stock`,
`request_or_adjust_stock`, `request_or_void_sale`, `close_shift_controlled`, `create_staff_invite`, …),
so existing shops keep all their data. SQL for database work lives in `supabase/`:

- `supabase/export-schema.sql` — read-only export of tables, policies and key functions. Run it in the
  Supabase SQL Editor and share the result so database fixes are written against the real schema.

- `supabase/migrations/` — run each file once, in order, in the SQL Editor.
  - `004_pos_integrity.sql` — additive, safe while the old app is still live: opening stock recorded as
    a stock movement (`kivu_create_products`), shifts opened by `kivu_open_shift`, an append-only audit
    log stamped by the database, returns and refunds (`sale_returns`, `kivu_record_sale_return`; cash
    refunds come off the shift's expected cash in `close_shift_controlled`), and MoMo / bank references
    on sales (`record_sale_cart_v61`). Until it is run, the app falls back to the old paths and hides
    what needs it (returns, MoMo / bank references); it detects 004 by the `sale_returns` table.
  - `005_enforce_pos_rules.sql` — run **only after 004 and after v6 is live on `main`**: the database
    then refuses direct product quantity changes, direct shift inserts, and cashier sales without an
    open shift. The old app does these things, so running 005 earlier breaks it. Offline cashier sales
    that sync after their shift was closed are refused once 005 is active.
  - `006_retire_lite_and_one_time.sql` — safe at any time: Kivu Lite and Kivu One-Time are no longer
    sold. Only Business, Control and Pro are priced; no new payment can be recorded for Lite or One-Time,
    and the app cannot move a shop onto them. Shops already on them are not changed. Redeploy
    `momo-pay` after running it.
  - `007_feature_requests.sql` — additive, safe at any time: **Ask for features** for Kivu Pro. Adds
    the `feature_requests` table (owner reads their own, Platinum Tech reads all) and
    `kivu_submit_feature_request` (refused unless the shop is on Kivu Pro with a valid subscription) and
    `kivu_reply_feature_request` (platform admin only). Until it is run, the page says it is not ready.
  - `008_plan_packaging.sql` — the plan differences: staff accounts per plan (Business 3, Control 10,
    Pro unlimited), suppliers and returns need Control, and below Control sales older than 31 days are
    not readable (nothing is deleted). Profit reports and CSV exports are hidden in the app below Control.
  - `009_no_access_after_expiry.sql` — no free fallback once a subscription or trial has ended: the
    last functions that changed data without the subscription check now refuse, and the inner
    void / stock-adjustment steps can only be reached through the approval functions.
  - `010_live_shop_updates.sql` — adds the shops table to Supabase Realtime, so a payment or plan
    change unlocks every open app at once (the app also re-checks on a timer).
  - `011_shop_and_bar.sql` — the "Shop & bar" business type: each product is Shop, Bar or both (one
    shared stock), every new sale is stamped with its section, and a staff member can be limited to
    one section (the database refuses sales and bills outside it).
  - `012_kitchen_order_status.sql` — kitchen orders go Sent → Seen → Ready → Served, each step with who
    and when; waiters may mark orders served; order items join Supabase Realtime so the kitchen hears
    new orders and waiters hear ready ones at once.
  - `013_portions.sql` — portion products (a chicken leg from a whole chicken, a tot from a bottle):
    stock stays on the whole item, each portion has its own price, and selling, voiding or returning
    a portion moves 1/N of the whole item. The database refuses overselling and keeps each portion's
    cost at the whole item's cost ÷ N. Owners and managers link portions with `kivu_set_portion`.
  - `014_stock_batches.sql` — stock bought at different prices: every delivery is a batch with its own
    price, supplier and expiry; stock is sold oldest batch first, so each sale's cost is exact; voids
    and refunds go back into the batch they left; a product's cost is the average of what is left.
    Existing stock becomes one batch per product.
  - `015_momo_merchant_code.sql` — each shop's MTN MoMo Pay merchant code (and a separate one for
    the bar of a shop & bar business), saved by the owner with `update_shop_momo_codes`. Receipts and
    the new table Payment Request print `MOMOPAY: *182*8*1*<code>#`.
  - `016_pay_by_code.sql` — owners pay for their plan with Kivu's own MoMo Pay code (or Airtel Money /
    bank) from their phone and send the transaction ID with `kivu_submit_manual_payment` (owner only;
    each ID once; one waiting payment per shop). A Platinum Tech billing admin confirms or rejects it in
    Platform admin (`duka_pending_manual_payments`, `duka_review_manual_payment`); confirming extends the
    plan and every open device unlocks. Kivu's code (or, until it has one, an MTN MoMo number to send money to), Airtel number and bank details are kept in
    `kivu_pay_settings` and saved in Platform admin (`duka_set_pay_settings`).
    While Kivu is open, billing admins are alerted on every page when a payment arrives (chime, message,
    a count on Platform admin, and a phone notification when Kivu is in the background after they press
    **Alert me on this device**). The app checks every 20 seconds; there is no push server, so a closed
    app is not told.
  - `017_payment_alert_email.sql` — emails the billing admins as soon as an owner sends a payment to
    confirm, even when Kivu is closed: a trigger on `subscription_payments` calls the
    `payment-alert` Edge Function through pg_net. Each payment is emailed once (`kivu_payment_alerts`);
    an email problem never blocks a payment.
- Migrations 004–010 were run on the live database on 2026-12-08, and 011–017 on 2026-12-09
  (a backup was taken first; backups stay on the owner's computer, not in Git).
- `docs/ebm-integration.md` — what RRA EBM fiscal receipts need (certification first; not implemented).
- `supabase/functions/staff-signup` — Edge Function that creates staff logins.
- `supabase/functions/momo-pay` — Edge Function for plan payments with Mobile Money (see below).
- `supabase/functions/payment-alert` — Edge Function that emails Platinum Tech about payments to confirm
  (migration 017). It uses [Resend](https://resend.com) (free for up to 100 emails a day). Set it up once:
  1. Open a Resend account and create an API key. Until you verify your own domain in Resend, emails
     come from `onboarding@resend.dev` and only reach the email address the Resend account was opened with.
  2. `npx supabase secrets set --project-ref frduolsneevyndnebxvy RESEND_API_KEY=<key>`
     (optional: `ALERT_FROM="Kivu <alerts@your-domain>"` after verifying the domain, `ALERT_TO=a@x.rw,b@y.rw`
     to choose who gets the emails instead of every billing admin).
  3. `npx supabase functions deploy payment-alert --project-ref frduolsneevyndnebxvy --no-verify-jwt`

### Staff sign-up and email confirmation
Owners sign up with email and keep Supabase's **"Confirm email"** on. Staff sign in with phone + 6-digit
PIN; their login is a placeholder address (`staff.<phone>@auth.duka.local`) that cannot receive mail, so
the `staff-signup` Edge Function creates it already confirmed — only for someone holding a valid, unused
invite for that exact phone number. Deploy it once with the Supabase CLI:

```bash
npx supabase login
npx supabase functions deploy staff-signup --no-verify-jwt --project-ref frduolsneevyndnebxvy
```

`--no-verify-jwt` is needed because the employee is not signed in yet; the invite is the credential.

### Plan payments with Mobile Money
**Not used by the app since 2026-12-16** (Relworx refused every request with "API disabled for this
account"). Owners now pay Kivu's own number or code and send the transaction ID (migration 016). The
function and the notes below are kept in case an automatic provider is set up again; the Plans page would
need its "prompt" option back.

The `momo-pay` function sent a payment prompt to the owner's phone and switched the plan when the
payment was confirmed. The `momo-pay` Edge Function prices the plan on the server, asks the provider for the
payment and only extends the plan when the provider itself reports it successful (`kivu_confirm_momo_payment`,
migration 003). Provider keys live only in Supabase secrets. Until a provider is set up, the Plans page shows
only "Request this plan".

The function uses **Relworx** (MTN and Airtel Rwanda) when its secrets are set, otherwise **MTN MoMo direct**.

#### Relworx (MTN + Airtel)
1. Run `supabase/migrations/003_momo_subscription_payments.sql` in the SQL Editor (once).
2. In the Relworx dashboard: create a business account (it needs an **RWF Mobile Money** wallet), set its
   **Request Payment Webhook** to `https://frduolsneevyndnebxvy.supabase.co/functions/v1/momo-pay?callback=relworx`,
   and create an API key.
3. Save the secrets and deploy:
   ```bash
   npx supabase secrets set --project-ref frduolsneevyndnebxvy RELWORX_ACCOUNT_NO=<REL…> RELWORX_API_KEY=<api key> RELWORX_WEBHOOK_KEY=<webhook signing key>
   npx supabase functions deploy momo-pay --no-verify-jwt --project-ref frduolsneevyndnebxvy
   ```
Relworx charges real money from the first payment; test with a small plan on your own number.

If every Relworx payment fails with **"API disabled for this account"**, Relworx has not switched on API
access for the business account: ask Relworx support to enable it. Until then owners can pay with Kivu's
MoMo Pay code (migration 016), which needs no payment provider.

#### MTN MoMo direct — sandbox setup (testing, no real money)

1. Run `supabase/migrations/003_momo_subscription_payments.sql` in the SQL Editor.
2. Sign up at [momodeveloper.mtn.com](https://momodeveloper.mtn.com), subscribe to **Collections** and copy the primary key.
3. Create a sandbox API user and key (prints the next command):
   ```bash
   MOMO_SUBSCRIPTION_KEY=<primary key> node scripts/momo-sandbox-user.mjs
   ```
4. Run the printed `npx supabase secrets set …` command, then deploy:
   ```bash
   npx supabase functions deploy momo-pay --no-verify-jwt --project-ref frduolsneevyndnebxvy
   ```

In the sandbox, amounts are in EUR and no real prompt is sent. MTN's test numbers decide the result:
`46733123450` fails, `46733123451` is rejected, `46733123452` times out, `46733123453` stays pending,
most other numbers succeed. Going live: complete MTN's go-live form and contract
([momodeveloper.mtn.co.rw/go-live](https://momodeveloper.mtn.co.rw/go-live)), then replace the secrets with the
live ones from MTN and set `MOMO_TARGET_ENV`, `MOMO_BASE_URL` and `MOMO_CURRENCY=RWF`. Optionally set
`MOMO_CALLBACK_URL` to `https://frduolsneevyndnebxvy.supabase.co/functions/v1/momo-pay?callback=1`.

Plan prices live in two places that must match: `PLANS` in `src/lib/access.ts` (display) and
`kivu_plan_price()` in migration 003 (what is charged).

## Project layout

```
src/
  App.tsx            routing, role guards, offline sync, device heartbeat
  auth/              session, profile, shop, plan features
  components/        UI kit, dialogs & toasts, printing (receipt, Z-report), barcode scanner, charts
  data/hooks.ts      one cached query per table + write helper
  layout/            app shell (collapsible sidebar, mobile drawer), navigation
  lib/               access (roles, plans), format (RWF, Kigali time), sales maths, shifts, offline queue, CSV
  pages/             one file per page
  help/              user manual: Markdown guides (en/) and the topic list (which roles see which guide)
  dev/mockBackend.ts sample data for development (?mock)
supabase/            SQL to run in the Supabase SQL Editor
legacy/              previous vanilla-JS app, kept for reference (not deployed)
```

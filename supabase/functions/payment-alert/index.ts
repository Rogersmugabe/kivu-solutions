// Kivu — email Platinum Tech when an owner sends a plan payment to confirm (Supabase Edge Function)
//
// The database calls this function (trigger kivu_payment_alert, migration 017) as soon as an owner
// sends a transaction ID with kivu_submit_manual_payment. It emails every active billing admin
// (super_admin, national_admin, billing) with the shop, plan, amount, method and transaction ID, and a
// link to Platform admin → Payments to confirm.
//
// It trusts nothing in the request except a payment id: it reads the payment itself, only acts on a
// payment that is still waiting ('pending', provider 'manual'), and emails each payment once (table
// kivu_payment_alerts). Calling it again, or with a made-up id, sends nothing. So it needs no login.
//
// Secrets (npx supabase secrets set --project-ref frduolsneevyndnebxvy NAME=value):
//   RESEND_API_KEY  API key from resend.com (the email service). Without it nothing is sent.
//   ALERT_FROM      optional; the sender, e.g. "Kivu <alerts@your-domain.rw>", on a domain verified in
//                   Resend. Default "Kivu <onboarding@resend.dev>": Resend then only delivers to the
//                   email address the Resend account was opened with.
//   ALERT_TO        optional; comma-separated addresses to email instead of the billing admins.
//   APP_URL         optional; the app's address for the link. Default the GitHub Pages address.
//
// Deploy:  npx supabase functions deploy payment-alert --project-ref frduolsneevyndnebxvy --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

const PLAN_LABELS: Record<string, string> = { business: 'Kivu Business', control: 'Kivu Control', pro: 'Kivu Pro' };
const rwf = (n: number) => `${Math.round(n).toLocaleString('en-US')} RWF`;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every active billing admin's email address (or ALERT_TO when set). */
async function recipients(): Promise<string[]> {
  const fixed = (Deno.env.get('ALERT_TO') || '').split(',').map(s => s.trim()).filter(Boolean);
  if (fixed.length) return fixed;
  const { data, error } = await admin.from('duka_admins').select('user_id').eq('active', true).in('admin_role', ['super_admin', 'national_admin', 'billing']);
  if (error) throw error;
  const emails = new Set<string>();
  for (const row of data ?? []) {
    const { data: u } = await admin.auth.admin.getUserById(row.user_id as string);
    const email = u?.user?.email;
    // Staff logins use placeholder addresses that cannot receive mail.
    if (email && !email.endsWith('@auth.duka.local')) emails.add(email);
  }
  return [...emails];
}

Deno.serve(async req => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const apiKey = Deno.env.get('RESEND_API_KEY');
  if (!apiKey) return json({ sent: false, reason: 'RESEND_API_KEY is not set' });

  let id = '';
  try { id = String((await req.json())?.payment_id ?? ''); } catch { /* bad body */ }
  if (!UUID.test(id)) return json({ error: 'payment_id required' }, 400);

  const { data: pay, error } = await admin.from('subscription_payments')
    .select('id, shop_id, plan, months, amount, payment_method, reference, payer_phone, status, provider, created_at')
    .eq('id', id).maybeSingle();
  if (error) return json({ error: error.message }, 500);
  if (!pay || pay.provider !== 'manual' || pay.status !== 'pending') return json({ sent: false, reason: 'not a payment waiting for confirmation' });

  // Once per payment: the first call claims it, any later call stops here.
  const claim = await admin.from('kivu_payment_alerts').insert({ payment_id: id }).select('payment_id');
  if (claim.error) return json({ sent: false, reason: claim.error.code === '23505' ? 'already emailed' : claim.error.message });

  const { data: shop } = await admin.from('shops').select('name, phone').eq('id', pay.shop_id).maybeSingle();
  const to = await recipients();
  if (!to.length) {
    await admin.from('kivu_payment_alerts').update({ error: 'no billing admin email' }).eq('payment_id', id);
    return json({ sent: false, reason: 'no billing admin email' });
  }

  const shopName = shop?.name || 'A shop';
  const plan = PLAN_LABELS[pay.plan as string] ?? pay.plan;
  const months = Number(pay.months);
  const link = `${(Deno.env.get('APP_URL') || 'https://rogersmugabe.github.io/kivu-solutions/').replace(/#.*$/, '').replace(/\/?$/, '/')}#/admin`;
  const rows: [string, string][] = [
    ['Shop', `${shopName}${shop?.phone ? ` (${shop.phone})` : ''}`],
    ['Plan', `${plan}, ${months} month${months === 1 ? '' : 's'}`],
    ['Amount', rwf(Number(pay.amount))],
    ['Paid with', String(pay.payment_method)],
    ['Transaction ID', String(pay.reference)],
    ...(pay.payer_phone ? [['Paid from', String(pay.payer_phone)] as [string, string]] : []),
    ['Sent', new Date(pay.created_at as string).toLocaleString('en-GB', { timeZone: 'Africa/Kigali', dateStyle: 'medium', timeStyle: 'short' })]
  ];
  const subject = `Payment to confirm: ${shopName}, ${rwf(Number(pay.amount))}`;
  const text = `${shopName} has paid for ${plan} and is waiting for confirmation.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nCheck the transaction ID on Kivu's statement, then confirm or reject it in Platform admin → Payments to confirm:\n${link}\n`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#18181b;max-width:520px">
<p><strong>${esc(shopName)}</strong> has paid for ${esc(plan)} and is waiting for confirmation.</p>
<table style="border-collapse:collapse;margin:12px 0">${rows.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#71717a">${esc(k)}</td><td style="padding:4px 0;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>
<p>Check the transaction ID on Kivu's statement first, then confirm or reject it.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#18181b;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open Payments to confirm</a></p>
<p style="color:#71717a;font-size:12px">Kivu POS · KIVU PLATINUM SOLUTIONS Ltd</p></div>`;

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: Deno.env.get('ALERT_FROM') || 'Kivu <onboarding@resend.dev>', to, subject, text, html })
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Keep the reason, and free the claim so a later call can try again.
    await admin.from('kivu_payment_alerts').delete().eq('payment_id', id);
    return json({ sent: false, reason: (body as { message?: string }).message || `Resend answered ${res.status}` }, 502);
  }
  await admin.from('kivu_payment_alerts').update({ emailed_to: to.join(', '), provider_id: (body as { id?: string }).id ?? null }).eq('payment_id', id);
  return json({ sent: true, to: to.length });
});

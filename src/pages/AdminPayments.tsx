import { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePendingManualPayments, type ManualPayment } from '@/components/PaymentAlerts';
import { askNotificationPermission, notificationsAllowed, notificationsSupported, unlockSound } from '@/lib/alerts';
import { BellRing, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { useAction, usePaySettings } from '@/data/hooks';
import { useFeedback } from '@/components/feedback';
import { Badge, Button, Card, EmptyState, Field, Input, Notice, Spinner, Textarea } from '@/components/ui';
import { planFor } from '@/lib/access';
import { formatDateTime, money } from '@/lib/format';
import { cleanMerchantCode, momoPayDial } from '@/lib/momo';
import { isMissingFunction, rpc } from '@/lib/supabase';

const NEEDS_016 = 'Paying by code needs database update 016 (supabase/migrations/016_pay_by_code.sql).';

/** Platform admin: payments to confirm or reject. Confirming switches the shop's plan on at once. */
export function AdminManualPayments() {
  const qc = useQueryClient();
  const { confirm, prompt } = useFeedback();
  const list = usePendingManualPayments(true);
  const [alertsOn, setAlertsOn] = useState(notificationsAllowed());
  const turnOnAlerts = async () => { unlockSound(); setAlertsOn(await askNotificationPermission()); };
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['admin_manual_payments'] }); void qc.invalidateQueries({ queryKey: ['admin_shops'] }); void qc.invalidateQueries({ queryKey: ['admin_overview'] }); };
  const review = useAction(async ({ id, approve, reason }: { id: string; approve: boolean; reason?: string }) => {
    const r = await rpc<{ status?: string }>('duka_review_manual_payment', { p_payment_id: id, p_approve: approve, p_reason: reason ?? null });
    refresh();
    return r;
  }, { success: r => (r?.status === 'rejected' ? 'Payment rejected. The owner sees the reason.' : 'Payment confirmed. The plan is on.') });

  async function approve(p: ManualPayment) {
    const ok = await confirm({
      title: `Confirm ${money(p.amount)} from ${p.shop_name}?`,
      message: `Only confirm once you see ${p.payment_method} transaction ${p.reference} for ${money(p.amount)} on Kivu's statement. ${planFor(p.plan).label} for ${p.months} month${p.months === 1 ? '' : 's'} switches on at once.`,
      confirmLabel: 'Confirm payment'
    });
    if (ok) review.mutate({ id: p.id, approve: true });
  }
  async function reject(p: ManualPayment) {
    const reason = await prompt({ title: `Reject ${p.reference}?`, label: 'Reason (the owner sees it)', placeholder: 'e.g. No payment with this ID on our statement', required: true, confirmLabel: 'Reject' });
    if (reason) review.mutate({ id: p.id, approve: false, reason });
  }

  const missing = list.error && isMissingFunction(list.error);
  return (
    <Card title="Payments to confirm" description="Owners who paid with Kivu's MoMo Pay code, Airtel Money or bank. Check each transaction ID on the statement first." className="mt-6" bodyClassName="p-0"
      actions={<div className="flex flex-wrap items-center gap-2">
        {list.data?.length ? <Badge tone="warn">{list.data.length} waiting</Badge> : null}
        {notificationsSupported() && !alertsOn && <Button size="sm" variant="secondary" icon={<BellRing />} onClick={() => void turnOnAlerts()}>Alert me on this device</Button>}
      </div>}>
      {list.isLoading ? <Spinner /> : missing ? <div className="p-5"><Notice tone="warn">{NEEDS_016}</Notice></div> : list.error ? <div className="p-5"><Notice tone="bad">{(list.error as Error).message}</Notice></div> : !list.data?.length ? (
        <EmptyState icon={<Clock />} title="Nothing to confirm" description="New payments appear here as soon as an owner sends the transaction ID." />
      ) : (
        <ul className="divide-y divide-zinc-100">
          {list.data.map(p => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <p className="font-medium">{p.shop_name} <span className="font-normal text-zinc-500">· {planFor(p.plan).label}, {p.months} month{p.months === 1 ? '' : 's'}</span></p>
                <p className="text-sm"><span className="font-semibold tabular">{money(p.amount)}</span> · {p.payment_method} · <span className="font-mono">{p.reference}</span></p>
                <p className="text-xs text-zinc-500">{[p.requested_by_name, p.payer_phone && `paid from ${p.payer_phone}`, p.shop_phone && `shop ${p.shop_phone}`, formatDateTime(p.created_at)].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="subtle-danger" icon={<XCircle />} disabled={review.isPending} onClick={() => void reject(p)}>Reject</Button>
                <Button size="sm" variant="primary" icon={<CheckCircle2 />} disabled={review.isPending} onClick={() => void approve(p)}>Confirm</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Platform admin: Kivu's own MoMo Pay code, Airtel number and bank details, shown to owners on the Plans page. */
export function AdminPaySettings() {
  const qc = useQueryClient();
  const settings = usePaySettings();
  const [f, setF] = useState({ code: '', momoNumber: '', momoName: '', airtel: '', airtelName: '', bank: '' });
  useEffect(() => {
    const s = settings.data;
    if (s) setF({ code: s.momo_merchant_code ?? '', momoNumber: s.momo_number ?? '', momoName: s.momo_name ?? '', airtel: s.airtel_number ?? '', airtelName: s.airtel_name ?? '', bank: s.bank_details ?? '' });
  }, [settings.data]);
  const save = useAction(async () => {
    try {
      await rpc('duka_set_pay_settings', { p_momo_code: cleanMerchantCode(f.code), p_momo_number: f.momoNumber, p_momo_name: f.momoName, p_airtel_number: f.airtel, p_airtel_name: f.airtelName, p_bank_details: f.bank });
    } catch (e) { if (isMissingFunction(e)) throw new Error(NEEDS_016); throw e; }
    await qc.invalidateQueries({ queryKey: ['kivu_pay_settings'] });
  }, { success: 'Payment details saved. Owners see them on the Plans page.' });
  const code = cleanMerchantCode(f.code);

  return (
    <Card title="Kivu's payment details" description="Where owners pay for their plan. Leave a field empty to hide that way of paying." className="mt-6">
      {settings.data === null && !settings.isLoading && <Notice tone="warn" className="mb-4">{NEEDS_016}</Notice>}
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(undefined as never); }}>
        <Field label="MTN MoMo Pay merchant code" hint={code ? `Owners dial ${momoPayDial(code)}` : 'Digits only, e.g. 051810'}>
          <Input value={f.code} onChange={e => setF(v => ({ ...v, code: e.target.value }))} inputMode="numeric" placeholder="e.g. 051810" />
        </Field>
        <Field label="MTN MoMo number" hint={code ? 'Not shown while a merchant code is saved.' : 'Until you have a merchant code, owners send money to this number.'}>
          <Input value={f.momoNumber} onChange={e => setF(v => ({ ...v, momoNumber: e.target.value }))} inputMode="tel" placeholder="078 000 0000" />
        </Field>
        <Field label="Name shown by MTN" hint="So owners know they pay the right account.">
          <Input value={f.momoName} onChange={e => setF(v => ({ ...v, momoName: e.target.value }))} placeholder="KIVU PLATINUM SOLUTIONS Ltd" />
        </Field>
        <Field label="Airtel Money number">
          <Input value={f.airtel} onChange={e => setF(v => ({ ...v, airtel: e.target.value }))} inputMode="tel" placeholder="073 000 0000" />
        </Field>
        <Field label="Airtel account name">
          <Input value={f.airtelName} onChange={e => setF(v => ({ ...v, airtelName: e.target.value }))} />
        </Field>
        <Field label="Bank details" className="sm:col-span-2" hint="Bank, account name and number, shown as written.">
          <Textarea className="min-h-20 py-2" value={f.bank} onChange={e => setF(v => ({ ...v, bank: e.target.value }))} placeholder={'Bank of Kigali\nKIVU PLATINUM SOLUTIONS Ltd\n000-0000000-00'} />
        </Field>
        <div className="sm:col-span-2"><Button type="submit" variant="primary" loading={save.isPending}>Save payment details</Button></div>
      </form>
    </Card>
  );
}

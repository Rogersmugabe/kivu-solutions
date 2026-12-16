import { useEffect, useState, type FormEvent } from 'react';
import { Check, Clock, Copy, Phone, Smartphone } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction, usePaySettings, useSubscriptionPayments } from '@/data/hooks';
import { useFeedback } from '@/components/feedback';
import { Badge, Button, Card, Dialog, Field, Input, Notice, PageHeader, Segmented, Spinner, cx } from '@/components/ui';
import { OFFERED_PLANS, PAY_MONTHS, planFor, planSaving, planTotal, subscriptionStatus, type Plan } from '@/lib/access';
import { PlanComparison, RECOMMENDED_PLAN, planHighlights } from '@/components/PlanComparison';
import { formatAmount, formatDate, formatDateTime, money } from '@/lib/format';
import { isMissingFunction, rpc } from '@/lib/supabase';
import { momoPayDial } from '@/lib/momo';
import { cleanTxnRef, dialHref, isValidTxnRef, momoSendDial, payMethods, telHref, type PayMethod, type PaySettings } from '@/lib/payByCode';
import { copyText } from '@/lib/clipboard';

const STATUS_TONE = { active: 'good', trial: 'info', grace: 'warn', expired: 'bad', suspended: 'bad', cancelled: 'bad' } as const;
const PAY_TONE = { pending: 'warn', confirmed: 'good', failed: 'bad', rejected: 'bad', refunded: 'neutral' } as const;
const MONTH_OPTIONS = PAY_MONTHS.map(String) as ['1', '3', '6', '12'];

type PayStep = { kind: 'form' } | { kind: 'submitted'; ref: string; amount: number };

/** 0788 123 456 from +250788123456, for the phone field. */
const localPhone = (p?: string | null) => (p ? p.replace(/^\+?250/, '0') : '');

export default function Plans() {
  const { shop } = useShop();
  const { confirm } = useFeedback();
  const status = subscriptionStatus(shop);
  const current = planFor(shop.plan);
  const payments = useSubscriptionPayments();
  const refetchPayments = payments.refetch;
  // Owners pay Kivu from their own phone (MoMo number or code, Airtel, bank) and send the transaction ID;
  // Platinum Tech confirms it (migration 016). The automatic phone prompt (momo-pay) is not offered.
  const paySettings = usePaySettings();
  const methods = payMethods(paySettings.data);
  const canPay = methods.length > 0;

  const [plan, setPlan] = useState<Plan | null>(null);
  const [months, setMonths] = useState<(typeof MONTH_OPTIONS)[number]>('1');
  const [step, setStep] = useState<PayStep>({ kind: 'form' });
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [method, setMethod] = useState<PayMethod>('MTN MoMo');
  const [txnRef, setTxnRef] = useState('');
  const [paidFrom, setPaidFrom] = useState(localPhone(shop.phone));

  const request = useAction(async (key: string) => rpc('request_plan_change', { p_plan: key }),
    { success: 'Request sent. Platinum Tech will confirm your payment and switch your plan.' });

  const total = plan ? planTotal(plan, Number(months)) : 0;
  const saving = plan ? planSaving(plan, Number(months)) : 0;

  function openPay(p: Plan) {
    setPlan(p); setMonths('1'); setStep({ kind: 'form' }); setStartError(null);
    setMethod(methods[0] ?? 'MTN MoMo'); setTxnRef('');
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    if (!plan) return;
    const ref = cleanTxnRef(txnRef);
    if (!isValidTxnRef(ref)) { setStartError('Enter the transaction ID from the payment message (5 to 40 letters or numbers).'); return; }
    setStarting(true); setStartError(null);
    try {
      await rpc('kivu_submit_manual_payment', { p_plan: plan.key, p_months: Number(months), p_method: method, p_reference: ref, p_payer_phone: method === 'Bank' ? null : paidFrom || null });
      setStep({ kind: 'submitted', ref, amount: total });
      void refetchPayments();
    } catch (err) {
      setStartError(isMissingFunction(err) ? 'Paying needs database update 016. Use "Other ways to pay" for now.' : err instanceof Error ? err.message : 'Could not send the payment.');
    } finally {
      setStarting(false);
    }
  }

  async function askForPlan(p: Plan) {
    const message = canPay ? 'For payments outside the app. Platinum Tech confirms your payment, then switches your plan.' : `${money(p.price)}${p.oneTime ? ' once' : ' per month'}. Platinum Tech confirms your payment, then switches your plan.`;
    if (await confirm({ title: `Request ${p.label}?`, message, confirmLabel: 'Send request' })) request.mutate(p.key);
  }

  const closePay = () => setPlan(null);
  const checking = (payments.data ?? []).find(p => p.status === 'pending' && p.provider === 'manual');

  // While Platinum Tech checks a payment, look again now and then so a rejection shows without a refresh.
  // (A confirmation changes the shop, which reloads every page by itself.)
  useEffect(() => {
    if (!checking) return;
    const timer = window.setInterval(() => void refetchPayments(), 20_000);
    return () => window.clearInterval(timer);
  }, [checking, refetchPayments]);

  return (
    <>
      <PageHeader title="Plan & billing" description="Choose the plan that fits your business. Prices are in Rwandan Francs." />

      <Card className="mb-6">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <div><p className="text-xs text-zinc-500">Current plan</p><p className="text-lg font-semibold">{current.label}</p></div>
          <div><p className="text-xs text-zinc-500">Status</p><Badge tone={STATUS_TONE[status]}>{status.charAt(0).toUpperCase() + status.slice(1)}</Badge></div>
          <div><p className="text-xs text-zinc-500">{status === 'trial' ? 'Trial ends' : 'Renews / expires'}</p><p className="font-medium">{shop.plan === 'one_time' ? 'Never — paid once' : formatDate(status === 'trial' ? shop.trial_ends_at : shop.current_period_end)}</p></div>
        </div>
        {current.retired && (
          <Notice tone="warn" className="mt-4">
            {current.oneTime
              ? `${current.label} is no longer sold. You paid once, so you keep it. To add staff accounts, shifts or approvals, choose one of the plans below.`
              : `${current.label} is no longer sold. You keep it until ${formatDate(shop.current_period_end)}; after that, choose one of the plans below to keep using Kivu.`}
          </Notice>
        )}
        <Notice className="mt-4">{canPay
          ? 'Press Pay now, send the amount with Mobile Money from your phone, then enter the transaction ID from the payment message. Your plan switches on as soon as Platinum Tech confirms it. Paying for the plan you already have adds the months after your current end date.'
          : 'Choose a plan and send a request. Platinum Tech confirms your payment and switches your plan.'}</Notice>
        {checking && (
          <Notice tone="warn" className="mt-3">
            Your payment of {money(checking.amount)} ({checking.payment_method}, transaction {checking.reference}) is waiting for confirmation by Platinum Tech. Kivu unlocks by itself, on every device, as soon as it is confirmed.
          </Notice>
        )}
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {OFFERED_PLANS.map(p => {
          const isCurrent = p.key === current.key;
          const popular = p.key === RECOMMENDED_PLAN;
          const { intro, items } = planHighlights(p);
          return (
            <div key={p.key} className={cx('card relative flex flex-col p-5', popular && 'ring-2 ring-ink', isCurrent && 'bg-zinc-50')}>
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-semibold leading-tight">{p.label}</h2>
                {isCurrent ? <Badge tone="good">Current</Badge> : popular ? <Badge tone="info">Recommended</Badge> : null}
              </div>
              <p className="mt-1 text-[13px] leading-snug text-zinc-500 sm:min-h-[2.5rem]">{p.tagline}</p>
              <p className="mt-4 flex items-baseline gap-1 tabular">
                <span className="whitespace-nowrap text-2xl font-semibold tracking-tight">{money(p.price)}</span>
                <span className="text-sm text-zinc-500">{p.oneTime ? 'once' : '/ month'}</span>
              </p>
              {!p.oneTime && <p className="mt-1 text-xs text-zinc-500 tabular">{money(planTotal(p, 6))} for 6 months · {money(planTotal(p, 12))} for 12 months</p>}

              <div className="mt-4">
                {canPay || paySettings.isLoading ? (
                  <Button className="w-full" variant={popular ? 'primary' : 'secondary'} icon={<Smartphone />} disabled={!canPay} onClick={() => openPay(p)}>
                    {isCurrent ? 'Renew' : 'Pay now'}
                  </Button>
                ) : (
                  <Button className="w-full" variant={popular ? 'primary' : 'secondary'} disabled={(isCurrent && status !== 'expired') || request.isPending}
                    onClick={() => void askForPlan(p)}>
                    {isCurrent ? (status === 'expired' ? 'Renew' : 'Your plan') : 'Request this plan'}
                  </Button>
                )}
                {canPay && (
                  <button type="button" className="mt-2 block w-full text-center text-xs text-zinc-500 hover:text-zinc-800 disabled:opacity-50" disabled={request.isPending} onClick={() => void askForPlan(p)}>
                    Other ways to pay
                  </button>
                )}
              </div>

              <div className="mt-5 border-t border-zinc-100 pt-4">
                <p className="text-xs font-medium text-zinc-500">{intro}</p>
                <ul className="mt-2 space-y-1.5 text-[13px] text-zinc-700">
                  {items.map(t => (
                    <li key={t} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-emerald-600" />{t}</li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })}
      </div>

      <PlanComparison className="mt-6" formatPrice={formatAmount} />

      <Card title="Payment history" className="mt-6" bodyClassName="p-0">
        {payments.isLoading ? <Spinner /> : !(payments.data ?? []).length ? (
          <p className="px-5 py-6 text-sm text-zinc-500">No payments yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr><th className="th">Date</th><th className="th">Plan</th><th className="th text-right">Amount</th><th className="th">Method</th><th className="th">Covers</th><th className="th">Status</th></tr></thead>
              <tbody>
                {(payments.data ?? []).map(p => (
                  <tr key={p.id}>
                    <td className="td whitespace-nowrap">{formatDateTime(p.created_at)}</td>
                    <td className="td">{planFor(p.plan).label}{p.months && p.months > 1 ? ` · ${p.months} months` : ''}</td>
                    <td className="td text-right tabular">{money(p.amount)}</td>
                    <td className="td">{p.provider === 'mtn_momo' ? 'MTN MoMo' : p.provider === 'manual' ? p.payment_method : p.provider ? 'Mobile Money' : p.payment_method}{p.provider === 'manual' && p.reference && <span className="block text-xs text-zinc-500">{p.reference}</span>}</td>
                    <td className="td whitespace-nowrap">{p.covered_from ? `${formatDate(p.covered_from)} – ${p.covered_to ? formatDate(p.covered_to) : 'forever'}` : '—'}</td>
                    <td className="td"><Badge tone={PAY_TONE[p.status] ?? 'neutral'}>{p.status === 'pending' && p.provider === 'manual' ? 'Being checked' : p.status.charAt(0).toUpperCase() + p.status.slice(1)}</Badge>{p.failure_reason && <p className="mt-1 text-xs text-zinc-500">{p.failure_reason}</p>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog open={!!plan} onClose={closePay} title={plan ? `Pay for ${plan.label}` : 'Pay'} size="sm"
        footer={step.kind === 'form' ? <>
          <Button onClick={closePay}>Cancel</Button>
          <Button variant="money" type="submit" form="momo-form" loading={starting}>Send for confirmation</Button>
        </> : <Button variant="primary" onClick={() => setPlan(null)}>Done</Button>}>
        {plan && step.kind === 'form' && (
          <form id="momo-form" className="grid gap-4" onSubmit={submitCode}>
            {!plan.oneTime && (
              <Field label="How many months?">
                <Segmented label="Months" value={months} onChange={setMonths} options={MONTH_OPTIONS.map(m => ({ value: m, label: m }))} />
              </Field>
            )}
            <div className="flex items-center justify-between rounded-lg bg-zinc-50 px-4 py-3 text-sm">
              <span className="text-zinc-600">{plan.label}{plan.oneTime ? ' · once' : ` · ${months} month${months === '1' ? '' : 's'}`}</span>
              <span className="text-base font-semibold tabular">{money(total)}</span>
            </div>
            {saving > 0 && <p className="-mt-2 text-sm font-medium text-money-700">You save {money(saving)} compared with paying month by month.</p>}
            <PayByCodeFields settings={paySettings.data ?? {}} methods={methods} method={method} setMethod={setMethod} total={total}
              txnRef={txnRef} setTxnRef={setTxnRef} paidFrom={paidFrom} setPaidFrom={setPaidFrom} />
            {startError && <Notice tone="bad">{startError}</Notice>}
          </form>
        )}
        {step.kind === 'submitted' && (
          <div className="flex flex-col items-center gap-2 py-4 text-center" role="status">
            <Clock className="size-10 text-amber-600" />
            <p className="font-medium">Payment sent for checking</p>
            <p className="text-sm text-zinc-500">Platinum Tech checks transaction {step.ref} ({money(step.amount)}) and switches on {plan?.label}. Kivu unlocks by itself, on every device, as soon as it is confirmed. You can close this.</p>
          </div>
        )}
      </Dialog>
    </>
  );
}

/** The pay-by-code part of the payment dialog: where to pay, then the transaction ID. */
function PayByCodeFields({ settings, methods, method, setMethod, total, txnRef, setTxnRef, paidFrom, setPaidFrom }: {
  settings: PaySettings; methods: PayMethod[]; method: PayMethod; setMethod: (m: PayMethod) => void; total: number;
  txnRef: string; setTxnRef: (v: string) => void; paidFrom: string; setPaidFrom: (v: string) => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (text: string) => { if (await copyText(text)) { setCopied(text); window.setTimeout(() => setCopied(null), 1500); } };
  // The MoMo Pay code when Kivu has one; until then, money sent to Kivu's MTN MoMo number.
  const code = settings.momo_merchant_code || '';
  const momoNumber = settings.momo_number || '';
  const dial = code ? momoPayDial(code) : momoNumber ? momoSendDial(momoNumber, total) : '';
  const CopyButton = ({ text, label }: { text: string; label: string }) => (
    <Button type="button" size="sm" variant="secondary" icon={<Copy />} onClick={() => void copy(text)}>{copied === text ? 'Copied' : label}</Button>
  );

  return (
    <>
      {methods.length > 1 && (
        <Field label="Pay with">
          <Segmented label="Pay with" value={method} onChange={setMethod} options={methods.map(m => ({ value: m, label: m }))} />
        </Field>
      )}
      <ol className="grid gap-3 rounded-lg border border-zinc-200 p-4 text-sm">
        {method === 'MTN MoMo' && !code && <>
          <li>
            <span className="font-medium">1. Send</span> <span className="font-semibold tabular">{money(total)}</span> with MTN MoMo to <span className="font-mono font-semibold">{momoNumber}</span>{settings.momo_name && <> ({settings.momo_name})</>}: dial <span className="font-mono font-semibold tabular">{dial}</span> and approve with your PIN.
            <span className="mt-2 flex flex-wrap gap-2">
              <a href={telHref(dial)} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-[13px] font-medium text-white shadow-xs hover:bg-ink-soft sm:hidden"><Phone className="size-4" />Dial now</a>
              <CopyButton text={momoNumber} label="Copy number" />
            </span>
          </li>
          <li><span className="font-medium">2. Check the name</span> MTN shows before you approve{settings.momo_name ? <>: it must be <span className="font-medium">{settings.momo_name}</span></> : ''}.</li>
          <li><span className="font-medium">3. Enter the transaction ID</span> from MTN's message below.</li>
        </>}
        {method === 'MTN MoMo' && code && <>
          <li>
            <span className="font-medium">1. Dial</span> <span className="font-mono font-semibold tabular">{dial}</span>
            <span className="mt-2 flex flex-wrap gap-2">
              <a href={dialHref(code)} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-[13px] font-medium text-white shadow-xs hover:bg-ink-soft sm:hidden"><Phone className="size-4" />Dial now</a>
              <CopyButton text={dial} label="Copy code" />
            </span>
          </li>
          <li><span className="font-medium">2. Pay exactly</span> <span className="font-semibold tabular">{money(total)}</span>{settings.momo_name && <> to <span className="font-medium">{settings.momo_name}</span></>} and approve with your PIN.</li>
          <li><span className="font-medium">3. Enter the transaction ID</span> from MTN's message below.</li>
        </>}
        {method === 'Airtel Money' && <>
          <li>
            <span className="font-medium">1. Send</span> <span className="font-semibold tabular">{money(total)}</span> with Airtel Money to <span className="font-mono font-semibold">{settings.airtel_number}</span>{settings.airtel_name && <> ({settings.airtel_name})</>}.
            <span className="mt-2 flex"><CopyButton text={settings.airtel_number || ''} label="Copy number" /></span>
          </li>
          <li><span className="font-medium">2. Enter the transaction ID</span> from Airtel's message below.</li>
        </>}
        {method === 'Bank' && <>
          <li><span className="font-medium">1. Transfer</span> <span className="font-semibold tabular">{money(total)}</span> to:<span className="mt-1 block whitespace-pre-line rounded-md bg-zinc-50 px-3 py-2">{settings.bank_details}</span></li>
          <li><span className="font-medium">2. Enter the transfer reference</span> from your bank below.</li>
        </>}
      </ol>
      <Field label={method === 'Bank' ? 'Transfer reference' : 'Transaction ID'} hint="Platinum Tech checks it against the statement, then switches on your plan.">
        <Input value={txnRef} onChange={e => setTxnRef(e.target.value)} autoCapitalize="characters" autoComplete="off" spellCheck={false} placeholder="e.g. 12345678901" required />
      </Field>
      {method !== 'Bank' && (
        <Field label="Paid from (phone number)" hint="Optional: helps find the payment quickly.">
          <Input value={paidFrom} onChange={e => setPaidFrom(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0788 123 456" />
        </Field>
      )}
    </>
  );
}

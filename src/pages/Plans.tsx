import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, CheckCircle2, Smartphone, XCircle } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction, useSubscriptionPayments } from '@/data/hooks';
import { useFeedback } from '@/components/feedback';
import { Badge, Button, Card, Dialog, Field, Input, Notice, PageHeader, Segmented, Spinner, cx } from '@/components/ui';
import { OFFERED_PLANS, planFor, subscriptionStatus, type Feature, type Plan } from '@/lib/access';
import { formatDate, formatDateTime, money } from '@/lib/format';
import { callFunction, rpc } from '@/lib/supabase';

const FEATURE_TEXT: Record<Feature, string> = {
  expenses: 'Expense tracking', suppliers: 'Suppliers, purchases and supplier debts', staff: 'Staff accounts with roles',
  shifts: 'Cash shifts and Z-reports', tables: 'Tables, bills and kitchen queue', approvals: 'Approvals for voids and stock changes', audit: 'Full audit log',
  feature_requests: 'Ask Platinum Tech for new features and changes'
};
const CORE = ['Point of sale with receipts', 'Products and stock movements', 'Reports and CSV export', 'Works offline'];
/** Each card lists only what it adds to the plan before it, so the cards stay short. */
const BUILDS_ON: Partial<Record<string, string>> = { control: 'business', pro: 'control' };
const EXTRA: Partial<Record<string, string[]>> = { pro: ['Priority support'] };
function planHighlights(p: Plan): { intro: string; items: string[] } {
  const base = BUILDS_ON[p.key] ? planFor(BUILDS_ON[p.key]) : null;
  const added = p.features.filter(f => !base?.features.includes(f)).map(f => FEATURE_TEXT[f]);
  return base
    ? { intro: `Everything in ${base.label}, plus:`, items: [...added, ...(EXTRA[p.key] ?? [])] }
    : { intro: 'Includes:', items: [...CORE, ...added] };
}
const STATUS_TONE = { active: 'good', trial: 'info', grace: 'warn', expired: 'bad', suspended: 'bad', cancelled: 'bad' } as const;
const PAY_TONE = { pending: 'warn', confirmed: 'good', failed: 'bad', rejected: 'bad', refunded: 'neutral' } as const;
const MONTH_OPTIONS = ['1', '3', '6', '12'] as const;
const POLL_MS = 4000;
const POLL_LIMIT = 45; // about 3 minutes, longer than a network keeps a prompt open

interface PayConfig { enabled: boolean; provider: string | null; networks: string[] }

type PayStep = { kind: 'form' } | { kind: 'waiting'; id: string; amount: number } | { kind: 'done' } | { kind: 'failed'; reason: string };

/** 0788 123 456 from +250788123456, for the phone field. */
const localPhone = (p?: string | null) => (p ? p.replace(/^\+?250/, '0') : '');

export default function Plans() {
  const { shop, reloadShop } = useShop();
  const { confirm } = useFeedback();
  const status = subscriptionStatus(shop);
  const current = planFor(shop.plan);
  const payments = useSubscriptionPayments();
  const refetchPayments = payments.refetch;
  // Mobile Money is offered only once a provider is set up in the payment function.
  const config = useQuery<PayConfig>({ queryKey: ['pay-config'], queryFn: () => callFunction<PayConfig>('momo-pay', { action: 'config' }), retry: false, staleTime: 5 * 60_000 });
  const payEnabled = !!config.data?.enabled;
  const networks = (config.data?.networks ?? []).join(' or ') || 'Mobile Money';
  const coversAirtel = !!config.data?.networks.includes('Airtel');

  const [plan, setPlan] = useState<Plan | null>(null);
  const [months, setMonths] = useState<(typeof MONTH_OPTIONS)[number]>('1');
  const [phone, setPhone] = useState(localPhone(shop.phone));
  const [step, setStep] = useState<PayStep>({ kind: 'form' });
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const polls = useRef(0);

  const request = useAction(async (key: string) => rpc('request_plan_change', { p_plan: key }),
    { success: 'Request sent. Platinum Tech will confirm your payment and switch your plan.' });

  const total = plan ? plan.price * (plan.oneTime ? 1 : Number(months)) : 0;

  function openPay(p: Plan) {
    setPlan(p); setMonths('1'); setStep({ kind: 'form' }); setStartError(null);
  }

  async function startPayment(e: FormEvent) {
    e.preventDefault();
    if (!plan) return;
    setStarting(true); setStartError(null);
    try {
      const res = await callFunction<{ id: string; amount: number }>('momo-pay', { action: 'start', plan: plan.key, months: Number(months), phone });
      polls.current = 0;
      setStep({ kind: 'waiting', id: res.id, amount: res.amount });
    } catch (err) {
      setStartError(err instanceof Error ? err.message : 'Could not start the payment.');
    } finally {
      setStarting(false);
    }
  }

  // While waiting, ask the server (which asks the provider) until the payment is settled.
  useEffect(() => {
    if (step.kind !== 'waiting') return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      polls.current += 1;
      try {
        const res = await callFunction<{ status: string; reason?: string | null }>('momo-pay', { action: 'status', id: step.id });
        if (cancelled) return;
        if (res.status === 'confirmed') {
          setStep({ kind: 'done' });
          await reloadShop();
          void refetchPayments();
        } else if (res.status === 'failed' || res.status === 'rejected') {
          setStep({ kind: 'failed', reason: res.reason || 'The payment did not go through.' });
          void refetchPayments();
        } else if (polls.current >= POLL_LIMIT) {
          setStep({ kind: 'failed', reason: 'No answer yet. If you approved it, your plan updates as soon as the payment is confirmed. Check the payment history below.' });
          void refetchPayments();
        }
      } catch { /* network blip: keep waiting */ }
    }, POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [step, reloadShop, refetchPayments]);

  async function checkPending(id: string) {
    try {
      const res = await callFunction<{ status: string }>('momo-pay', { action: 'status', id });
      if (res.status === 'confirmed') await reloadShop();
    } finally {
      void refetchPayments();
    }
  }

  async function askForPlan(p: Plan) {
    const message = payEnabled ? 'For payments outside the app. Platinum Tech confirms your payment, then switches your plan.' : `${money(p.price)}${p.oneTime ? ' once' : ' per month'}. Platinum Tech confirms your payment, then switches your plan.`;
    if (await confirm({ title: `Request ${p.label}?`, message, confirmLabel: 'Send request' })) request.mutate(p.key);
  }

  const closePay = () => { if (step.kind !== 'waiting') setPlan(null); };
  const pending = (payments.data ?? []).find(p => p.status === 'pending' && !!p.provider);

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
        <Notice className="mt-4">{payEnabled
          ? `Pay with ${networks} Mobile Money and your plan switches on as soon as you approve the payment on your phone. Paying for the plan you already have adds the months after your current end date.`
          : 'Choose a plan and send a request. Platinum Tech confirms your payment and switches your plan.'}</Notice>
        {pending && (
          <Notice tone="warn" className="mt-3">
            A Mobile Money payment of {money(pending.amount)} from {formatDateTime(pending.created_at)} is waiting for approval.{' '}
            <button type="button" className="font-semibold underline" onClick={() => void checkPending(pending.id)}>Check status</button>
          </Notice>
        )}
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {OFFERED_PLANS.map(p => {
          const isCurrent = p.key === current.key;
          const popular = p.key === 'business';
          const { intro, items } = planHighlights(p);
          return (
            <div key={p.key} className={cx('card relative flex flex-col p-5', popular && 'ring-2 ring-ink', isCurrent && 'bg-zinc-50')}>
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-semibold leading-tight">{p.label}</h2>
                {isCurrent ? <Badge tone="good">Current</Badge> : popular ? <Badge tone="info">Popular</Badge> : null}
              </div>
              <p className="mt-1 text-[13px] leading-snug text-zinc-500 sm:min-h-[2.5rem]">{p.tagline}</p>
              <p className="mt-4 flex items-baseline gap-1 tabular">
                <span className="whitespace-nowrap text-2xl font-semibold tracking-tight">{money(p.price)}</span>
                <span className="text-sm text-zinc-500">{p.oneTime ? 'once' : '/ month'}</span>
              </p>

              <div className="mt-4">
                {payEnabled ? (
                  <Button className="w-full" variant={popular ? 'primary' : 'secondary'} icon={<Smartphone />} onClick={() => openPay(p)}>
                    {isCurrent ? 'Renew' : 'Pay now'}
                  </Button>
                ) : (
                  <Button className="w-full" variant={popular ? 'primary' : 'secondary'} disabled={(isCurrent && status !== 'expired') || request.isPending}
                    onClick={() => void askForPlan(p)}>
                    {isCurrent ? (status === 'expired' ? 'Renew' : 'Your plan') : 'Request this plan'}
                  </Button>
                )}
                {payEnabled && (
                  <button type="button" className="mt-2 block w-full text-center text-xs text-zinc-500 hover:text-zinc-800 disabled:opacity-50" disabled={request.isPending} onClick={() => void askForPlan(p)}>
                    {coversAirtel ? 'Pay by bank transfer' : 'Pay by Airtel or bank'}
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
                    <td className="td">{p.provider === 'mtn_momo' ? 'MTN MoMo' : p.provider ? 'Mobile Money' : p.payment_method}</td>
                    <td className="td whitespace-nowrap">{p.covered_from ? `${formatDate(p.covered_from)} – ${p.covered_to ? formatDate(p.covered_to) : 'forever'}` : '—'}</td>
                    <td className="td"><Badge tone={PAY_TONE[p.status] ?? 'neutral'}>{p.status.charAt(0).toUpperCase() + p.status.slice(1)}</Badge>{p.failure_reason && <p className="mt-1 text-xs text-zinc-500">{p.failure_reason}</p>}</td>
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
          <Button variant="money" type="submit" form="momo-form" loading={starting}>Pay {money(total)}</Button>
        </> : step.kind === 'waiting' ? undefined : <Button variant="primary" onClick={() => setPlan(null)}>{step.kind === 'done' ? 'Done' : 'Close'}</Button>}>
        {plan && step.kind === 'form' && (
          <form id="momo-form" className="grid gap-4" onSubmit={startPayment}>
            {!plan.oneTime && (
              <Field label="How many months?">
                <Segmented label="Months" value={months} onChange={setMonths} options={MONTH_OPTIONS.map(m => ({ value: m, label: m }))} />
              </Field>
            )}
            <Field label={`${networks} number`} hint="You will get a prompt on this phone. Approve it with your Mobile Money PIN.">
              <Input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0788 123 456" required data-autofocus />
            </Field>
            <div className="flex items-center justify-between rounded-lg bg-zinc-50 px-4 py-3 text-sm">
              <span className="text-zinc-600">{plan.label}{plan.oneTime ? ' · once' : ` · ${months} month${months === '1' ? '' : 's'}`}</span>
              <span className="text-base font-semibold tabular">{money(total)}</span>
            </div>
            {startError && <Notice tone="bad">{startError}</Notice>}
          </form>
        )}
        {step.kind === 'waiting' && (
          <div className="flex flex-col items-center gap-3 py-4 text-center" role="status" aria-live="polite">
            <Spinner />
            <p className="font-medium">Approve {money(step.amount)} on your phone</p>
            <p className="text-sm text-zinc-500">Enter your Mobile Money PIN in the prompt. If no prompt appears, check pending approvals in your Mobile Money menu. This page updates by itself.</p>
          </div>
        )}
        {step.kind === 'done' && (
          <div className="flex flex-col items-center gap-2 py-4 text-center" role="status">
            <CheckCircle2 className="size-10 text-emerald-600" />
            <p className="font-medium">Payment received</p>
            <p className="text-sm text-zinc-500">Your plan is now {plan?.label}. Thank you!</p>
          </div>
        )}
        {step.kind === 'failed' && (
          <div className="flex flex-col items-center gap-2 py-4 text-center" role="status">
            <XCircle className="size-10 text-red-600" />
            <p className="font-medium">Payment not completed</p>
            <p className="text-sm text-zinc-500">{step.reason}</p>
            <Button className="mt-2" onClick={() => setStep({ kind: 'form' })}>Try again</Button>
          </div>
        )}
      </Dialog>
    </>
  );
}

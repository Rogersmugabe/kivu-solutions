import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { HandCoins, Wallet } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction, useCreditPayments, useCredits, useCustomers, useMyOpenShift } from '@/data/hooks';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, MoneyInput, Notice, PageHeader, SearchInput, Segmented, Select, Spinner, Stat } from '@/components/ui';
import { formatDate, formatDateTime, money } from '@/lib/format';
import { creditLeft, customerDebts, type CustomerDebt } from '@/lib/debts';
import { isMissingFunction, rpc } from '@/lib/supabase';

const METHODS = ['Cash', 'Mobile Money', 'Bank'] as const;
type Method = (typeof METHODS)[number];

/** Customer debts (migration 021): who owes the shop from credit sales, and repayments. Owners,
 *  managers and cashiers can all take a repayment; the database records who did it. */
export default function Debts() {
  const { shop, role, hasFeature } = useShop();
  const credits = useCredits();
  const customers = useCustomers();
  const payments = useCreditPayments();
  const myShift = useMyOpenShift(hasFeature('shifts'));
  const [tab, setTab] = useState<'owing' | 'sales' | 'payments'>('owing');
  const [search, setSearch] = useState('');
  const [paying, setPaying] = useState<CustomerDebt | null>(null);
  const [form, setForm] = useState<{ amount: number; method: Method; reference: string; note: string }>({ amount: 0, method: 'Cash', reference: '', note: '' });

  const debts = useMemo(() => customerDebts(credits.data ?? [], customers.data ?? []), [credits.data, customers.data]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? debts.filter(d => d.name.toLowerCase().includes(q) || (d.phone || '').replace(/\D/g, '').includes(q.replace(/\D/g, '') || '§')) : debts;
  }, [debts, search]);
  const totalOwed = debts.reduce((a, d) => a + d.owed, 0);
  const paidBack30 = (payments.data ?? []).filter(p => Date.now() - new Date(p.created_at).getTime() < 30 * 86_400_000).reduce((a, p) => a + Number(p.amount || 0), 0);
  const limit = Number(shop.customer_credit_limit) > 0 ? Number(shop.customer_credit_limit) : null;
  // Cash goes into the drawer, so it needs an open shift on plans with shifts (the database checks too).
  const cashNeedsShift = hasFeature('shifts') && !myShift.isLoading && !myShift.data;

  const pay = useAction(async () => {
    if (!paying) return;
    if (!(form.amount > 0)) throw new Error('Enter the amount paid.');
    if (form.amount > paying.owed) throw new Error(`${paying.name} owes only ${money(paying.owed)}.`);
    if (form.method === 'Cash' && cashNeedsShift) throw new Error('Open your cash shift first: cash paid back goes into your drawer.');
    if (form.method !== 'Cash' && form.reference.trim().length < 4) throw new Error(`Enter the ${form.method === 'Bank' ? 'bank' : 'Mobile Money'} transaction reference.`);
    try {
      await rpc('kivu_record_credit_payment', {
        p_customer_id: paying.customer_id, p_customer_name: paying.customer_id ? null : paying.name, p_amount: form.amount,
        p_method: form.method, p_reference: form.reference.trim() || null, p_note: form.note.trim() || null
      });
    } catch (err) {
      if (isMissingFunction(err)) throw new Error('Debt payments need a database update: run supabase/migrations/021_customer_debts.sql.');
      throw err;
    }
  }, { invalidate: ['credits', 'credit_payments', 'shifts'], success: 'Payment recorded' });

  function openPay(d: CustomerDebt) {
    setForm({ amount: d.owed, method: 'Cash', reference: '', note: '' });
    setPaying(d);
  }

  const loading = credits.isLoading || customers.isLoading;
  const creditRows = credits.data ?? [];

  return (
    <>
      <PageHeader
        title="Customer debts"
        description="Who owes the shop from credit sales, and what they paid back. Sell on credit at the till: choose Credit as the payment."
        actions={<Link to="/sell"><Button icon={<HandCoins />}>Sell on credit</Button></Link>}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Owed by customers" value={money(totalOwed)} tone={totalOwed ? 'bad' : 'default'} />
        <Stat label="Customers owing" value={debts.length} />
        <Stat label="Paid back · 30 days" value={money(paidBack30)} tone={paidBack30 ? 'good' : 'default'} />
        <Stat label="Maximum per customer" value={limit ? money(limit) : 'No limit'} hint={role === 'owner' ? <Link to="/settings" className="underline">Change in Settings</Link> : 'Set by the owner'} />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented label="View" value={tab} onChange={setTab} options={[{ value: 'owing', label: 'Who owes' }, { value: 'sales', label: 'Credit sales' }, { value: 'payments', label: 'Payments back' }]} />
        {tab === 'owing' && <SearchInput value={search} onChange={setSearch} placeholder="Search name or phone" className="w-full sm:w-64" />}
      </div>

      <Card bodyClassName="p-0">
        {loading ? <Spinner /> : tab === 'owing' ? (
          !shown.length ? <EmptyState icon={<HandCoins />} title={debts.length ? 'No customer matches' : 'Nobody owes the shop'} description={debts.length ? undefined : 'When you sell on credit at the till, the customer appears here until they pay back.'} /> : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr><th className="th">Customer</th><th className="th hidden sm:table-cell">Owes since</th><th className="th hidden text-right sm:table-cell">Credit sales</th><th className="th text-right">Owes</th><th className="th" /></tr></thead>
                <tbody>
                  {shown.map(d => (
                    <tr key={d.key} className="hover:bg-zinc-50/70">
                      <td className="td"><p className="font-medium">{d.name}</p><p className="text-xs text-zinc-500">{d.phone || 'No phone'}<span className="sm:hidden"> · since {formatDate(d.oldest)}</span></p></td>
                      <td className="td hidden whitespace-nowrap text-zinc-600 sm:table-cell">{formatDate(d.oldest)}</td>
                      <td className="td hidden text-right tabular sm:table-cell">{d.sales}</td>
                      <td className="td text-right font-semibold tabular"><span className="text-red-600">{money(d.owed)}</span>{limit && d.owed > limit && <p className="text-xs font-normal text-amber-700">over the maximum</p>}</td>
                      <td className="td"><div className="flex justify-end"><Button size="sm" icon={<Wallet />} onClick={() => openPay(d)} aria-label={`Record payment from ${d.name}`}><span className="hidden sm:inline">Record payment</span><span className="sm:hidden">Payment</span></Button></div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'sales' ? (
          !creditRows.length ? <EmptyState title="No credit sales yet" /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead><tr><th className="th">Date</th><th className="th">Customer</th><th className="th">Receipt</th><th className="th">Sold by</th><th className="th text-right">Amount</th><th className="th text-right">Paid back</th><th className="th text-right">Left</th></tr></thead>
                <tbody>{creditRows.map(c => (
                  <tr key={c.id}>
                    <td className="td whitespace-nowrap text-zinc-600">{formatDateTime(c.created_at)}</td>
                    <td className="td font-medium">{c.customer}</td>
                    <td className="td text-zinc-600">{c.receipt_no || '—'}</td>
                    <td className="td text-zinc-600">{c.created_by_name || '—'}</td>
                    <td className="td text-right tabular">{money(c.amount)}</td>
                    <td className="td text-right tabular">{money(c.paid ? c.amount : c.amount_paid || 0)}</td>
                    <td className="td text-right">{creditLeft(c) > 0 ? <Badge tone="bad">{money(creditLeft(c))}</Badge> : <Badge tone="good">Paid</Badge>}</td>
                  </tr>))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          !(payments.data ?? []).length ? <EmptyState title="No payments back yet" description="Last 90 days." /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead><tr><th className="th">Date</th><th className="th">Customer</th><th className="th">Paid with</th><th className="th">Taken by</th><th className="th text-right">Amount</th></tr></thead>
                <tbody>{(payments.data ?? []).map(p => (
                  <tr key={p.id}>
                    <td className="td whitespace-nowrap text-zinc-600">{formatDateTime(p.created_at)}</td>
                    <td className="td font-medium">{p.customer}{p.note && <p className="text-xs font-normal text-zinc-500">{p.note}</p>}</td>
                    <td className="td">{p.method}{p.reference && <p className="text-xs text-zinc-500">{p.reference}</p>}</td>
                    <td className="td text-zinc-600">{p.created_by_name || '—'}</td>
                    <td className="td text-right font-medium tabular">{money(p.amount)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )
        )}
      </Card>

      <Dialog open={!!paying} onClose={() => setPaying(null)} title={`Payment from ${paying?.name ?? ''}`} description={paying ? `Owes ${money(paying.owed)}. The oldest credit sales are paid first.` : undefined}
        footer={<><Button onClick={() => setPaying(null)}>Cancel</Button><Button variant="primary" type="submit" form="debt-pay-form" loading={pay.isPending}>Record payment</Button></>}>
        <form id="debt-pay-form" className="grid gap-4" onSubmit={(e: FormEvent) => { e.preventDefault(); pay.mutate(undefined as never, { onSuccess: () => setPaying(null) }); }}>
          <Field label="Amount paid" hint={paying && form.amount > 0 && form.amount < paying.owed ? `${money(paying.owed - form.amount)} will still be owed.` : undefined}>
            <MoneyInput value={form.amount || ''} onChange={v => setForm(f => ({ ...f, amount: v }))} />
          </Field>
          <Field label="Paid with"><Select value={form.method} onChange={e => setForm(f => ({ ...f, method: e.target.value as Method }))}>{METHODS.map(m => <option key={m}>{m}</option>)}</Select></Field>
          {form.method === 'Cash' && cashNeedsShift && <Notice tone="warn">Cash goes into your drawer. <Link to="/shifts" className="font-semibold underline">Open your cash shift</Link> first, or choose Mobile Money or Bank.</Notice>}
          {form.method !== 'Cash' && <Field label={form.method === 'Bank' ? 'Bank reference' : 'MoMo transaction ID'}><Input value={form.reference} onChange={e => setForm(f => ({ ...f, reference: e.target.value }))} placeholder={form.method === 'Bank' ? 'Transfer or slip reference' : 'From the payment SMS'} autoComplete="off" /></Field>}
          <Field label="Note"><Input value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Optional" /></Field>
        </form>
      </Dialog>
    </>
  );
}

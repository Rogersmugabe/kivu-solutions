import { useState, type FormEvent } from 'react';
import { Clock, Printer, LogIn, LogOut, HandCoins } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction, useCreditPayments, useExpenses, useHospitalityPayments, useSalePayments, useSaleReturns, useSales, useShifts, writeAudit } from '@/data/hooks';
import { isHospitality } from '@/lib/access';
import { usePrint, ZReport } from '@/components/print';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, MoneyInput, Notice, PageHeader, Spinner, Stat } from '@/components/ui';
import { formatDateTime, money } from '@/lib/format';
import { shiftTotals } from '@/lib/shifts';
import { isMissingFunction, rpc, supabase } from '@/lib/supabase';
import type { Shift } from '@/lib/types';


export default function Shifts() {
  const { shop, session, profile, role, can } = useShop();
  const print = usePrint();
  const shifts = useShifts();
  const sales = useSales(35);
  // Expenses are readable by owners and managers only (and only they can record pay-outs).
  const expenses = useExpenses(35, can('record_expense'));
  const tablePayments = useHospitalityPayments(isHospitality(shop.business_type));
  const splitParts = useSalePayments(35);
  const returns = useSaleReturns(35);
  const debtPayments = useCreditPayments(35);
  const [dialog, setDialog] = useState<'open' | 'close' | 'payout' | null>(null);
  const [opening, setOpening] = useState(0);
  const [counted, setCounted] = useState(0);
  // MoMo received during the shift (migration 024): must be entered, 0 included, so empty is null.
  const [momo, setMomo] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [payout, setPayout] = useState({ amount: 0, description: '' });

  const mine = (shifts.data ?? []).find(s => s.status === 'open' && s.user_id === session.user.id) ?? null;
  const seeExpected = can('see_money');
  const totals = (s: Shift) => shiftTotals(s, sales.data ?? [], expenses.data ?? [], tablePayments.data ?? [], splitParts.data ?? [], returns.data ?? [], debtPayments.data ?? []);
  const current = mine ? totals(mine) : null;
  const history = (shifts.data ?? []).filter(s => seeExpected || s.user_id === session.user.id);

  const openShift = useAction(async () => {
    if (mine) throw new Error('You already have an open shift.');
    try {
      // The database opens the shift (one open shift per person) and records it in the activity log.
      await rpc('kivu_open_shift', { p_opening_cash: Math.max(0, opening) });
      return;
    } catch (err) {
      if (!isMissingFunction(err)) throw err;
    }
    // Before supabase/migrations/004.
    const { error } = await supabase.from('shifts').insert({ shop_id: shop.id, user_id: session.user.id, employee_name: profile.full_name || role, opening_cash: Math.max(0, opening), status: 'open' });
    if (error) throw new Error(error.message);
    await writeAudit(shop.id, session.user.id, profile.full_name || role, 'opened shift', 'shift', { opening_cash: opening });
  }, { invalidate: ['shifts'], success: 'Shift opened' });

  const closeShift = useAction(async () => {
    if (!mine || !current) return null;
    if (momo == null) throw new Error('Enter the Mobile Money received during the shift (0 if none).');
    const diff = counted - current.expected;
    const momoDiff = momo - (current.expectedMomo ?? 0);
    // Cashiers count blind, so the reason is only required when a manager can see the difference.
    if (seeExpected && (diff !== 0 || momoDiff !== 0) && !reason.trim()) throw new Error('Explain the difference before closing.');
    try {
      await rpc('close_shift_controlled', { p_shift_id: mine.id, p_actual_cash: counted, p_variance_reason: reason.trim() || null, p_actual_momo: momo });
    } catch (err) {
      if (!isMissingFunction(err)) throw err;
      throw new Error('Counting Mobile Money at close needs a database update (supabase/migrations/024_shift_momo_count.sql). Ask the Kivu team.');
    }
    const { data } = await supabase.from('shifts').select('*').eq('id', mine.id).single();
    return (data as Shift) ?? null;
  }, { invalidate: ['shifts'], success: 'Shift closed' });

  const payOut = useAction(async () => {
    if (!(payout.amount > 0) || !payout.description.trim()) throw new Error('Enter the amount and what it was for.');
    await rpc('record_expense', { p_description: `Paid out from drawer: ${payout.description.trim()}`, p_amount: payout.amount, p_category: 'Petty cash' });
  }, { invalidate: ['expenses'], success: 'Pay-out recorded' });

  const printZ = (s: Shift) => print(<ZReport shop={shop} shift={s} totals={totals(s)} />);

  if (shifts.isLoading) return <Spinner />;

  return (
    <>
      <PageHeader
        title="Cash shifts"
        description="Open a shift with your float, sell, then count the drawer when you close."
        actions={mine ? <>
          {can('record_expense') && <Button icon={<HandCoins />} onClick={() => { setPayout({ amount: 0, description: '' }); setDialog('payout'); }}>Pay out cash</Button>}
          <Button icon={<Printer />} onClick={() => printZ(mine)}>Print X-report</Button>
          <Button variant="primary" icon={<LogOut />} onClick={() => { setCounted(0); setMomo(null); setReason(''); setDialog('close'); }}>Close shift</Button>
        </> : <Button variant="primary" icon={<LogIn />} onClick={() => { setOpening(0); setDialog('open'); }}>Open shift</Button>}
      />

      {mine && current ? (
        <>
          <Notice tone="good" className="mb-4">Your shift is open since {formatDateTime(mine.opened_at)} with a float of <b>{money(mine.opening_cash)}</b>.</Notice>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Sales this shift" value={money(current.sales)} hint={`${current.count} receipt${current.count === 1 ? '' : 's'}`} />
            <Stat label="Cash" value={money(current.cash)} hint={current.debtCash ? `+ ${money(current.debtCash)} debts paid back` : undefined} />
            <Stat label="Mobile Money" value={money(current.momo)} hint={current.bank ? `+ ${money(current.bank)} bank / card` : undefined} />
            {seeExpected ? <Stat label="Expected in drawer" value={money(current.expected)} hint={current.expenses || current.refunds ? `after ${[current.expenses && `${money(current.expenses)} paid out`, current.refunds && `${money(current.refunds)} refunded`].filter(Boolean).join(' and ')}` : current.debtCash ? 'float + cash sales + debts paid' : 'float + cash sales'} /> : <Stat label="Receipts" value={current.count} />}
          </div>
        </>
      ) : (
        <div className="card mb-6"><EmptyState icon={<Clock />} title="You have no open shift" description="Open a shift before selling so your sales and cash are counted against your drawer." action={<Button variant="primary" icon={<LogIn />} onClick={() => { setOpening(0); setDialog('open'); }}>Open shift</Button>} /></div>
      )}

      <Card title={seeExpected ? 'Shift history' : 'Your shifts'} bodyClassName="p-0">
        {!history.length ? <EmptyState title="No shifts yet" /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead><tr><th className="th">Opened</th><th className="th">Staff</th><th className="th text-right">Sales</th>{seeExpected && <th className="th text-right">Expected</th>}<th className="th text-right">Counted</th>{seeExpected && <th className="th text-right">Difference</th>}<th className="th" /></tr></thead>
              <tbody>
                {history.map(s => {
                  const t = totals(s);
                  const diff = s.actual_cash != null ? Number(s.actual_cash) - (s.expected_cash ?? t.expected) : null;
                  return (
                    <tr key={s.id}>
                      <td className="td whitespace-nowrap text-zinc-600">{formatDateTime(s.opened_at)}{s.status === 'open' && <Badge tone="good" className="ml-2">Open</Badge>}</td>
                      <td className="td font-medium">{s.employee_name || '—'}</td>
                      <td className="td text-right tabular">{money(t.sales)}</td>
                      {seeExpected && <td className="td text-right tabular">{money(s.expected_cash ?? t.expected)}{s.actual_momo != null && <p className="text-xs text-zinc-500">MoMo {money(s.expected_momo ?? 0)}</p>}</td>}
                      <td className="td text-right tabular">{s.actual_cash != null ? money(s.actual_cash) : '—'}{s.actual_momo != null && <p className="text-xs text-zinc-500">MoMo {money(s.actual_momo)}</p>}</td>
                      {seeExpected && <td className="td text-right">{diff == null ? '—' : <DiffBadge value={diff} />}{s.actual_momo != null && <p className="mt-1 text-xs text-zinc-500">MoMo <DiffBadge value={Number(s.momo_difference ?? 0)} /></p>}{s.variance_reason && <p className="mt-0.5 text-xs text-zinc-500">{s.variance_reason}</p>}</td>}
                      <td className="td text-right"><Button size="sm" variant="ghost" icon={<Printer />} onClick={() => printZ(s)}>Z-report</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog open={dialog === 'open'} onClose={() => setDialog(null)} title="Open your shift"
        footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="primary" type="submit" form="open-shift" loading={openShift.isPending}>Open shift</Button></>}>
        <form id="open-shift" onSubmit={(e: FormEvent) => { e.preventDefault(); openShift.mutate(undefined as never, { onSuccess: () => setDialog(null) }); }}>
          <Field label="Opening float" hint="Cash already in the drawer before your first sale."><MoneyInput value={opening || ''} onChange={setOpening} placeholder="0" autoFocus /></Field>
        </form>
      </Dialog>

      <Dialog open={dialog === 'close'} onClose={() => setDialog(null)} title="Close your shift" description={seeExpected ? undefined : 'Count all the cash in your drawer, and check the Mobile Money received on the shop’s MoMo phone. Both are checked against the system.'}
        footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="primary" type="submit" form="close-shift" loading={closeShift.isPending}>Close shift</Button></>}>
        <form id="close-shift" className="grid gap-4" onSubmit={(e: FormEvent) => { e.preventDefault(); closeShift.mutate(undefined as never, { onSuccess: s => { setDialog(null); if (s) printZ(s); } }); }}>
          {seeExpected && current && <Notice>Expected in drawer: <b>{money(current.expected)}</b> (float {money(mine?.opening_cash)} + cash sales {money(current.cash)}{current.debtCash ? ` + debts paid back ${money(current.debtCash)}` : ''}{current.expenses ? ` − paid out ${money(current.expenses)}` : ''})</Notice>}
          <Field label="Cash counted"><MoneyInput value={counted || ''} onChange={setCounted} placeholder="0" autoFocus /></Field>
          {seeExpected && current && counted > 0 && counted !== current.expected && <Notice tone={counted < current.expected ? 'bad' : 'warn'}>Cash {counted < current.expected ? 'short' : 'over'} by <b>{money(Math.abs(counted - current.expected))}</b></Notice>}
          {seeExpected && current && <Notice>Expected Mobile Money: <b>{money(current.expectedMomo ?? 0)}</b> (MoMo sales{current.expectedMomo !== current.momo ? ', debts paid back by MoMo, less MoMo refunds' : ''})</Notice>}
          <Field label="Mobile Money received" hint="Money received on the shop’s MoMo number during this shift, from the MoMo phone or statement. Enter 0 if none.">
            <MoneyInput value={momo ?? ''} onChange={v => setMomo(v)} placeholder="0" />
          </Field>
          {seeExpected && current && momo != null && momo !== (current.expectedMomo ?? 0) && <Notice tone={momo < (current.expectedMomo ?? 0) ? 'bad' : 'warn'}>Mobile Money {momo < (current.expectedMomo ?? 0) ? 'short' : 'over'} by <b>{money(Math.abs(momo - (current.expectedMomo ?? 0)))}</b></Notice>}
          <Field label={seeExpected ? 'Reason for any difference' : 'Note'} hint={seeExpected ? undefined : 'Explain anything unusual. If your count does not match the system, a note is required to close.'}><Input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Gave wrong change" /></Field>
        </form>
      </Dialog>

      <Dialog open={dialog === 'payout'} onClose={() => setDialog(null)} title="Pay out cash from the drawer" description="Recorded as a petty-cash expense linked to your open shift, so it comes off the expected cash."
        footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="primary" type="submit" form="payout-form" loading={payOut.isPending}>Record pay-out</Button></>}>
        <form id="payout-form" className="grid gap-4" onSubmit={(e: FormEvent) => { e.preventDefault(); payOut.mutate(undefined as never, { onSuccess: () => setDialog(null) }); }}>
          <Field label="Amount"><MoneyInput value={payout.amount || ''} onChange={v => setPayout(p => ({ ...p, amount: v }))} placeholder="0" autoFocus /></Field>
          <Field label="What was it for?"><Input value={payout.description} onChange={e => setPayout(p => ({ ...p, description: e.target.value }))} placeholder="e.g. Cleaning supplies" required /></Field>
        </form>
      </Dialog>
    </>
  );
}

function DiffBadge({ value }: { value: number }) {
  return value === 0 ? <Badge tone="good">Balanced</Badge> : <Badge tone={value < 0 ? 'bad' : 'warn'}>{value > 0 ? '+' : ''}{money(value)}</Badge>;
}

import { useMemo, useState } from 'react';
import { Download, Printer, ReceiptText, Ban, Undo2 } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction, useBillPayments, useDbIntegrity, useSaleReturns, useSales } from '@/data/hooks';
import { useFeedback } from '@/components/feedback';
import { Receipt, RefundSlip, usePrint } from '@/components/print';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, Notice, PageHeader, SearchInput, Select, Spinner, Stat, Textarea } from '@/components/ui';
import { formatDateTime, money, businessDay, daysAgo } from '@/lib/format';
import { groupReceipts, missingRef, paymentBreakdown, refundFor, refundTotals, returnableQty } from '@/lib/sales';
import { downloadCsv } from '@/lib/csv';
import { isMissingFunction, rows, rpc, supabase } from '@/lib/supabase';
import type { Sale, SaleReturn } from '@/lib/types';
import { isShopBar } from '@/lib/access';
import { SECTION_LABELS, sectionTotals } from '@/lib/sections';

type RefundMethod = SaleReturn['refund_method'];
interface ReturnForm { qty: number; reason: string; method: RefundMethod; reference: string; restock: boolean }

const PAGE_SIZE = 25;

export default function Sales() {
  const { shop, can, hasFeature } = useShop();
  // The database only allows voids (and void requests) on Kivu Control or higher.
  const canVoid = can('void_sale') && hasFeature('approvals');
  // Returns with a refund work on every plan, for owners and managers (migration 004).
  // Hidden until the database has the returns function and table (migration 004).
  const dbHasReturns = useDbIntegrity();
  // Returns and refunds are Kivu Control and up (migration 008).
  const canRefund = can('refund') && dbHasReturns && hasFeature('returns');
  const full = hasFeature('reports_plus');
  const { prompt } = useFeedback();
  const print = usePrint();
  const [days, setDays] = useState(7);
  const [payment, setPayment] = useState('all');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  // Shop & bar businesses: filter and total by section (migration 011).
  const hybrid = isShopBar(shop.business_type);
  const [section, setSection] = useState<'all' | 'shop' | 'bar'>('all');
  const [page, setPage] = useState(1);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const sales = useSales(days);
  const bills = useBillPayments();
  // Returns can come weeks after the sale, so look further back than the sales period.
  const returns = useSaleReturns(Math.max(days, 7) + 90, canRefund);
  const [returning, setReturning] = useState<Sale | null>(null);
  const [form, setForm] = useState<ReturnForm>({ qty: 1, reason: '', method: 'Cash', reference: '', restock: true });

  const voidLine = useAction(
    async ({ sale, reason }: { sale: Sale; reason: string }) => rpc<string>('request_or_void_sale', { p_sale_id: sale.id, p_reason: reason }),
    { invalidate: ['sales', 'products', 'approval_requests', 'credits'], success: r => (r === 'voided' ? 'Sale line voided and stock restored' : 'Void request sent for approval') }
  );

  const recordReturn = useAction(async ({ sale, f }: { sale: Sale; f: ReturnForm }) => {
    if (!f.reason.trim()) throw new Error('Enter the reason for the return.');
    if (f.method !== 'Cash' && f.reference.trim().length < 4) throw new Error('Enter the Mobile Money or bank reference of the refund.');
    let id: string;
    try {
      id = await rpc<string>('kivu_record_sale_return', { p_sale_id: sale.id, p_qty: f.qty, p_reason: f.reason.trim(), p_refund_method: f.method, p_refund_reference: f.reference.trim() || null, p_restock: f.restock });
    } catch (err) {
      if (isMissingFunction(err)) throw new Error('Returns are not available on this database yet. Nothing was recorded.');
      throw err;
    }
    const [row] = await rows<SaleReturn>(supabase.from('sale_returns').select('*').eq('id', id));
    return row ?? null;
  }, { invalidate: ['sale_returns', 'products', 'stock_adjustments', 'audit_logs'], success: 'Return recorded and refund noted' });

  function startReturn(sale: Sale) {
    setForm({ qty: Math.min(1, returnableQty(sale, returns.data ?? [])) || 1, reason: '', method: 'Cash', reference: '', restock: true });
    setReturning(sale);
  }

  const receipts = useMemo(() => groupReceipts(sales.data ?? []), [sales.data]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return receipts.filter(r => {
      const first = r.rows[0];
      if (status === 'completed' && r.voided) return false;
      if (hybrid && section !== 'all' && !r.rows.some(x => x.section === section)) return false;
      if (status === 'voided' && !r.rows.some(x => x.status === 'voided')) return false;
      if (payment !== 'all' && !(first.payment || 'Cash').toLowerCase().includes(payment.toLowerCase())) return false;
      if (q && !r.rows.some(x => [x.receipt_no, x.product_name, x.employee_name, x.payment, x.payment_ref].some(v => (v || '').toLowerCase().includes(q)))) return false;
      return true;
    });
  }, [receipts, search, status, payment, hybrid, section]);
  const bySection = useMemo(() => sectionTotals(sales.data ?? []), [sales.data]);

  const totals = useMemo(() => {
    const live = (sales.data ?? []).filter(s => s.status !== 'voided');
    const t = { total: 0, cash: 0, momo: 0, bank: 0 };
    const groups = new Map(receipts.map(r => [r.key, r.rows]));
    for (const s of live) { const b = paymentBreakdown(s, groups.get(s.receipt_no || s.id), bills); t.total += Number(s.total || 0); t.cash += b.cash; t.momo += b.momo; t.bank += b.bank; }
    // Refunds given in the period come off the takings and off the channel they were paid back by.
    const cutoff = days === 1 ? businessDay(new Date()) : daysAgo(days - 1);
    const rt = refundTotals((returns.data ?? []).filter(r => businessDay(r.created_at) >= cutoff));
    return { total: t.total - rt.refunds, cash: t.cash - rt.cash, momo: t.momo - rt.momo, bank: t.bank - rt.bank, refunds: rt.refunds };
  }, [sales.data, receipts, bills, returns.data, days]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const open = receipts.find(r => r.key === openKey) ?? null;

  async function requestVoid(sale: Sale) {
    const reason = await prompt({ title: can('approve') ? 'Void this line' : 'Request a void', label: 'Reason', placeholder: 'e.g. Wrong item scanned', required: true, confirmLabel: can('approve') ? 'Void line' : 'Send request' });
    if (reason) voidLine.mutate({ sale, reason });
  }

  function exportCsv() {
    downloadCsv(`kivu-sales-${businessDay(new Date())}.csv`, (sales.data ?? []).map(s => ({
      date: formatDateTime(s.created_at), receipt: s.receipt_no, product: s.product_name, quantity: s.entered_qty ?? s.qty, unit: s.sold_unit,
      total: s.total, discount: s.discount, cost: s.cost, payment: s.payment, payment_ref: s.payment_ref || '', status: s.status || 'completed', staff: s.employee_name,
      ...(hybrid ? { section: s.section ? SECTION_LABELS[s.section] : '' } : {})
    })));
  }

  return (
    <>
      <PageHeader
        title="Sales"
        description="Every receipt, who sold it and how it was paid."
        actions={full && <Button icon={<Download />} onClick={exportCsv} disabled={!sales.data?.length}>Export CSV</Button>}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={`Sales · ${days === 1 ? 'today' : `last ${days} days`}`} value={money(totals.total)} hint={totals.refunds ? `after ${money(totals.refunds)} refunded` : undefined} />
        <Stat label="Cash" value={money(totals.cash)} />
        <Stat label="Mobile Money" value={money(totals.momo)} />
        <Stat label="Bank" value={money(totals.bank)} />
      </div>
      {hybrid && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Shop section" value={money(bySection.shop)} hint="Before refunds" />
          <Stat label="Bar section" value={money(bySection.bar)} hint="Before refunds" />
          {bySection.other > 0 && <Stat label="Before sections" value={money(bySection.other)} hint="Sales made before Shop & bar" />}
        </div>
      )}

      <Card bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-4">
          <SearchInput value={search} onChange={v => { setSearch(v); setPage(1); }} placeholder="Receipt, product, staff or payment ref" className="min-w-0 flex-1 basis-56" />
          <Select aria-label="Period" value={days} onChange={e => { setDays(Number(e.target.value)); setPage(1); }} className="w-auto">
            <option value={1}>Today</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option>{full && <option value={90}>Last 90 days</option>}
          </Select>
          <Select aria-label="Payment method" value={payment} onChange={e => { setPayment(e.target.value); setPage(1); }} className="w-auto">
            <option value="all">All payments</option><option value="Cash">Cash</option><option value="Mobile Money">Mobile Money</option><option value="Bank">Bank</option><option value="Split">Split</option>
          </Select>
          {hybrid && (
            <Select aria-label="Section" value={section} onChange={e => { setSection(e.target.value as 'all' | 'shop' | 'bar'); setPage(1); }} className="w-auto">
              <option value="all">Both sections</option><option value="shop">Shop</option><option value="bar">Bar</option>
            </Select>
          )}
          <Select aria-label="Status" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} className="w-auto">
            <option value="all">All statuses</option><option value="completed">Completed</option><option value="voided">With voids</option>
          </Select>
        </div>

        {sales.isLoading ? <Spinner /> : !visible.length ? (
          <EmptyState icon={<ReceiptText />} title="No receipts found" description="Try another period or clear the filters." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead><tr><th className="th">Date</th><th className="th">Receipt</th><th className="th">Items</th><th className="th">Payment</th><th className="th">Staff</th><th className="th text-right">Total</th><th className="th" /></tr></thead>
              <tbody>
                {visible.map(r => (
                  <tr key={r.key} className="hover:bg-zinc-50/70">
                    <td className="td whitespace-nowrap text-zinc-600">{formatDateTime(r.createdAt)}</td>
                    <td className="td"><span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-xs">{r.rows[0].receipt_no || '—'}</span></td>
                    <td className="td max-w-[260px] truncate">{hybrid && [...new Set(r.rows.map(x => x.section).filter(Boolean))].map(x => <Badge key={x} tone={x === 'bar' ? 'info' : 'neutral'} className="mr-1.5">{SECTION_LABELS[x!]}</Badge>)}{r.rows[0].product_name}{r.rows.length > 1 && <span className="text-zinc-500"> + {r.rows.length - 1} more</span>}</td>
                    <td className="td"><Badge tone={/split/i.test(r.rows[0].payment || '') ? 'info' : 'neutral'}>{/split/i.test(r.rows[0].payment || '') ? 'Split' : r.rows[0].payment || 'Cash'}</Badge>
                      {/* The reference is optional (migration 023): show which non-cash sales have none, to match the statement. */}
                      {missingRef(r.rows[0]) && <span className="ml-1.5 whitespace-nowrap text-xs text-amber-700" title="No transaction ID was entered for this payment">No ID</span>}</td>
                    <td className="td text-zinc-600">{r.rows[0].employee_name || '—'}</td>
                    <td className="td text-right font-semibold tabular">{r.voided ? <Badge tone="bad">Voided</Badge> : money(r.total)}</td>
                    <td className="td text-right"><Button size="sm" variant="ghost" onClick={() => setOpenKey(r.key)}>View</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filtered.length > PAGE_SIZE && (
          <div className="flex items-center justify-between gap-3 border-t border-zinc-100 px-4 py-3 text-[13px] text-zinc-500">
            <span>{(current - 1) * PAGE_SIZE + 1}–{Math.min(current * PAGE_SIZE, filtered.length)} of {filtered.length}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={current <= 1} onClick={() => setPage(current - 1)}>Previous</Button>
              <Button size="sm" disabled={current >= pages} onClick={() => setPage(current + 1)}>Next</Button>
            </div>
          </div>
        )}
      </Card>

      <Dialog
        open={!!open}
        onClose={() => setOpenKey(null)}
        title={`Receipt ${open?.rows[0].receipt_no || ''}`}
        description={open ? formatDateTime(open.createdAt) : undefined}
        size="lg"
        footer={open && <Button variant="primary" icon={<Printer />} onClick={() => print(<Receipt shop={shop} rows={open.rows} bills={bills} />)}>Print receipt</Button>}
      >
        {open && open.rows[0].receipt_no && bills.get(open.rows[0].receipt_no) && (() => {
          const b = bills.get(open.rows[0].receipt_no!)!;
          const parts = [['Cash', b.cash], ['Mobile Money', b.momo], ['Bank', b.bank], ['Other', b.other]].filter(([, v]) => Number(v) > 0);
          return <p className="mb-2 rounded-lg bg-zinc-50 px-3 py-2 text-[13px] text-zinc-600">Paid by {parts.map(([m, v]) => `${m} ${money(v)}`).join(' + ')}</p>;
        })()}
        {open?.rows[0].payment_ref && <p className="mb-2 rounded-lg bg-zinc-50 px-3 py-2 text-[13px] text-zinc-600">Payment reference: <span className="font-mono">{open.rows[0].payment_ref}</span></p>}
        {open && (
          <ul className="divide-y divide-zinc-100">
            {open.rows.map(line => {
              const lineReturns = (returns.data ?? []).filter(r => r.sale_id === line.id);
              const left = returnableQty(line, returns.data ?? []);
              return (
                <li key={line.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{line.product_name}</p>
                    <p className="text-xs text-zinc-500">{line.entered_qty ?? line.qty} {line.sold_unit || ''} · {line.payment || 'Cash'}{line.void_reason ? ` · Void reason: ${line.void_reason}` : ''}</p>
                    {lineReturns.map(r => (
                      <p key={r.id} className="mt-0.5 text-xs text-amber-700">
                        Returned {r.qty} · refunded {money(r.refund_amount)} by {r.refund_method}{r.restocked ? '' : ' · not restocked'} · {formatDateTime(r.created_at)}
                        <button type="button" className="ml-2 font-medium underline" onClick={() => print(<RefundSlip shop={shop} ret={r} />)}>Print slip</button>
                      </p>
                    ))}
                  </div>
                  <span className="text-sm font-semibold tabular">{money(line.total)}</span>
                  {line.status === 'voided' ? <Badge tone="bad">Voided</Badge> : <>
                    {/* Credit sales are voided, not refunded: the debt goes down (migration 021). */}
                    {canRefund && left > 0 && line.payment !== 'Credit' && <Button size="sm" variant="ghost" icon={<Undo2 />} onClick={() => startReturn(line)}>Return</Button>}
                    {/* A line with returns is corrected with further returns; the database refuses a void then. */}
                    {canVoid && !lineReturns.length && (
                      <Button size="sm" variant="subtle-danger" icon={<Ban />} loading={voidLine.isPending && voidLine.variables?.sale.id === line.id} onClick={() => requestVoid(line)}>
                        {can('approve') ? 'Void' : 'Request void'}
                      </Button>
                    )}
                  </>}
                </li>
              );
            })}
          </ul>
        )}
      </Dialog>

      <Dialog
        open={!!returning}
        onClose={() => setReturning(null)}
        title={`Return · ${returning?.product_name ?? ''}`}
        description={returning ? `Receipt ${returning.receipt_no || '—'} · sold ${formatDateTime(returning.created_at)}` : undefined}
        footer={returning && <>
          <Button onClick={() => setReturning(null)}>Cancel</Button>
          <Button variant="primary" icon={<Undo2 />} loading={recordReturn.isPending}
            onClick={() => recordReturn.mutate({ sale: returning, f: form }, { onSuccess: row => { setReturning(null); if (row) print(<RefundSlip shop={shop} ret={row} />); } })}>
            Refund {money(refundFor(returning, form.qty))}
          </Button>
        </>}
      >
        {returning && (() => {
          const left = returnableQty(returning, returns.data ?? []);
          return (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={`Quantity returned (of ${left})`} hint="In single units, not cartons.">
                <Input type="number" min={1} max={left} value={form.qty} onChange={e => setForm(f => ({ ...f, qty: Math.min(left, Math.max(1, Math.floor(Number(e.target.value) || 1))) }))} />
              </Field>
              <Field label="Refunded by">
                <Select value={form.method} onChange={e => setForm(f => ({ ...f, method: e.target.value as RefundMethod }))}>
                  <option value="Cash">Cash (from your drawer)</option><option value="Mobile Money">Mobile Money</option><option value="Bank">Bank</option>
                </Select>
              </Field>
              {form.method !== 'Cash' && (
                <Field label={form.method === 'Bank' ? 'Bank reference' : 'MoMo transaction ID'} className="sm:col-span-2">
                  <Input value={form.reference} onChange={e => setForm(f => ({ ...f, reference: e.target.value }))} placeholder="Reference of the money sent back" autoComplete="off" />
                </Field>
              )}
              <Field label="Reason" className="sm:col-span-2">
                <Textarea value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} placeholder="e.g. Customer returned a damaged bottle" rows={2} />
              </Field>
              <label className="flex items-start gap-2 text-sm sm:col-span-2">
                <input type="checkbox" className="mt-0.5" checked={form.restock} onChange={e => setForm(f => ({ ...f, restock: e.target.checked }))} />
                <span>Put the goods back in stock<span className="block text-xs text-zinc-500">Untick for damaged or opened goods. Restocking is recorded as a stock movement.</span></span>
              </label>
              <Notice className="sm:col-span-2">The refund is {money(refundFor(returning, form.qty))}: the share of what the customer paid for this line, after any discount.</Notice>
            </div>
          );
        })()}
      </Dialog>
    </>
  );
}

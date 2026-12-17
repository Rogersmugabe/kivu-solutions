import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { HospitalityItem, HospitalityTab, Sale, SaleReturn, Shift, Shop } from '@/lib/types';
import { merchantCodeFor, momoPayDial } from '@/lib/momo';
import { formatAmount, formatDateTime, money } from '@/lib/format';
import { paymentBreakdown, type BillPayments } from '@/lib/sales';

/* Printing renders the document into #print-root (outside the app and any dialog) and the
   print stylesheet sends only that element to the printer, so long receipts are never cut. */

const PrintContext = createContext<(doc: ReactNode) => void>(() => {});

export function PrintProvider({ children }: { children: ReactNode }) {
  const [doc, setDoc] = useState<ReactNode>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    let el = document.getElementById('print-root');
    if (!el) { el = document.createElement('div'); el.id = 'print-root'; document.body.appendChild(el); }
    setRoot(el);
    const clear = () => setDoc(null);
    window.addEventListener('afterprint', clear);
    return () => window.removeEventListener('afterprint', clear);
  }, []);

  useEffect(() => {
    if (!doc) return;
    // Wait for the portal to paint before opening the print dialog.
    const id = requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
    return () => cancelAnimationFrame(id);
  }, [doc]);

  const print = useCallback((d: ReactNode) => setDoc(d), []);
  return (
    <PrintContext.Provider value={print}>
      {children}
      {root && doc ? createPortal(doc, root) : null}
    </PrintContext.Provider>
  );
}

export const usePrint = () => useContext(PrintContext);

/* ------------------------------ Thermal layouts ------------------------------ */

const slip = 'mx-auto w-[72mm] font-mono text-[11px] leading-snug text-black';
const Line = () => <div className="my-2 border-t border-dashed border-black" />;
const Row = ({ left, right, bold }: { left: ReactNode; right: ReactNode; bold?: boolean }) => (
  <div className={`flex justify-between gap-2 ${bold ? 'font-bold' : ''}`}><span>{left}</span><span className="whitespace-nowrap text-right">{right}</span></div>
);

/* Receipt and Payment Request: a boxed layout like a Rwandan supermarket slip. Every shop prints
   its own name, phone, footer and MoMo Pay code (migration 015). */
const Cell = ({ children, className = '' }: { children: ReactNode; className?: string }) => <div className={`border-b border-black px-1.5 py-1 ${className}`}>{children}</div>;
const Pair = ({ left, right, bold }: { left: ReactNode; right: ReactNode; bold?: boolean }) => (
  <Cell className={`flex items-end justify-between gap-2 ${bold ? 'font-bold' : ''}`}><span>{left}</span><span className="whitespace-nowrap text-right">{right}</span></Cell>
);
const Items = ({ lines }: { lines: { key: string; name: ReactNode; qty: ReactNode; amount: number }[] }) => (
  <>
    <Cell className="grid grid-cols-[1fr_auto_auto] gap-x-2 font-bold"><span>Item Name</span><span className="text-right">Qty</span><span className="w-[20mm] text-right">Amount</span></Cell>
    {lines.map(l => (
      <Cell key={l.key} className="grid grid-cols-[1fr_auto_auto] gap-x-2"><span className="min-w-0 break-words">{l.name}</span><span className="text-right">{l.qty}</span><span className="w-[20mm] text-right">{formatAmount(l.amount)}</span></Cell>
    ))}
  </>
);

function SlipHeader({ shop, title }: { shop: Shop; title: string }) {
  return (
    <Cell className="text-center">
      <div className="text-[15px] font-bold underline underline-offset-2">{shop.name}</div>
      {shop.phone && <div>Tel: {shop.phone}</div>}
      {shop.tax_number && <div>{shop.tax_label || 'VAT'} No: {shop.tax_number}</div>}
      <div className="mt-1 text-[13px] font-bold underline underline-offset-2">{title}</div>
    </Cell>
  );
}

function SlipFooter({ shop, code, note }: { shop: Shop; code: string | null; note: string }) {
  return (
    <>
      <Cell className="font-bold">{note}</Cell>
      {code && <Cell className="text-[12px] font-bold">"MOMOPAY: {momoPayDial(code)}"</Cell>}
      <div className="px-1.5 py-1.5 text-center">{shop.receipt_footer || `Thank you for shopping at ${shop.name}`}</div>
    </>
  );
}

const slipBox = `${slip} border border-black`;
const qtyText = (n: number) => formatAmount(n);

/** `bills` holds the real payment parts of split sales and table bills (keyed by receipt). */
export function Receipt({ shop, rows, bills }: { shop: Shop; rows: Sale[]; bills?: BillPayments }) {
  const first = rows[0];
  const live = rows.filter(r => r.status !== 'voided');
  const lines = live.length ? live : rows;
  const discount = lines.reduce((a, r) => a + Number(r.discount || 0), 0);
  const total = lines.reduce((a, r) => a + Number(r.total || 0), 0);
  const gross = total + discount;
  const rate = Math.max(0, Number(shop.tax_rate || 0));
  const tax = rate > 0 ? Math.round((total * rate) / (100 + rate)) : 0;
  const isSplit = /split/i.test(first?.payment || '');
  const split = isSplit ? lines.reduce((acc, r) => { const b = paymentBreakdown(r, lines, bills); return { cash: acc.cash + b.cash, momo: acc.momo + b.momo, bank: acc.bank + b.bank }; }, { cash: 0, momo: 0, bank: 0 }) : null;
  const sections = [...new Set(rows.map(r => r.section).filter(Boolean))];
  const count = lines.reduce((a, r) => a + Number(r.entered_qty ?? r.qty ?? 0), 0);
  return (
    <div className={slipBox}>
      <SlipHeader shop={shop} title={live.length === 0 ? 'VOIDED RECEIPT' : 'Receipt'} />
      <Pair left="Receipt No" right={<b>{first?.receipt_no || '—'}</b>} />
      <Items lines={lines.map(r => ({ key: r.id, name: r.product_name, qty: `${qtyText(Number(r.entered_qty ?? r.qty))}${r.sold_unit ? ` ${r.sold_unit}` : ''}`, amount: Number(r.total) + Number(r.discount || 0) }))} />
      {discount > 0 && <><Pair left="Subtotal" right={formatAmount(gross)} /><Pair left="Discount" right={`-${formatAmount(discount)}`} /></>}
      <Pair left="Total Amount" right={money(total)} bold />
      {rate > 0 && <Pair left={`${shop.tax_label || 'VAT'} incl. (${rate}%)`} right={formatAmount(tax)} />}
      <Pair left="Number of Items" right={qtyText(count)} />
      {/* Shop & bar businesses: which section(s) sold the items (migration 011). */}
      {sections.length > 0 && <Pair left="Section" right={sections.map(x => (x === 'bar' ? 'Bar' : 'Shop')).join(' & ')} />}
      <Pair left="Date/Time" right={formatDateTime(first?.created_at)} />
      <Pair left="Served by" right={first?.employee_name || '—'} />
      <Pair left="Paid by" right={isSplit ? 'Split' : first?.payment === 'Credit' ? 'On credit (not paid)' : first?.payment || 'Cash'} />
      {first?.payment === 'Credit' && first.customer && <Pair left="Customer" right={first.customer} />}
      {split && <>
        {split.cash > 0 && <Pair left="  Cash" right={formatAmount(split.cash)} />}
        {split.momo > 0 && <Pair left="  Mobile Money" right={formatAmount(split.momo)} />}
        {split.bank > 0 && <Pair left="  Bank" right={formatAmount(split.bank)} />}
      </>}
      {first?.payment_ref && <Pair left="Ref" right={first.payment_ref} />}
      <SlipFooter shop={shop} code={live.length ? merchantCodeFor(shop, sections.length === 1 ? sections[0] : null) : null} note="Not an RRA EBM fiscal receipt" />
    </div>
  );
}

/** The bill a waiter brings to the table before the customer pays (bars and restaurants). */
export function PaymentRequest({ shop, tab, table, items, section }: { shop: Shop; tab: HospitalityTab; table?: string | null; items: HospitalityItem[]; section?: 'shop' | 'bar' | null }) {
  const charged = items.filter(i => !i.complimentary);
  const total = charged.reduce((a, i) => a + Number(i.qty) * Number(i.unit_price), 0);
  const count = items.reduce((a, i) => a + Number(i.qty || 0), 0);
  const code = merchantCodeFor(shop, section);
  return (
    <div className={slipBox}>
      <SlipHeader shop={shop} title="Payment Request" />
      <Pair left="Pay. Request No" right={<b>{tab.id.replace(/-/g, '').slice(0, 8).toUpperCase()}</b>} />
      <Items lines={items.map(i => ({ key: i.id, name: <>{i.product_name}{i.complimentary ? ' (free)' : ''}</>, qty: qtyText(Number(i.qty)), amount: i.complimentary ? 0 : Number(i.qty) * Number(i.unit_price) }))} />
      <Pair left="Total Amount" right={money(total)} bold />
      <Pair left="Number of Items" right={qtyText(count)} />
      <Pair left="Table No" right={table || tab.label || tab.customer_name || 'Counter'} />
      <Pair left="Order Date/Time" right={formatDateTime(tab.opened_at)} />
      <Pair left="Waiter Name" right={tab.waiter_name || '—'} />
      <Cell className="flex items-end gap-2 pb-2 pt-3">Comment: <span className="flex-1 border-b border-black" /></Cell>
      <SlipFooter shop={shop} code={code} note="This is not an Official Receipt" />
    </div>
  );
}

export interface ShiftTotals { debtCash?: number; /** MoMo the shift should have received (migration 024). */ expectedMomo?: number; cash: number; momo: number; bank: number; sales: number; expenses: number; refunds: number; expected: number; count: number }

export function ZReport({ shop, shift, totals }: { shop: Shop; shift: Shift; totals: ShiftTotals }) {
  const diff = shift.actual_cash != null ? Number(shift.actual_cash) - totals.expected : null;
  return (
    <div className={slip}>
      <div className="text-center">
        <div className="text-sm font-bold">{shop.name}</div>
        {/* Z-report once the shift is closed; mid-shift it is an X-report. */}
        <div className="font-bold">{shift.closed_at ? 'SHIFT Z-REPORT' : 'SHIFT X-REPORT (SHIFT STILL OPEN)'}</div>
      </div>
      <Line />
      <Row left="Staff" right={shift.employee_name || '—'} />
      <Row left="Opened" right={formatDateTime(shift.opened_at)} />
      <Row left="Closed" right={shift.closed_at ? formatDateTime(shift.closed_at) : 'Still open'} />
      <Line />
      <Row left="Cash sales" right={money(totals.cash)} />
      <Row left="Mobile Money" right={money(totals.momo)} />
      <Row left="Bank / card" right={money(totals.bank)} />
      <Row left="Total sales" right={money(totals.sales)} bold />
      <Row left="Transactions" right={totals.count} />
      <Line />
      <Row left="Opening float" right={money(shift.opening_cash)} />
      <Row left="+ Cash sales" right={money(totals.cash)} />
      {(totals.debtCash ?? 0) > 0 && <Row left="+ Debts paid in cash" right={money(totals.debtCash ?? 0)} />}
      <Row left="- Paid out" right={`-${money(totals.expenses)}`} />
      {totals.refunds > 0 && <Row left="- Cash refunds" right={`-${money(totals.refunds)}`} />}
      <Row left="Expected cash" right={money(totals.expected)} bold />
      <Row left="Counted cash" right={shift.actual_cash != null ? money(shift.actual_cash) : 'Not counted'} bold />
      <Row left="Difference" right={diff == null ? '—' : diff === 0 ? 'Balanced' : `${diff > 0 ? '+' : ''}${money(diff)}`} bold />
      {(shift.actual_momo != null || !shift.closed_at) && <>
        <Line />
        <Row left="Expected MoMo" right={money(shift.expected_momo ?? totals.expectedMomo ?? 0)} bold />
        <Row left="MoMo received" right={shift.actual_momo != null ? money(shift.actual_momo) : 'Not counted'} bold />
        <Row left="MoMo difference" right={shift.actual_momo == null ? '—' : Number(shift.momo_difference ?? 0) === 0 ? 'Balanced' : `${Number(shift.momo_difference) > 0 ? '+' : ''}${money(Number(shift.momo_difference))}`} bold />
      </>}
      {shift.variance_reason && <div>Reason: {shift.variance_reason}</div>}
      <Line />
      <div className="mt-6 flex justify-between gap-4 text-[10px]"><span className="flex-1 border-t border-black pt-1">Cashier</span><span className="flex-1 border-t border-black pt-1">Manager</span></div>
      <div className="mt-2 text-center text-[9px]">Printed {formatDateTime(new Date())}</div>
    </div>
  );
}

/** Slip for the customer when goods come back and money is refunded. */
export function RefundSlip({ shop, ret }: { shop: Shop; ret: SaleReturn }) {
  return (
    <div className={slip}>
      <div className="text-center">
        <div className="text-sm font-bold">{shop.name}</div>
        {shop.phone && <div>{shop.phone}</div>}
        <div className="mt-1 font-bold">REFUND</div>
      </div>
      <Line />
      <Row left="Original receipt" right={ret.receipt_no || '—'} />
      <Row left="Date" right={formatDateTime(ret.created_at)} />
      <Row left="Refunded by" right={ret.created_by_name || '—'} />
      <Line />
      <div>{ret.product_name}</div>
      <Row left={`  ${formatAmount(ret.qty)} returned`} right={`-${money(ret.refund_amount)}`} />
      <div>Reason: {ret.reason}</div>
      <Line />
      <Row left="REFUNDED" right={money(ret.refund_amount)} bold />
      <Row left="By" right={ret.refund_method} />
      {ret.refund_reference && <Row left="Ref" right={ret.refund_reference} />}
      <div className="mt-6 flex justify-between gap-4 text-[10px]"><span className="flex-1 border-t border-black pt-1">Customer</span><span className="flex-1 border-t border-black pt-1">Staff</span></div>
    </div>
  );
}

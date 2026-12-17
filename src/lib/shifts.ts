import type { CreditPayment, Expense, HospitalityPayment, Sale, SalePayment, SaleReturn, Shift } from './types';
import { addSalePayments, paymentBreakdown } from './sales';
import type { ShiftTotals } from '@/components/print';

/** Drawer maths for a shift, mirroring the database's close_shift_controlled() exactly:
 *  expected = opening float + sales paid in Cash + the cash part of split sales (scaled by the
 *  share of each receipt not voided) + cash table-bill payments − expenses linked to the shift
 *  − cash refunds given during the shift (migration 004) + cash customers paid back on their
 *  debts during the shift (migration 021).
 *  Mobile Money / bank never count toward the drawer. expectedMomo (migration 024) is the MoMo the
 *  shift should have received: Mobile Money sales + the MoMo part of split sales (scaled the same
 *  way) + MoMo table-bill payments + debts paid back by MoMo − MoMo refunds. */
export function shiftTotals(shift: Shift, sales: Sale[], expenses: Expense[], hospitalityPayments: HospitalityPayment[] = [], salePayments: SalePayment[] = [], returns: SaleReturn[] = [], debtPayments: CreditPayment[] = []): ShiftTotals {
  const shiftSales = sales.filter(s => s.shift_id === shift.id);
  const rows = shiftSales.filter(s => s.status !== 'voided');
  const groups = new Map<string, Sale[]>();
  for (const s of rows) { const k = s.receipt_no || s.id; groups.set(k, [...(groups.get(k) ?? []), s]); }
  const parts = salePayments.filter(p => p.shift_id === shift.id);
  const splitMap = addSalePayments(new Map(), parts);

  let cash = 0, momo = 0, bank = 0, total = 0;
  for (const s of rows) {
    total += Number(s.total || 0);
    if ((s.payment || 'Cash') === 'Cash') { cash += Number(s.total || 0); continue; }
    const b = paymentBreakdown(s, groups.get(s.receipt_no || s.id), splitMap);
    momo += b.momo; bank += b.bank;
  }

  // Cash and MoMo parts of split receipts: amount × (live total / full total of the receipt), like the SQL.
  let splitCash = 0, splitMomo = 0;
  for (const [receipt, b] of splitMap) {
    if (!b.cash && !b.momo) continue;
    const lines = shiftSales.filter(s => s.receipt_no === receipt);
    const all = lines.reduce((a, s) => a + Number(s.total || 0), 0);
    const live = lines.filter(s => s.status !== 'voided').reduce((a, s) => a + Number(s.total || 0), 0);
    const share = all > 0 ? live / all : 0;
    splitCash += b.cash * share; splitMomo += b.momo * share;
  }
  splitCash = Math.round(splitCash); splitMomo = Math.round(splitMomo);
  const momoSales = rows.filter(s => s.payment === 'Mobile Money').reduce((a, s) => a + Number(s.total || 0), 0);
  const sum = <T,>(list: T[], ok: (x: T) => boolean, val: (x: T) => unknown) => list.filter(ok).reduce((a, x) => a + Number(val(x) || 0), 0);
  const expectedMomo = momoSales + splitMomo
    + sum(hospitalityPayments, p => p.shift_id === shift.id && p.method === 'Mobile Money', p => p.amount)
    + sum(debtPayments, p => p.shift_id === shift.id && p.method === 'Mobile Money', p => p.amount)
    - sum(returns, r => r.shift_id === shift.id && r.refund_method === 'Mobile Money', r => r.refund_amount);

  const tableCash = hospitalityPayments.filter(p => p.shift_id === shift.id && p.method === 'Cash').reduce((a, p) => a + Number(p.amount || 0), 0);
  const paidOut = expenses.filter(e => e.shift_id === shift.id && e.approval_status !== 'rejected').reduce((a, e) => a + Number(e.amount || 0), 0);

  const refunds = returns.filter(r => r.shift_id === shift.id && r.refund_method === 'Cash').reduce((a, r) => a + Number(r.refund_amount || 0), 0);

  const debtCash = debtPayments.filter(p => p.shift_id === shift.id && p.method === 'Cash').reduce((a, p) => a + Number(p.amount || 0), 0);

  return {
    debtCash, expectedMomo,
    cash: cash + splitCash + tableCash, momo, bank, sales: total, expenses: paidOut, refunds, count: groups.size,
    expected: Number(shift.opening_cash || 0) + cash + splitCash + tableCash + debtCash - paidOut - refunds
  };
}

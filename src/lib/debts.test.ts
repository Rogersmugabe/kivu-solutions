import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/021_customer_debts.sql?raw';
import { creditLeft, creditRoom, customerDebts, samePhone } from './debts';
import { shiftTotals } from './shifts';
import type { Credit, CreditPayment, Shift } from './types';

const credit = (id: string, customer: string, amount: number, paid = 0, extra: Partial<Credit> = {}): Credit =>
  ({ id, customer, amount, amount_paid: paid, paid: paid >= amount, created_at: `2026-12-1${id.length}T08:00:00Z`, ...extra });

describe('customer debts (migration 021)', () => {
  it('adds up what each customer still owes, most first', () => {
    const debts = customerDebts([
      credit('a', 'Jeanne', 12000, 5000, { customer_id: 'c1' }),
      credit('bb', 'Jeanne', 4500, 0, { customer_id: 'c1' }),
      credit('ccc', 'Eric', 7000, 7000, { customer_id: 'c2' }),
      credit('dddd', ' old customer ', 3000),
      credit('eeeee', 'Old Customer', 1000)
    ], [{ id: 'c1', name: 'Jeanne Mukamana', phone: '0788111222' }]);
    expect(debts.map(d => [d.name, d.owed, d.sales])).toEqual([['Jeanne Mukamana', 11500, 2], [' old customer ', 4000, 2]]);
    expect(debts[0].phone).toBe('0788111222');
  });

  it('a settled debt leaves nothing, whatever amount_paid says', () => {
    expect(creditLeft({ amount: 5000, amount_paid: 0, paid: true })).toBe(0);
    expect(creditLeft({ amount: 5000, amount_paid: 1500, paid: false })).toBe(3500);
  });

  it('room left under the maximum; no maximum means no limit', () => {
    expect(creditRoom(50000, 42000)).toBe(8000);
    expect(creditRoom(50000, 60000)).toBe(0);
    expect(creditRoom(null, 60000)).toBeNull();
    expect(creditRoom(0, 1)).toBeNull();
  });

  it('matches phones on the last 9 digits, like kivu_save_customer', () => {
    expect(samePhone('0788 111 222', '+250788111222')).toBe(true);
    expect(samePhone('0788111222', '0788111223')).toBe(false);
    expect(samePhone('', '')).toBe(false);
    expect(sql).toMatch(/right\(v_digits, 9\)/);
  });

  it('cash paid back on a debt counts in the drawer, MoMo does not', () => {
    const shift = { id: 'sh', opening_cash: 10000, status: 'open', user_id: 'u', opened_at: '2026-12-16T06:00:00Z' } as Shift;
    const pay = (amount: number, method: CreditPayment['method'], shift_id = 'sh'): CreditPayment => ({ id: `${amount}${method}`, customer: 'J', amount, method, shift_id, created_at: '2026-12-16T09:00:00Z' });
    const t = shiftTotals(shift, [], [], [], [], [], [pay(3000, 'Cash'), pay(2000, 'Mobile Money'), pay(9000, 'Cash', 'other')]);
    expect(t.debtCash).toBe(3000);
    expect(t.expected).toBe(13000);
    // The database's close_shift_controlled adds the same.
    expect(sql).toMatch(/v_hcash \+ v_debt - v_exp - v_refunds/);
  });

  it('the database refuses over-limit credit, direct writes and refunds on credit sales', () => {
    expect(sql).toMatch(/before insert on public\.credits/);
    expect(sql).toMatch(/drop policy if exists "credits insert"/);
    expect(sql).toMatch(/drop policy if exists "credits update"/);
    expect(sql).toMatch(/before insert on public\.sale_returns/);
    expect(sql).toMatch(/order by created_at, id\s+for update/);
  });
});

import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/024_shift_momo_count.sql?raw';
import { shiftTotals } from './shifts';
import type { CreditPayment, HospitalityPayment, Sale, SalePayment, SaleReturn, Shift } from './types';

const shift: Shift = { id: 'sh', user_id: 'u1', opening_cash: 10_000, status: 'open', opened_at: '2026-12-17T06:00:00Z' };
const sale = (o: Partial<Sale>): Sale => ({ id: Math.random().toString(16), product_name: 'X', qty: 1, total: 0, created_at: '2026-12-17T08:00:00Z', status: 'completed', ...o } as Sale);

describe('Mobile Money counted at shift close (migration 024)', () => {
  it('expects MoMo sales + MoMo part of splits + MoMo table bills + debts paid by MoMo − MoMo refunds', () => {
    const sales = [
      sale({ shift_id: 'sh', total: 3000, payment: 'Mobile Money' }),
      sale({ shift_id: 'sh', total: 9999, payment: 'Mobile Money', status: 'voided' }),
      sale({ shift_id: 'other', total: 7777, payment: 'Mobile Money' }),
      sale({ shift_id: 'sh', total: 5000, payment: 'Cash' }),
      // Split receipt of 10,000 (3,000 cash + 7,000 MoMo); one line of 4,000 voided → 60% counts.
      sale({ shift_id: 'sh', receipt_no: 'R1', total: 6000, payment: 'Split' }),
      sale({ shift_id: 'sh', receipt_no: 'R1', total: 4000, payment: 'Split', status: 'voided' })
    ];
    const parts: SalePayment[] = [
      { id: 'a', receipt_no: 'R1', method: 'Cash', amount: 3000, shift_id: 'sh', created_at: '2026-12-17T09:00:00Z' },
      { id: 'b', receipt_no: 'R1', method: 'Mobile Money', amount: 7000, shift_id: 'sh', created_at: '2026-12-17T09:00:00Z' }
    ];
    const tables = [{ id: 'h', tab_id: 't', method: 'Mobile Money', amount: 2000, shift_id: 'sh', created_at: '2026-12-17T09:00:00Z' }] as HospitalityPayment[];
    const returns = [{ id: 'r', shift_id: 'sh', refund_method: 'Mobile Money', refund_amount: 500 }] as SaleReturn[];
    const debts = [{ id: 'd', shift_id: 'sh', method: 'Mobile Money', amount: 1500 }, { id: 'd2', shift_id: 'sh', method: 'Cash', amount: 800 }] as CreditPayment[];
    const t = shiftTotals(shift, sales, [], tables, parts, returns, debts);
    expect(t.expectedMomo).toBe(3000 + 4200 + 2000 + 1500 - 500);
    // The cash drawer is unchanged by MoMo.
    expect(t.expected).toBe(10_000 + 5000 + 1800 + 800);
  });

  it('the database adds the same sources and requires a reason when MoMo is off', () => {
    expect(sql).toMatch(/v_mexpected := v_momo \+ v_smomo \+ v_hmomo \+ v_dmomo - v_rmomo;/);
    expect(sql).toMatch(/payment = 'Mobile Money'/);
    expect(sql).toMatch(/sp\.method = 'Mobile Money'/);
    expect(sql).toMatch(/v_off := abs\(v_diff\) > 0\.001 or abs\(coalesce\(v_mdiff, 0\)\) > 0\.001;/);
    expect(sql).toMatch(/drop function if exists public\.close_shift_controlled\(uuid, numeric, text\);/);
  });
});

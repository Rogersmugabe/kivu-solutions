import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/023_optional_payment_reference.sql?raw';
import { missingRef } from './sales';

describe('optional MoMo and bank references (migration 023)', () => {
  it('no longer refuses a non-cash payment without a reference', () => {
    expect(sql).not.toMatch(/raise exception 'Enter the % transaction reference'/);
  });
  it('still stores a reference when one is entered', () => {
    expect(sql).toMatch(/if v_method <> 'Cash' and v_pref is not null then/);
    expect(sql).toMatch(/update public\.sales set payment_ref = v_refs/);
  });
  it('marks non-cash sales without an ID', () => {
    expect(missingRef({ payment: 'Mobile Money', payment_ref: null })).toBe(true);
    expect(missingRef({ payment: 'Bank', payment_ref: ' ' })).toBe(true);
    expect(missingRef({ payment: 'Split', payment_ref: '' })).toBe(true);
    expect(missingRef({ payment: 'Mobile Money', payment_ref: 'MoMo 1234567' })).toBe(false);
    expect(missingRef({ payment: 'Cash', payment_ref: null })).toBe(false);
    expect(missingRef({ payment: 'Credit', payment_ref: null })).toBe(false);
  });
});

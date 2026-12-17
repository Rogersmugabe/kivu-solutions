import { describe, expect, it } from 'vitest';
import { roleGuide, APPROVAL_KINDS } from './roleGuide';
import { roleCan } from './access';
import type { Role } from './types';

const roles: Role[] = ['owner', 'manager', 'cashier', 'stock_clerk', 'waiter', 'kitchen'];
const control = { approvals: true, hospitality: false };
const business = { approvals: false, hospitality: false };

describe('role guide (client feedback point 18)', () => {
  it('gives every role something it can do, on every plan', () => {
    for (const r of roles) for (const o of [control, business, { approvals: true, hospitality: true }]) expect(roleGuide(r, o).can.length).toBeGreaterThan(0);
  });

  it('only lists approvals where the plan has them', () => {
    for (const r of roles) expect(roleGuide(r, business).ask).toEqual([]);
    expect(roleGuide('cashier', control).ask.join()).toMatch(/Void a sale/);
    expect(roleGuide('stock_clerk', control).ask.join()).toMatch(/Adjust stock/);
    expect(roleGuide('cashier', business).cannot.join()).toMatch(/Void a sale/);
    expect(roleGuide('stock_clerk', business).cannot.join()).toMatch(/Adjust stock/);
  });

  it('matches the access rules: roles that approve never need approval, roles that cannot approve never show approving', () => {
    for (const r of roles) {
      const g = roleGuide(r, control);
      if (roleCan(r, 'approve')) expect(g.ask).toEqual([]);
      else expect(g.can.join()).not.toMatch(/approve/i);
    }
    expect(roleCan('stock_clerk', 'manage_products')).toBe(false);
    expect(roleGuide('stock_clerk', control).cannot.join()).toMatch(/edit products/);
  });

  it('only shows free items on the Approvals page for bars and restaurants', () => {
    expect(APPROVAL_KINDS.filter(k => k.hospitalityOnly).map(k => k.title)).toEqual(['Free (complimentary) item']);
  });
});

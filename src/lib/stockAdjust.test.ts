import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/022_stock_adjustments_on_business.sql?raw';
import { roleCan } from './access';

describe('stock adjustments on Kivu Business (migration 022)', () => {
  it('no longer refuses every shop below Kivu Control', () => {
    expect(sql).not.toMatch(/raise exception 'Controlled stock adjustments require the Control plan'/);
  });
  it('lets only the owner and managers adjust on Business, and keeps requests on Control', () => {
    expect(sql).toMatch(/if public\.control_plan_allowed\(\) then\s+if v_role not in \('owner','manager','stock_clerk'\)/);
    expect(sql).toMatch(/elsif v_role not in \('owner','manager'\) then\s+raise exception 'On Kivu Business only the owner or a manager can adjust stock'/);
  });
  it('still records every adjustment through apply_stock_adjustment', () => {
    expect(sql).toMatch(/perform public\.apply_stock_adjustment\(/);
  });
  it('matches the app: owners and managers can approve, so they adjust directly', () => {
    for (const r of ['owner', 'manager'] as const) expect(roleCan(r, 'adjust_stock') && roleCan(r, 'approve')).toBe(true);
    for (const r of ['cashier', 'stock_clerk', 'waiter', 'kitchen'] as const) expect(roleCan(r, 'approve')).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/019_longer_plan_discounts.sql?raw';
import { OFFERED_PLANS, PAY_MONTHS, planFor, planSaving, planTotal } from './access';

/** The owner's price table (2026-12-16). */
const TABLE: Record<string, number[]> = {
  business: [5000, 15000, 27500, 50000],
  control: [10000, 30000, 55000, 100000],
  pro: [20000, 60000, 110000, 200000]
};

describe('plan prices for 1, 3, 6 and 12 months (migration 019)', () => {
  it('match the owner\'s table', () => {
    for (const plan of OFFERED_PLANS) expect(PAY_MONTHS.map(m => planTotal(plan, m))).toEqual(TABLE[plan.key]);
  });

  it('save nothing for 1 and 3 months, and half a month or two months for 6 and 12', () => {
    const control = planFor('control');
    expect([1, 3, 6, 12].map(m => planSaving(control, m))).toEqual([0, 0, 5000, 20000]);
  });

  it('are the same amounts the database charges', () => {
    for (const [months, line] of [[6, /when p_months = 6 then case p_plan (.*) end/], [12, /when p_months = 12 then case p_plan (.*) end/]] as const) {
      const body = sql.match(line)?.[1] ?? '';
      for (const plan of OFFERED_PLANS) expect(body).toContain(`when '${plan.key}' then ${planTotal(plan, months)}`);
    }
    expect(sql).toMatch(/when p_months in \(1, 3\) then public\.kivu_plan_price\(p_plan\) \* p_months/);
    expect(sql).toMatch(/v_price := public\.kivu_plan_total\(p_plan, p_months\)/);
  });
});

import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/020_staff_limits_1_and_5.sql?raw';
import { planFor } from './access';

describe('staff limits (migration 020)', () => {
  it('app and database agree: Business 1, Control 5, Pro unlimited', () => {
    expect(sql).toMatch(new RegExp(`when 'business' then ${planFor('business').staffLimit}\\b`));
    expect(sql).toMatch(new RegExp(`when 'control'  then ${planFor('control').staffLimit}\\b`));
    expect(sql).toMatch(/when 'pro'\s+then null/);
    expect(planFor('pro').staffLimit).toBeUndefined();
  });

  it('switches off extra staff newest first, after cancelling unused invites', () => {
    const invites = sql.indexOf('Unused invites go first');
    const staff = sql.indexOf('Then staff, newest first');
    expect(invites).toBeGreaterThan(0);
    expect(staff).toBeGreaterThan(invites);
    expect(sql).toMatch(/order by e\.created_at desc nulls last, e\.id desc limit v_over/);
    expect(sql).toMatch(/after update of plan on public\.shops/);
  });

  it('never counts or switches off the owner', () => {
    expect(sql.match(/lower\(coalesce\(e\.role, ''\)\) <> 'owner'/g)?.length).toBeGreaterThanOrEqual(3);
  });
});

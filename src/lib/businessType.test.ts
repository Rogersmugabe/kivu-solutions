import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/018_business_type_locked.sql?raw';
import { BUSINESS_TYPES, businessTypeLabel } from './access';

describe('business type (migration 018)', () => {
  it('offers exactly the types the database accepts', () => {
    const allowed = [...sql.matchAll(/not in \(([^)]*)\)/g)].map(m => m[1].replace(/'/g, '').split(',').map(s => s.trim()).sort());
    expect(allowed.length).toBeGreaterThanOrEqual(2);
    for (const list of allowed) expect(list).toEqual(BUSINESS_TYPES.map(t => t.value).sort());
  });

  it('locks the type for owners and lets only the admin function change it', () => {
    expect(sql).toMatch(/before update of business_type on public\.shops/);
    expect(sql).toMatch(/set_config\('kivu\.business_type_change', 'admin', true\)/);
    expect(sql).toMatch(/Reason is required/);
  });

  it('labels a missing type as a retail shop', () => {
    expect(businessTypeLabel(null)).toBe('Shop / retail');
    expect(businessTypeLabel('shop_bar')).toBe('Shop & bar (two sections)');
  });
});

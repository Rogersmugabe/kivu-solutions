import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/006_retire_lite_and_one_time.sql?raw';
import { OFFERED_PLANS, PLANS, planFor } from './access';

describe('plan prices', () => {
  it('charges in the database what the Plans page shows', () => {
    const charged = Object.fromEntries([...sql.matchAll(/when '(\w+)'\s+then (\d+)/g)].map(m => [m[1], Number(m[2])]));
    expect(charged).toEqual(Object.fromEntries(OFFERED_PLANS.map(p => [p.key, p.price])));
  });
  it('sells only Business, Control and Pro', () => {
    expect(OFFERED_PLANS.map(p => [p.key, p.price])).toEqual([['business', 5000], ['control', 10000], ['pro', 20000]]);
  });
  it('still recognises shops on a retired plan', () => {
    expect(planFor('basic')).toMatchObject({ label: 'Kivu Lite', retired: true });
    expect(planFor('one_time')).toMatchObject({ label: 'Kivu One-Time', retired: true });
    expect(PLANS.filter(p => p.retired).map(p => p.key)).toEqual(['basic', 'one_time']);
  });
});

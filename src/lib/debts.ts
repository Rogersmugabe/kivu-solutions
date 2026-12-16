import type { Credit, Customer } from './types';

/** What is still owed on one credit sale. */
export const creditLeft = (c: Pick<Credit, 'amount' | 'amount_paid' | 'paid'>) =>
  c.paid ? 0 : Math.max(0, Number(c.amount || 0) - Number(c.amount_paid || 0));

export interface CustomerDebt {
  key: string; customer_id: string | null; name: string; phone: string | null;
  owed: number; sales: number; oldest: string; credits: Credit[];
}

/** Same matching as the database (kivu_customer_owed, migration 021): by customer id, or by name
 *  for older debts that have none. */
export const debtKey = (customerId: string | null | undefined, name: string) =>
  customerId ? `id:${customerId}` : `name:${name.trim().toLowerCase()}`;

/** Customers who still owe money, most owed first. */
export function customerDebts(credits: Credit[], customers: Customer[] = []): CustomerDebt[] {
  const byId = new Map(customers.map(c => [c.id, c]));
  const groups = new Map<string, CustomerDebt>();
  for (const c of credits) {
    const left = creditLeft(c);
    if (left <= 0) continue;
    const key = debtKey(c.customer_id, c.customer);
    const known = c.customer_id ? byId.get(c.customer_id) : undefined;
    const g = groups.get(key) ?? { key, customer_id: c.customer_id ?? null, name: known?.name || c.customer, phone: known?.phone || c.phone || null, owed: 0, sales: 0, oldest: c.created_at, credits: [] };
    g.owed += left; g.sales += 1; g.credits.push(c);
    if (c.created_at < g.oldest) g.oldest = c.created_at;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
}

/** How much more a customer can take on credit under the shop's limit (null = no limit). */
export const creditRoom = (limit: number | null | undefined, owed: number) =>
  limit == null || !(Number(limit) > 0) ? null : Math.max(0, Number(limit) - owed);

/** Same phone = same last 9 digits (0788… and +250788… match), as kivu_save_customer does. */
export const samePhone = (a?: string | null, b?: string | null) => {
  const x = String(a || '').replace(/\D/g, '').slice(-9);
  const y = String(b || '').replace(/\D/g, '').slice(-9);
  return x.length === 9 && x === y;
};

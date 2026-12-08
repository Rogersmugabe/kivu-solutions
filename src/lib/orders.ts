import type { HospitalityItem, HospitalityTab } from '@/lib/types';

/** Where an order item is (migration 012): on the bill, sent to the kitchen / bar, seen by them,
 *  ready to take to the table, or served. */
export type OrderStage = 'draft' | 'sent' | 'seen' | 'ready' | 'served';

export function orderStage(i: Pick<HospitalityItem, 'sent_at' | 'seen_at' | 'ready_at' | 'served_at'>): OrderStage {
  if (i.served_at) return 'served';
  if (i.ready_at) return 'ready';
  if (i.seen_at) return 'seen';
  if (i.sent_at) return 'sent';
  return 'draft';
}

export const STAGE_LABELS: Record<OrderStage, string> = {
  draft: 'Not sent',
  sent: 'Waiting for kitchen',
  seen: 'Preparing',
  ready: 'Ready to serve',
  served: 'Served'
};

export const STAGE_TONES: Record<OrderStage, 'neutral' | 'warn' | 'info' | 'good' | 'bad'> = {
  draft: 'neutral',
  sent: 'bad',
  seen: 'warn',
  ready: 'info',
  served: 'good'
};

/** What this device is told about. The default follows the role: the kitchen hears about new orders,
 *  waiters hear that their orders are ready. Anyone can change it on their own device. */
export type AlertMode = 'new' | 'ready' | 'both' | 'off';

export function defaultAlertMode(role: string | null | undefined): AlertMode {
  if (role === 'kitchen') return 'new';
  if (role === 'waiter') return 'ready';
  return 'off';
}

export interface OrderChanges { newOrders: HospitalityItem[]; ready: HospitalityItem[] }

/** Compares two snapshots of the order items and returns what changed since the last one: items that
 *  were just sent to the kitchen, and items that just became ready. Ready items are only reported to a
 *  waiter for bills they opened (or bills with no waiter); everyone else hears about all of them. */
export function orderChanges(
  before: HospitalityItem[],
  after: HospitalityItem[],
  tabs: HospitalityTab[],
  me: { userId?: string | null; role?: string | null }
): OrderChanges {
  const was = new Map(before.map(i => [i.id, i]));
  const open = new Map(tabs.filter(t => t.status === 'open').map(t => [t.id, t]));
  const newOrders: HospitalityItem[] = [];
  const ready: HospitalityItem[] = [];
  for (const i of after) {
    const tab = open.get(i.tab_id);
    if (!tab || i.served_at) continue;
    const old = was.get(i.id);
    if (i.sent_at && !i.seen_at && !i.ready_at && !old?.sent_at) newOrders.push(i);
    if (i.ready_at && !old?.ready_at) {
      const mine = me.role !== 'waiter' || !tab.waiter_user_id || tab.waiter_user_id === me.userId;
      if (mine) ready.push(i);
    }
  }
  return { newOrders, ready };
}

/** Kitchen tickets: items sent together for the same bill, oldest first. */
export interface Ticket { key: string; tabId: string; sentAt: string; items: HospitalityItem[] }

export function kitchenTickets(items: HospitalityItem[], openTabIds: Set<string>): Ticket[] {
  const map = new Map<string, Ticket>();
  for (const i of items) {
    if (!i.sent_at || i.served_at || !openTabIds.has(i.tab_id)) continue;
    const key = `${i.tab_id}|${i.sent_at}`;
    const t = map.get(key) ?? { key, tabId: i.tab_id, sentAt: i.sent_at, items: [] };
    t.items.push(i);
    map.set(key, t);
  }
  return [...map.values()].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
}

/** A short line for an alert: "2 × Brochette, 1 × Chips". */
export function itemsLine(items: HospitalityItem[]): string {
  return items.map(i => `${Number(i.qty)} × ${i.product_name}`).join(', ');
}

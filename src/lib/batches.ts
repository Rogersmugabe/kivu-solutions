import type { StockBatch } from './types';

/**
 * Stock bought at different prices (migration 014). Every delivery is a batch with its own price;
 * stock is sold oldest batch first. The database does the real work (kivu_batch_move and
 * kivu_sale_batch_cost); these helpers show the batches and let the sample backend behave the same.
 */

type Batch = Pick<StockBatch, 'id' | 'qty_in' | 'qty_left' | 'unit_cost' | 'received_at'> & { seq?: number };

const order = (a: Batch, b: Batch) => a.received_at.localeCompare(b.received_at) || Number(a.seq ?? 0) - Number(b.seq ?? 0);

/** Batches that still have stock, oldest first: the order they are sold in. */
export const openBatches = <T extends Batch>(list: T[]) => list.filter(b => Number(b.qty_left) > 0).sort(order);

/** Open batches grouped by product, each list oldest first. */
export function batchesByProduct<T extends Batch & { product_id: string }>(list: T[]) {
  const m = new Map<string, T[]>();
  for (const b of openBatches(list)) m.set(b.product_id, [...(m.get(b.product_id) ?? []), b]);
  return m;
}

/** What the stock left in these batches cost. */
export const batchValue = (list: Batch[]) => list.reduce((a, b) => a + Number(b.qty_left) * Number(b.unit_cost), 0);

/** Average cost of the stock left: what the product's cost shows once it has batches. */
export function averageCost(list: Batch[]) {
  const left = list.reduce((a, b) => a + Math.max(0, Number(b.qty_left)), 0);
  return left > 0 ? Math.round((batchValue(list) / left) * 10000) / 10000 : null;
}

/** Lowest and highest price among the batches left, and how many different prices there are. */
export function priceSpread(list: Batch[]) {
  const prices = [...new Set(openBatches(list).map(b => Math.round(Number(b.unit_cost))))];
  return { count: prices.length, min: prices.length ? Math.min(...prices) : 0, max: prices.length ? Math.max(...prices) : 0 };
}

/**
 * Takes `qty` out of the batches, oldest first, and returns what it cost (whole francs). Anything the
 * batches cannot cover is costed at `fallbackCost`. Changes the batches it is given.
 */
export function takeOldestFirst(list: Batch[], qty: number, fallbackCost = 0) {
  let need = qty;
  let cost = 0;
  for (const b of openBatches(list)) {
    if (need <= 0) break;
    const take = Math.min(Number(b.qty_left), need);
    b.qty_left = Number(b.qty_left) - take;
    cost += take * Number(b.unit_cost);
    need -= take;
  }
  if (need > 0) cost += need * fallbackCost;
  return Math.round(cost);
}

/**
 * Puts `qty` back into the batch stock most recently left, then older ones (a voided sale or a
 * refund). Returns what did not fit, which becomes a new batch. Changes the batches it is given.
 */
export function putBack(list: Batch[], qty: number) {
  let left = qty;
  for (const b of [...list].sort(order).reverse()) {
    if (left <= 0) break;
    const room = Number(b.qty_in) - Number(b.qty_left);
    if (room <= 0) continue;
    const add = Math.min(room, left);
    b.qty_left = Number(b.qty_left) + add;
    left -= add;
  }
  return left;
}

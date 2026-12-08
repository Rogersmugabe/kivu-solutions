import type { Product } from '@/lib/types';

/** Portions (migration 013): a product sold as part of a whole item. Stock lives on the whole item;
 *  a portion's qty is the whole item's stock × how many portions it makes. */
export const isPortion = (p: Pick<Product, 'portion_of'>) => !!p.portion_of;

/** Products that hold stock of their own: everything except portions. Use for stock value, low-stock
 *  counts, deliveries and adjustments, so nothing is counted twice. */
export const stockItems = <T extends Pick<Product, 'portion_of'>>(list: T[]) => list.filter(p => !isPortion(p));

/** Whole portions that can still be sold (4.5 half chickens → 4). */
export const portionsLeft = (p: Pick<Product, 'qty'>) => Math.max(0, Math.floor(Number(p.qty || 0) + 1e-6));

/** "¼", "½", "⅓" for common sizes, otherwise "1/6". */
export function portionFraction(n: number | null | undefined): string {
  const map: Record<number, string> = { 2: '½', 3: '⅓', 4: '¼', 5: '⅕', 6: '⅙', 8: '⅛', 10: '⅒' };
  const k = Number(n || 0);
  return map[k] ?? `1/${k}`;
}

/** What one portion uses of the whole item, for a list: "¼ of Whole chicken". */
export function portionLabel(p: Pick<Product, 'portions_per_parent'>, parent?: Pick<Product, 'name'> | null): string {
  return `${portionFraction(p.portions_per_parent)} of ${parent?.name ?? 'the whole item'}`;
}

/** Whole items a product may be linked to: not a portion, not itself. A product that already has
 *  portions of its own cannot become a portion (the database refuses it too). */
export function wholeItemChoices(list: Product[], self?: Product | null): Product[] {
  return list.filter(p => !isPortion(p) && p.id !== self?.id).sort((a, b) => a.name.localeCompare(b.name));
}

/** The cost of one portion: the whole item's cost ÷ N, in whole francs (as the database keeps it). */
export const portionCost = (parent: Pick<Product, 'cost'> | undefined, n: number) => (parent && n > 0 ? Math.round(Number(parent.cost || 0) / n) : 0);

/** Stock a cart needs from each whole item: portions count as 1/N of their whole item. Used to stop a
 *  cart (e.g. a leg and a half chicken) asking for more than the whole item has. */
export function wholeItemDemand(lines: { product: Product; baseQty: number }[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const { product, baseQty } of lines) {
    const id = product.portion_of ?? product.id;
    const need = product.portion_of ? baseQty / Number(product.portions_per_parent || 1) : baseQty;
    m.set(id, (m.get(id) ?? 0) + need);
  }
  return m;
}

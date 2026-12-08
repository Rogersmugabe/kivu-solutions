import type { Product, Sale, Section } from './types';

/** Shop & bar businesses (migration 011): labels and helpers for the two sections. */
export const SECTION_LABELS: Record<Section, string> = { shop: 'Shop', bar: 'Bar', both: 'Both' };
export const SECTION_OPTIONS: { value: Section; label: string; hint: string }[] = [
  { value: 'both', label: 'Both', hint: 'Sold in the shop and at the bar' },
  { value: 'shop', label: 'Shop', hint: 'Sold in the shop only' },
  { value: 'bar', label: 'Bar', hint: 'Sold at the bar only' }
];

export const productSection = (p: Pick<Product, 'section'>): Section => (p.section === 'shop' || p.section === 'bar' ? p.section : 'both');

/** True when the product can be sold in this section of the business. */
export const soldIn = (p: Pick<Product, 'section'>, section: 'shop' | 'bar') => {
  const s = productSection(p);
  return s === 'both' || s === section;
};

/** The till sections a staff member may use: one if they are limited to a section, else both. */
export const tillSections = (staff: Section): ('shop' | 'bar')[] => (staff === 'both' ? ['shop', 'bar'] : [staff]);

/** Sales totals per section (valid sales only; voided lines are left out). Sales made before
 *  the business became Shop & bar have no section and are counted under "other". */
export function sectionTotals(sales: Pick<Sale, 'section' | 'total' | 'status'>[]) {
  const out = { shop: 0, bar: 0, other: 0 };
  for (const s of sales) {
    if (s.status === 'voided') continue;
    const k = s.section === 'shop' || s.section === 'bar' ? s.section : 'other';
    out[k] += Number(s.total || 0);
  }
  return out;
}

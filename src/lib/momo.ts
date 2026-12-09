import type { Shop } from './types';

/** MTN MoMo Pay merchant codes on receipts (migration 015). */

/** Digits only, as the database keeps them; '' when nothing usable was typed. */
export function cleanMerchantCode(value: string | null | undefined): string {
  // A pasted dial string (*182*8*1*051810#) keeps only the code, not 182 8 1.
  return String(value ?? '').replace(/^\s*\*\s*182\s*\*\s*8\s*\*\s*1\s*\*/, '').replace(/\D/g, '');
}

export function isValidMerchantCode(code: string): boolean {
  return /^\d{4,12}$/.test(code);
}

/** What a customer dials to pay the merchant: *182*8*1*<code>#. */
export function momoPayDial(code: string): string {
  return `*182*8*1*${code}#`;
}

/** The code a receipt prints: a shop & bar business's bar uses the bar's own code when it has one. */
export function merchantCodeFor(shop: Pick<Shop, 'business_type' | 'momo_merchant_code' | 'bar_momo_merchant_code'>, section?: 'shop' | 'bar' | null): string | null {
  if (section === 'bar' && shop.business_type === 'shop_bar' && shop.bar_momo_merchant_code) return shop.bar_momo_merchant_code;
  return shop.momo_merchant_code || null;
}

/* Paying for a Kivu plan with Kivu's own MoMo Pay code (or Airtel / bank), then sending the
   transaction ID for Platinum Tech to confirm (supabase/migrations/016_pay_by_code.sql). */
import { momoPayDial } from '@/lib/momo';

/** Kivu's own payment details (table kivu_pay_settings, one row). */
export interface PaySettings {
  momo_merchant_code?: string | null; momo_name?: string | null;
  airtel_number?: string | null; airtel_name?: string | null;
  bank_details?: string | null;
}

export type PayMethod = 'MTN MoMo' | 'Airtel Money' | 'Bank';

/** The ways an owner can pay by code, in the order they are offered. */
export function payMethods(s: PaySettings | null | undefined): PayMethod[] {
  if (!s) return [];
  const out: PayMethod[] = [];
  if (s.momo_merchant_code) out.push('MTN MoMo');
  if (s.airtel_number) out.push('Airtel Money');
  if (s.bank_details) out.push('Bank');
  return out;
}

/** The transaction ID as the database keeps it: capitals, no spaces. */
export const cleanTxnRef = (value: string) => value.replace(/\s/g, '').toUpperCase();

/** Same rule as kivu_submit_manual_payment: 5 to 40 letters, numbers, dots, slashes or dashes. */
export const isValidTxnRef = (value: string) => /^[A-Z0-9][A-Z0-9./-]{4,39}$/.test(cleanTxnRef(value));

/** A tel: link that opens the phone dialer with the MoMo Pay code ready (# must be encoded). */
export const dialHref = (code: string) => `tel:${momoPayDial(code).replace(/#/g, '%23')}`;

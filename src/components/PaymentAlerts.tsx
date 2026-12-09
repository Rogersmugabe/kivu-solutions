import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useShop } from '@/auth/AuthProvider';
import { useFeedback } from '@/components/feedback';
import { playChime, systemNotify } from '@/lib/alerts';
import { money } from '@/lib/format';
import { rpc } from '@/lib/supabase';

/** A payment an owner made by MoMo Pay code / number, Airtel or bank, waiting for Platinum Tech (migration 016). */
export interface ManualPayment {
  id: string; shop_id: string; shop_name: string; shop_phone?: string | null; plan: string; months: number; amount: number;
  payment_method: string; reference: string; payer_phone?: string | null; requested_by_name?: string | null; created_at: string;
}

const POLL_MS = 20_000;

/** Payments waiting for confirmation. Only billing admins may read them (the database refuses others),
 *  so on an error (no permission, or database update 016 not run) it stops asking. */
export function usePendingManualPayments(enabled: boolean) {
  return useQuery({
    queryKey: ['admin_manual_payments'],
    queryFn: () => rpc<ManualPayment[]>('duka_pending_manual_payments'),
    enabled,
    staleTime: 0,
    retry: false,
    refetchInterval: q => (q.state.error ? false : POLL_MS)
  });
}

const paymentLine = (p: ManualPayment) => `${money(p.amount)} · ${p.payment_method} ${p.reference}`;

/** Runs on every page for Platinum Tech admins: a chime, a message and (when Kivu is in the background)
 *  a phone notification as soon as an owner sends a payment to confirm. Kivu has no push server, so
 *  this works while Kivu is open on the admin's phone or computer, even in the background. */
export function PaymentAlerts() {
  const { isPlatformAdmin } = useShop();
  const pending = usePendingManualPayments(isPlatformAdmin);
  const { toast } = useFeedback();
  const location = useLocation();
  const seen = useRef<Set<string> | null>(null);
  const onAdmin = location.pathname.startsWith('/admin');

  useEffect(() => {
    const list = pending.data;
    if (!list) return;
    if (seen.current === null) {
      // First look after opening Kivu: one reminder of what is already waiting, no chime.
      seen.current = new Set(list.map(p => p.id));
      if (list.length && !onAdmin) toast('warning', `${list.length} payment${list.length === 1 ? '' : 's'} to confirm`, 'Open Platform admin → Payments to confirm.');
      return;
    }
    const fresh = list.filter(p => !seen.current!.has(p.id));
    for (const p of list) seen.current.add(p.id);
    if (!fresh.length) return;
    playChime('new');
    for (const p of fresh) {
      toast('warning', `Payment to confirm · ${p.shop_name}`, `${paymentLine(p)}. Open Platform admin to confirm it.`);
      void systemNotify(`Payment to confirm · ${p.shop_name}`, paymentLine(p), `pay-${p.id}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending.data]);

  return null;
}

import { supabase } from '@/lib/supabase';

type Watcher = (shopId: string, onChange: () => void) => () => void;

declare global {
  interface Window {
    /** Set by the development sample backend (src/dev/mockBackend.ts) in place of Supabase Realtime. */
    __kivuWatchShop?: Watcher;
    /** Same, in place of Realtime for order items. */
    __kivuWatchOrders?: Watcher;
  }
}

/** Calls onChange whenever the database changes this shop's row: a payment confirmed by MoMo or by
 *  Platinum Tech, a plan change, a suspension. Uses Supabase Realtime (the shops table is in the
 *  supabase_realtime publication, migration 010); Realtime applies the same read rules (RLS) as the
 *  app, so a device only hears about its own shop. Returns a function that stops watching. */
export function watchShop(shopId: string, onChange: () => void): () => void {
  if (window.__kivuWatchShop) return window.__kivuWatchShop(shopId, onChange);
  const channel = supabase
    .channel(`shop-${shopId}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'shops', filter: `id=eq.${shopId}` }, () => onChange())
    .subscribe();
  return () => { void supabase.removeChannel(channel); };
}

/** Calls onChange whenever an order item of this shop is added or changes: sent to the kitchen, seen,
 *  ready, served (hospitality_tab_items is in the supabase_realtime publication, migration 012). */
export function watchOrders(shopId: string, onChange: () => void): () => void {
  if (window.__kivuWatchOrders) return window.__kivuWatchOrders(shopId, onChange);
  const channel = supabase
    .channel(`orders-${shopId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'hospitality_tab_items', filter: `shop_id=eq.${shopId}` }, () => onChange())
    .subscribe();
  return () => { void supabase.removeChannel(channel); };
}

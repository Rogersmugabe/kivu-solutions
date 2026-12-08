import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BellRing, ChefHat } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useTabItems, useTables, useTabs } from '@/data/hooks';
import { useFeedback } from '@/components/feedback';
import { watchOrders } from '@/lib/liveShop';
import { playChime, savedAlertMode, systemNotify } from '@/lib/alerts';
import { defaultAlertMode, itemsLine, orderChanges, type AlertMode } from '@/lib/orders';
import type { HospitalityItem } from '@/lib/types';

const BACKUP_POLL_MS = 20000; // in case a live update is missed (weak network)
const REMIND_MS = 30000;      // the kitchen hears it again while a new order is still not confirmed

/** Hook for the alert setting on this device, kept in step across the app. */
export function useAlertMode(): AlertMode {
  const { shop, role } = useShop();
  const read = () => savedAlertMode(shop.id) ?? defaultAlertMode(role);
  const [mode, setMode] = useState<AlertMode>(read);
  useEffect(() => {
    setMode(read());
    const on = () => setMode(read());
    window.addEventListener('kivu-alert-mode', on);
    return () => window.removeEventListener('kivu-alert-mode', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shop.id, role]);
  return mode;
}

/** Runs on every page for places with tables: keeps orders live, and tells the kitchen about new
 *  orders and the waiter about ready ones (sound, vibration, a message, and a system notification
 *  when Kivu is in the background). */
export function OrderAlerts() {
  const { shop, role, pages, session } = useShop();
  const on = pages.includes('tables');
  const mode = useAlertMode();
  const qc = useQueryClient();
  const { toast } = useFeedback();
  const location = useLocation();
  const items = useTabItems(on);
  const tabs = useTabs(on);
  const tables = useTables(on);
  const before = useRef<HospitalityItem[] | null>(null);
  const userId = session?.user.id ?? null;

  // Live: refresh orders the moment one is added or changes.
  useEffect(() => {
    if (!on) return;
    const refresh = () => { void qc.invalidateQueries({ queryKey: ['hospitality_tab_items'] }); void qc.invalidateQueries({ queryKey: ['hospitality_tabs'] }); };
    const stop = watchOrders(shop.id, refresh);
    const timer = mode === 'off' ? undefined : window.setInterval(refresh, BACKUP_POLL_MS);
    return () => { stop(); if (timer) window.clearInterval(timer); };
  }, [on, shop.id, mode, qc]);

  const tabList = useMemo(() => tabs.data ?? [], [tabs.data]);
  const label = (tabId: string) => {
    const t = tabList.find(x => x.id === tabId);
    return (tables.data ?? []).find(x => x.id === t?.table_id)?.name || t?.label || t?.customer_name || 'Counter bill';
  };

  // Compare with the last snapshot and alert on what changed.
  useEffect(() => {
    if (!on || !items.data || !tabs.data) return;
    const prev = before.current;
    before.current = items.data;
    if (!prev || mode === 'off') return;
    const { newOrders, ready } = orderChanges(prev, items.data, tabList, { userId, role });
    if ((mode === 'new' || mode === 'both') && newOrders.length) {
      const byTab = group(newOrders);
      playChime('new');
      for (const [tabId, list] of byTab) {
        toast('warning', `New order · ${label(tabId)}`, itemsLine(list));
        void systemNotify(`New order · ${label(tabId)}`, itemsLine(list), `new-${tabId}`);
      }
    }
    if ((mode === 'ready' || mode === 'both') && ready.length) {
      playChime('ready');
      for (const [tabId, list] of group(ready)) {
        toast('success', `Ready to serve · ${label(tabId)}`, itemsLine(list));
        void systemNotify(`Ready to serve · ${label(tabId)}`, itemsLine(list), `ready-${tabId}`);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.data, tabs.data, on, mode]);

  const openIds = useMemo(() => new Set(tabList.filter(t => t.status === 'open').map(t => t.id)), [tabList]);
  const waiting = (items.data ?? []).filter(i => openIds.has(i.tab_id) && i.sent_at && !i.seen_at && !i.ready_at && !i.served_at);
  const readyForMe = (items.data ?? []).filter(i => {
    if (!openIds.has(i.tab_id) || !i.ready_at || i.served_at) return false;
    const t = tabList.find(x => x.id === i.tab_id);
    return role !== 'waiter' || !t?.waiter_user_id || t.waiter_user_id === userId;
  });
  const hearsNew = mode === 'new' || mode === 'both';
  const hearsReady = mode === 'ready' || mode === 'both';

  // Reminder while a new order is still not confirmed by the kitchen.
  useEffect(() => {
    if (!on || !hearsNew || !waiting.length) return;
    const t = window.setInterval(() => playChime('new'), REMIND_MS);
    return () => window.clearInterval(t);
  }, [on, hearsNew, waiting.length]);

  if (!on || location.pathname.startsWith('/tables')) return null;
  const pill = hearsNew && waiting.length
    ? { to: '/tables?view=kitchen', icon: <ChefHat className="size-4" />, text: `${waiting.length} new order${waiting.length === 1 ? '' : 's'} to confirm`, tone: 'bg-red-600' }
    : hearsReady && readyForMe.length
      ? { to: '/tables', icon: <BellRing className="size-4" />, text: `${readyForMe.length} order${readyForMe.length === 1 ? '' : 's'} ready to serve`, tone: 'bg-brand-600' }
      : null;
  if (!pill) return null;
  return (
    <Link to={pill.to} role="status"
      className={`fixed top-[4.5rem] left-1/2 z-40 max-w-[calc(100vw-2rem)] flex -translate-x-1/2 whitespace-nowrap items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold text-white shadow-lg ${pill.tone} print:hidden`}>
      {pill.icon}{pill.text}
    </Link>
  );
}

function group(list: HospitalityItem[]) {
  const m = new Map<string, HospitalityItem[]>();
  for (const i of list) m.set(i.tab_id, [...(m.get(i.tab_id) ?? []), i]);
  return m;
}

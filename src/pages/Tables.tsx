import { useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Send, Receipt as ReceiptIcon, ChefHat, Trash2, Gift, BookOpen, UtensilsCrossed, Check, Eye, Bell, BellRing, CheckCheck, Printer } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useShop } from '@/auth/AuthProvider';
import { useAction, useProducts, useTabItems, useTables, useTabs } from '@/data/hooks';
import { isShopBar } from '@/lib/access';
import { soldIn } from '@/lib/sections';
import { useFeedback } from '@/components/feedback';
import { PaymentRequest, usePrint } from '@/components/print';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, MoneyInput, Notice, PageHeader, Segmented, Select, Spinner, Stat, cx } from '@/components/ui';
import { formatTime, money } from '@/lib/format';
import { rows, rpc, supabase } from '@/lib/supabase';
import type { HospitalityItem, HospitalityTab } from '@/lib/types';
import { STAGE_LABELS, STAGE_TONES, kitchenTickets, orderStage, type AlertMode } from '@/lib/orders';
import { askNotificationPermission, notificationsAllowed, notificationsSupported, playChime, saveAlertMode, unlockSound } from '@/lib/alerts';
import { useAlertMode } from '@/components/OrderAlerts';

const ALERT_OPTIONS: { value: AlertMode; label: string; hint: string }[] = [
  { value: 'new', label: 'New orders', hint: 'For the kitchen or bar: a sound when a waiter sends an order.' },
  { value: 'ready', label: 'Ready orders', hint: 'For waiters: a sound when the kitchen says an order is ready.' },
  { value: 'both', label: 'Both', hint: 'For a small place where one person does both.' },
  { value: 'off', label: 'Off', hint: 'No sound on this device.' }
];

/** Who did a step and when, for the order status badge. */
function stageNote(i: HospitalityItem) {
  const parts = [
    i.sent_at && `Sent ${formatTime(i.sent_at)}`,
    i.seen_at && `Seen ${formatTime(i.seen_at)}${i.seen_by_name ? ` by ${i.seen_by_name}` : ''}`,
    i.ready_at && `Ready ${formatTime(i.ready_at)}${i.ready_by_name ? ` by ${i.ready_by_name}` : ''}`,
    i.served_at && `Served ${formatTime(i.served_at)}${i.served_by_name ? ` by ${i.served_by_name}` : ''}`
  ].filter(Boolean);
  return parts.join(' · ');
}

const minutesSince = (t: string) => Math.max(0, Math.floor((Date.now() - new Date(t).getTime()) / 60000));

const PAY_METHODS = ['Cash', 'Mobile Money', 'Bank'];
const tabTotal = (items: HospitalityItem[]) => items.reduce((a, i) => a + (i.complimentary ? 0 : Number(i.qty) * Number(i.unit_price)), 0);

export default function Tables() {
  const { shop, role } = useShop();
  const { prompt } = useFeedback();
  const print = usePrint();
  const tables = useTables();
  const tabs = useTabs();
  const items = useTabItems();
  const products = useProducts();
  const hybrid = isShopBar(shop.business_type);
  // Shop & bar: tables sell bar items and items sold in both, not shop-only ones.
  const menuItems = (products.data ?? []).filter(p => !hybrid || soldIn(p, 'bar'));
  const isManager = role === 'owner' || role === 'manager';
  const canTakeOrders = role !== 'kitchen';
  const canSettle = role === 'owner' || role === 'manager' || role === 'cashier';
  const [params] = useSearchParams();
  const canPrep = role === 'owner' || role === 'manager' || role === 'cashier' || role === 'kitchen';
  const [view, setView] = useState<'floor' | 'kitchen'>(role === 'kitchen' || (params.get('view') === 'kitchen' && canPrep) ? 'kitchen' : 'floor');
  const alertMode = useAlertMode();
  const [notifyOn, setNotifyOn] = useState(notificationsAllowed());
  const [openTabId, setOpenTabId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'table' | 'tab' | 'settle' | 'wastage' | 'recipe' | 'alerts' | null>(null);
  const [line, setLine] = useState({ productId: '', qty: 1, note: '', complimentary: false });
  const [tableForm, setTableForm] = useState({ name: '', seats: 4 });
  const [tabForm, setTabForm] = useState({ tableId: '', label: '' });
  const [payments, setPayments] = useState<{ method: string; amount: number }[]>([]);
  const [waste, setWaste] = useState({ productId: '', qty: 1, reason: '' });
  const [recipe, setRecipe] = useState<{ menuId: string; parts: { ingredient_product_id: string; qty_per_unit: number }[] }>({ menuId: '', parts: [] });

  const recipes = useQuery({
    queryKey: ['recipe_components', shop.id],
    queryFn: () => rows<{ menu_product_id: string; ingredient_product_id: string; qty_per_unit: number }>(supabase.from('recipe_components').select('*').eq('shop_id', shop.id)).catch(() => []),
    enabled: isManager
  });

  const openTabs = (tabs.data ?? []).filter(t => t.status === 'open');
  const itemsByTab = useMemo(() => {
    const m = new Map<string, HospitalityItem[]>();
    for (const i of items.data ?? []) m.set(i.tab_id, [...(m.get(i.tab_id) ?? []), i]);
    return m;
  }, [items.data]);
  const tableName = (id?: string | null) => (tables.data ?? []).find(t => t.id === id)?.name;
  const tabLabel = (t: HospitalityTab) => tableName(t.table_id) || t.label || t.customer_name || 'Counter bill';
  const current = openTabs.find(t => t.id === openTabId) ?? null;
  const currentItems = current ? itemsByTab.get(current.id) ?? [] : [];
  const openIds = new Set(openTabs.map(t => t.id));
  const tickets = kitchenTickets(items.data ?? [], openIds);
  const toConfirm = (items.data ?? []).filter(i => openIds.has(i.tab_id) && orderStage(i) === 'sent');
  const readyToServe = (items.data ?? []).filter(i => openIds.has(i.tab_id) && orderStage(i) === 'ready');
  const productName = (id: string) => (products.data ?? []).find(p => p.id === id)?.name ?? 'Item';

  const inv = ['hospitality_tabs', 'hospitality_tab_items', 'hospitality_tables', 'products', 'sales', 'approval_requests'];
  const saveTable = useAction(async () => { if (!tableForm.name.trim()) throw new Error('Name the table.'); await rpc('hospitality_save_table', { p_table_id: null, p_name: tableForm.name.trim(), p_seats: tableForm.seats || null, p_active: true }); }, { invalidate: inv, success: 'Table added' });
  const openTab = useAction(async ({ tableId, label }: { tableId: string | null; label: string | null }) => rpc<string>('hospitality_open_tab', { p_table_id: tableId, p_label: label, p_customer_name: null }), { invalidate: inv, success: 'Bill opened' });
  const addItem = useAction(async () => {
    if (!current || !line.productId || !(line.qty > 0)) throw new Error('Choose an item and a quantity.');
    if (line.complimentary && !isManager) {
      const reason = await prompt({ title: 'Request a complimentary item', label: 'Reason', required: true, confirmLabel: 'Send request' });
      if (!reason) return 'cancelled';
      await rpc('hospitality_request_complimentary', { p_tab_id: current.id, p_product_id: line.productId, p_qty: line.qty, p_note: line.note || null, p_reason: reason });
      return 'requested';
    }
    await rpc('hospitality_add_item', { p_tab_id: current.id, p_product_id: line.productId, p_qty: line.qty, p_note: line.note || null, p_complimentary: line.complimentary });
    return 'added';
  }, { invalidate: inv, success: r => (r === 'requested' ? 'Complimentary request sent for approval' : r === 'cancelled' ? 'Cancelled' : 'Added to bill') });
  const send = useAction(async (tabId: string) => rpc('hospitality_send_tab', { p_tab_id: tabId }), { invalidate: inv, success: 'Order sent to the kitchen / bar' });
  const served = useAction(async (itemId: string) => rpc('hospitality_mark_served', { p_item_id: itemId }), { invalidate: inv, success: 'Marked as served' });
  const seen = useAction(async (ids: string[]) => rpc<number>('hospitality_mark_seen', { p_item_ids: ids }), { invalidate: inv, success: 'Order confirmed — the waiter can see you have it' });
  const ready = useAction(async (ids: string[]) => rpc<number>('hospitality_mark_ready', { p_item_ids: ids }), { invalidate: inv, success: 'Marked ready — the waiter has been told' });
  const settle = useAction(async () => {
    if (!current) return;
    const due = tabTotal(currentItems);
    const paid = payments.reduce((a, p) => a + p.amount, 0);
    if (paid !== due) throw new Error(`Payments (${money(paid)}) must equal the bill (${money(due)}).`);
    // Shop & bar: table bills are Bar sales (migration 011).
    await rpc('hospitality_close_tab', { p_tab_id: current.id, p_payments: payments.filter(p => p.amount > 0) }, { section: hybrid ? 'bar' : undefined });
  }, { invalidate: inv, success: 'Bill closed and recorded as a sale' });
  const recordWaste = useAction(async () => { if (!waste.productId || !(waste.qty > 0) || !waste.reason.trim()) throw new Error('Choose the item, quantity and reason.'); await rpc('hospitality_record_wastage', { p_product_id: waste.productId, p_qty: waste.qty, p_reason: waste.reason.trim() }); }, { invalidate: ['products', 'hospitality_wastage'], success: 'Wastage recorded and stock reduced' });
  const saveRecipe = useAction(async () => { if (!recipe.menuId) throw new Error('Choose the menu item.'); await rpc('hospitality_replace_recipe', { p_menu_product_id: recipe.menuId, p_components: recipe.parts.filter(p => p.ingredient_product_id && p.qty_per_unit > 0) }); }, { invalidate: ['recipe_components'], success: 'Recipe saved' });

  function loadRecipe(menuId: string) {
    setRecipe({ menuId, parts: (recipes.data ?? []).filter(r => r.menu_product_id === menuId).map(r => ({ ingredient_product_id: r.ingredient_product_id, qty_per_unit: Number(r.qty_per_unit) })) });
  }

  if (tables.isLoading || tabs.isLoading) return <Spinner />;
  const occupied = new Set(openTabs.map(t => t.table_id).filter(Boolean));

  return (
    <>
      <PageHeader
        title="Tables & orders"
        description="Open bills, send orders to the kitchen or bar, and settle when guests pay."
        actions={<>
          {role !== 'kitchen' && role !== 'waiter' && <Segmented label="View" value={view} onChange={setView} options={[{ value: 'floor', label: 'Floor' }, { value: 'kitchen', label: `Kitchen (${toConfirm.length + (items.data ?? []).filter(i => openIds.has(i.tab_id) && orderStage(i) === 'seen').length})` }]} />}
          <Button icon={alertMode === 'off' ? <Bell /> : <BellRing />} onClick={() => { unlockSound(); setNotifyOn(notificationsAllowed()); setDialog('alerts'); }}>Alerts{alertMode === 'off' ? ' off' : ''}</Button>
          {isManager && <Button icon={<BookOpen />} onClick={() => { setRecipe({ menuId: '', parts: [] }); setDialog('recipe'); }}>Recipes</Button>}
          {isManager && <Button icon={<Trash2 />} onClick={() => { setWaste({ productId: '', qty: 1, reason: '' }); setDialog('wastage'); }}>Wastage</Button>}
          {isManager && <Button icon={<Plus />} onClick={() => { setTableForm({ name: '', seats: 4 }); setDialog('table'); }}>Add table</Button>}
          {canTakeOrders && <Button variant="primary" icon={<Plus />} onClick={() => { setTabForm({ tableId: '', label: '' }); setDialog('tab'); }}>Open bill</Button>}
        </>}
      />

      {view === 'kitchen' ? (
        <div className="space-y-3">
          {!tickets.length ? <div className="card"><EmptyState icon={<ChefHat />} title="No orders waiting" description="New orders from waiters appear here with a sound." /></div> : tickets.map(t => {
            const tab = openTabs.find(x => x.id === t.tabId);
            const unseen = t.items.filter(i => orderStage(i) === 'sent');
            const notReady = t.items.filter(i => orderStage(i) === 'sent' || orderStage(i) === 'seen');
            const age = minutesSince(t.sentAt);
            return (
              <section key={t.key} aria-label={`Order for ${tab ? tabLabel(tab) : 'bill'}`}
                className={cx('card overflow-hidden', unseen.length ? 'border-red-300 ring-2 ring-red-200' : notReady.length ? '' : 'border-brand-200 bg-brand-50/40')}>
                <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-zinc-100 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{tab ? tabLabel(tab) : 'Bill'}</p>
                    <p className="text-xs text-zinc-500">Sent {formatTime(t.sentAt)} · {age < 1 ? 'just now' : `${age} min ago`}{tab?.waiter_name ? ` · ${tab.waiter_name}` : ''}</p>
                  </div>
                  {canPrep && unseen.length > 0 && <Button variant="primary" icon={<Eye />} loading={seen.isPending && seen.variables?.[0] === unseen[0].id} onClick={() => seen.mutate(unseen.map(i => i.id))}>Seen</Button>}
                  {canPrep && notReady.length > 0 && <Button variant={unseen.length ? 'secondary' : 'primary'} icon={<CheckCheck />} loading={ready.isPending && ready.variables?.length === notReady.length && ready.variables?.[0] === notReady[0].id} onClick={() => ready.mutate(notReady.map(i => i.id))}>{t.items.length > 1 ? 'All ready' : 'Ready'}</Button>}
                </header>
                <ul className="divide-y divide-zinc-100">
                  {t.items.map(i => {
                    const stage = orderStage(i);
                    return (
                      <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                        <span className="grid size-10 place-items-center rounded-lg bg-zinc-900 text-sm font-bold text-white tabular">{Number(i.qty)}</span>
                        <div className="min-w-0 flex-1"><p className="font-medium">{i.product_name}</p>{i.note && <p className="text-xs font-medium text-amber-700">{i.note}</p>}</div>
                        <Badge tone={STAGE_TONES[stage]}>{STAGE_LABELS[stage]}</Badge>
                        {canPrep && t.items.length > 1 && (stage === 'sent' || stage === 'seen') && <Button size="sm" icon={<Check />} loading={ready.isPending && ready.variables?.length === 1 && ready.variables[0] === i.id} onClick={() => ready.mutate([i.id])}>Ready</Button>}
                        {stage === 'ready' && <Button size="sm" icon={<Check />} loading={served.isPending && served.variables === i.id} onClick={() => served.mutate(i.id)}>Served</Button>}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <>
          {readyToServe.length > 0 && (
            <Card title="Ready to serve" description="The kitchen or bar has finished these. Take them to the table, then mark them served." className="mb-4 border-brand-200" bodyClassName="p-0">
              <ul className="divide-y divide-zinc-100">
                {readyToServe.map(i => {
                  const t = openTabs.find(x => x.id === i.tab_id);
                  return (
                    <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                      <BellRing className="size-5 shrink-0 text-brand-600" />
                      <div className="min-w-0 flex-1"><p className="font-medium">{Number(i.qty)} × {i.product_name} <span className="text-zinc-500">· {t ? tabLabel(t) : 'Bill'}</span></p><p className="text-xs text-zinc-500">Ready {formatTime(i.ready_at)}{i.ready_by_name ? ` · ${i.ready_by_name}` : ''}{i.note ? ` · ${i.note}` : ''}</p></div>
                      <Button variant="primary" size="sm" icon={<Check />} loading={served.isPending && served.variables === i.id} onClick={() => served.mutate(i.id)}>Served</Button>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Stat label="Open bills" value={openTabs.length} />
            <Stat label="Value of open bills" value={money(openTabs.reduce((a, t) => a + tabTotal(itemsByTab.get(t.id) ?? []), 0))} />
            <Stat label="Tables in use" value={`${occupied.size} / ${(tables.data ?? []).filter(t => t.active !== false).length}`} />
          </div>
          {!(tables.data ?? []).length && !openTabs.length ? (
            <div className="card"><EmptyState icon={<UtensilsCrossed />} title="No tables yet" description="Add your tables, or open a bill without a table for counter and takeaway orders." /></div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {(tables.data ?? []).filter(t => t.active !== false).map(t => {
                const tab = openTabs.find(x => x.table_id === t.id);
                return (
                  <button key={t.id} type="button" disabled={!canTakeOrders && !tab}
                    onClick={() => tab ? setOpenTabId(tab.id) : openTab.mutate({ tableId: t.id, label: null }, { onSuccess: id => id && setOpenTabId(String(id)) })}
                    className={cx('card flex min-h-28 flex-col items-start justify-between p-4 text-left transition hover:shadow-md', tab ? 'border-amber-300 bg-amber-50' : 'hover:border-zinc-300')}>
                    <span className="font-semibold">{t.name}</span>
                    <span className="text-xs text-zinc-500">{t.seats ? `${t.seats} seats` : ''}</span>
                    {tab ? <span className="flex flex-wrap items-center gap-1.5"><span className="text-sm font-semibold tabular">{money(tabTotal(itemsByTab.get(tab.id) ?? []))}</span><OrderBadge items={itemsByTab.get(tab.id) ?? []} /></span> : <Badge tone="good">Free</Badge>}
                  </button>
                );
              })}
              {openTabs.filter(t => !t.table_id).map(t => (
                <button key={t.id} type="button" onClick={() => setOpenTabId(t.id)} className="card flex min-h-28 flex-col items-start justify-between border-amber-300 bg-amber-50 p-4 text-left hover:shadow-md">
                  <span className="font-semibold">{tabLabel(t)}</span><span className="text-xs text-zinc-500">No table · {formatTime(t.opened_at)}</span>
                  <span className="flex flex-wrap items-center gap-1.5"><span className="text-sm font-semibold tabular">{money(tabTotal(itemsByTab.get(t.id) ?? []))}</span><OrderBadge items={itemsByTab.get(t.id) ?? []} /></span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {/* Bill */}
      <Dialog open={!!current} onClose={() => setOpenTabId(null)} title={current ? tabLabel(current) : ''} description={current ? `Opened ${formatTime(current.opened_at)}${current.waiter_name ? ` by ${current.waiter_name}` : ''}` : undefined} size="lg"
        footer={current && <>
          {/* The bill to bring to the table before payment, with the shop's MoMo Pay code (migration 015). */}
          <Button icon={<Printer />} disabled={!currentItems.length} onClick={() => print(<PaymentRequest shop={shop} tab={current} table={tableName(current.table_id)} items={currentItems} section={hybrid ? 'bar' : null} />)}>Print bill</Button>
          {currentItems.some(i => !i.sent_at) && canTakeOrders && <Button icon={<Send />} loading={send.isPending} onClick={() => send.mutate(current.id)}>Send to kitchen / bar</Button>}
          {canSettle && <Button variant="money" icon={<ReceiptIcon />} disabled={!currentItems.length} onClick={() => { setPayments([{ method: 'Cash', amount: tabTotal(currentItems) }]); setDialog('settle'); }}>Settle {money(tabTotal(currentItems))}</Button>}
        </>}>
        {current && (
          <div className="space-y-4">
            {!currentItems.length ? <p className="text-sm text-zinc-500">Nothing ordered yet.</p> : (
              <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
                {currentItems.map(i => (
                  <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
                    <div className="min-w-0 basis-full sm:basis-0 sm:flex-1"><p className="text-sm font-medium">{i.qty} × {i.product_name}</p><p className="text-xs text-zinc-500">{[i.note, i.complimentary && 'complimentary', stageNote(i)].filter(Boolean).join(' · ')}</p></div>
                    <span title={stageNote(i)}><Badge tone={STAGE_TONES[orderStage(i)]}>{STAGE_LABELS[orderStage(i)]}</Badge></span>
                    {orderStage(i) === 'ready' && <Button size="sm" icon={<Check />} loading={served.isPending && served.variables === i.id} onClick={() => served.mutate(i.id)}>Served</Button>}
                    <span className="ml-auto w-24 text-right text-sm font-semibold tabular">{i.complimentary ? 'Free' : money(Number(i.qty) * Number(i.unit_price))}</span>
                  </li>
                ))}
              </ul>
            )}
            {canTakeOrders && (
              <form className="grid gap-3 rounded-xl bg-zinc-50 p-4 sm:grid-cols-[minmax(0,2fr)_80px_minmax(0,1fr)_auto] sm:items-end" onSubmit={(e: FormEvent) => { e.preventDefault(); addItem.mutate(undefined as never, { onSuccess: () => setLine(l => ({ ...l, qty: 1, note: '', complimentary: false })) }); }}>
                <Field label="Item"><Select value={line.productId} onChange={e => setLine(l => ({ ...l, productId: e.target.value }))} required><option value="">Choose…</option>{menuItems.map(p => <option key={p.id} value={p.id}>{p.name} — {money(p.price)}</option>)}</Select></Field>
                <Field label="Qty"><Input type="number" min={1} value={line.qty} onChange={e => setLine(l => ({ ...l, qty: Math.max(1, Number(e.target.value) || 1) }))} /></Field>
                <Field label="Note"><Input value={line.note} onChange={e => setLine(l => ({ ...l, note: e.target.value }))} placeholder="No ice, well done…" /></Field>
                <Button variant="primary" type="submit" icon={<Plus />} loading={addItem.isPending}>Add</Button>
                <label className="flex items-center gap-2 text-[13px] text-zinc-600 sm:col-span-4"><input type="checkbox" checked={line.complimentary} onChange={e => setLine(l => ({ ...l, complimentary: e.target.checked }))} /><Gift className="size-3.5" /> Complimentary{!isManager && ' (needs approval)'}</label>
              </form>
            )}
          </div>
        )}
      </Dialog>

      <Dialog open={dialog === 'alerts'} onClose={() => setDialog(null)} title="Order alerts on this device"
        description="Each phone or tablet chooses for itself. Kivu must be open (it can be in the background) to hear alerts."
        footer={<><Button icon={<BellRing />} onClick={() => playChime(alertMode === 'ready' ? 'ready' : 'new')}>Test sound</Button><Button variant="primary" onClick={() => setDialog(null)}>Done</Button></>}>
        <div className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">Alert me about</legend>
            {ALERT_OPTIONS.map(o => (
              <label key={o.value} className={cx('flex cursor-pointer items-start gap-3 rounded-xl border p-3', alertMode === o.value ? 'border-brand-300 bg-brand-50' : 'border-zinc-200')}>
                <input type="radio" name="alert-mode" className="mt-1" checked={alertMode === o.value} onChange={() => { unlockSound(); saveAlertMode(shop.id, o.value); }} />
                <span><span className="block text-sm font-medium">{o.label}</span><span className="block text-xs text-zinc-500">{o.hint}</span></span>
              </label>
            ))}
          </fieldset>
          {notificationsSupported() && (notifyOn
            ? <Notice tone="good">Notifications are on. You will also be told when Kivu is in the background.</Notice>
            : <Notice tone="info">Turn on notifications to be told even when another app is in front.{' '}
                <Button size="sm" className="mt-2" icon={<Bell />} onClick={async () => setNotifyOn(await askNotificationPermission())}>Turn on notifications</Button>
              </Notice>)}
        </div>
      </Dialog>

      <Dialog open={dialog === 'settle'} onClose={() => setDialog(null)} title="Settle bill" description={current ? `Due ${money(tabTotal(currentItems))}. Split across methods if needed.` : undefined}
        footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="money" loading={settle.isPending} onClick={() => settle.mutate(undefined as never, { onSuccess: () => { setDialog(null); setOpenTabId(null); } })}>Close bill</Button></>}>
        <div className="space-y-3">
          {payments.map((p, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
              <Field label="Method"><Select value={p.method} onChange={e => setPayments(ps => ps.map((x, idx) => (idx === i ? { ...x, method: e.target.value } : x)))}>{PAY_METHODS.map(m => <option key={m}>{m}</option>)}</Select></Field>
              <Field label="Amount"><MoneyInput value={p.amount} onChange={v => setPayments(ps => ps.map((x, idx) => (idx === i ? { ...x, amount: v } : x)))} /></Field>
              <Button variant="ghost" icon={<Trash2 />} aria-label="Remove payment" disabled={payments.length === 1} onClick={() => setPayments(ps => ps.filter((_, idx) => idx !== i))} />
            </div>
          ))}
          <Button size="sm" icon={<Plus />} onClick={() => setPayments(ps => [...ps, { method: 'Mobile Money', amount: 0 }])}>Add payment method</Button>
          {current && payments.reduce((a, p) => a + p.amount, 0) !== tabTotal(currentItems) && <Notice tone="warn">Payments total {money(payments.reduce((a, p) => a + p.amount, 0))}; the bill is {money(tabTotal(currentItems))}.</Notice>}
        </div>
      </Dialog>

      <Dialog open={dialog === 'tab'} onClose={() => setDialog(null)} title="Open a bill"
        footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="primary" loading={openTab.isPending} onClick={() => openTab.mutate({ tableId: tabForm.tableId || null, label: tabForm.label.trim() || null }, { onSuccess: id => { setDialog(null); if (id) setOpenTabId(String(id)); } })}>Open bill</Button></>}>
        <div className="grid gap-4">
          <Field label="Table"><Select value={tabForm.tableId} onChange={e => setTabForm(f => ({ ...f, tableId: e.target.value }))}><option value="">No table (counter / takeaway)</option>{(tables.data ?? []).filter(t => t.active !== false && !occupied.has(t.id)).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
          <Field label="Label" hint="Optional, e.g. a guest name."><Input value={tabForm.label} onChange={e => setTabForm(f => ({ ...f, label: e.target.value }))} /></Field>
        </div>
      </Dialog>

      <Dialog open={dialog === 'table'} onClose={() => setDialog(null)} title="Add a table"
        footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="primary" loading={saveTable.isPending} onClick={() => saveTable.mutate(undefined as never, { onSuccess: () => setDialog(null) })}>Add table</Button></>}>
        <div className="grid grid-cols-[minmax(0,1fr)_100px] gap-3">
          <Field label="Name"><Input value={tableForm.name} onChange={e => setTableForm(f => ({ ...f, name: e.target.value }))} placeholder="Table 5, Terrace…" autoFocus /></Field>
          <Field label="Seats"><Input type="number" min={1} value={tableForm.seats} onChange={e => setTableForm(f => ({ ...f, seats: Number(e.target.value) }))} /></Field>
        </div>
      </Dialog>

      <Dialog open={dialog === 'wastage'} onClose={() => setDialog(null)} title="Record wastage" description="Spills, breakages or spoiled stock. Stock is reduced and the loss recorded."
        footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="primary" loading={recordWaste.isPending} onClick={() => recordWaste.mutate(undefined as never, { onSuccess: () => setDialog(null) })}>Record wastage</Button></>}>
        <div className="grid gap-4">
          <Field label="Item"><Select value={waste.productId} onChange={e => setWaste(w => ({ ...w, productId: e.target.value }))}><option value="">Choose…</option>{(products.data ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Quantity"><Input type="number" min={0.001} step="any" value={waste.qty} onChange={e => setWaste(w => ({ ...w, qty: Number(e.target.value) }))} /></Field>
          <Field label="Reason"><Input value={waste.reason} onChange={e => setWaste(w => ({ ...w, reason: e.target.value }))} placeholder="Broken bottle, expired…" /></Field>
        </div>
      </Dialog>

      <Dialog open={dialog === 'recipe'} onClose={() => setDialog(null)} title="Recipes" description="Ingredients used each time a menu item is sold, so stock goes down automatically." size="lg"
        footer={<><Button onClick={() => setDialog(null)}>Close</Button><Button variant="primary" disabled={!recipe.menuId} loading={saveRecipe.isPending} onClick={() => saveRecipe.mutate(undefined as never)}>Save recipe</Button></>}>
        <div className="grid gap-4">
          <Field label="Menu item"><Select value={recipe.menuId} onChange={e => loadRecipe(e.target.value)}><option value="">Choose…</option>{(products.data ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          {recipe.menuId && <>
            {recipe.parts.map((part, i) => (
              <div key={i} className="grid grid-cols-[minmax(0,1fr)_120px_auto] items-end gap-2">
                <Field label="Ingredient"><Select value={part.ingredient_product_id} onChange={e => setRecipe(r => ({ ...r, parts: r.parts.map((x, idx) => (idx === i ? { ...x, ingredient_product_id: e.target.value } : x)) }))}><option value="">Choose…</option>{(products.data ?? []).filter(p => p.id !== recipe.menuId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
                <Field label="Qty per item"><Input type="number" min={0.001} step="any" value={part.qty_per_unit} onChange={e => setRecipe(r => ({ ...r, parts: r.parts.map((x, idx) => (idx === i ? { ...x, qty_per_unit: Number(e.target.value) } : x)) }))} /></Field>
                <Button variant="ghost" icon={<Trash2 />} aria-label="Remove ingredient" onClick={() => setRecipe(r => ({ ...r, parts: r.parts.filter((_, idx) => idx !== i) }))} />
              </div>
            ))}
            <Button size="sm" icon={<Plus />} onClick={() => setRecipe(r => ({ ...r, parts: [...r.parts, { ingredient_product_id: '', qty_per_unit: 1 }] }))}>Add ingredient</Button>
            {!recipe.parts.length && <p className="text-xs text-zinc-500">No ingredients: selling {productName(recipe.menuId)} reduces its own stock.</p>}
          </>}
        </div>
      </Dialog>
    </>
  );
}

/** A table's order status at a glance: something ready to take out, or waiting for the kitchen. */
function OrderBadge({ items }: { items: HospitalityItem[] }) {
  const readyN = items.filter(i => orderStage(i) === 'ready').length;
  const waitingN = items.filter(i => orderStage(i) === 'sent').length;
  if (readyN) return <Badge tone="info"><BellRing className="size-3" />{readyN} ready</Badge>;
  if (waitingN) return <Badge tone="bad">Not seen yet</Badge>;
  if (items.some(i => orderStage(i) === 'seen')) return <Badge tone="warn">Preparing</Badge>;
  return null;
}

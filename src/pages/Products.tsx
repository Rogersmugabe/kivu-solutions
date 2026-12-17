import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Plus, Upload, Package, Pencil, ChevronDown } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction, useProducts, useStockBatches, useSuppliers, writeAudit } from '@/data/hooks';
import { BarcodeScannerButton } from '@/components/BarcodeScanner';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, MoneyInput, Notice, PageHeader, SearchInput, Segmented, Select, Spinner, Stat } from '@/components/ui';
import { formatAmount, formatDate, money } from '@/lib/format';
import { baseUnit, bulkUnit, stockStatus, unitsPerBulk } from '@/lib/sales';
import { parseCsv } from '@/lib/csv';
import { isMissingFunction, rpc, supabase } from '@/lib/supabase';
import type { Product, Section, StockBatch, Supplier } from '@/lib/types';
import { isShopBar } from '@/lib/access';
import { SECTION_LABELS, SECTION_OPTIONS, productSection } from '@/lib/sections';
import { batchValue, batchesByProduct, priceSpread } from '@/lib/batches';
import { isPortion, portionCost, portionLabel, portionsLeft, stockItems, wholeItemChoices } from '@/lib/portions';

interface Draft {
  name: string; category: string; barcode: string; base_unit: string; bulk_unit: string; units_per_bulk: number;
  cost: number; price: number; low_stock: number; qty: number; expiry_date: string; preferred_supplier_id: string; section: Section;
  /** Portions (migration 013): the whole item it is sold from, and how many one whole item makes. */
  portion_of: string; per_parent: number;
}
const emptyDraft: Draft = { name: '', category: '', barcode: '', base_unit: 'Piece', bulk_unit: 'Carton', units_per_bulk: 1, cost: 0, price: 0, low_stock: 5, qty: 0, expiry_date: '', preferred_supplier_id: '', section: 'both', portion_of: '', per_parent: 4 };
const toDraft = (p: Product): Draft => ({
  name: p.name, category: p.category || '', barcode: p.barcode || '', base_unit: baseUnit(p), bulk_unit: bulkUnit(p), units_per_bulk: unitsPerBulk(p),
  cost: Number(p.cost || 0), price: Number(p.price || 0), low_stock: Number(p.low_stock || 0), qty: Number(p.qty || 0),
  expiry_date: p.expiry_date || '', preferred_supplier_id: p.preferred_supplier_id || '', section: productSection(p),
  portion_of: p.portion_of || '', per_parent: Number(p.portions_per_parent || 4)
});

/** A new product as kivu_create_products() takes it (supabase/migrations/004). */
interface NewProduct {
  name: string; price: number; cost: number; low_stock: number; category: string | null; barcode: string | null;
  base_unit: string; bulk_unit: string; units_per_bulk: number; expiry_date: string | null; preferred_supplier_id: string | null; opening_qty: number;
  /** Shop & bar businesses (migration 011); older databases ignore it. */
  section?: Section;
}

/** Creates products at 0 in stock and records any opening stock as a stock movement, so stock
 *  never appears without a record. Returns how many opening quantities wait for approval. */
async function createProducts(shopId: string, list: NewProduct[], audit: (action: string, details: Record<string, unknown>) => Promise<void>): Promise<{ created: number; requested: number }> {
  try {
    const r = await rpc<{ created: number; opening_requested: number }>('kivu_create_products', { p_products: list });
    return { created: r.created, requested: r.opening_requested };
  } catch (err) {
    if (!isMissingFunction(err)) throw err;
  }
  // Before migration 004: insert at 0 in stock, then record the opening stock through the
  // same movement the Stock page uses.
  const rowsOut = list.map(({ opening_qty: _q, category: _c, section: _s, ...r }) => ({ ...r, shop_id: shopId, qty: 0 }));
  let res = await supabase.from('products').insert(rowsOut.map((r, i) => ({ ...r, category: list[i].category }))).select('id');
  // The category column is added by supabase/migrations/001; before that, save without it.
  if (res.error && /column/i.test(res.error.message)) res = await supabase.from('products').insert(rowsOut).select('id');
  if (res.error) throw new Error(res.error.message);
  const ids = (res.data ?? []) as { id: string }[];
  let requested = 0;
  for (let i = 0; i < list.length; i++) {
    if (!(list[i].opening_qty > 0) || !ids[i]) continue;
    const r = await rpc<string>('request_or_adjust_stock', { p_product_id: ids[i].id, p_qty_delta: Math.round(list[i].opening_qty), p_reason: 'Opening stock' });
    if (r !== 'applied') requested++;
  }
  await audit(list.length === 1 ? 'created product' : 'imported products', list.length === 1 ? { name: list[0].name, opening_qty: list[0].opening_qty } : { rows: list.length });
  return { created: list.length, requested };
}

const openingNote = (requested: number) => (requested ? ` · opening stock sent for approval${requested > 1 ? ` (${requested})` : ''}` : '');

export default function Products() {
  const { shop, session, profile, can, hasFeature } = useShop();
  const products = useProducts();
  const suppliers = useSuppliers(hasFeature('suppliers') && can('manage_suppliers'));
  const canEdit = can('manage_products');
  const seeMoney = can('see_money');
  // Stock bought at different prices (migration 014): the batches still holding stock, by product.
  const batches = useStockBatches(seeMoney);
  const batchMap = useMemo(() => batchesByProduct(batches.data ?? []), [batches.data]);
  const audit = (action: string, details: Record<string, unknown>) => writeAudit(shop.id, session.user.id, profile.full_name || 'Owner', action, 'product', details);

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [status, setStatus] = useState<'all' | 'low' | 'out'>('all');
  const hybrid = isShopBar(shop.business_type);
  const [sectionFilter, setSectionFilter] = useState<Section | 'all'>('all');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [importOpen, setImportOpen] = useState(false);
  const [bulkSection, setBulkSection] = useState<Section | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const list = products.data ?? [];
  const categories = useMemo(() => ['All', ...[...new Set(list.map(p => p.category).filter(Boolean) as string[])].sort()], [list]);
  const filtered = list.filter(p => {
    const q = search.trim().toLowerCase();
    if (category !== 'All' && p.category !== category) return false;
    if (hybrid && sectionFilter !== 'all' && productSection(p) !== sectionFilter) return false;
    if (status !== 'all' && stockStatus(p) !== status && !(status === 'low' && stockStatus(p) === 'out')) return false;
    return !q || p.name.toLowerCase().includes(q) || (p.barcode || '').includes(q) || (p.category || '').toLowerCase().includes(q);
  });
  // Portions show the stock of their whole item, so they are left out of the totals.
  const own = stockItems(list);
  const value = own.reduce((a, p) => a + Math.max(0, Number(p.qty)) * Number(p.cost || 0), 0);
  const lowCount = own.filter(p => stockStatus(p) === 'low').length;
  const outCount = own.filter(p => stockStatus(p) === 'out').length;
  const byId = useMemo(() => new Map(list.map(p => [p.id, p])), [list]);
  const portionCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of list) if (p.portion_of) m.set(p.portion_of, (m.get(p.portion_of) ?? 0) + 1);
    return m;
  }, [list]);

  const save = useAction(async ({ d, product }: { d: Draft; product: Product | null }) => {
    if (!d.name.trim()) throw new Error('Enter a product name.');
    if (d.price <= 0) throw new Error('Enter a selling price.');
    if (d.portion_of && !(d.per_parent > 0)) throw new Error('Say how many portions one whole item makes.');
    const extras = { category: d.category.trim() || null };
    if (!product) {
      const { requested } = await createProducts(shop.id, [{
        name: d.name.trim(), price: d.price, cost: d.cost, low_stock: d.low_stock, category: extras.category, barcode: d.barcode.trim() || null,
        base_unit: d.base_unit.trim() || 'Piece', bulk_unit: d.bulk_unit.trim() || 'Carton', units_per_bulk: Math.max(1, d.units_per_bulk),
        expiry_date: d.expiry_date || null, preferred_supplier_id: d.preferred_supplier_id || null, opening_qty: d.portion_of ? 0 : Math.max(0, Math.round(d.qty)),
        ...(hybrid ? { section: d.section } : {})
      }], audit);
      if (d.portion_of) {
        const { data } = await supabase.from('products').select('id').eq('shop_id', shop.id).eq('name', d.name.trim()).order('created_at', { ascending: false }).limit(1);
        const id = (data as { id: string }[] | null)?.[0]?.id;
        if (!id) throw new Error('The product was added, but could not be found to set it as a portion. Edit it to finish.');
        await rpc('kivu_set_portion', { p_product_id: id, p_parent_id: d.portion_of, p_per_parent: d.per_parent });
        return `Portion added: ${portionLabel({ portions_per_parent: d.per_parent }, byId.get(d.portion_of))}`;
      }
      return `Product added${openingNote(requested)}`;
    }
    await rpc('update_product_details_v44', {
      p_product_id: product.id, p_name: d.name.trim(), p_price: d.price, p_low_stock: d.low_stock, p_preferred_supplier_id: d.preferred_supplier_id || null,
      p_cost: d.cost, p_base_unit: d.base_unit.trim() || 'Piece', p_bulk_unit: d.bulk_unit.trim() || 'Carton', p_units_per_bulk: Math.max(1, d.units_per_bulk),
      p_expiry_date: d.expiry_date || null, p_expiry_reminder_days: product.expiry_reminder_days ?? 14
    });
    if ((d.barcode.trim() || null) !== (product.barcode || null)) await rpc('update_product_barcode', { p_product_id: product.id, p_barcode: d.barcode.trim() || null });
    await supabase.from('products').update(extras).eq('id', product.id);
    if (hybrid && d.section !== productSection(product)) await rpc('kivu_set_product_section', { p_product_ids: [product.id], p_section: d.section });
    if ((d.portion_of || null) !== (product.portion_of || null) || (d.portion_of && d.per_parent !== Number(product.portions_per_parent))) {
      await rpc('kivu_set_portion', { p_product_id: product.id, p_parent_id: d.portion_of || null, p_per_parent: d.portion_of ? d.per_parent : null });
    }
    return 'Product updated';
  }, { invalidate: ['products', 'stock_adjustments', 'approval_requests'], success: r => r });

  const importer = useAction(async (file: File) => {
    const rowsIn = parseCsv(await file.text());
    if (!rowsIn.length) throw new Error('No rows found. The first line must be a header: name,price,cost,qty,category,barcode,low_stock');
    if (rowsIn.length > 2000) throw new Error('Import at most 2,000 products at a time.');
    const payload: NewProduct[] = rowsIn.filter(r => r.name).map(r => ({
      name: r.name, price: Math.round(Number(r.price || 0)), cost: Math.round(Number(r.cost || 0)), low_stock: Number(r.low_stock || r.low || 0),
      category: r.category?.trim() || null, barcode: r.barcode || null, base_unit: r.base_unit || 'Piece', bulk_unit: r.bulk_unit || 'Carton',
      units_per_bulk: Math.max(1, Number(r.units_per_bulk || 1)), expiry_date: /^\d{4}-\d{2}-\d{2}$/.test(r.expiry_date || '') ? r.expiry_date : null,
      preferred_supplier_id: null, opening_qty: Math.max(0, Math.round(Number(r.qty || 0))),
      ...(hybrid ? { section: (['shop', 'bar'].includes((r.section || '').trim().toLowerCase()) ? r.section.trim().toLowerCase() : 'both') as Section } : {})
    }));
    if (!payload.length) throw new Error('No row has a "name" value.');
    const bad = payload.find(r => !(r.price > 0));
    if (bad) throw new Error(`"${bad.name}" has no selling price. Every row needs a price above 0.`);
    const { created, requested } = await createProducts(shop.id, payload, audit);
    return `${created} products imported${openingNote(requested)}`;
  }, { invalidate: ['products', 'stock_adjustments', 'approval_requests'], success: r => r });

  // Shop & bar: put every product currently shown (after search and filters) in one section.
  const moveShown = useAction(async (section: Section) => {
    const ids = filtered.filter(p => productSection(p) !== section).map(p => p.id);
    if (!ids.length) return 'Nothing to change';
    const n = await rpc<number>('kivu_set_product_section', { p_product_ids: ids, p_section: section });
    return `${n} product${n === 1 ? '' : 's'} moved to ${section === 'both' ? 'both sections' : `the ${SECTION_LABELS[section]} section`}`;
  }, { invalidate: ['products'], success: r => r });

  function openEditor(p: Product | 'new') {
    setDraft(p === 'new' ? emptyDraft : toDraft(p));
    setEditing(p);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate({ d: draft, product: editing === 'new' ? null : editing }, { onSuccess: () => setEditing(null) });
  }

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft(d => ({ ...d, [k]: v }));
  const editingBatches = editing && editing !== 'new' && !isPortion(editing) ? batchMap.get(editing.id) ?? [] : [];

  return (
    <>
      <PageHeader
        title="Products"
        description="Your catalogue, prices and current stock."
        actions={canEdit && <>
          <Button icon={<Upload />} onClick={() => setImportOpen(true)}>Import CSV</Button>
          <Button variant="primary" icon={<Plus />} onClick={() => openEditor('new')}>Add product</Button>
        </>}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Products" value={list.length} />
        {seeMoney && <Stat label="Stock value (cost)" value={money(value)} />}
        <Stat label="Low stock" value={lowCount} tone={lowCount ? 'warn' : 'default'} />
        <Stat label="Out of stock" value={outCount} tone={outCount ? 'bad' : 'default'} />
      </div>

      <Card bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-4">
          <SearchInput value={search} onChange={setSearch} placeholder="Name, barcode or category" className="min-w-0 flex-1 basis-56" />
          {categories.length > 2 && (
            <Select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)} className="w-auto">
              {categories.map(c => <option key={c} value={c}>{c === 'All' ? 'All categories' : c}</option>)}
            </Select>
          )}
          {hybrid && (
            <Select aria-label="Section" value={sectionFilter} onChange={e => setSectionFilter(e.target.value as Section | 'all')} className="w-auto">
              <option value="all">All sections</option><option value="shop">Shop only</option><option value="bar">Bar only</option><option value="both">Both</option>
            </Select>
          )}
          {hybrid && canEdit && filtered.length > 0 && <Button size="sm" onClick={() => setBulkSection('both')}>Set section ({filtered.length})</Button>}
          <Segmented label="Stock status" value={status} onChange={setStatus} options={[{ value: 'all', label: 'All' }, { value: 'low', label: 'Low' }, { value: 'out', label: 'Out' }]} />
        </div>
        {products.isLoading ? <Spinner /> : !filtered.length ? (
          <EmptyState icon={<Package />} title={list.length ? 'No product matches' : 'No products yet'} description={list.length ? 'Try another search or filter.' : 'Add your first product to start selling.'}
            action={!list.length && canEdit && <Button variant="primary" icon={<Plus />} onClick={() => openEditor('new')}>Add product</Button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead><tr>
                <th className="th">Product</th><th className="th">Category</th><th className="th text-right">In stock</th>
                {seeMoney && <th className="th text-right">Cost</th>}<th className="th text-right">Price</th>{seeMoney && <th className="th text-right">Margin</th>}<th className="th" />
              </tr></thead>
              <tbody>
                {filtered.map(p => {
                  const st = stockStatus(p);
                  const margin = Number(p.price) - Number(p.cost || 0);
                  const spread = priceSpread(batchMap.get(p.id) ?? []);
                  return (
                    <tr key={p.id} className="hover:bg-zinc-50/70">
                      <td className="td">
                        <p className="font-medium">{p.name}{hybrid && <Badge tone={productSection(p) === 'bar' ? 'info' : 'neutral'} className="ml-2 align-middle">{productSection(p) === 'both' ? 'Shop & bar' : SECTION_LABELS[productSection(p)]}</Badge>}</p>
                        {isPortion(p) && <p className="text-xs font-medium text-brand-700">Portion · {portionLabel(p, byId.get(p.portion_of!))}</p>}
                        {portionCount.get(p.id) ? <p className="text-xs font-medium text-brand-700">Sold whole and in {portionCount.get(p.id)} portion{portionCount.get(p.id) === 1 ? '' : 's'}</p> : null}
                        <p className="text-xs text-zinc-500">{p.barcode ? <span className="font-mono">{p.barcode}</span> : 'No barcode'}{p.expiry_date ? ` · Expires ${formatDate(p.expiry_date)}` : ''}</p>
                      </td>
                      <td className="td text-zinc-600">{p.category || '—'}</td>
                      <td className="td text-right">
                        {isPortion(p)
                          ? <><Badge tone={portionsLeft(p) <= 0 ? 'bad' : 'neutral'}>{portionsLeft(p)} left</Badge><p className="mt-0.5 text-xs text-zinc-500">from {byId.get(p.portion_of!)?.name ?? 'whole item'}</p></>
                          : <Badge tone={st === 'out' ? 'bad' : st === 'low' ? 'warn' : 'good'}>{+Number(p.qty).toFixed(2)} {baseUnit(p).toLowerCase()}</Badge>}
                        {!isPortion(p) && unitsPerBulk(p) > 1 && <p className="mt-0.5 text-xs text-zinc-500 tabular">{(Number(p.qty) / unitsPerBulk(p)).toFixed(1)} {bulkUnit(p).toLowerCase()}</p>}
                      </td>
                      {seeMoney && <td className="td text-right tabular text-zinc-600">{money(p.cost)}{spread.count > 1 && <p className="text-xs text-zinc-500" title="Bought at different prices; the oldest stock sells first">{spread.count} prices · {formatAmount(spread.min)}–{money(spread.max)}</p>}</td>}
                      <td className="td text-right font-medium tabular">{money(p.price)}</td>
                      {seeMoney && <td className="td text-right tabular"><span className={margin < 0 ? 'text-red-600' : 'text-zinc-600'}>{money(margin)}</span></td>}
                      <td className="td text-right">{canEdit && <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => openEditor(p)} aria-label={`Edit ${p.name}`}>Edit</Button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add product' : 'Edit product'}
        size="lg"
        footer={<><Button onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" type="submit" form="product-form" loading={save.isPending}>{editing === 'new' ? 'Add product' : 'Save changes'}</Button></>}
      >
        <form id="product-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" className="sm:col-span-2"><Input value={draft.name} onChange={e => set('name', e.target.value)} required autoFocus /></Field>
          {hybrid && (
            <Field label="Section" className="sm:col-span-2" hint={SECTION_OPTIONS.find(o => o.value === draft.section)?.hint}>
              <Segmented label="Section" value={draft.section} onChange={v => set('section', v)} options={SECTION_OPTIONS.map(o => ({ value: o.value, label: o.label }))} />
            </Field>
          )}
          <Field label="Category"><Input value={draft.category} onChange={e => set('category', e.target.value)} placeholder="e.g. Drinks" list="product-categories" /></Field>
          <datalist id="product-categories">{categories.filter(c => c !== 'All').map(c => <option key={c} value={c} />)}</datalist>
          <Field label="Barcode">
            <div className="flex gap-2"><Input value={draft.barcode} onChange={e => set('barcode', e.target.value)} placeholder="Scan or type" className="font-mono" /><BarcodeScannerButton onScan={code => set('barcode', code)} label="" /></div>
          </Field>
          <Field label="Selling price (per base unit)"><MoneyInput value={draft.price} onChange={v => set('price', v)} /></Field>
          {draft.portion_of
            ? <Field label="Cost price" hint={`Follows ${byId.get(draft.portion_of)?.name ?? 'the whole item'}: its cost ÷ ${draft.per_parent}.`}><Input value={money(portionCost(byId.get(draft.portion_of), draft.per_parent))} readOnly disabled /></Field>
            : editingBatches.length
              ? <Field label="Cost price (average)" hint="Average of the stock left below. Each delivery keeps its own price; a new price comes in when you receive stock."><Input value={money(Number(editing && editing !== 'new' ? editing.cost : draft.cost))} readOnly disabled /></Field>
              : <Field label="Cost price (per base unit)" hint="Used for profit and stock value."><MoneyInput value={draft.cost} onChange={v => set('cost', v)} /></Field>}
          <Field label="Base unit" hint="How you sell one item."><Input value={draft.base_unit} onChange={e => set('base_unit', e.target.value)} placeholder="Piece, Bottle, Kg" /></Field>
          <Field label="Bulk unit" hint="How you buy in bulk."><Input value={draft.bulk_unit} onChange={e => set('bulk_unit', e.target.value)} placeholder="Carton, Crate" /></Field>
          <Field label="Base units per bulk unit"><Input type="number" min={1} value={draft.units_per_bulk} onChange={e => set('units_per_bulk', Math.max(1, Math.floor(Number(e.target.value) || 1)))} /></Field>
          <Field label="Low-stock alert at" hint="In base units."><Input type="number" min={0} value={draft.low_stock} onChange={e => set('low_stock', Math.max(0, Number(e.target.value) || 0))} /></Field>
          <Field label="Expiry date"><Input type="date" value={draft.expiry_date} onChange={e => set('expiry_date', e.target.value)} /></Field>
          {editing === 'new' && !draft.portion_of && <Field label="Opening stock" hint="Units you already have. Recorded as an opening-stock movement; later changes go through Stock movements."><Input type="number" min={0} value={draft.qty} onChange={e => set('qty', Math.max(0, Number(e.target.value) || 0))} /></Field>}
          {editing !== 'new' && editing && !draft.portion_of && !isPortion(editing) && <Notice className="sm:col-span-2">Stock quantity ({Number(editing.qty)} {baseUnit(editing).toLowerCase()}) changes only through Stock movements, so every change is recorded.</Notice>}
          {editingBatches.length > 0 && !draft.portion_of && editing && editing !== 'new' && <BatchList batches={editingBatches} product={editing} suppliers={suppliers.data ?? []} />}
          <PortionFields draft={draft} set={set} choices={wholeItemChoices(list, editing === 'new' ? null : editing)} byId={byId}
            locked={editing !== 'new' && !!editing && !!portionCount.get(editing.id)} />
          {(suppliers.data?.length ?? 0) > 0 && !draft.portion_of && (
            <Field label="Preferred supplier">
              <Select value={draft.preferred_supplier_id} onChange={e => set('preferred_supplier_id', e.target.value)}>
                <option value="">None</option>
                {suppliers.data!.filter(s => s.active !== false).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
          )}
        </form>
      </Dialog>

      <Dialog open={bulkSection !== null} onClose={() => setBulkSection(null)} title="Set the section of these products"
        description={`The ${filtered.length} product${filtered.length === 1 ? '' : 's'} shown now (use search and the filters to choose them). Stock does not change.`}
        footer={<><Button onClick={() => setBulkSection(null)}>Cancel</Button><Button variant="primary" loading={moveShown.isPending} onClick={() => bulkSection && moveShown.mutate(bulkSection, { onSuccess: () => setBulkSection(null) })}>Apply to {filtered.length}</Button></>}>
        {bulkSection && (
          <Field label="Section" hint={SECTION_OPTIONS.find(o => o.value === bulkSection)?.hint}>
            <Segmented label="Section" value={bulkSection} onChange={setBulkSection} options={SECTION_OPTIONS.map(o => ({ value: o.value, label: o.label }))} />
          </Field>
        )}
      </Dialog>

      <Dialog open={importOpen} onClose={() => setImportOpen(false)} title="Import products from CSV"
        footer={<><Button onClick={() => setImportOpen(false)}>Cancel</Button><Button variant="primary" loading={importer.isPending} onClick={() => fileRef.current?.click()}>Choose CSV file</Button></>}>
        <div className="space-y-3 text-sm text-zinc-600">
          <p>The first line must name the columns. Supported columns:</p>
          <p className="rounded-lg bg-zinc-100 p-3 font-mono text-xs">name,price,cost,qty,category,barcode,low_stock,base_unit,bulk_unit,units_per_bulk,expiry_date{hybrid && ',section'}</p>
          <p>Only <b>name</b> is required. Amounts are whole Rwandan Francs; dates are YYYY-MM-DD.{hybrid && <> <b>section</b> is shop, bar or both (empty means both).</>}</p>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importer.mutate(f, { onSuccess: () => setImportOpen(false) }); }} />
        </div>
      </Dialog>
    </>
  );
}

/** "Sold in pieces" (a portion): link this product to the whole item it is cut or poured from. */
function PortionFields({ draft, set, choices, byId, locked }: {
  draft: Draft; set: <K extends keyof Draft>(k: K, v: Draft[K]) => void; choices: Product[]; byId: Map<string, Product>; locked: boolean;
}) {
  const parent = draft.portion_of ? byId.get(draft.portion_of) : undefined;
  // Closed unless this product is already sold in pieces: most products never need it.
  const [open, setOpen] = useState(!!draft.portion_of);
  if (locked) return <Notice className="sm:col-span-2">Other products are sold in pieces from this one, so it holds the stock for them. Selling one of them takes its share off this product's stock.</Notice>;
  const shown = open || !!draft.portion_of;
  return (
    <div className="rounded-xl border border-zinc-200 sm:col-span-2">
      <button type="button" aria-expanded={shown} aria-controls="portion-fields" onClick={() => setOpen(o => !o)}
        disabled={!!draft.portion_of} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left disabled:cursor-default">
        <span>
          <span className="block text-sm font-medium">Sold in pieces <span className="font-normal text-zinc-500">(optional)</span></span>
          <span className="block text-xs text-zinc-500">Only for a piece of another product, like a chicken piece or a tot from a bottle.</span>
        </span>
        {!draft.portion_of && <ChevronDown className={`size-4 shrink-0 text-zinc-500 transition-transform ${shown ? 'rotate-180' : ''}`} aria-hidden />}
      </button>
      {shown && (
    <div id="portion-fields" className="grid gap-4 border-t border-zinc-100 p-4 sm:grid-cols-2">
      <Field label="Is this sold in pieces from another product?" hint="Example: a chicken piece from a whole chicken (1 chicken = 4 pieces), or a tot from a bottle (1 bottle = 20 tots).">
        <Select value={draft.portion_of} onChange={e => set('portion_of', e.target.value)}>
          <option value="">No, it has its own stock</option>
          {choices.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </Field>
      {draft.portion_of && (
        <Field label={`How many pieces does one ${parent?.name ?? 'whole item'} make?`} hint={`Selling one takes ${portionLabel({ portions_per_parent: draft.per_parent }, parent)} off its stock.`}>
          <Input type="number" min={1} step="any" value={draft.per_parent} onChange={e => set('per_parent', Math.max(0, Number(e.target.value) || 0))} />
        </Field>
      )}
      {draft.portion_of && parent && (
        <p className="text-[13px] text-zinc-600 sm:col-span-2">
          Stock stays on <b>{parent.name}</b> ({+Number(parent.qty).toFixed(2)} now = {Math.floor(Number(parent.qty) * (draft.per_parent || 0) + 1e-6)} of these).
          Deliveries and stock counts are recorded on {parent.name}.
        </p>
      )}
    </div>
      )}
    </div>
  );
}

/** The stock of one product by the price it was bought at, oldest (sold next) first. */
function BatchList({ batches, product, suppliers }: { batches: StockBatch[]; product: Product; suppliers: Supplier[] }) {
  const unit = baseUnit(product).toLowerCase();
  const supplierName = (id?: string | null) => suppliers.find(s => s.id === id)?.name;
  return (
    <div className="rounded-xl border border-zinc-200 sm:col-span-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-zinc-100 px-4 py-3">
        <p className="text-sm font-medium">Stock by price</p>
        <p className="text-xs text-zinc-500 tabular">{batches.length} batch{batches.length === 1 ? '' : 'es'} · {money(batchValue(batches))} at cost</p>
      </div>
      <ul className="divide-y divide-zinc-100">
        {batches.map((b, i) => (
          <li key={b.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
            <div className="min-w-0">
              <p className="font-medium">
                {formatDate(b.received_at)} · {b.source}{supplierName(b.supplier_id) ? ` · ${supplierName(b.supplier_id)}` : ''}
                {i === 0 && <Badge tone="info" className="ml-2 align-middle">Sells next</Badge>}
              </p>
              {b.expiry_date && <p className="text-xs text-zinc-500">Expires {formatDate(b.expiry_date)}</p>}
            </div>
            <p className="tabular text-zinc-700">
              {+Number(b.qty_left).toFixed(2)} of {+Number(b.qty_in).toFixed(2)} {unit} left × <b>{money(Math.round(Number(b.unit_cost)))}</b>
            </p>
          </li>
        ))}
      </ul>
      <p className="border-t border-zinc-100 px-4 py-2.5 text-xs text-zinc-500">Sales take the oldest stock first, so each sale's cost is what that stock really cost. Voids and refunds go back into the batch they came from.</p>
    </div>
  );
}

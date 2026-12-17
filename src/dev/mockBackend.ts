/* DEVELOPMENT ONLY — never included in production builds (loaded behind import.meta.env.DEV).
   Answers Supabase requests with sample data so every page and role can be tested locally
   without touching a real database. Open the dev server with ?mock (optionally
   &role=cashier|manager|stock_clerk|waiter|kitchen, &type=bar, and &shift=none for a user with no open shift,
   &db=old for a database without migration 004). */
import { SUPABASE_URL } from '@/config';
import { averageCost, putBack, takeOldestFirst } from '@/lib/batches';
import { planFor, planTotal } from '@/lib/access';
import { shiftTotals } from '@/lib/shifts';
import type { CreditPayment, Expense, HospitalityPayment, Sale, SalePayment, SaleReturn, Shift } from '@/lib/types';

const params = new URLSearchParams(location.search);
const role = params.get('role') || 'owner';
const businessType = params.get('type') || 'retail';
const oldDb = params.get('db') === 'old';
// &plan=basic or &plan=one_time shows a shop still on a retired plan.
const mockPlan = params.get('plan') || 'control';
// &admin=1 signs in as Platinum Tech (platform admin) too.
const mockAdmin = params.get('admin') === '1';
/** &sub=expired (month and grace over), trial-over (free trial ended) or grace (payment late). */
const mockSub = params.get('sub');
/** &type=shop_bar: Shop & bar business (migration 011). &section=shop|bar limits the signed-in staff member to one section. */
const mockSection = params.get('section');
const shopBar = businessType === 'shop_bar';
/** The x-kivu-section header of the request being answered. */
let reqSection: string | null = null;
const need004 = new Set(['record_sale_cart_v61', 'kivu_open_shift', 'kivu_create_products', 'kivu_record_sale_return', 'update_shop_momo_codes', 'kivu_submit_manual_payment', 'duka_pending_manual_payments', 'duka_review_manual_payment', 'duka_set_pay_settings']);
const now = Date.now(), H = 3_600_000, D = 24 * H;
const iso = (ms: number) => new Date(ms).toISOString();
const uid = 'u-owner';
const shopId = 'shop-demo';

const P = (id: string, name: string, category: string, qty: number, cost: number, price: number, low: number, extra: Record<string, unknown> = {}) =>
  ({ id, shop_id: shopId, name, category, qty, cost, price, low_stock: low, base_unit: 'Piece', bulk_unit: 'Crate', units_per_bulk: 12, barcode: `6001${id.slice(-3)}`, ...extra });

const db: Record<string, Record<string, unknown>[]> = {
  shops: [{ id: shopId, name: 'Demo Mini Market', plan: mockPlan, ...(mockSub === 'expired' ? { subscription_status: 'active', current_period_end: iso(now - 10 * D), grace_ends_at: iso(now - 7 * D) }
    : mockSub === 'trial-over' ? { subscription_status: 'trial', trial_ends_at: iso(now - 2 * D) }
    : mockSub === 'grace' ? { subscription_status: 'active', current_period_end: iso(now - 1 * D), grace_ends_at: iso(now + 2 * D) }
    : { subscription_status: 'active', current_period_end: mockPlan === 'one_time' ? null : iso(now + 20 * D) }), business_type: businessType, phone: '+250788000001', receipt_footer: 'Murakoze!', tax_rate: 18, tax_label: 'VAT', tax_number: '100200300', ...(oldDb ? {} : { momo_merchant_code: '051810', bar_momo_merchant_code: businessType === 'shop_bar' ? '051811' : null }) }],
  profiles: [{ id: uid, shop_id: shopId, role, full_name: role === 'owner' ? 'Aline Uwase' : `Demo ${role}` }],
  employees: [
    // The real employees.role column stores labels like 'Cashier' and 'Stock Clerk'.
    { id: 'e1', shop_id: shopId, user_id: 'u-cash', name: 'Eric Cashier', phone: '+250788555666', role: 'Cashier', active: true },
    { id: 'e2', shop_id: shopId, user_id: 'u-mgr', name: 'Grace Manager', phone: '+250788777888', role: 'Manager', active: true },
    { id: 'e4', shop_id: shopId, user_id: 'u-clerk', name: 'Jean Stock', phone: '+250788444333', role: 'Stock Clerk', active: false },
    // The signed-in demo user (staff roles must have an active employee row to sign in).
    { id: 'e3', shop_id: shopId, user_id: uid, name: 'Demo user', phone: '+250788111000', role: ({ manager: 'Manager', cashier: 'Cashier', stock_clerk: 'Stock Clerk', waiter: 'Waiter', kitchen: 'Kitchen' } as Record<string, string>)[role] ?? 'Owner', active: true, section: mockSection === 'shop' || mockSection === 'bar' ? mockSection : 'both' }
  ],
  staff_invites: [{ id: 'i1', shop_id: shopId, employee_name: 'New Hire', phone: '+250788123123', role: 'cashier', code: 'KV7M9X', expires_at: iso(now + 10 * D), created_at: iso(now - D) }],
  products: [
    P('p-001', 'Primus 72cl', 'Drinks', 140, 700, 1000, 48), P('p-002', 'Mutzig 50cl', 'Drinks', 12, 800, 1200, 24),
    P('p-003', 'Inyange Water 1L', 'Drinks', 0, 350, 600, 20), P('p-004', 'Rice 5kg', 'Groceries', 34, 6000, 7500, 10, { units_per_bulk: 1 }),
    P('p-005', 'Sugar 1kg', 'Groceries', 8, 1300, 1600, 10, { units_per_bulk: 1 }), P('p-006', 'Brochette', 'Kitchen', 60, 600, 1500, 15, { units_per_bulk: 1 }),
    P('p-007', 'Chips portion', 'Kitchen', 45, 400, 1000, 10, { units_per_bulk: 1 }), P('p-008', 'Fanta 30cl', 'Drinks', 96, 350, 600, 24)
  ],
  sales: [], expenses: [
    { id: 'x1', shop_id: shopId, description: 'Electricity token', amount: 15000, category: 'Utilities', created_at: iso(now - 2 * H), user_id: uid },
    { id: 'x2', shop_id: shopId, description: 'Transport', amount: 4000, category: 'Transport', created_at: iso(now - D), user_id: uid }
  ],
  stock_purchases: [{ id: 'sp1', shop_id: shopId, product_id: 'p-001', qty: 48, total_cost: 33600, created_at: iso(now - 3 * D), user_name: 'Aline Uwase' }],
  stock_adjustments: [{ id: 'sa1', shop_id: shopId, product_id: 'p-005', product_name: 'Sugar 1kg', qty_before: 10, qty_delta: -2, qty_after: 8, reason: 'Damaged: bag torn', created_at: iso(now - 2 * D), requested_by_name: 'Jean Stock', applied_by_name: 'Aline Uwase' }],
  approval_requests: [
    { id: 'ar1', shop_id: shopId, request_type: 'sale_void', entity_id: 's-0-1', status: 'pending', reason: 'Wrong item scanned', payload: { product: 'Mutzig 50cl', receipt_no: 'KV-1002', amount: 2400 }, requested_by_name: 'Eric Cashier', created_at: iso(now - H) },
    { id: 'ar2', shop_id: shopId, request_type: 'stock_adjustment', entity_id: 'p-002', status: 'pending', reason: 'Stock count correction: 2 missing', payload: { product: 'Mutzig 50cl', qty_delta: -2, qty_before: 12 }, requested_by_name: 'Jean Stock', created_at: iso(now - 3 * H) }
  ],
  suppliers: [{ id: 'su1', shop_id: shopId, name: 'Bralirwa Depot', phone: '+250788000111', address: 'Kicukiro', active: true }],
  supplier_purchases: [{ id: 'pu1', shop_id: shopId, supplier_id: 'su1', total_amount: 168000, paid_amount: 100000, balance_due: 68000, invoice_no: 'INV-22', due_date: iso(now + 7 * D).slice(0, 10), created_at: iso(now - 4 * D) }],
  supplier_payments: [],
  shifts: [
    ...(params.get('shift') === 'none' ? [] : [{ id: 'sh1', shop_id: shopId, user_id: uid, employee_name: 'Demo user', opening_cash: 20000, status: 'open', opened_at: iso(now - 6 * H) }]),
    { id: 'sh0', shop_id: shopId, user_id: 'u-cash', employee_name: 'Eric Cashier', opening_cash: 15000, status: 'closed', opened_at: iso(now - 30 * H), closed_at: iso(now - 20 * H), actual_cash: 64000, expected_cash: 65000, difference: -1000, variance_reason: 'Change error' }
  ],
  audit_logs: [{ id: 'a1', shop_id: shopId, user_name: 'Aline Uwase', action: 'created product', entity: 'product', created_at: iso(now - 5 * H) }],
  app_devices: [{ id: 'd1', shop_id: shopId, device_key: 'other', device_label: 'Phone · Android', last_seen: iso(now - 2 * H) }],
  shop_feature_flags: [],
  hospitality_tables: [{ id: 't1', shop_id: shopId, name: 'Table 1', seats: 4, active: true }, { id: 't2', shop_id: shopId, name: 'Terrace', seats: 6, active: true }],
  hospitality_tabs: [{ id: 'tab1', shop_id: shopId, table_id: 't1', status: 'open', waiter_user_id: uid, waiter_name: 'Patrick', opened_at: iso(now - 2 * H) }],
  hospitality_tab_items: [
    { id: 'hi1', shop_id: shopId, tab_id: 'tab1', product_name: 'Brochette', qty: 2, unit_price: 1500, sent_at: iso(now - H), created_at: iso(now - H) },
    { id: 'hi2', shop_id: shopId, tab_id: 'tab1', product_name: 'Primus 72cl', qty: 3, unit_price: 1000, created_at: iso(now - H) }
  ],
  // Customer debts (migration 021): Jeanne owes from two credit sales and paid part back; Eric is paid up.
  customers: [
    { id: 'cu1', shop_id: shopId, name: 'Jeanne Mukamana', phone: '0788111222', active: true, created_at: iso(now - 9 * D) },
    { id: 'cu2', shop_id: shopId, name: 'Eric Habimana', phone: '0722333444', active: true, created_at: iso(now - 20 * D) }
  ],
  credits: [
    { id: 'cr1', shop_id: shopId, customer_id: 'cu1', customer: 'Jeanne Mukamana', amount: 12000, amount_paid: 5000, paid: false, receipt_no: 'KV-0901', note: 'Kivu sale KV-0901 (3 item(s))', created_by_name: 'Eric Cashier', created_at: iso(now - 8 * D) },
    { id: 'cr2', shop_id: shopId, customer_id: 'cu1', customer: 'Jeanne Mukamana', amount: 4500, amount_paid: 0, paid: false, receipt_no: 'KV-0950', note: 'Kivu sale KV-0950 (1 item(s))', created_by_name: 'Aline Uwase', created_at: iso(now - 2 * D) },
    { id: 'cr3', shop_id: shopId, customer_id: 'cu2', customer: 'Eric Habimana', amount: 7000, amount_paid: 7000, paid: true, paid_at: iso(now - 5 * D), receipt_no: 'KV-0870', created_by_name: 'Aline Uwase', created_at: iso(now - 15 * D) }
  ],
  credit_payments: [
    { id: 'cp1', shop_id: shopId, customer_id: 'cu2', customer: 'Eric Habimana', amount: 7000, method: 'Mobile Money', reference: '9876543210', shift_id: null, created_by_name: 'Aline Uwase', created_at: iso(now - 5 * D) },
    { id: 'cp2', shop_id: shopId, customer_id: 'cu1', customer: 'Jeanne Mukamana', amount: 5000, method: 'Cash', reference: null, shift_id: null, created_by_name: 'Eric Cashier', created_at: iso(now - 4 * D) }
  ],
  recipe_components: [], hospitality_wastage: [], hospitality_payments: [], sale_payments: [], sale_returns: [],
  feature_requests: [{ id: 'fr1', shop_id: shopId, created_by_name: 'Aline Uwase', kind: 'change', title: 'Show the bar MoMo number on receipts', details: 'Customers ask which number to pay.', status: 'planned', platform_reply: 'Yes, this is planned for the next update.', replied_at: iso(now - D), created_at: iso(now - 3 * D) }],
  // Kivu's own payment details (migration 016). &paycode=off: none saved yet; &paycode=number: an MTN number, no code.
  kivu_pay_settings: params.get('paycode') === 'off' ? [{ id: true }] : params.get('paycode') === 'number' ? [{ id: true, momo_number: '0788000000', momo_name: 'KIVU PLATINUM SOLUTIONS Ltd' }] : [{ id: true, momo_merchant_code: '123456', momo_name: 'KIVU PLATINUM SOLUTIONS Ltd', airtel_number: '0730000000', airtel_name: 'Kivu Platinum', bank_details: 'Bank of Kigali\nKIVU PLATINUM SOLUTIONS Ltd\n000-0000000-00' }],
  subscription_payments: [{ id: 'pay0', shop_id: shopId, plan: 'control', months: 1, amount: 10000, status: 'confirmed', payment_method: 'Mobile Money', provider: 'mtn_momo', covered_from: iso(now - 10 * D).slice(0, 10), covered_to: iso(now + 20 * D).slice(0, 10), created_at: iso(now - 10 * D) }]
};

// &pending=1: an owner has already sent a payment for Platinum Tech to confirm (migration 016).
if (params.get('pending')) db.subscription_payments.unshift({ id: 'pay-waiting', shop_id: shopId, plan: 'control', months: 3, amount: 30000, status: 'pending', payment_method: 'MTN MoMo', provider: 'manual', reference: 'MP20261209001', payer_phone: '0788000001', created_at: iso(now - H) });

// Shop & bar sample: groceries in the shop, beer and kitchen items at the bar, the rest in both.
const SAMPLE_SECTIONS: Record<string, string> = { 'p-004': 'shop', 'p-005': 'shop', 'p-001': 'bar', 'p-006': 'bar', 'p-007': 'bar' };
for (const p of db.products as { id: string; section?: string }[]) p.section = shopBar ? SAMPLE_SECTIONS[p.id] ?? 'both' : 'both';
const pays = ['Cash', 'Mobile Money', 'Cash', 'Bank', 'Split (Cash 1000, MoMo 800)'];
let receipt = 1000;
for (let d = 0; d < 14; d++) for (let k = 0; k < 3 + (d % 4); k++) {
  const p = db.products[(d + k) % db.products.length] as { id: string; name: string; price: number; cost: number };
  const qty = 1 + ((d + k) % 3);
  db.sales.push({ id: `s-${d}-${k}`, shop_id: shopId, receipt_no: `KV-${++receipt}`, product_id: p.id, product_name: p.name, qty, entered_qty: qty, sold_unit: 'Piece', total: qty * p.price, cost: qty * p.cost, discount: 0, payment: pays[(d + k) % pays.length], section: shopBar ? (SAMPLE_SECTIONS[p.id] ?? (k % 2 ? 'bar' : 'shop')) : null, status: d === 2 && k === 0 ? 'voided' : 'completed', void_reason: d === 2 && k === 0 ? 'Customer changed mind' : null, created_at: iso(now - d * D - k * 2 * H - 30 * 60_000), user_id: uid, employee_name: 'Aline Uwase', shift_id: d === 0 ? 'sh1' : null });
}

// Portions (migration 013): a whole chicken sold whole, by the half or by the leg. Added after the
// sample sales so those stay the same.
type MockProduct = { id: string; name: string; qty: number; cost: number; portion_of?: string | null; portions_per_parent?: number | null };
db.products.push(
  P('p-009', 'Whole chicken', 'Kitchen', 3, 4000, 12000, 2, { units_per_bulk: 1, base_unit: 'Chicken' }),
  P('p-010', 'Half chicken', 'Kitchen', 0, 0, 6500, 2, { units_per_bulk: 1, portion_of: 'p-009', portions_per_parent: 2 }),
  P('p-011', 'Chicken leg', 'Kitchen', 0, 0, 3500, 4, { units_per_bulk: 1, portion_of: 'p-009', portions_per_parent: 4 })
);
for (const p of db.products.slice(-3) as { section?: string }[]) p.section = shopBar ? 'bar' : 'both';
/** Same as the kivu_portion_stock / kivu_portion_follow triggers: portions show their whole item's stock × N. */
function syncPortions() {
  for (const p of db.products as MockProduct[]) {
    if (!p.portion_of) continue;
    const whole = db.products.find(x => x.id === p.portion_of) as MockProduct | undefined;
    p.qty = Math.round(Number(whole?.qty || 0) * Number(p.portions_per_parent) * 10000) / 10000;
    p.cost = Math.round(Number(whole?.cost || 0) / Number(p.portions_per_parent));
  }
}
// Stock batches (migration 014): every delivery keeps its price; stock is sold oldest batch first.
type MockBatch = { id: string; shop_id: string; product_id: string; seq: number; received_at: string; qty_in: number; qty_left: number; unit_cost: number; source: string; supplier_id?: string | null; purchase_id?: string | null; expiry_date?: string | null; created_by_name?: string | null };
let batchSeq = 0;
const stockBatches: MockBatch[] = [];
function addBatch(productId: string, qty: number, unitCost: number, source: string, extra: Partial<MockBatch> = {}) {
  stockBatches.push({ id: `b-${++batchSeq}`, shop_id: shopId, product_id: productId, seq: batchSeq, received_at: new Date().toISOString(), qty_in: qty, qty_left: qty, unit_cost: unitCost, source, created_by_name: 'Demo user', ...extra });
}
/**
 * A stock change, as the kivu_portion_stock and kivu_batch_move triggers do it: a portion's change lands
 * on its whole item, stock never goes below zero, stock out comes from the oldest batch and returns go back
 * into the batch they left. Returns what the stock taken out cost (the sale's cost).
 */
function moveStock(p: MockProduct | undefined, delta: number, delivery?: { cost: number; source: string } & Partial<MockBatch>) {
  if (!p) return 0;
  const item = p.portion_of ? db.products.find(x => x.id === p.portion_of) as MockProduct : p;
  const d = p.portion_of ? Math.trunc((delta / Number(p.portions_per_parent)) * 1e6) / 1e6 : delta;
  if (Number(item.qty) + d < 0) throw new Error(`Not enough stock for ${p.name}`);
  const mine = stockBatches.filter(b => b.product_id === item.id);
  let cost = 0;
  if (d < 0) cost = takeOldestFirst(mine, -d, Number(item.cost || 0));
  else if (delivery) { const { cost: c, source, ...extra } = delivery; addBatch(item.id, d, c, source, extra); }
  else { const rest = putBack(mine, d); if (rest > 0) addBatch(item.id, rest, Number(item.cost || 0), 'Stock added'); }
  item.qty = Number(item.qty) + d;
  const avg = averageCost(stockBatches.filter(b => b.product_id === item.id));
  if (avg !== null) item.cost = avg;
  syncPortions();
  return cost;
}
// Existing sample stock: Primus has an older batch and a newer, dearer delivery; everything else one batch.
for (const p of db.products as MockProduct[]) {
  if (p.portion_of || Number(p.qty) <= 0) continue;
  if (p.id === 'p-001') {
    addBatch(p.id, 92, 650, 'Stock before batches', { received_at: iso(now - 10 * D) });
    addBatch(p.id, 48, 700, 'Stock received', { received_at: iso(now - 3 * D), created_by_name: 'Aline Uwase' });
    p.cost = averageCost(stockBatches.filter(b => b.product_id === p.id)) ?? p.cost;
  } else addBatch(p.id, Number(p.qty), Number(p.cost || 0), 'Stock before batches', { received_at: iso(now - 10 * D) });
}
(db as Record<string, unknown>).stock_batches = stockBatches;
syncPortions();

export const mockCalls: { kind: string; name: string; body?: unknown }[] = [];
(window as unknown as { __mockCalls: typeof mockCalls; __mockDb: typeof db }).__mockCalls = mockCalls;
(window as unknown as { __mockDb: typeof db }).__mockDb = db;

const rpcAnswers: Record<string, (body: Record<string, unknown>) => unknown> = {
  is_duka_admin: () => mockAdmin,
  // Paying by code, same checks as supabase/migrations/016.
  kivu_submit_manual_payment: body => {
    if (role !== 'owner') throw new Error('Only the business owner can pay for the plan');
    const prices: Record<string, number> = { business: 5000, control: 10000, pro: 20000 };
    const months = Number(body.p_months);
    if (!prices[String(body.p_plan)]) throw new Error('Choose Kivu Business, Kivu Control or Kivu Pro.');
    if (![1, 3, 6, 12].includes(months)) throw new Error('Choose 1, 3, 6 or 12 months.');
    const ref = String(body.p_reference || '').replace(/\s/g, '').toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9./-]{4,39}$/.test(ref)) throw new Error('Enter the transaction ID from the payment message (5 to 40 letters or numbers).');
    if (db.subscription_payments.some(p => String(p.reference || '').toUpperCase() === ref && ['pending', 'confirmed'].includes(String(p.status)))) throw new Error('This transaction ID has already been sent. Each payment can be used once.');
    if (db.subscription_payments.some(p => p.provider === 'manual' && p.status === 'pending')) throw new Error('A payment is already waiting for confirmation. Wait for it to be confirmed or rejected.');
    const id = `pay-${Date.now()}`;
    // Migration 019: 6 and 12 months cost less.
    db.subscription_payments.unshift({ id, shop_id: shopId, plan: body.p_plan, months, amount: planTotal(planFor(String(body.p_plan)), months), status: 'pending', payment_method: body.p_method, provider: 'manual', reference: ref, payer_phone: body.p_payer_phone, created_at: new Date().toISOString() });
    return id;
  },
  duka_pending_manual_payments: () => {
    if (!mockAdmin) throw new Error('Billing permission required');
    return db.subscription_payments.filter(p => p.provider === 'manual' && p.status === 'pending').map(p => ({ ...p, shop_name: db.shops[0].name, shop_phone: db.shops[0].phone, requested_by_name: 'Aline Uwase' }));
  },
  duka_review_manual_payment: body => {
    if (!mockAdmin) throw new Error('Billing permission required');
    const pay = db.subscription_payments.find(p => p.id === body.p_payment_id && p.provider === 'manual');
    if (!pay) throw new Error('Payment not found');
    if (pay.status !== 'pending') throw new Error(`This payment was already ${pay.status}.`);
    if (!body.p_approve) {
      if (!String(body.p_reason || '').trim()) throw new Error('Give the reason, so the owner knows what to do.');
      Object.assign(pay, { status: 'rejected', failure_reason: String(body.p_reason).trim() });
      return { status: 'rejected' };
    }
    const end = new Date(Date.now() + Number(pay.months) * 30 * D);
    Object.assign(pay, { status: 'confirmed', covered_from: iso(Date.now()).slice(0, 10), covered_to: iso(end.getTime()).slice(0, 10) });
    Object.assign(db.shops[0], { plan: pay.plan, subscription_status: 'active', current_period_end: end.toISOString(), grace_ends_at: null });
    shopChanged();
    return { status: 'confirmed', plan: pay.plan };
  },
  duka_set_pay_settings: body => {
    if (!mockAdmin) throw new Error('Billing permission required');
    const code = String(body.p_momo_code || '').replace(/\D/g, '');
    if (code && !/^\d{4,12}$/.test(code)) throw new Error('The MoMo Pay merchant code must be 4 to 12 digits.');
    const momoNumber = String(body.p_momo_number || '').replace(/[^0-9+]/g, '');
    if (momoNumber && !/^\+?\d{9,15}$/.test(momoNumber)) throw new Error('Enter the MTN MoMo number as a phone number, e.g. 0788123456.');
    Object.assign(db.kivu_pay_settings[0], { momo_merchant_code: code || null, momo_number: momoNumber || null, momo_name: body.p_momo_name || null, airtel_number: String(body.p_airtel_number || '').replace(/[^0-9+]/g, '') || null, airtel_name: body.p_airtel_name || null, bank_details: body.p_bank_details || null });
    return null;
  },
  duka_admin_overview_v41: () => ({ total_shops: 1, active_shops: 1, inactive_shops: 0, estimated_mrr: 10000 }),
  duka_admin_shops_v41: () => db.shops.map(s => ({ id: s.id, name: s.name, plan: s.plan, subscription_status: s.subscription_status, district: 'Gasabo', province: 'Kigali' })),
  // Same checks as supabase/migrations/007.
  kivu_submit_feature_request: body => {
    if (role !== 'owner') throw new Error('Only the shop owner can ask for new features.');
    if (db.shops[0].plan !== 'pro') throw new Error('Asking for new features is part of Kivu Pro. Upgrade on the Plans page.');
    const id = `fr-${Date.now()}`;
    db.feature_requests.unshift({ id, shop_id: shopId, created_by_name: 'Aline Uwase', kind: body.p_kind === 'change' ? 'change' : 'new_feature', title: body.p_title, details: body.p_details, status: 'new', created_at: new Date().toISOString() });
    return id;
  },
  kivu_reply_feature_request: body => {
    if (!mockAdmin) throw new Error('Only Platinum Tech can reply to feature requests.');
    const r = db.feature_requests.find(x => x.id === body.p_id);
    if (r) Object.assign(r, { status: body.p_status, platform_reply: body.p_reply, replied_at: body.p_reply ? new Date().toISOString() : r.replied_at });
    return null;
  },
  // Migration 018: the owner saves name, phone and footer; the business type is locked after registration.
  update_shop_settings_v486: body => {
    if (role !== 'owner') throw new Error('Only the shop owner can change business settings');
    if (!String(body.p_name || '').trim()) throw new Error('Business name is required');
    const shop = db.shops[0];
    if (body.p_business_type != null && body.p_business_type !== (shop.business_type || 'retail')) throw new Error('The business type is fixed after registration. Contact Kivu support to change it.');
    Object.assign(shop, { name: String(body.p_name).trim(), phone: String(body.p_phone || '').trim() || null, receipt_footer: String(body.p_receipt_footer || '').trim() || null });
    shopChanged();
    return null;
  },
  duka_shop_support_view: body => {
    if (!mockAdmin) throw new Error('You do not have access to this shop');
    const shop = db.shops.find(s => s.id === body.p_shop_id);
    if (!shop) throw new Error('Shop not found');
    return { shop, sales_today: 0, transactions_today: 0, low_stock: 0, pending_approvals: 0, staff: db.employees.map(e => ({ name: e.name, role: e.role, active: e.active })), payments: db.subscription_payments, recent_audit: [] };
  },
  duka_set_business_type: body => {
    if (!mockAdmin) throw new Error('No access to this shop');
    const type = String(body.p_business_type || '');
    if (!['retail', 'bar', 'restaurant', 'bar_restaurant', 'shop_bar'].includes(type)) throw new Error('Invalid business type');
    if (!String(body.p_reason || '').trim()) throw new Error('Reason is required');
    const shop = db.shops.find(s => s.id === body.p_shop_id);
    if (!shop) throw new Error('Shop not found');
    Object.assign(shop, { business_type: type, bar_momo_merchant_code: type === 'shop_bar' ? shop.bar_momo_merchant_code : null });
    shopChanged();
    return null;
  },
  register_app_device: () => ({ revoked: false }),
  // Migration 015: digits only, 4–12; only a shop & bar business keeps a separate bar code.
  update_shop_momo_codes: body => {
    const clean = (v: unknown) => String(v ?? '').replace(/\D/g, '') || null;
    const code = clean(body.p_code), bar = clean(body.p_bar_code);
    for (const c of [code, bar]) if (c && !/^\d{4,12}$/.test(c)) throw new Error('The MoMo Pay merchant code must be 4 to 12 digits');
    Object.assign(db.shops[0], { momo_merchant_code: code, bar_momo_merchant_code: businessType === 'shop_bar' ? bar : null });
    return null;
  },
  // Same staff limits as supabase/migrations/008: active staff + unused invites.
  create_staff_invite: () => {
    const limit = ({ business: 1, control: 5 } as Record<string, number | undefined>)[String(db.shops[0].plan)];
    const used = db.employees.filter(e => e.active && String(e.role).toLowerCase() !== 'owner').length + (db.staff_invites ?? []).filter(i => !i.used_at).length;
    if (limit !== undefined && used >= limit) throw new Error(db.shops[0].plan === 'business' ? 'Kivu Business includes 1 staff account. Move to Kivu Control for up to 5, or Kivu Pro for unlimited staff.' : 'Kivu Control includes up to 5 staff accounts. Move to Kivu Pro for unlimited staff.');
    return 'NEW123';
  },
  request_or_void_sale: body => {
    if (role !== 'owner' && role !== 'manager') return 'requested';
    const sale = db.sales.find(s => s.id === body.p_sale_id) as Record<string, unknown> | undefined;
    if (sale && sale.status !== 'voided') {
      moveStock(db.products.find(x => x.id === sale.product_id) as MockProduct | undefined, Number(sale.qty));
      Object.assign(sale, { status: 'voided', void_reason: body.p_reason ?? null });
    }
    return 'voided';
  },
  receive_stock: body => {
    if (!['owner', 'manager', 'stock_clerk'].includes(role)) throw new Error('You do not have permission to receive stock');
    const p = db.products.find(x => x.id === body.p_product_id) as MockProduct | undefined;
    if (!p) throw new Error('Product not found');
    const qty = Number(body.p_qty), total = Number(body.p_total_cost);
    moveStock(p, qty, { cost: Math.round((total / qty) * 10000) / 10000, source: 'Stock received' });
    db.stock_purchases.unshift({ id: `sp-${Date.now()}`, shop_id: shopId, product_id: p.id, qty, total_cost: total, created_at: new Date().toISOString(), user_name: 'Demo user' });
    return null;
  },
  record_supplier_purchase_v44: body => {
    if (role !== 'owner' && role !== 'manager') throw new Error('Only an owner or manager can record supplier purchases');
    const items = body.p_items as { product_id: string; entered_qty: number; unit_mode?: string; entered_unit_cost: number; expiry_date?: string | null }[];
    const id = `pu-${Date.now()}`;
    let total = 0;
    for (const it of items) {
      const p = db.products.find(x => x.id === it.product_id) as (MockProduct & { units_per_bulk?: number }) | undefined;
      if (!p) continue;
      const per = it.unit_mode === 'bulk' ? Number(p.units_per_bulk || 1) : 1;
      const qty = Number(it.entered_qty) * per, line = Number(it.entered_qty) * Number(it.entered_unit_cost);
      total += line;
      moveStock(p, qty, { cost: Math.round((Number(it.entered_unit_cost) / per) * 10000) / 10000, source: 'Supplier purchase', supplier_id: String(body.p_supplier_id), purchase_id: id, expiry_date: it.expiry_date || null });
      db.stock_purchases.unshift({ id: `sp-${id}-${p.id}`, shop_id: shopId, product_id: p.id, qty, total_cost: line, created_at: new Date().toISOString(), user_name: 'Demo user' });
    }
    const paid = Number(body.p_amount_paid || 0);
    db.supplier_purchases.unshift({ id, shop_id: shopId, supplier_id: String(body.p_supplier_id), total_amount: total, paid_amount: paid, balance_due: total - paid, invoice_no: (body.p_invoice_no as string) || '', due_date: (body.p_due_date as string) || '', created_at: new Date().toISOString() });
    return { purchase_id: id, total, new_stock_total: items.length };
  },
  // Same rules as migration 022: requests (and approvals) only on Control and Pro.
  request_or_adjust_stock: body => {
    if (role !== 'owner' && role !== 'manager') {
      if (!['control', 'pro'].includes(String(db.shops[0].plan))) throw new Error('On Kivu Business only the owner or a manager can adjust stock');
      return 'requested';
    }
    const p = db.products.find(x => x.id === body.p_product_id) as (MockProduct & { name: string }) | undefined;
    if (p) {
      const before = Number(p.qty || 0), delta = Number(body.p_qty_delta || 0);
      moveStock(p, delta);
      db.stock_adjustments.unshift({ id: `sa-${Date.now()}`, shop_id: shopId, product_id: body.p_product_id, product_name: p.name, qty_before: before, qty_delta: delta, qty_after: p.qty, reason: body.p_reason, created_at: new Date().toISOString(), requested_by_name: 'Demo user', applied_by_name: 'Demo user' });
    }
    return 'applied';
  },
  hospitality_open_tab: body => {
    const id = `tab-${Date.now()}`;
    db.hospitality_tabs.unshift({ id, shop_id: shopId, table_id: body.p_table_id ?? null, label: body.p_label ?? null, status: 'open', waiter_user_id: uid, waiter_name: 'Demo user', opened_at: new Date().toISOString() });
    return id;
  },
  hospitality_add_item: body => {
    const p = db.products.find(x => x.id === body.p_product_id) as { name: string; price: number } | undefined;
    const id = `hi-${Date.now()}`;
    db.hospitality_tab_items.push({ id, shop_id: shopId, tab_id: body.p_tab_id, product_id: body.p_product_id, product_name: p?.name ?? 'Item', qty: Number(body.p_qty), unit_price: p?.price ?? 0, note: body.p_note ?? null, complimentary: !!body.p_complimentary, created_at: new Date().toISOString(), created_by_name: 'Demo user' });
    ordersChanged();
    return id;
  },
  // Same rules as migration 012.
  hospitality_send_tab: body => {
    const t = new Date().toISOString();
    for (const i of db.hospitality_tab_items) if (i.tab_id === body.p_tab_id && !i.sent_at) i.sent_at = t;
    ordersChanged();
    return null;
  },
  hospitality_mark_seen: body => {
    if (!['owner', 'manager', 'cashier', 'kitchen'].includes(role)) throw new Error('Only kitchen/bar prep, cashier, manager or owner can confirm orders');
    let n = 0;
    for (const i of db.hospitality_tab_items) if ((body.p_item_ids as string[]).includes(String(i.id)) && i.sent_at && !i.seen_at && !i.served_at) { Object.assign(i, { seen_at: new Date().toISOString(), seen_by_name: 'Demo user' }); n++; }
    ordersChanged();
    return n;
  },
  hospitality_mark_ready: body => {
    if (!['owner', 'manager', 'cashier', 'kitchen'].includes(role)) throw new Error('Only kitchen/bar prep, cashier, manager or owner can mark orders ready');
    let n = 0;
    const t = new Date().toISOString();
    for (const i of db.hospitality_tab_items) if ((body.p_item_ids as string[]).includes(String(i.id)) && i.sent_at && !i.ready_at && !i.served_at) { Object.assign(i, { ready_at: t, ready_by_name: 'Demo user', seen_at: i.seen_at ?? t, seen_by_name: i.seen_by_name ?? 'Demo user' }); n++; }
    ordersChanged();
    return n;
  },
  hospitality_mark_served: body => {
    const i = db.hospitality_tab_items.find(x => x.id === body.p_item_id);
    if (!i || !i.sent_at || i.served_at) throw new Error('Pending order item not found');
    Object.assign(i, { served_at: new Date().toISOString(), served_by_name: 'Demo user' });
    ordersChanged();
    return null;
  },
  record_sale_cart_v60: body => {
    const parts = body.p_payments as { method: string; amount: number }[];
    const no = String(rpcAnswers.record_sale_cart_v48({ ...body, p_payment: parts.length > 1 ? 'Split' : parts[0].method }));
    if (parts.length > 1) for (const p of parts) db.sale_payments.unshift({ id: `sp-${no}-${p.method}`, shop_id: shopId, receipt_no: no, method: p.method, amount: p.amount, shift_id: 'sh1', created_at: new Date().toISOString() });
    return no;
  },
  record_sale_cart_v61: body => {
    const parts = body.p_payments as { method: string; amount: number; reference?: string }[];
    const no = String(rpcAnswers.record_sale_cart_v60(body));
    const ref = parts.filter(p => p.reference).map(p => `${p.method === 'Bank' ? 'Bank' : 'MoMo'} ${p.reference}`).join(' · ') || null;
    for (const s of db.sales) if (s.receipt_no === no) s.payment_ref = ref;
    return no;
  },
  // Same rules as migration 024: cash and Mobile Money counted, a reason when either is off.
  close_shift_controlled: body => {
    const sh = db.shifts.find(x => x.id === body.p_shift_id) as Shift | undefined;
    if (!sh) throw new Error('Shift not found');
    if (sh.status !== 'open') throw new Error('Shift is already closed');
    const t = shiftTotals(sh, db.sales as unknown as Sale[], db.expenses as unknown as Expense[], db.hospitality_payments as unknown as HospitalityPayment[],
      db.sale_payments as unknown as SalePayment[], db.sale_returns as unknown as SaleReturn[], db.credit_payments as unknown as CreditPayment[]);
    const cash = Number(body.p_actual_cash), momo = body.p_actual_momo == null ? null : Number(body.p_actual_momo);
    const diff = cash - t.expected, mdiff = momo == null ? null : momo - (t.expectedMomo ?? 0);
    if ((diff !== 0 || (mdiff ?? 0) !== 0) && !String(body.p_variance_reason ?? '').trim()) throw new Error('A reason is required when the cash or Mobile Money counted does not match what was expected');
    Object.assign(sh, { status: 'closed', closed_at: new Date().toISOString(), expected_cash: t.expected, actual_cash: cash, difference: diff,
      expected_momo: t.expectedMomo ?? 0, actual_momo: momo, momo_difference: mdiff, variance_reason: String(body.p_variance_reason ?? '').trim() || null });
    return null;
  },
  kivu_open_shift: body => {
    const id = `sh-${Date.now()}`;
    db.shifts.unshift({ id, shop_id: shopId, user_id: uid, employee_name: 'Demo user', opening_cash: Number(body.p_opening_cash || 0), status: 'open', opened_at: new Date().toISOString() });
    return id;
  },
  kivu_create_products: body => {
    const list = body.p_products as Record<string, unknown>[];
    for (const p of list) {
      const id = `p-new-${Math.random().toString(16).slice(2, 8)}`;
      const qty = Number(p.opening_qty || 0);
      db.products.push({ ...p, id, shop_id: shopId, qty });
      if (qty > 0) db.stock_adjustments.unshift({ id: `sa-${id}`, shop_id: shopId, product_id: id, product_name: p.name, qty_before: 0, qty_delta: qty, qty_after: qty, reason: 'Opening stock', created_at: new Date().toISOString(), requested_by_name: 'Demo user', applied_by_name: 'Demo user' });
    }
    return { created: list.length, opening_applied: list.filter(p => Number(p.opening_qty) > 0).length, opening_requested: 0 };
  },
  kivu_record_sale_return: body => {
    const sale = db.sales.find(s => s.id === body.p_sale_id) as Record<string, number | string | null> | undefined;
    if (!sale) return null;
    const qty = Number(body.p_qty);
    const id = `ret-${Date.now()}`;
    db.sale_returns.unshift({
      id, shop_id: shopId, sale_id: sale.id, receipt_no: sale.receipt_no, product_id: sale.product_id, product_name: sale.product_name, qty,
      refund_amount: Math.round((Number(sale.total) * qty) / Number(sale.qty)), refund_method: body.p_refund_method, refund_reference: body.p_refund_reference,
      restocked: body.p_restock !== false, returned_cost: body.p_restock !== false ? Math.round((Number(sale.cost || 0) * qty) / Number(sale.qty)) : 0,
      reason: body.p_reason, shift_id: body.p_refund_method === 'Cash' ? (db.shifts.find(s => s.status === 'open' && s.user_id === uid)?.id ?? null) : null,
      created_by_name: 'Demo user', created_at: new Date().toISOString()
    });
    const p = db.products.find(x => x.id === sale.product_id) as MockProduct | undefined;
    if (p && body.p_restock !== false) moveStock(p, qty);
    return id;
  },
  // Customer debts (migration 021), same rules as the database.
  kivu_save_customer: body => {
    const name = String(body.p_name || '').trim();
    const phone = String(body.p_phone || '').trim() || null;
    if (name.length < 2) throw new Error("Enter the customer's name");
    const digits = (v: unknown) => String(v || '').replace(/\D/g, '').slice(-9);
    if (phone && digits(phone).length < 9) throw new Error('Enter a full phone number, or leave it empty');
    const found = db.customers.find(c => c.active !== false && (phone ? digits(c.phone) === digits(phone) : String(c.name).toLowerCase() === name.toLowerCase()));
    if (found) return found.id;
    const id = `cu-${Date.now()}`;
    db.customers.push({ id, shop_id: shopId, name, phone, active: true, created_at: new Date().toISOString() });
    return id;
  },
  kivu_set_customer_credit_limit: body => {
    if (role !== 'owner') throw new Error('Only the owner can set the maximum debt per customer');
    Object.assign(db.shops[0], { customer_credit_limit: body.p_limit ?? null });
    shopChanged();
    return null;
  },
  kivu_record_credit_payment: body => {
    const amount = Number(body.p_amount);
    const mine = db.credits.filter(c => !c.paid && (body.p_customer_id ? c.customer_id === body.p_customer_id : !c.customer_id && String(c.customer).toLowerCase() === String(body.p_customer_name).toLowerCase()))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const owed = mine.reduce((a, c) => a + Number(c.amount) - Number(c.amount_paid || 0), 0);
    const name = String(mine[0]?.customer ?? body.p_customer_name);
    if (!(amount > 0)) throw new Error('Enter the amount paid in whole Rwandan Francs');
    if (body.p_method !== 'Cash' && String(body.p_reference || '').trim().length < 4) throw new Error('Enter the transaction reference');
    const shift = db.shifts.find(s => s.status === 'open' && s.user_id === uid);
    if (body.p_method === 'Cash' && !shift) throw new Error('Open your cash shift first: cash paid back goes into your drawer');
    if (owed <= 0) throw new Error(`${name} owes nothing`);
    if (amount > owed) throw new Error(`${name} owes only ${owed} RWF`);
    let left = amount;
    for (const c of mine) {
      const take = Math.min(left, Number(c.amount) - Number(c.amount_paid || 0));
      if (take <= 0) continue;
      c.amount_paid = Number(c.amount_paid || 0) + take;
      if (Number(c.amount_paid) >= Number(c.amount)) Object.assign(c, { paid: true, paid_at: new Date().toISOString() });
      left -= take;
      if (left <= 0) break;
    }
    const id = `cp-${Date.now()}`;
    db.credit_payments.unshift({ id, shop_id: shopId, customer_id: body.p_customer_id ?? null, customer: name, amount, method: body.p_method, reference: body.p_reference ?? null, note: body.p_note ?? null, shift_id: shift?.id ?? null, created_by_name: 'Demo user', created_at: new Date().toISOString() });
    return id;
  },
  record_sale_cart_v48: body => {
    const no = `KV-${++receipt}`;
    // Credit sales: the kivu_credit_before_insert trigger's checks (migration 021), before anything changes.
    let debt: Record<string, unknown> | null = null;
    if (body.p_payment === 'Credit') {
      const cust = db.customers.find(c => c.id === body.p_customer_id);
      const name = String(body.p_customer_name || cust?.name || '').trim();
      if (!name) throw new Error('Choose the customer for a credit sale');
      const total = (body.p_items as { line_total: number }[]).reduce((a, it) => a + Number(it.line_total), 0) - Number(body.p_discount || 0);
      const owed = db.credits.filter(c => !c.paid && c.customer_id === body.p_customer_id).reduce((a, c) => a + Number(c.amount) - Number(c.amount_paid || 0), 0);
      const limit = db.shops[0].customer_credit_limit as number | null | undefined;
      if (limit != null && owed + total > limit) throw new Error(`${name} already owes ${owed} RWF. This shop allows at most ${limit} RWF per customer, so this credit sale of ${total} RWF is refused.`);
      debt = { id: `cr-${no}`, shop_id: shopId, customer_id: body.p_customer_id ?? null, customer: name, amount: total, amount_paid: 0, paid: false, receipt_no: no, created_by_name: 'Demo user', created_at: new Date().toISOString() };
    }
    const items = body.p_items as { product_id: string; entered_qty: number; line_total: number }[];
    // Same rule as the kivu_sale_section trigger (migration 011), checked before anything changes.
    const staff = String((db.employees.find(e => e.user_id === uid) as { section?: string } | undefined)?.section || 'both');
    const sectionFor = (p?: { section?: string }) => {
      if (!shopBar) return null;
      const ps = p?.section;
      return ps === 'shop' || ps === 'bar' ? ps : staff !== 'both' ? staff : reqSection === 'bar' || reqSection === 'shop' ? reqSection : 'shop';
    };
    for (const it of items) {
      const p = db.products.find(x => x.id === it.product_id) as { name: string; section?: string } | undefined;
      const sec = sectionFor(p);
      if (shopBar && staff !== 'both' && sec !== staff) throw new Error(`${p?.name ?? 'This item'} is sold in the ${sec === 'bar' ? 'Bar' : 'Shop'} section. You work in the ${staff === 'bar' ? 'Bar' : 'Shop'} section only.`);
    }
    for (const it of items) {
      const p = db.products.find(x => x.id === it.product_id) as { name: string; qty: number; cost?: number; section?: string } | undefined;
      const batchCost = moveStock(p as MockProduct | undefined, -it.entered_qty);
      db.sales.unshift({ id: `new-${no}-${it.product_id}`, shop_id: shopId, receipt_no: no, product_id: it.product_id, product_name: p?.name ?? 'Item', qty: it.entered_qty, entered_qty: it.entered_qty, total: it.line_total, cost: batchCost, payment: body.p_payment, customer: debt ? debt.customer : null, section: sectionFor(p), status: 'completed', created_at: new Date().toISOString(), employee_name: 'Demo user', user_id: uid, shift_id: 'sh1' });
    }
    if (debt) db.credits.unshift(debt);
    return no;
  },
  kivu_set_portion: body => {
    if (role !== 'owner' && role !== 'manager') throw new Error('Only the owner or a manager can set portions');
    const p = db.products.find(x => x.id === body.p_product_id) as MockProduct | undefined;
    if (!p) throw new Error('Product not found');
    if (!body.p_parent_id) { Object.assign(p, { portion_of: null, portions_per_parent: null, qty: 0 }); return null; }
    const parent = db.products.find(x => x.id === body.p_parent_id) as MockProduct | undefined;
    if (!parent) throw new Error('Whole item not found');
    if (parent.portion_of) throw new Error(`${parent.name} is itself a portion. Choose the whole item.`);
    if ((db.products as MockProduct[]).some(x => x.portion_of === p.id)) throw new Error(`${p.name} has portions of its own, so it cannot be a portion.`);
    if (!p.portion_of && Number(p.qty) !== 0) throw new Error(`${p.name} still has ${p.qty} in stock of its own. Bring its stock to 0 with a stock adjustment first, so nothing is counted twice.`);
    Object.assign(p, { portion_of: parent.id, portions_per_parent: Number(body.p_per_parent) });
    syncPortions();
    return null;
  },
  kivu_set_product_section: body => {
    let n = 0;
    for (const p of db.products as { id: string; section?: string }[]) if ((body.p_product_ids as string[]).includes(p.id) && p.section !== body.p_section) { p.section = String(body.p_section); n++; }
    return n;
  },
  kivu_set_staff_section: body => {
    const e = db.employees.find(x => x.id === body.p_employee_id) as { section?: string } | undefined;
    if (e) e.section = String(body.p_section);
    return null;
  }
};

/** Simulates the momo-pay Edge Function and MTN: a number ending in 0 (e.g. 0788123450) is declined, others are
 *  approved on the second status check (like MTN's sandbox test numbers). */
const momoChecks: Record<string, number> = {};
function momoPay(body: Record<string, unknown>): Response {
  mockCalls.push({ kind: 'function', name: 'momo-pay', body });
  // Same as kivu_plan_price() after migration 006: only Business, Control and Pro are sold.
  const prices: Record<string, number> = { business: 5000, control: 10000, pro: 20000 };
  // &pay=off simulates a project where no payment provider is set up yet.
  if (body.action === 'config') return json(params.get('pay') === 'off' ? { enabled: false, provider: null, networks: [] } : { enabled: true, provider: 'relworx', networks: ['MTN', 'Airtel'] });
  if (body.action === 'start') {
    const phone = String(body.phone || '').replace(/\D/g, '');
    if (phone.length < 9) return json({ error: 'Enter a valid MTN or Airtel number, for example 0788 123 456.' }, 400);
    if (!prices[String(body.plan)]) return json({ error: 'Choose a plan.' }, 400);
    const months = Number(body.months || 1);
    const id = `pay-${Date.now()}`;
    db.subscription_payments.unshift({ id, shop_id: shopId, plan: body.plan, months, amount: prices[String(body.plan)] * months, status: 'pending', payment_method: 'Mobile Money', provider: 'relworx', payer_phone: phone, created_at: new Date().toISOString() });
    return json({ id, amount: prices[String(body.plan)] * months, status: 'pending' });
  }
  const pay = db.subscription_payments.find(p => p.id === body.id);
  if (!pay) return json({ error: 'Payment not found.' }, 404);
  if (pay.status !== 'pending') return json({ status: pay.status, reason: pay.failure_reason });
  momoChecks[String(pay.id)] = (momoChecks[String(pay.id)] || 0) + 1;
  if (momoChecks[String(pay.id)] < 2) return json({ status: 'pending' });
  if (String(pay.payer_phone).endsWith('0')) {
    Object.assign(pay, { status: 'failed', failure_reason: 'The payment was declined on the phone.' });
    return json({ status: 'failed', reason: pay.failure_reason });
  }
  const end = new Date(Date.now() + Number(pay.months) * 30 * D);
  Object.assign(pay, { status: 'confirmed', covered_from: iso(Date.now()).slice(0, 10), covered_to: pay.plan === 'one_time' ? null : iso(end.getTime()).slice(0, 10) });
  Object.assign(db.shops[0], { plan: pay.plan, subscription_status: 'active', current_period_end: pay.plan === 'one_time' ? null : end.toISOString() });
  shopChanged();
  return json({ status: 'confirmed' });
}

// Stand-in for Supabase Realtime (src/lib/liveShop.ts): tells open pages when the shop row changes.
const shopWatchers = new Set<() => void>();
const shopChanged = () => setTimeout(() => shopWatchers.forEach(fn => fn()), 300);
window.__kivuWatchShop = (_shopId, onChange) => { shopWatchers.add(onChange); return () => { shopWatchers.delete(onChange); }; };
// Same for order items (src/lib/liveShop.ts watchOrders).
const orderWatchers = new Set<() => void>();
function ordersChanged() { setTimeout(() => orderWatchers.forEach(fn => fn()), 300); }
window.__kivuWatchOrders = (_shopId, onChange) => { orderWatchers.add(onChange); return () => { orderWatchers.delete(onChange); }; };
/** From the browser console: a payment confirmed somewhere else (MoMo on another phone, or
 *  Platinum Tech confirming a bank transfer), e.g. __kivuMock.confirmPayment('pro'). */
(window as unknown as { __kivuMock: unknown }).__kivuMock = {
  confirmPayment(plan = 'control', months = 1) {
    Object.assign(db.shops[0], { plan, subscription_status: 'active', current_period_end: iso(Date.now() + months * 30 * D), grace_ends_at: null });
    db.subscription_payments.unshift({ id: `pay-${Date.now()}`, shop_id: shopId, plan, months, amount: (({ business: 5000, control: 10000, pro: 20000 } as Record<string, number>)[plan] || 0) * months, status: 'confirmed', payment_method: 'Bank transfer', created_at: new Date().toISOString() });
    shopChanged();
  },
  /** Another device (a waiter's phone) sends an order to the kitchen, e.g. __kivuMock.waiterSendsOrder(). */
  waiterSendsOrder(product = 'Brochette', qty = 2, tabId = 'tab1') {
    const t = new Date().toISOString();
    db.hospitality_tab_items.push({ id: `hi-${Date.now()}`, shop_id: shopId, tab_id: tabId, product_name: product, qty, unit_price: 1500, sent_at: t, created_at: t, created_by_name: 'Patrick' });
    ordersChanged();
  },
  /** Another device (the kitchen) marks every waiting order of a bill ready. */
  kitchenMarksReady(tabId = 'tab1') {
    const t = new Date().toISOString();
    for (const i of db.hospitality_tab_items) if (i.tab_id === tabId && i.sent_at && !i.ready_at && !i.served_at) Object.assign(i, { ready_at: t, ready_by_name: 'Chef Jean', seen_at: i.seen_at ?? t, seen_by_name: i.seen_by_name ?? 'Chef Jean' });
    ordersChanged();
  }
};

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

// Signed-in session so the app opens straight into the shop.
const projectRef = new URL(SUPABASE_URL).hostname.split('.')[0];
const user = { id: uid, aud: 'authenticated', email: 'owner@example.test', user_metadata: {}, app_metadata: {}, created_at: iso(now) };
localStorage.setItem(`sb-${projectRef}-auth-token`, JSON.stringify({ access_token: 'mock', token_type: 'bearer', expires_in: 3600 * 24 * 365, expires_at: Math.floor(now / 1000) + 3600 * 24 * 365, refresh_token: 'mock', user }));

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  if (!url.href.startsWith(SUPABASE_URL)) return realFetch(input, init);
  const method = (init?.method || 'GET').toUpperCase();
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.pathname.startsWith('/auth/v1/')) return json(url.pathname.endsWith('/user') ? user : {});
  if (url.pathname === '/functions/v1/momo-pay') return momoPay(body);
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const name = url.pathname.split('/').pop()!;
    mockCalls.push({ kind: 'rpc', name, body });
    // Lets the UI's error path be tested: an invite for a name containing "fail" is refused.
    if (name === 'create_staff_invite' && /fail/i.test(String(body.p_employee_name))) return json({ code: '42883', message: 'function gen_random_bytes(integer) does not exist', details: null, hint: 'No function matches the given name and argument types.' }, 404);
    if (oldDb && need004.has(name)) return json({ code: 'PGRST202', message: `Could not find the function public.${name}`, details: null, hint: null }, 404);
    reqSection = new Headers(init?.headers).get('x-kivu-section');
    try { return json(rpcAnswers[name]?.(body) ?? null); } catch (e) { return json({ code: 'P0001', message: (e as Error).message, details: null, hint: null }, 400); }
  }
  const table = url.pathname.replace('/rest/v1/', '');
  mockCalls.push({ kind: method, name: table, body: method === 'GET' ? undefined : body });
  if (oldDb && (table === 'sale_returns' || table === 'feature_requests' || table === 'stock_batches' || table === 'kivu_pay_settings')) return json({ code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache`, details: null, hint: null }, 404);
  // Inserts are kept and returned with an id, like Supabase with .select(); other writes are accepted.
  if (method === 'POST') {
    const added = (Array.isArray(body) ? body : [body]).map((r: Record<string, unknown>) => ({ id: `${table}-${Math.random().toString(16).slice(2, 8)}`, created_at: new Date().toISOString(), ...r }));
    (db[table] ??= []).push(...added);
    return json(added, 201);
  }
  if (method !== 'GET') return json([], 201);
  let rowsOut = [...(db[table] ?? [])];
  for (const [k, v] of url.searchParams) {
    if (v.startsWith('eq.') && k !== 'shop_id') rowsOut = rowsOut.filter(r => String(r[k]) === v.slice(3));
    if (v.startsWith('gt.')) rowsOut = rowsOut.filter(r => Number(r[k]) > Number(v.slice(3)));
    if (v.startsWith('gte.')) rowsOut = rowsOut.filter(r => String(r[k]) >= decodeURIComponent(v.slice(4)));
  }
  const accept = new Headers(init?.headers).get('Accept') || '';
  if (accept.includes('vnd.pgrst.object')) return rowsOut[0] ? json(rowsOut[0]) : json({ message: 'No rows' }, 406);
  return json(rowsOut);
};
console.info('%cKivu mock backend active — no real database is used.', 'color:#059669;font-weight:bold');

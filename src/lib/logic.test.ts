import { describe, expect, it } from 'vitest';
import { addMonths, businessDay, minuteOfDay, money, normalizeRwPhone, parseMoney, isValidRwPhone } from './format';
import { ROLE_PAGES, employeeRole, enabledFeatures, planFor, roleCan, subscriptionStatus, visiblePages } from './access';
import { addSalePayments, billPaymentsByReceipt, bulkPrice, cartTotals, groupReceipts, lineTotal, paymentBreakdown, refundFor, refundTotals, returnableQty, unitsInCart } from './sales';
import { parseCsv } from './csv';
import { sectionTotals, soldIn, tillSections } from './sections';
import { shiftTotals } from './shifts';
import { defaultAlertMode, kitchenTickets, orderChanges, orderStage } from './orders';
import { averageCost, batchesByProduct, priceSpread, putBack, takeOldestFirst } from './batches';
import { cleanMerchantCode, isValidMerchantCode, merchantCodeFor, momoPayDial } from './momo';
import { cleanTxnRef, dialHref, isValidTxnRef, momoSendDial, payMethods, telHref } from './payByCode';
import { portionCost, portionFraction, portionLabel, portionsLeft, stockItems, wholeItemChoices, wholeItemDemand } from './portions';
import type { Expense, HospitalityItem, HospitalityPayment, HospitalityTab, Product, Sale, SalePayment, SaleReturn, Shift, Shop } from './types';

const product = (over: Partial<Product> = {}): Product => ({ id: 'p1', shop_id: 's', name: 'Primus', qty: 48, cost: 700, price: 1000, low_stock: 10, units_per_bulk: 12, ...over });
const sale = (over: Partial<Sale> = {}): Sale => ({ id: Math.random().toString(36), shop_id: 's', product_name: 'Primus', qty: 1, total: 1000, created_at: '2026-10-30T10:00:00Z', ...over });

describe('money and dates', () => {
  it('formats and parses whole Rwandan Francs', () => {
    expect(money(2_000_000)).toBe('2,000,000 RWF');
    expect(money(1999.6)).toBe('2,000 RWF');
    expect(parseMoney('2,000,000')).toBe(2_000_000);
    expect(parseMoney('')).toBe(0);
    expect(parseMoney('abc')).toBe(0);
  });
  it('buckets business days in Kigali time', () => {
    expect(businessDay('2026-10-29T22:30:00Z')).toBe('2026-10-30');
    expect(businessDay('2026-10-29T21:59:00Z')).toBe('2026-10-29');
    expect(minuteOfDay('2026-10-29T22:30:00Z')).toBe(30);
  });
  it('normalises Rwandan phone numbers', () => {
    expect(normalizeRwPhone('0788 123 456')).toBe('+250788123456');
    expect(normalizeRwPhone('250788123456')).toBe('+250788123456');
    expect(isValidRwPhone('+250788123456')).toBe(true);
    expect(isValidRwPhone('+25078812345')).toBe(false);
  });
});

describe('role-based access', () => {
  const shop = (over: Partial<Shop> = {}): Shop => ({ id: 's', name: 'Shop', plan: 'control', subscription_status: 'active', business_type: 'retail', ...over });
  it('gives each role only its pages', () => {
    expect(ROLE_PAGES.cashier).not.toContain('reports');
    expect(ROLE_PAGES.stock_clerk).toEqual(['products', 'stock']);
    expect(ROLE_PAGES.manager).not.toContain('settings');
    expect(ROLE_PAGES.manager).not.toContain('plans');
  });
  it('limits sensitive actions', () => {
    expect(roleCan('cashier', 'approve')).toBe(false);
    expect(roleCan('cashier', 'void_sale')).toBe(true);
    expect(roleCan('manager', 'invite_staff')).toBe(false);
    expect(roleCan('owner', 'invite_staff')).toBe(true);
    expect(roleCan('stock_clerk', 'see_money')).toBe(false);
  });
  it('shows tables only to bars and restaurants', () => {
    const f = enabledFeatures(shop());
    expect(visiblePages('owner', shop(), f, false)).not.toContain('tables');
    expect(visiblePages('owner', shop({ business_type: 'bar' }), f, false)).toContain('tables');
  });
  it('hides plan-locked pages from staff but not from the owner', () => {
    const lite = shop({ plan: 'basic' });
    const f = enabledFeatures(lite);
    expect(visiblePages('owner', lite, f, false)).toContain('suppliers');
    expect(visiblePages('manager', lite, f, false)).not.toContain('suppliers');
  });
  it('switches plan features off when the subscription has ended', () => {
    const expired = shop({ current_period_end: '2020-01-01T00:00:00Z', grace_ends_at: '2020-01-04T00:00:00Z' });
    expect(subscriptionStatus(expired)).toBe('expired');
    expect(enabledFeatures(expired).has('staff')).toBe(false);
  });
  it('gives zero access once the subscription or trial has ended: no Lite fallback', () => {
    const expired = shop({ plan: 'pro', current_period_end: '2020-01-01T00:00:00Z', grace_ends_at: '2020-01-04T00:00:00Z' });
    expect(enabledFeatures(expired).size).toBe(0);
    expect(visiblePages('owner', expired, enabledFeatures(expired), false)).toEqual(['plans', 'help']);
    expect(visiblePages('owner', expired, enabledFeatures(expired), true)).toEqual(['plans', 'help', 'admin']);
    expect(visiblePages('cashier', expired, enabledFeatures(expired), false)).toEqual(['help']);
    const trialOver = shop({ subscription_status: 'trial', trial_ends_at: '2020-01-01T00:00:00Z' });
    expect(visiblePages('owner', trialOver, enabledFeatures(trialOver), false)).toEqual(['plans', 'help']);
    // Within the 3 days of grace everything still works.
    const grace = shop({ current_period_end: '2020-01-01T00:00:00Z', grace_ends_at: '2999-01-01T00:00:00Z' });
    expect(visiblePages('owner', grace, enabledFeatures(grace), false)).toContain('sell');
  });
  it('Shop & bar: sections for products, tills, staff and totals', () => {
    expect(soldIn({ section: 'both' }, 'bar')).toBe(true);
    expect(soldIn({ section: 'shop' }, 'bar')).toBe(false);
    expect(soldIn({ section: null }, 'shop')).toBe(true);
    expect(tillSections('both')).toEqual(['shop', 'bar']);
    expect(tillSections('bar')).toEqual(['bar']);
    const t = sectionTotals([{ section: 'shop', total: 500, status: 'completed' }, { section: 'bar', total: 300, status: 'completed' }, { section: 'bar', total: 999, status: 'voided' }, { section: null, total: 100, status: 'completed' }]);
    expect(t).toEqual({ shop: 500, bar: 300, other: 100 });
    const sb = shop({ business_type: 'shop_bar' });
    expect(visiblePages('cashier', sb, enabledFeatures(sb), false, 'both')).toContain('tables');
    expect(visiblePages('cashier', sb, enabledFeatures(sb), false, 'shop')).not.toContain('tables');
  });
  it('keeps suppliers, returns and full reports for Kivu Control and up', () => {
    const business = enabledFeatures(shop({ plan: 'business' }));
    for (const f of ['suppliers', 'returns', 'reports_plus', 'approvals'] as const) expect(business.has(f)).toBe(false);
    expect(business.has('staff')).toBe(true);
    const control = enabledFeatures(shop({ plan: 'control' }));
    for (const f of ['suppliers', 'returns', 'reports_plus', 'approvals'] as const) expect(control.has(f)).toBe(true);
  });
  it('limits staff accounts by plan', () => {
    expect(['business', 'control', 'pro'].map(k => planFor(k).staffLimit)).toEqual([3, 10, undefined]);
  });
  it('lets only Kivu Pro owners ask for features', () => {
    for (const plan of ['business', 'control'] as const) expect(enabledFeatures(shop({ plan })).has('feature_requests')).toBe(false);
    const pro = shop({ plan: 'pro' });
    const f = enabledFeatures(pro);
    expect(f.has('feature_requests')).toBe(true);
    expect(visiblePages('owner', pro, f, false)).toContain('requests');
    expect(visiblePages('manager', pro, f, false)).not.toContain('requests');
  });
  it('lets the platform switch a feature off per shop', () => {
    expect(enabledFeatures(shop(), { approvals: false }).has('approvals')).toBe(false);
  });
});

describe('cart and payments', () => {
  it('prices bulk units as units × price', () => {
    expect(bulkPrice(product())).toBe(12_000);
    expect(lineTotal(product(), { product_id: 'p1', entered_qty: 2, unit_mode: 'bulk' })).toBe(24_000);
  });
  it('caps the discount at the subtotal', () => {
    const p = product();
    const t = cartTotals([{ product_id: 'p1', entered_qty: 3, unit_mode: 'base' }], new Map([[p.id, p]]), 5000);
    expect(t).toEqual({ subtotal: 3000, discount: 3000, total: 0 });
  });
  it('counts stock in the cart in base units', () => {
    expect(unitsInCart([{ product_id: 'p1', entered_qty: 1, unit_mode: 'bulk' }, { product_id: 'p1', entered_qty: 3, unit_mode: 'base' }], product())).toBe(15);
  });
  it('reads older split receipts, apportioned across the receipt lines', () => {
    const label = 'Split (Cash 600, MoMo 400)';
    const a = sale({ receipt_no: 'R1', total: 750, payment: label }), b = sale({ receipt_no: 'R1', total: 250, payment: label });
    expect(paymentBreakdown(a, [a, b])).toEqual({ cash: 450, momo: 300, bank: 0, other: 0 });
    expect(paymentBreakdown(sale({ payment: 'Mobile Money', total: 900 }))).toEqual({ cash: 0, momo: 900, bank: 0, other: 0 });
  });
  it('never counts credit or unknown methods as cash', () => {
    expect(paymentBreakdown(sale({ payment: 'Credit', total: 500 }))).toEqual({ cash: 0, momo: 0, bank: 0, other: 500 });
    expect(paymentBreakdown(sale({ payment: 'Split', total: 500, receipt_no: 'KV-H-1' }))).toEqual({ cash: 0, momo: 0, bank: 0, other: 500 });
  });
  it('uses the real payments of bar / restaurant bills', () => {
    const bills = billPaymentsByReceipt([{ id: 'tab1', receipt_no: 'KV-H-9' }], [
      { tab_id: 'tab1', method: 'Cash', amount: 3000 }, { tab_id: 'tab1', method: 'Mobile Money', amount: 1000 }
    ]);
    const a = sale({ receipt_no: 'KV-H-9', total: 3000, payment: 'Split' }), b = sale({ receipt_no: 'KV-H-9', total: 1000, payment: 'Split' });
    expect(paymentBreakdown(a, [a, b], bills)).toEqual({ cash: 2250, momo: 750, bank: 0, other: 0 });
    expect(paymentBreakdown(b, [a, b], bills)).toEqual({ cash: 750, momo: 250, bank: 0, other: 0 });
  });
  it('groups sale lines into receipts and flags fully voided ones', () => {
    const g = groupReceipts([sale({ receipt_no: 'R1' }), sale({ receipt_no: 'R1', total: 500 }), sale({ receipt_no: 'R2', status: 'voided' })]);
    expect(g.find(r => r.key === 'R1')?.total).toBe(1500);
    expect(g.find(r => r.key === 'R2')?.voided).toBe(true);
  });
});

describe('csv import', () => {
  it('handles quoted fields and Windows line endings', () => {
    const rows = parseCsv('name,price\r\n"Sugar, 1kg",1600\r\nRice,7500\r\n');
    expect(rows).toEqual([{ name: 'Sugar, 1kg', price: '1600' }, { name: 'Rice', price: '7500' }]);
  });
});

describe('cash shift maths (mirrors close_shift_controlled)', () => {
  it('expects float + plain Cash sales + cash table payments − expenses linked to the shift', () => {
    const shift: Shift = { id: 'sh', user_id: 'u1', opening_cash: 20_000, status: 'open', opened_at: '2026-10-30T06:00:00Z' };
    const sales = [
      sale({ shift_id: 'sh', total: 5000, payment: 'Cash' }),
      sale({ shift_id: 'sh', total: 3000, payment: 'Mobile Money' }),
      sale({ shift_id: 'sh', total: 1000, payment: 'Split (Cash 600, MoMo 400)', receipt_no: 'R9' }),
      sale({ shift_id: 'sh', total: 9999, payment: 'Cash', status: 'voided' }),
      sale({ shift_id: 'other', total: 7777, payment: 'Cash' })
    ];
    const expenses: Expense[] = [
      { id: 'e1', description: 'Paid out', amount: 1500, category: 'Petty cash', user_id: 'u1', shift_id: 'sh', created_at: '2026-10-30T08:00:00Z' },
      { id: 'e2', description: 'Rent', amount: 90_000, category: 'Rent', user_id: 'u1', shift_id: null, created_at: '2026-10-30T08:00:00Z' },
      { id: 'e3', description: 'Rejected', amount: 999, category: 'Petty cash', shift_id: 'sh', approval_status: 'rejected', created_at: '2026-10-30T08:00:00Z' }
    ];
    const payments: HospitalityPayment[] = [
      { id: 'h1', tab_id: 't', method: 'Cash', amount: 4000, shift_id: 'sh', created_at: '2026-10-30T09:00:00Z' },
      { id: 'h2', tab_id: 't', method: 'Mobile Money', amount: 2000, shift_id: 'sh', created_at: '2026-10-30T09:00:00Z' }
    ];
    const t = shiftTotals(shift, sales, expenses, payments);
    // Split sales are not counted as drawer cash by the database, so the app must not count them either.
    expect(t.cash).toBe(9000);
    expect(t.expenses).toBe(1500);
    expect(t.expected).toBe(20_000 + 5000 + 4000 - 1500);
    expect(t.sales).toBe(9000);
  });
});

describe('split payments (migration 002)', () => {
  const shift: Shift = { id: 'sh', user_id: 'u1', opening_cash: 10_000, status: 'open', opened_at: '2026-10-30T06:00:00Z' };
  const parts: SalePayment[] = [
    { id: 'a', receipt_no: 'R1', method: 'Cash', amount: 3000, shift_id: 'sh', created_at: '2026-10-30T09:00:00Z' },
    { id: 'b', receipt_no: 'R1', method: 'Mobile Money', amount: 7000, shift_id: 'sh', created_at: '2026-10-30T09:00:00Z' }
  ];
  it('counts the cash part of a split sale in the drawer', () => {
    const sales = [sale({ shift_id: 'sh', receipt_no: 'R1', total: 6000, payment: 'Split' }), sale({ shift_id: 'sh', receipt_no: 'R1', total: 4000, payment: 'Split' })];
    const t = shiftTotals(shift, sales, [], [], parts);
    expect(t.cash).toBe(3000);
    expect(t.momo).toBe(7000);
    expect(t.expected).toBe(13_000);
  });
  it('reduces the cash part in proportion when a line of the receipt is voided', () => {
    const sales = [sale({ shift_id: 'sh', receipt_no: 'R1', total: 6000, payment: 'Split' }), sale({ shift_id: 'sh', receipt_no: 'R1', total: 4000, payment: 'Split', status: 'voided' })];
    // 60% of the receipt is still sold, so 60% of the 3,000 cash part is expected (same as the SQL).
    expect(shiftTotals(shift, sales, [], [], parts).expected).toBe(10_000 + 1800);
  });
  it('apportions split parts across receipt lines for reports', () => {
    const map = addSalePayments(new Map(), parts);
    const a = sale({ receipt_no: 'R1', total: 6000, payment: 'Split' }), b = sale({ receipt_no: 'R1', total: 4000, payment: 'Split' });
    expect(paymentBreakdown(a, [a, b], map)).toEqual({ cash: 1800, momo: 4200, bank: 0, other: 0 });
  });
});

describe('employee roles', () => {
  it('maps the labels stored in employees.role to role keys', () => {
    expect(employeeRole('Stock Clerk')).toBe('stock_clerk');
    expect(employeeRole('Cashier')).toBe('cashier');
    expect(employeeRole('Kitchen')).toBe('kitchen');
    expect(employeeRole('manager')).toBe('manager');
  });
});

describe('addMonths', () => {
  it('keeps the day of the month and clamps at month end', () => {
    expect(addMonths('2026-11-17', 1)).toBe('2026-12-17');
    expect(addMonths('2026-12-17', 1)).toBe('2027-01-17');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-03-31', 12)).toBe('2027-03-31');
  });
});

describe('returns and refunds', () => {
  const ret = (over: Partial<SaleReturn> = {}): SaleReturn => ({ id: Math.random().toString(36), sale_id: 'l1', product_name: 'Primus', qty: 1, refund_amount: 900, refund_method: 'Cash', restocked: true, returned_cost: 700, reason: 'Damaged', created_at: '2026-10-30T12:00:00Z', ...over });

  it('refunds the share of what was paid for the line, after discount', () => {
    // 3 sold for 3,000 with a 300 discount: 2,700 paid, so one unit refunds 900.
    const line = sale({ id: 'l1', qty: 3, total: 2700, discount: 300 });
    expect(refundFor(line, 1)).toBe(900);
    expect(refundFor(line, 3)).toBe(2700);
  });
  it('limits returns to what is left on the line, and nothing on a voided line', () => {
    const line = sale({ id: 'l1', qty: 3, total: 3000 });
    expect(returnableQty(line, [ret({ qty: 2 }), ret({ sale_id: 'other', qty: 5 })])).toBe(1);
    expect(returnableQty({ ...line, status: 'voided' }, [])).toBe(0);
  });
  it('totals refunds by channel and the cost of goods put back', () => {
    const t = refundTotals([ret(), ret({ refund_method: 'Mobile Money', refund_amount: 500, returned_cost: 0, restocked: false }), ret({ refund_method: 'Bank', refund_amount: 200, returned_cost: 100 })]);
    expect(t).toEqual({ refunds: 1600, returnedCost: 800, cash: 900, momo: 500, bank: 200 });
  });
  it('takes cash refunds given during the shift out of the expected drawer', () => {
    const shift: Shift = { id: 'sh', user_id: 'u1', opening_cash: 10_000, status: 'open', opened_at: '2026-10-30T06:00:00Z' };
    const sales = [sale({ shift_id: 'sh', total: 5000, payment: 'Cash' })];
    const returns = [ret({ shift_id: 'sh', refund_amount: 1000 }), ret({ shift_id: 'sh', refund_method: 'Mobile Money', refund_amount: 700 }), ret({ shift_id: 'other', refund_amount: 400 })];
    const t = shiftTotals(shift, sales, [], [], [], returns);
    expect(t.refunds).toBe(1000);
    expect(t.expected).toBe(10_000 + 5000 - 1000);
  });
});

describe('Kitchen order status (migration 012)', () => {
  const tab = (over: Partial<HospitalityTab> = {}): HospitalityTab => ({ id: 't1', status: 'open', opened_at: '2026-12-09T10:00:00Z', waiter_user_id: 'w1', ...over });
  const item = (over: Partial<HospitalityItem> = {}): HospitalityItem => ({ id: 'i1', tab_id: 't1', product_name: 'Brochette', qty: 2, unit_price: 1500, created_at: '2026-12-09T10:00:00Z', ...over });

  it('moves through sent, seen, ready and served', () => {
    expect(orderStage(item())).toBe('draft');
    expect(orderStage(item({ sent_at: 'x' }))).toBe('sent');
    expect(orderStage(item({ sent_at: 'x', seen_at: 'x' }))).toBe('seen');
    expect(orderStage(item({ sent_at: 'x', seen_at: 'x', ready_at: 'x' }))).toBe('ready');
    expect(orderStage(item({ sent_at: 'x', ready_at: 'x', served_at: 'x' }))).toBe('served');
  });

  it('tells the kitchen about newly sent items only', () => {
    const before = [item(), item({ id: 'i2', sent_at: 'a' })];
    const after = [item({ sent_at: 'b' }), item({ id: 'i2', sent_at: 'a' }), item({ id: 'i3', sent_at: 'b', tab_id: 'closed' })];
    const c = orderChanges(before, after, [tab(), tab({ id: 'closed', status: 'closed' })], { userId: 'k', role: 'kitchen' });
    expect(c.newOrders.map(i => i.id)).toEqual(['i1']);
    expect(c.ready).toEqual([]);
  });

  it('tells a waiter only about ready items on their own bills', () => {
    const before = [item({ sent_at: 'a' }), item({ id: 'i2', tab_id: 't2', sent_at: 'a' })];
    const after = [item({ sent_at: 'a', ready_at: 'b' }), item({ id: 'i2', tab_id: 't2', sent_at: 'a', ready_at: 'b' })];
    const tabs = [tab(), tab({ id: 't2', waiter_user_id: 'w2' })];
    expect(orderChanges(before, after, tabs, { userId: 'w1', role: 'waiter' }).ready.map(i => i.id)).toEqual(['i1']);
    expect(orderChanges(before, after, tabs, { userId: 'm', role: 'manager' }).ready.map(i => i.id)).toEqual(['i1', 'i2']);
  });

  it('groups items sent together into one ticket, oldest first', () => {
    const t = kitchenTickets([
      item({ id: 'a', sent_at: '2026-12-09T10:05:00Z' }), item({ id: 'b', sent_at: '2026-12-09T10:05:00Z' }),
      item({ id: 'c', sent_at: '2026-12-09T10:01:00Z', tab_id: 't2' }), item({ id: 'd', sent_at: '2026-12-09T10:00:00Z', served_at: 'x' })
    ], new Set(['t1', 't2']));
    expect(t.map(x => x.items.map(i => i.id))).toEqual([['c'], ['a', 'b']]);
    expect(defaultAlertMode('kitchen')).toBe('new');
    expect(defaultAlertMode('waiter')).toBe('ready');
    expect(defaultAlertMode('owner')).toBe('off');
  });
});

describe('Portions (migration 013)', () => {
  const chicken = product({ id: 'w', name: 'Whole chicken', qty: 3, cost: 4000, price: 12000 });
  const leg = product({ id: 'l', name: 'Chicken leg', qty: 12, cost: 1000, price: 3500, portion_of: 'w', portions_per_parent: 4 });
  const half = product({ id: 'h', name: 'Half chicken', qty: 4.5, cost: 2000, price: 6500, portion_of: 'w', portions_per_parent: 2 });

  it('leaves portions out of stock totals and deliveries', () => {
    expect(stockItems([chicken, leg, half]).map(p => p.id)).toEqual(['w']);
  });

  it('counts whole portions left and labels them', () => {
    expect(portionsLeft(half)).toBe(4);
    expect(portionsLeft({ qty: 2.99 })).toBe(2);
    expect(portionsLeft({ qty: 2.9999999 })).toBe(3); // rounding noise, not a missing portion
    expect(portionsLeft({ qty: 3.0000001 })).toBe(3);
    expect(portionFraction(4)).toBe('¼');
    expect(portionFraction(12)).toBe('1/12');
    expect(portionLabel(leg, chicken)).toBe('¼ of Whole chicken');
    expect(portionCost(chicken, 3)).toBe(1333);
  });

  it('adds what a cart takes from each whole item', () => {
    const d = wholeItemDemand([{ product: leg, baseQty: 2 }, { product: half, baseQty: 1 }, { product: chicken, baseQty: 1 }, { product: product({ id: 'x' }), baseQty: 5 }]);
    expect(d.get('w')).toBe(2);
    expect(d.get('x')).toBe(5);
  });

  it('only offers whole items that are not portions or the product itself', () => {
    expect(wholeItemChoices([chicken, leg, half], leg).map(p => p.id)).toEqual(['w']);
    expect(wholeItemChoices([chicken, leg, half], chicken).map(p => p.id)).toEqual([]);
  });
});

describe('Stock batches (migration 014)', () => {
  const batch = (id: string, qtyIn: number, left: number, cost: number, day: number, seq = day) =>
    ({ id, product_id: 'p1', qty_in: qtyIn, qty_left: left, unit_cost: cost, received_at: `2026-12-0${day}T08:00:00Z`, seq });

  it('sells the oldest stock first and costs each sale exactly', () => {
    const list = [batch('new', 30, 30, 750, 8), batch('old', 20, 20, 700, 3)];
    expect(takeOldestFirst(list, 25)).toBe(17_750);
    expect(list.find(b => b.id === 'old')!.qty_left).toBe(0);
    expect(list.find(b => b.id === 'new')!.qty_left).toBe(25);
    expect(averageCost(list)).toBe(750);
  });

  it('costs stock the batches cannot cover at the fallback cost', () => {
    expect(takeOldestFirst([batch('a', 2, 2, 500, 1)], 3, 600)).toBe(1_600);
  });

  it('breaks ties in the same moment by the order batches were recorded', () => {
    const list = [batch('second', 5, 5, 900, 4, 2), batch('first', 5, 5, 800, 4, 1)];
    expect(takeOldestFirst(list, 5)).toBe(4_000);
  });

  it('puts returned stock back into the batch it most recently left', () => {
    const list = [batch('old', 20, 0, 700, 3), batch('new', 30, 25, 750, 8)];
    expect(putBack(list, 25)).toBe(0);
    expect(list.map(b => b.qty_left)).toEqual([20, 30]);
    expect(putBack(list, 4)).toBe(4);
  });

  it('shows the average cost, the spread of prices and groups by product', () => {
    const list = [batch('a', 20, 20, 700, 3), batch('b', 30, 30, 750, 8), { ...batch('c', 5, 0, 900, 9) }];
    expect(averageCost(list)).toBe(730);
    expect(priceSpread(list)).toEqual({ count: 2, min: 700, max: 750 });
    expect(batchesByProduct(list).get('p1')!.map(b => b.id)).toEqual(['a', 'b']);
    expect(averageCost([])).toBeNull();
  });
});

describe('MoMo Pay merchant code (migration 015)', () => {
  it('keeps digits only and checks the length', () => {
    expect(cleanMerchantCode(' 051 810 ')).toBe('051810');
    expect(isValidMerchantCode('051810')).toBe(true);
    expect(isValidMerchantCode('12')).toBe(false);
    expect(momoPayDial('051810')).toBe('*182*8*1*051810#');
  });
  it("prints the bar's own code for bar sales of a shop & bar business", () => {
    const shop = { business_type: 'shop_bar' as const, momo_merchant_code: '111111', bar_momo_merchant_code: '222222' };
    expect(merchantCodeFor(shop, 'bar')).toBe('222222');
    expect(merchantCodeFor(shop, 'shop')).toBe('111111');
    expect(merchantCodeFor({ ...shop, bar_momo_merchant_code: null }, 'bar')).toBe('111111');
    expect(merchantCodeFor({ ...shop, business_type: 'bar' as const }, 'bar')).toBe('111111');
    expect(merchantCodeFor({ business_type: 'retail' as const }, null)).toBeNull();
  });
});

describe('Paying for a plan by code (migration 016)', () => {
  it('offers only the ways Platinum Tech has saved, MoMo first', () => {
    expect(payMethods(null)).toEqual([]);
    expect(payMethods({})).toEqual([]);
    expect(payMethods({ momo_merchant_code: '123456', bank_details: 'BK 000' })).toEqual(['MTN MoMo', 'Bank']);
    expect(payMethods({ airtel_number: '0730000000' })).toEqual(['Airtel Money']);
    expect(payMethods({ momo_number: '0788000000' })).toEqual(['MTN MoMo']);
  });
  it('keeps the transaction ID as the database does, and checks it the same way', () => {
    expect(cleanTxnRef(' txn 1234 5678 ')).toBe('TXN12345678');
    expect(isValidTxnRef('12345678901')).toBe(true);
    expect(isValidTxnRef('ft24.001/7')).toBe(true);
    expect(isValidTxnRef('abc')).toBe(false);
    expect(isValidTxnRef('-12345')).toBe(false);
    expect(isValidTxnRef('A'.repeat(41))).toBe(false);
  });
  it('opens the dialer with the MoMo Pay code, # encoded', () => {
    expect(dialHref('051810')).toBe('tel:*182*8*1*051810%23');
    expect(momoSendDial('078 800 0000', 30000)).toBe('*182*1*1*0788000000*30000#');
    expect(telHref(momoSendDial('0788000000', 5000))).toBe('tel:*182*1*1*0788000000*5000%23');
    expect(cleanMerchantCode('*182*8*1*051810#')).toBe('051810');
    expect(cleanMerchantCode(' 05 18 10 ')).toBe('051810');
  });
});

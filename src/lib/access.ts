import type { BusinessType, PlanKey, Role, Section, Shop } from './types';

/* ------------------------------------------------------------------ */
/* Pages and role-based access                                         */
/* ------------------------------------------------------------------ */

export type PageKey =
  | 'dashboard' | 'sell' | 'sales' | 'products' | 'stock' | 'suppliers' | 'debts' | 'expenses'
  | 'staff' | 'shifts' | 'approvals' | 'reports' | 'tables' | 'plans' | 'requests' | 'settings' | 'help' | 'admin';

/** Which pages each role may open. The database enforces the same rules with RLS. */
export const ROLE_PAGES: Record<Role, PageKey[]> = {
  // Customer debts (migration 021): every plan; owners, managers and cashiers sell on credit and take repayments.
  owner: ['dashboard', 'sell', 'sales', 'tables', 'products', 'stock', 'suppliers', 'debts', 'expenses', 'staff', 'shifts', 'approvals', 'reports', 'plans', 'requests', 'settings'],
  manager: ['dashboard', 'sell', 'sales', 'tables', 'products', 'stock', 'suppliers', 'debts', 'expenses', 'staff', 'shifts', 'approvals', 'reports'],
  cashier: ['sell', 'sales', 'tables', 'debts', 'shifts'],
  stock_clerk: ['products', 'stock'],
  waiter: ['tables'],
  kitchen: ['tables']
};

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  manager: 'Manager',
  cashier: 'Cashier',
  stock_clerk: 'Stock clerk',
  waiter: 'Waiter',
  kitchen: 'Kitchen / bar prep'
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: 'Everything, including billing, settings and staff invites.',
  manager: 'Runs the shop day to day, like the owner. No staff invites, billing or settings.',
  cashier: 'Sells at the counter, runs their own cash shift and sees their sales.',
  stock_clerk: 'Receives deliveries into stock. Cannot edit products, sell or see money totals.',
  waiter: 'Opens table bills and sends orders to the kitchen.',
  kitchen: 'Sees the kitchen / bar ticket queue and marks orders as served.'
};

/** Roles an owner can invite (owners are created at sign-up). */
export const INVITABLE_ROLES: Role[] = ['manager', 'cashier', 'stock_clerk', 'waiter', 'kitchen'];

export type Action =
  | 'sell' | 'void_sale' | 'approve' | 'manage_products' | 'receive_stock' | 'adjust_stock'
  | 'manage_suppliers' | 'record_expense' | 'invite_staff' | 'manage_staff' | 'see_money' | 'manage_settings' | 'refund';

const ROLE_ACTIONS: Record<Role, Action[]> = {
  owner: ['sell', 'void_sale', 'approve', 'manage_products', 'receive_stock', 'adjust_stock', 'manage_suppliers', 'record_expense', 'invite_staff', 'manage_staff', 'see_money', 'manage_settings', 'refund'],
  // Returns and refunds (kivu_record_sale_return, migration 004) are owner / manager only, on every plan.
  manager: ['sell', 'void_sale', 'approve', 'manage_products', 'receive_stock', 'adjust_stock', 'manage_suppliers', 'record_expense', 'manage_staff', 'see_money', 'refund'],
  // Cashiers can only *request* voids and stock adjustments; the database queues them for approval.
  cashier: ['sell', 'void_sale'],
  stock_clerk: ['receive_stock', 'adjust_stock'],
  waiter: [],
  kitchen: []
};

/** Maps employees.role labels ('Stock Clerk', 'Kitchen') to role keys ('stock_clerk', 'kitchen'). */
export function employeeRole(raw: string | null | undefined): Role {
  const k = String(raw || '').trim().toLowerCase().replace(/\s+/g, '_');
  return (k in ROLE_LABELS ? k : 'cashier') as Role;
}

export const roleCan = (role: Role | undefined, action: Action) => !!role && ROLE_ACTIONS[role].includes(action);

/* ------------------------------------------------------------------ */
/* Plans and subscription                                              */
/* ------------------------------------------------------------------ */

export type Feature =
  | 'expenses' | 'suppliers' | 'staff' | 'shifts' | 'tables' | 'approvals' | 'audit' | 'feature_requests'
  /** Returns and refunds. */
  | 'returns'
  /** Profit and cost reports, sales history beyond 30 days, CSV exports. */
  | 'reports_plus';

/** retired: no longer sold. Shops already on it keep it until their paid period ends (Lite) or for
 *  good (One-Time, paid once); they cannot buy or renew it again. */
/** staffLimit: staff accounts included (active staff + unused invites); undefined = unlimited. */
export interface Plan { key: PlanKey; label: string; price: number; oneTime?: boolean; retired?: boolean; tagline: string; features: Feature[]; staffLimit?: number }

// Database keys stay basic/one_time/business/control/pro for compatibility with existing shops.
export const PLANS: Plan[] = [
  { key: 'basic', label: 'Kivu Lite', price: 2000, retired: true, tagline: 'Counter sales and stock for a single owner.', features: ['expenses'], staffLimit: 0 },
  { key: 'one_time', label: 'Kivu One-Time', price: 50000, oneTime: true, retired: true, tagline: 'Pay once: sales and stock, no staff accounts.', features: [], staffLimit: 0 },
  // Owner's packaging (December 2026); the database enforces the same in supabase/migrations/008.
  // Staff limits 1 (Business) and 5 (Control) since 2026-12-16 (migration 020).
  { key: 'business', label: 'Kivu Business', price: 5000, tagline: 'Sell, track stock and run cash shifts, with 1 staff account.', features: ['expenses', 'staff', 'shifts', 'tables'], staffLimit: 1 },
  { key: 'control', label: 'Kivu Control', price: 10000, tagline: 'Stop theft and know your profit: approvals, suppliers, full reports.', features: ['expenses', 'suppliers', 'staff', 'shifts', 'tables', 'approvals', 'audit', 'returns', 'reports_plus'], staffLimit: 5 },
  { key: 'pro', label: 'Kivu Pro', price: 20000, tagline: 'Unlimited staff, and ask us for the features you need.', features: ['expenses', 'suppliers', 'staff', 'shifts', 'tables', 'approvals', 'audit', 'returns', 'reports_plus', 'feature_requests'] }
];

export const planFor = (key: string | null | undefined): Plan => PLANS.find(p => p.key === key) ?? PLANS[0];

/** Months a plan can be paid for at once. */
export const PAY_MONTHS = [1, 3, 6, 12] as const;
export type PayMonths = (typeof PAY_MONTHS)[number];

/** Cheaper totals for paying 6 or 12 months ahead (owner, 2026-12-16). The database charges the
 *  same amounts (kivu_plan_total, supabase/migrations/019); 1 and 3 months are the monthly price × months. */
const LONG_TERM_TOTALS: Partial<Record<PlanKey, Partial<Record<PayMonths, number>>>> = {
  business: { 6: 27500, 12: 50000 },
  control: { 6: 55000, 12: 100000 },
  pro: { 6: 110000, 12: 200000 }
};

/** What the owner pays for a plan and a number of months. */
export function planTotal(plan: Plan, months: number): number {
  if (plan.oneTime) return plan.price;
  return LONG_TERM_TOTALS[plan.key]?.[months as PayMonths] ?? plan.price * months;
}

/** How much cheaper than paying month by month (0 for 1 and 3 months). */
export const planSaving = (plan: Plan, months: number) => (plan.oneTime ? 0 : plan.price * months - planTotal(plan, months));

/** The plans a shop can buy or renew: Kivu Business, Kivu Control and Kivu Pro. */
export const OFFERED_PLANS: Plan[] = PLANS.filter(p => !p.retired);

export const PAGE_FEATURE: Partial<Record<PageKey, Feature>> = {
  expenses: 'expenses', suppliers: 'suppliers', staff: 'staff', shifts: 'shifts', tables: 'tables', approvals: 'approvals',
  requests: 'feature_requests'
};

export const FEATURE_MIN_PLAN: Record<Feature, string> = {
  expenses: 'Kivu Business', suppliers: 'Kivu Control', staff: 'Kivu Business', shifts: 'Kivu Business',
  tables: 'Kivu Business', approvals: 'Kivu Control', audit: 'Kivu Control', feature_requests: 'Kivu Pro',
  returns: 'Kivu Control', reports_plus: 'Kivu Control'
};

/** Below Kivu Control, sales history (and reports) cover this many days. */
export const BASIC_HISTORY_DAYS = 30;

export const SUBSCRIPTION_GRACE_DAYS = 3;

const isFuture = (v?: string | null) => !!v && new Date(v).getTime() > Date.now();

export type SubscriptionStatus = 'trial' | 'active' | 'grace' | 'expired' | 'suspended' | 'cancelled';

export function subscriptionStatus(shop: Shop | null | undefined): SubscriptionStatus {
  if (!shop) return 'expired';
  if (shop.platform_suspended) return 'suspended';
  const raw = (shop.subscription_status || 'active').toLowerCase();
  if (shop.plan === 'one_time' && raw !== 'suspended') return 'active';
  if (raw === 'trial') return isFuture(shop.trial_ends_at) ? 'trial' : 'expired';
  if (raw === 'grace') return isFuture(shop.grace_ends_at) ? 'grace' : 'expired';
  if (raw === 'cancelled' || raw === 'suspended' || raw === 'expired') return raw;
  if (!shop.current_period_end || isFuture(shop.current_period_end)) return 'active';
  return isFuture(shop.grace_ends_at) ? 'grace' : 'expired';
}

export const subscriptionAllowsAccess = (shop: Shop | null | undefined) => ['trial', 'active', 'grace'].includes(subscriptionStatus(shop));

/** Pages an owner can still open once the subscription has ended: renew, and read the guide.
 *  The database refuses everything else too (account_access_allowed, migration 009). */
export const EXPIRED_OWNER_PAGES: PageKey[] = ['plans', 'help'];

/** Features the shop can use now: its plan's features while the subscription is valid (none once
 *  it has ended; there is no free fallback plan), and per-shop overrides set by the platform (a
 *  flag can switch a plan feature off). */
export function enabledFeatures(shop: Shop | null | undefined, flags: Record<string, boolean> = {}): Set<Feature> {
  if (!subscriptionAllowsAccess(shop)) return new Set();
  return new Set(planFor(shop?.plan).features.filter(f => flags[f] !== false));
}

export const isHospitality = (type: BusinessType | null | undefined) => type === 'bar' || type === 'restaurant' || type === 'bar_restaurant' || type === 'shop_bar';
/** Business types. Chosen at registration; after that only a platform admin can change it (migration 018). */
export const BUSINESS_TYPES: { value: BusinessType; label: string }[] = [
  { value: 'retail', label: 'Shop / retail' }, { value: 'bar', label: 'Bar' }, { value: 'restaurant', label: 'Restaurant' }, { value: 'bar_restaurant', label: 'Bar & restaurant' }, { value: 'shop_bar', label: 'Shop & bar (two sections)' }
];
export const businessTypeLabel = (type: BusinessType | null | undefined) => BUSINESS_TYPES.find(t => t.value === (type || 'retail'))?.label ?? 'Shop / retail';

/** A retail shop and a bar run as one business, with two sections (migration 011). */
export const isShopBar = (type: BusinessType | null | undefined) => type === 'shop_bar';

/** Final page list for a signed-in user: role, plan and business type together. */
export function visiblePages(role: Role, shop: Shop | null, features: Set<Feature>, isPlatformAdmin: boolean, section: Section = 'both'): PageKey[] {
  // Subscription ended: the owner only gets Plan & billing and Help (staff cannot sign in at all).
  if (!subscriptionAllowsAccess(shop)) {
    const pages = role === 'owner' ? [...EXPIRED_OWNER_PAGES] : ['help' as PageKey];
    return isPlatformAdmin ? [...pages, 'admin'] : pages;
  }
  const pages = ROLE_PAGES[role].filter(page => {
    if (page === 'tables' && !isHospitality(shop?.business_type)) return false;
    // Shop & bar: table service is the bar side, so staff who only work in the shop do not get it.
    if (page === 'tables' && isShopBar(shop?.business_type) && section === 'shop') return false;
    const feature = PAGE_FEATURE[page];
    // Owners still see locked pages (so they can upgrade); staff only see what they can use.
    if (feature && !features.has(feature) && role !== 'owner') return false;
    return true;
  });
  // Everyone can read the user guide.
  pages.push('help');
  return isPlatformAdmin ? [...pages, 'admin'] : pages;
}

// Row shapes as stored in the existing Supabase database. Optional fields exist on
// some shops/versions only, so code must tolerate them being absent.

export type Role = 'owner' | 'manager' | 'cashier' | 'stock_clerk' | 'waiter' | 'kitchen';
export type BusinessType = 'retail' | 'bar' | 'restaurant' | 'bar_restaurant' | 'shop_bar';
/** Sections of a "Shop & bar" business (migration 011). 'both': a product sold in either, or staff working in either. */
export type Section = 'shop' | 'bar' | 'both';
export type PlanKey = 'basic' | 'one_time' | 'business' | 'control' | 'pro';

export interface Shop {
  id: string;
  name: string;
  owner_id?: string | null;
  /** Most one customer may owe, in RWF; empty = no limit (migration 021). */
  customer_credit_limit?: number | null;
  plan?: PlanKey | null;
  subscription_status?: string | null;
  trial_ends_at?: string | null;
  current_period_end?: string | null;
  grace_ends_at?: string | null;
  platform_suspended?: boolean | null;
  business_type?: BusinessType | null;
  phone?: string | null;
  receipt_footer?: string | null;
  tax_rate?: number | null;
  tax_label?: string | null;
  tax_number?: string | null;
  province?: string | null;
  district?: string | null;
  sector?: string | null;
  cell?: string | null;
  preferred_language?: string | null;
  /** MTN MoMo Pay merchant code printed on receipts as *182*8*1*<code># (migration 015). */
  momo_merchant_code?: string | null;
  /** Shop & bar businesses: the bar's own MoMo Pay code (migration 015). */
  bar_momo_merchant_code?: string | null;
}

export interface Profile { id: string; shop_id: string; role: Role; full_name?: string | null }

/** employees.role holds a display label ('Cashier', 'Stock Clerk'…); use employeeRole() for the key. */
export interface Employee { id: string; shop_id: string; user_id: string | null; name: string; phone?: string | null; role: string; active: boolean; section?: Section | null }

export interface StaffInvite { id: string; employee_name: string; phone: string; role: Role; code: string; expires_at: string; used_at?: string | null; created_at: string }

export interface Product {
  id: string;
  shop_id: string;
  name: string;
  category?: string | null;
  qty: number;
  cost: number;
  price: number;
  low_stock: number;
  base_unit?: string | null;
  bulk_unit?: string | null;
  units_per_bulk?: number | null;
  barcode?: string | null;
  preferred_supplier_id?: string | null;
  expiry_date?: string | null;
  expiry_reminder_days?: number | null;
  /** Shop & bar businesses: which section sells it (migration 011). */
  section?: Section | null;
  /** Portions (migration 013): the whole item this is sold from, e.g. a chicken leg from a whole
   *  chicken. Its qty then shows how many portions the whole item's stock makes. */
  portion_of?: string | null;
  /** How many of this portion one whole item makes (a chicken makes 4 legs). */
  portions_per_parent?: number | null;
}

export interface Sale {
  id: string;
  shop_id: string;
  receipt_no?: string | null;
  product_id?: string | null;
  product_name: string;
  qty: number;
  entered_qty?: number | null;
  sold_unit?: string | null;
  total: number;
  cost?: number | null;
  discount?: number | null;
  payment?: string | null;
  customer?: string | null;
  status?: string | null;
  void_reason?: string | null;
  voided_at?: string | null;
  created_at: string;
  user_id?: string | null;
  employee_name?: string | null;
  shift_id?: string | null;
  client_ref?: string | null;
  /** Mobile Money / bank transaction reference(s), e.g. "MoMo 1234567890" (migration 004). */
  payment_ref?: string | null;
  /** Shop & bar businesses: the section that made the sale (migration 011); null elsewhere. */
  section?: 'shop' | 'bar' | null;
}

/** A customer return of (part of) a sale line, with its refund (migration 004). */
export interface SaleReturn {
  id: string; sale_id: string; receipt_no?: string | null; product_id?: string | null; product_name: string;
  qty: number; refund_amount: number; refund_method: 'Cash' | 'Mobile Money' | 'Bank'; refund_reference?: string | null;
  restocked: boolean; returned_cost: number; reason: string; shift_id?: string | null; created_by_name?: string | null; created_at: string;
}

export interface Expense { id: string; description: string; amount: number; category?: string | null; created_at: string; user_id?: string | null; shift_id?: string | null; approval_status?: string | null; employee_name?: string | null }

/** One part of a split sale (supabase/migrations/002). */
export interface SalePayment { id: string; receipt_no: string; method: string; amount: number; shift_id?: string | null; created_at: string }

export interface SubscriptionPayment {
  id: string; plan: string; amount: number; months?: number | null; status: 'pending' | 'confirmed' | 'rejected' | 'refunded' | 'failed';
  payment_method: string; provider?: string | null; payer_phone?: string | null; failure_reason?: string | null; reference?: string | null;
  covered_from?: string | null; covered_to?: string | null; created_at: string;
}

export interface HospitalityPayment { id: string; tab_id: string; method: string; amount: number; shift_id?: string | null; created_at: string }

export interface StockPurchase { id: string; product_id: string; product_name?: string | null; qty: number; total_cost?: number | null; created_at: string; user_name?: string | null }

/** One delivery of a product at one price (migration 014). Stock is sold oldest batch first. */
export interface StockBatch {
  id: string; shop_id: string; product_id: string; seq?: number; received_at: string; qty_in: number; qty_left: number; unit_cost: number;
  source: string; supplier_id?: string | null; purchase_id?: string | null; expiry_date?: string | null; created_by_name?: string | null;
}

export interface StockAdjustment { id: string; product_id: string; product_name?: string | null; qty_before?: number | null; qty_delta: number; qty_after?: number | null; reason?: string | null; created_at: string; requested_by_name?: string | null; applied_by_name?: string | null }

export interface ApprovalRequest { id: string; request_type: string; entity_id?: string | null; status: string; reason?: string | null; payload?: Record<string, unknown> | null; requested_by_name?: string | null; reviewed_by_name?: string | null; created_at: string }

export interface Supplier { id: string; name: string; phone?: string | null; address?: string | null; notes?: string | null; active?: boolean | null }

export interface SupplierPurchase { id: string; supplier_id: string; total_amount: number; paid_amount: number; balance_due: number; status?: string | null; invoice_no?: string | null; due_date?: string | null; note?: string | null; created_at: string }

export interface SupplierPayment { id: string; supplier_id: string; amount: number; payment_method?: string | null; note?: string | null; created_at: string }

export interface Shift {
  id: string;
  user_id: string;
  employee_name?: string | null;
  opening_cash: number;
  status: 'open' | 'closed' | string;
  opened_at: string;
  closed_at?: string | null;
  actual_cash?: number | null;
  expected_cash?: number | null;
  difference?: number | null;
  variance_reason?: string | null;
  /** Mobile Money counted at close (migration 024). Empty for shifts closed before it. */
  expected_momo?: number | null;
  actual_momo?: number | null;
  momo_difference?: number | null;
}

export interface AuditLog { id: string; user_name?: string | null; action: string; entity?: string | null; details?: Record<string, unknown> | null; created_at: string }

export interface AppDevice { id: string; device_key: string; device_label?: string | null; last_seen?: string | null; revoked_at?: string | null }

export interface HospitalityTable { id: string; name: string; seats?: number | null; active?: boolean | null }
export interface HospitalityTab { id: string; table_id?: string | null; label?: string | null; customer_name?: string | null; status: string; waiter_user_id?: string | null; waiter_name?: string | null; opened_at: string; closed_at?: string | null; total?: number | null; receipt_no?: string | null }
export interface HospitalityItem { id: string; tab_id: string; product_id?: string | null; product_name: string; qty: number; unit_price: number; note?: string | null; complimentary?: boolean | null; sent_at?: string | null; seen_at?: string | null; seen_by_name?: string | null; ready_at?: string | null; ready_by_name?: string | null; served_at?: string | null; served_by_name?: string | null; created_at: string; created_by_name?: string | null }

/** A customer debt: one credit sale (migration 021). amount_paid grows as the customer pays back. */
export interface Credit {
  id: string; shop_id?: string; customer_id?: string | null; customer: string; phone?: string | null;
  amount: number; amount_paid?: number | null; paid: boolean; paid_at?: string | null; note?: string | null;
  receipt_no?: string | null; created_by_name?: string | null; created_at: string;
}
export interface CreditPayment {
  id: string; customer_id?: string | null; customer: string; amount: number; method: 'Cash' | 'Mobile Money' | 'Bank';
  reference?: string | null; note?: string | null; shift_id?: string | null; created_by_name?: string | null; created_at: string;
}
export interface Customer { id: string; name: string; phone?: string | null; active?: boolean | null; created_at?: string }

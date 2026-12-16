import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isHospitality } from '@/lib/access';
import { addSalePayments, billPaymentsByReceipt, type BillPayments } from '@/lib/sales';
import type { PostgrestError } from '@supabase/supabase-js';
import { isMissingTable, rows, supabase } from '@/lib/supabase';
import { useShop } from '@/auth/AuthProvider';
import { useFeedback } from '@/components/feedback';
import type { PaySettings } from '@/lib/payByCode';
import type {
  ApprovalRequest, AppDevice, Credit, CreditPayment, Customer, AuditLog, Employee, Expense, HospitalityItem, HospitalityPayment, SalePayment, SubscriptionPayment, HospitalityTab, HospitalityTable,
  Product, Sale, SaleReturn, Shift, StaffInvite, StockAdjustment, StockBatch, StockPurchase, Supplier, SupplierPayment, SupplierPurchase
} from '@/lib/types';

/** ISO timestamp for the start of the business day `days` ago (approximate is fine for range queries). */
export const sinceDays = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

type Select = PromiseLike<{ data: unknown; error: PostgrestError | null }>;

function useShopQuery<T>(key: string, enabled: boolean, fn: (shopId: string) => Select, extraKey: unknown[] = []) {
  const { shop } = useShop();
  return useQuery<T[]>({
    queryKey: [key, shop.id, ...extraKey],
    queryFn: () => rows<T>(fn(shop.id) as PromiseLike<{ data: T[] | null; error: PostgrestError | null }>),
    enabled
  });
}

export const useProducts = () =>
  useShopQuery<Product>('products', true, id => supabase.from('products').select('*').eq('shop_id', id).order('name'));

export const useSales = (days = 30) =>
  useShopQuery<Sale>('sales', true, id => supabase.from('sales').select('*').eq('shop_id', id).gte('created_at', sinceDays(days)).order('created_at', { ascending: false }).limit(5000), [days]);

export const useExpenses = (days = 30, enabled = true) =>
  useShopQuery<Expense>('expenses', enabled, id => supabase.from('expenses').select('*').eq('shop_id', id).gte('created_at', sinceDays(days)).order('created_at', { ascending: false }).limit(2000), [days]);

export const useStockPurchases = (enabled = true) =>
  useShopQuery<StockPurchase>('stock_purchases', enabled, id => supabase.from('stock_purchases').select('*').eq('shop_id', id).order('created_at', { ascending: false }).limit(500));

/** Batches that still have stock, oldest first. Empty until migration 014 has run. */
export const useStockBatches = (enabled = true) => {
  const { shop } = useShop();
  return useQuery<StockBatch[]>({
    queryKey: ['stock_batches', shop.id],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.from('stock_batches').select('*').eq('shop_id', shop.id).gt('qty_left', 0)
        .order('received_at', { ascending: true }).order('seq', { ascending: true }).limit(5000);
      if (error) { if (isMissingTable(error)) return []; throw error; }
      return (data ?? []) as StockBatch[];
    }
  });
};

export const useStockAdjustments = (enabled = true) =>
  useShopQuery<StockAdjustment>('stock_adjustments', enabled, id => supabase.from('stock_adjustments').select('*').eq('shop_id', id).order('created_at', { ascending: false }).limit(500));

/** Customer debts (migration 021): open ones plus the last 90 days of settled ones. */
export const useCredits = (enabled = true) =>
  useShopQuery<Credit>('credits', enabled, id => supabase.from('credits').select('*').eq('shop_id', id).or(`paid.eq.false,created_at.gte.${sinceDays(90)}`).order('created_at', { ascending: false }).limit(5000));

export function useCreditPayments(days = 90, enabled = true) {
  const { shop } = useShop();
  return useQuery<CreditPayment[]>({
    queryKey: ['credit_payments', shop.id, days],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.from('credit_payments').select('*').eq('shop_id', shop.id).gte('created_at', sinceDays(days)).order('created_at', { ascending: false }).limit(5000);
      if (error) { if (isMissingTable(error)) return []; throw error; }
      return (data ?? []) as CreditPayment[];
    }
  });
}

export const useCustomers = (enabled = true) =>
  useShopQuery<Customer>('customers', enabled, id => supabase.from('customers').select('*').eq('shop_id', id).order('name'));

export const useSuppliers = (enabled = true) =>
  useShopQuery<Supplier>('suppliers', enabled, id => supabase.from('suppliers').select('*').eq('shop_id', id).order('name'));

export const useSupplierPurchases = (enabled = true) =>
  useShopQuery<SupplierPurchase>('supplier_purchases', enabled, id => supabase.from('supplier_purchases').select('*').eq('shop_id', id).order('created_at', { ascending: false }).limit(1000));

export const useSupplierPayments = (enabled = true) =>
  useShopQuery<SupplierPayment>('supplier_payments', enabled, id => supabase.from('supplier_payments').select('*').eq('shop_id', id).order('created_at', { ascending: false }).limit(1000));

export const useEmployees = (enabled = true) =>
  useShopQuery<Employee>('employees', enabled, id => supabase.from('employees').select('*').eq('shop_id', id).order('name'));

export const useStaffInvites = (enabled = true) =>
  useShopQuery<StaffInvite>('staff_invites', enabled, id => supabase.from('staff_invites').select('*').eq('shop_id', id).order('created_at', { ascending: false }));

export const useShifts = (enabled = true) =>
  useShopQuery<Shift>('shifts', enabled, id => supabase.from('shifts').select('*').eq('shop_id', id).order('opened_at', { ascending: false }).limit(200));

export const useApprovals = (enabled = true) =>
  useShopQuery<ApprovalRequest>('approval_requests', enabled, id => supabase.from('approval_requests').select('*').eq('shop_id', id).order('created_at', { ascending: false }).limit(200));

export const useAuditLogs = (enabled = true) =>
  useShopQuery<AuditLog>('audit_logs', enabled, id => supabase.from('audit_logs').select('*').eq('shop_id', id).order('created_at', { ascending: false }).limit(200));

export const useDevices = (enabled = true) =>
  useShopQuery<AppDevice>('app_devices', enabled, id => supabase.from('app_devices').select('*').eq('shop_id', id).order('last_seen', { ascending: false }));

export const useTables = (enabled = true) =>
  useShopQuery<HospitalityTable>('hospitality_tables', enabled, id => supabase.from('hospitality_tables').select('*').eq('shop_id', id).order('name'));

export const useTabs = (enabled = true) =>
  useShopQuery<HospitalityTab>('hospitality_tabs', enabled, id => supabase.from('hospitality_tabs').select('*').eq('shop_id', id).order('opened_at', { ascending: false }).limit(200));

export const useTabItems = (enabled = true) =>
  useShopQuery<HospitalityItem>('hospitality_tab_items', enabled, id => supabase.from('hospitality_tab_items').select('*').eq('shop_id', id).gte('created_at', sinceDays(7)).order('created_at').limit(3000));

export const useHospitalityPayments = (enabled = true) =>
  useShopQuery<HospitalityPayment>('hospitality_payments', enabled, id => supabase.from('hospitality_payments').select('*').eq('shop_id', id).gte('created_at', sinceDays(35)).order('created_at', { ascending: false }).limit(3000));

export const useSubscriptionPayments = (enabled = true) =>
  useShopQuery<SubscriptionPayment>('subscription_payments', enabled, id => supabase.from('subscription_payments').select('*').eq('shop_id', id).order('created_at', { ascending: false }).limit(24));

/** Kivu's own payment details for paying by code (migration 016). null until 016 has been run. */
export const usePaySettings = () =>
  useQuery<PaySettings | null>({
    queryKey: ['kivu_pay_settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('kivu_pay_settings').select('*').limit(1);
      if (error) { if (isMissingTable(error)) return null; throw error; }
      return ((data ?? [])[0] as PaySettings | undefined) ?? null;
    },
    staleTime: 5 * 60_000
  });

/** Parts of split sales. Empty until supabase/migrations/002 has been run (the table is missing). */
export const useSalePayments = (days = 35) =>
  useShopQuery<SalePayment>('sale_payments', true, id => supabase.from('sale_payments').select('*').eq('shop_id', id).gte('created_at', sinceDays(days)).order('created_at', { ascending: false }).limit(5000), [days]);

/** Customer returns and refunds. Empty until supabase/migrations/004 has been run (the table is missing). */
/** Whether the database has migration 004 (returns, payment references, kivu_open_shift …).
 *  Its sale_returns table is the marker. Features that need it stay hidden until it is run, so the
 *  app never collects data the database would drop. The last answer is kept for offline use. */
export function useDbIntegrity(): boolean {
  const key = 'kivu:db-004';
  const q = useQuery({
    queryKey: ['db_feature', '004'],
    queryFn: async () => {
      const { error } = await supabase.from('sale_returns').select('id').limit(1);
      if (!error) { localStorage.setItem(key, '1'); return true; }
      if (isMissingTable(error)) { localStorage.setItem(key, '0'); return false; }
      throw error;
    },
    staleTime: 30 * 60_000,
    retry: 1
  });
  return q.data ?? localStorage.getItem(key) === '1';
}

export function useSaleReturns(days = 35, enabled = true) {
  const { shop } = useShop();
  return useQuery<SaleReturn[]>({
    queryKey: ['sale_returns', shop.id, days],
    queryFn: () => rows<SaleReturn>(supabase.from('sale_returns').select('*').eq('shop_id', shop.id).gte('created_at', sinceDays(days)).order('created_at', { ascending: false }).limit(5000)).catch(() => []),
    enabled
  });
}

/** How receipts paid several ways were really paid — split sales and bar / restaurant bills —
 *  keyed by receipt number. */
export function useBillPayments(days = 95): BillPayments {
  const { shop } = useShop();
  const on = isHospitality(shop.business_type);
  const tabs = useTabs(on);
  const payments = useHospitalityPayments(on);
  const parts = useSalePayments(days);
  return useMemo(() => addSalePayments(billPaymentsByReceipt(tabs.data ?? [], payments.data ?? []), parts.data ?? []), [tabs.data, payments.data, parts.data]);
}

/** The current user's open cash shift, if any. */
export function useMyOpenShift(enabled = true) {
  const { session } = useShop();
  const shifts = useShifts(enabled);
  return { ...shifts, data: shifts.data?.find(s => s.status === 'open' && s.user_id === session.user.id) ?? null };
}

/** Wraps a write: shows a success / error toast and refreshes the listed data on success. */
export function useAction<TArgs, TResult = unknown>(
  fn: (args: TArgs) => Promise<TResult>,
  { invalidate = [], success }: { invalidate?: string[]; success?: string | ((r: TResult) => string) } = {}
) {
  const qc = useQueryClient();
  const { toast } = useFeedback();
  return useMutation<TResult, Error, TArgs>({
    mutationFn: fn,
    onSuccess: result => {
      for (const key of invalidate) void qc.invalidateQueries({ queryKey: [key] });
      if (success) toast('success', typeof success === 'function' ? success(result) : success);
    },
    onError: err => toast('error', 'Could not complete that', err.message)
  });
}

/** Best-effort audit trail entry (never blocks the action it describes). */
export async function writeAudit(shopId: string, userId: string, userName: string, action: string, entity: string, details: Record<string, unknown> = {}) {
  const { error } = await supabase.from('audit_logs').insert({ shop_id: shopId, user_id: userId, user_name: userName, action, entity, details });
  if (error) console.warn('Audit log not saved:', error.message);
}

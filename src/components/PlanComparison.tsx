import { Check, Minus } from 'lucide-react';
import { BASIC_HISTORY_DAYS, OFFERED_PLANS, type Feature, type Plan } from '@/lib/access';
import { cx } from '@/components/ui';

/** One wording for every plan feature, used by the Plans page, the landing page and the table below. */
export const FEATURE_TEXT: Record<Feature, string> = {
  expenses: 'Expense tracking',
  staff: 'Staff accounts with roles',
  shifts: 'Cash shifts and Z-reports',
  tables: 'Tables, bills and kitchen queue (bars and restaurants)',
  suppliers: 'Suppliers, purchases and supplier debts',
  approvals: 'Approvals for voids and stock changes',
  audit: 'Full audit log',
  returns: 'Returns and refunds',
  reports_plus: 'Profit and cost reports, full history, CSV export',
  feature_requests: 'Ask Platinum Tech for new features'
};

export const CORE_FEATURES = ['Point of sale with receipts', 'Products and stock movements', 'Customer debts (sell on credit)', 'Works offline'];

export const staffText = (p: Plan) => (p.staffLimit === undefined ? 'Unlimited staff accounts' : p.staffLimit === 1 ? '1 staff account' : `Up to ${p.staffLimit} staff accounts`);

type Cell = boolean | string;
const ROWS: { label: string; cell: (p: Plan) => Cell }[] = [
  { label: 'Point of sale, receipts, works offline', cell: () => true },
  { label: 'Products and stock movements', cell: () => true },
  { label: 'Customer debts (sell on credit)', cell: () => true },
  { label: 'Expenses', cell: p => p.features.includes('expenses') },
  { label: 'Cash shifts and Z-reports', cell: p => p.features.includes('shifts') },
  { label: 'Tables and kitchen queue (bars, restaurants)', cell: p => p.features.includes('tables') },
  { label: 'Staff accounts', cell: p => (p.staffLimit === undefined ? 'Unlimited' : p.staffLimit === 1 ? '1' : `Up to ${p.staffLimit}`) },
  { label: 'Sales reports', cell: p => (p.features.includes('reports_plus') ? 'Full history' : `Last ${BASIC_HISTORY_DAYS} days`) },
  { label: 'Profit and cost reports, CSV export', cell: p => p.features.includes('reports_plus') },
  { label: 'Suppliers, purchases and supplier debts', cell: p => p.features.includes('suppliers') },
  { label: 'Approvals for voids and stock changes', cell: p => p.features.includes('approvals') },
  { label: 'Full audit log', cell: p => p.features.includes('audit') },
  { label: 'Returns and refunds', cell: p => p.features.includes('returns') },
  { label: 'Ask for features', cell: p => p.features.includes('feature_requests') },
  { label: 'Priority support', cell: p => p.key === 'pro' }
];

/** Side-by-side table of what each plan on sale includes. */
export function PlanComparison({ className, priceSuffix = ' RWF / month', formatPrice }: { className?: string; priceSuffix?: string; formatPrice: (n: number) => string }) {
  return (
    <div className={cx('overflow-x-auto rounded-2xl border border-zinc-200 bg-white', className)}>
      <table className="w-full min-w-[560px] text-sm">
        <caption className="sr-only">What each Kivu plan includes</caption>
        <thead>
          <tr className="border-b border-zinc-200">
            <th scope="col" className="sticky left-0 z-10 bg-white px-4 py-3 text-left font-medium text-zinc-500">Compare plans</th>
            {OFFERED_PLANS.map(p => (
              <th key={p.key} scope="col" className="px-4 py-3 text-center">
                <span className="block font-semibold text-ink">{p.label}</span>
                <span className="block whitespace-nowrap text-xs font-normal text-zinc-500 tabular">{formatPrice(p.price)}{priceSuffix}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map(r => (
            <tr key={r.label} className="border-b border-zinc-100 last:border-0">
              <th scope="row" className="sticky left-0 z-10 min-w-40 bg-white px-4 py-2.5 text-left font-normal text-zinc-700 shadow-[1px_0_0_var(--color-zinc-100)]">{r.label}</th>
              {OFFERED_PLANS.map(p => {
                const v = r.cell(p);
                return (
                  <td key={p.key} className="px-4 py-2.5 text-center">
                    {v === true ? <Check className="mx-auto size-4 text-emerald-600" aria-label="Included" />
                      : v === false ? <Minus className="mx-auto size-4 text-zinc-300" aria-label="Not included" />
                      : <span className="font-medium text-zinc-800">{v}</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What a plan card lists: Business lists everything it includes; Control and Pro list only what
 *  they add to the plan below them, so the step up is easy to see. */
const BUILDS_ON: Partial<Record<string, string>> = { control: 'business', pro: 'control' };
export function planHighlights(p: Plan): { intro: string; items: string[] } {
  const base = OFFERED_PLANS.find(x => x.key === BUILDS_ON[p.key]);
  const staff = !base || base.staffLimit !== p.staffLimit ? [staffText(p)] : [];
  const added = p.features.filter(f => f !== 'staff' && !base?.features.includes(f)).map(f => FEATURE_TEXT[f]);
  const extra = p.key === 'pro' ? ['Priority support'] : [];
  return base
    ? { intro: `Everything in ${base.label}, plus:`, items: [...staff, ...added, ...extra] }
    : { intro: 'Includes:', items: [...CORE_FEATURES, ...staff, ...added, `Sales reports for the last ${BASIC_HISTORY_DAYS} days`] };
}

/** The plan Kivu suggests to most shops with staff. */
export const RECOMMENDED_PLAN = 'control';

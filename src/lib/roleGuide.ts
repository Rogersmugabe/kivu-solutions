import type { Role } from './types';

/* Client feedback point 18: what each role can do, cannot do and must ask for, and what the
 * owner approves. Plain words for the Staff and Approvals pages. Each line matches a check in the
 * database (role checks in the RPCs, RLS, and the plan checks), so keep them in step. */

export interface RoleGuide { can: string[]; cannot: string[]; ask: string[] }
export interface GuideOptions { approvals: boolean; hospitality: boolean }

export function roleGuide(role: Role, { approvals, hospitality }: GuideOptions): RoleGuide {
  switch (role) {
    case 'owner':
      return {
        can: ['Everything in the shop', 'Billing and plan, shop settings', 'Invite, disable and reactivate staff', approvals ? 'Void sales, give refunds, and approve or reject staff requests' : 'Adjust stock directly'],
        cannot: ['Change the business type (ask Kivu support)'],
        ask: []
      };
    case 'manager':
      return {
        can: [
          'Sell, sell on credit and take debt repayments',
          'Add and edit products, receive and adjust stock',
          'Expenses, cash pay-outs, reports and the dashboard',
          'See expected cash and MoMo when shifts close',
          'Disable or reactivate staff',
          ...(approvals ? ['Void sales and give refunds', 'Approve or reject staff requests', 'Suppliers'] : []),
          ...(hospitality ? ['Set up tables and give free (complimentary) items'] : [])
        ],
        cannot: ['Invite staff', 'Billing, plan or shop settings'],
        ask: []
      };
    case 'cashier':
      return {
        can: [
          'Sell at the counter, sell on credit and take debt repayments',
          'Open and close their own cash shift',
          'See their own sales',
          ...(hospitality ? ['Open table bills and take payment for them'] : [])
        ],
        cannot: [
          'Add or edit products, or change stock',
          'Expenses, reports or the dashboard',
          'See the expected cash or MoMo when closing a shift (they count blind)',
          'Give refunds',
          ...(approvals ? [] : ['Void a sale', ...(hospitality ? ['Give a free (complimentary) item'] : [])])
        ],
        ask: approvals
          ? ['Void a sale', 'A cash or MoMo difference at shift close is sent for review', ...(hospitality ? ['Give a free (complimentary) item'] : [])]
          : []
      };
    case 'stock_clerk':
      return {
        can: ['Receive deliveries into stock', 'See products and stock movements'],
        cannot: ['Sell', 'Add or edit products and prices', 'See money totals, costs or reports', ...(approvals ? [] : ['Adjust stock (only the owner or a manager can)'])],
        ask: approvals ? ['Adjust stock: damaged, lost or a count correction'] : []
      };
    case 'waiter':
      return {
        can: ['Open table bills', 'Send orders to the kitchen or bar', 'See when an order is ready'],
        cannot: ['Take payment', 'Sell at the counter', 'See products, stock or money', ...(approvals ? [] : ['Give a free (complimentary) item'])],
        ask: approvals ? ['Give a free (complimentary) item'] : []
      };
    case 'kitchen':
      return {
        can: ['See the order queue', 'Confirm new orders and mark them ready'],
        cannot: ['Sell or take payment', 'See products, stock or money'],
        ask: []
      };
  }
}

/** What reaches the owner's Approvals page (Kivu Control and higher). */
export const APPROVAL_KINDS: { title: string; from: string; approve: string; reject: string; hospitalityOnly?: boolean }[] = [
  { title: 'Void a sale', from: 'A cashier, with a reason', approve: 'The sale is cancelled and the items go back into stock.', reject: 'The sale stays as it was.' },
  { title: 'Stock adjustment', from: 'A stock clerk: damaged, lost or a count correction', approve: 'Stock changes by that amount and is recorded.', reject: 'Stock stays as it was.' },
  { title: 'Cash or MoMo difference at shift close', from: 'Anyone whose count did not match, with their reason', approve: 'You accept the reason; the shift is marked reviewed.', reject: 'The shift is marked rejected, so you can follow it up with that person.' },
  { title: 'Free (complimentary) item', from: 'A waiter or cashier, on a table bill', approve: 'The item is added to the bill at no charge.', reject: 'Nothing is added.', hospitalityOnly: true }
];

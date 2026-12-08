# Products and stock movements

## Products

**Products** lists your catalogue with stock levels, cost, selling price and margin. Use the search, category and **Low / Out** filters to find items.

- **Add product** / **Edit** — see *Getting started* for each field.
- **Stock badges** turn amber at the low-stock level and red when you run out. The Dashboard lists them under **Stock alerts**.
- Editing a product never changes its quantity. Quantities change only through sales and stock movements, so every unit is accounted for.
- Stock clerks see quantities and selling prices, but not costs or margins.

## Portions (selling part of a product)

Some things are bought whole but sold in parts: a chicken sold whole, by the half or by the leg, or a bottle of spirits sold by the tot. Kivu keeps the stock on the **whole item** and sells the parts as **portions**.

1. Keep the whole item as a normal product (for example *Whole chicken*, cost 4,000, stock 3).
2. **Add product** for each part: *Chicken leg*, price 3,500. Under **Sold as a portion of**, choose *Whole chicken* and enter **One Whole chicken makes 4**.
3. Done. The portion has its own price and barcode and appears at the till and on table bills.

What happens:

- Selling one leg takes ¼ chicken off the stock (3 → 2¾). A half chicken takes ½.
- The portion shows how many are left (2¾ chickens = 11 legs). Products marks it *Portion · ¼ of Whole chicken*.
- Its cost is the whole item's cost ÷ 4, so profit in Reports is right. When a delivery changes the chicken's cost, the portions follow.
- Deliveries, stock counts and adjustments are recorded on the whole item. Portions are left out of the stock value and low-stock counts, so nothing is counted twice.
- A void or refund of a leg puts ¼ chicken back.
- Kivu never sells more than the whole item's stock, even when legs and halves are in the same cart.

Only owners and managers set portions. A product that already has stock of its own must be brought to 0 with a stock adjustment before it can become a portion. Choose *Not a portion* to turn it back into a normal product.

## Stock movements

**Stock movements** is the record of every unit in and out of the business:

| Type | Comes from |
|---|---|
| Sold | Every sale line |
| Void returned | Stock put back when a sale is voided |
| Received | Deliveries and supplier purchases |
| Adjustment | Corrections after a count, damage, expiry, theft, own use or returns |
| Wastage | Bar and restaurant losses (spills, breakages, spoiled food) |

Filter by type or product to follow one item. The cards show units in, units out and losses over the last 7 days.

### Receive a delivery

1. **Receive stock**, choose the product (or scan it).
2. Enter the quantity — in base units or bulk units (e.g. *2 crates* = 24 bottles).
3. Owners and managers enter the **total cost paid**. It becomes the product's cost price (*Use current cost* keeps the price you already have). For stock clerks, the current cost is kept automatically.

For deliveries with an invoice or money owed, use **Suppliers → Record purchase** instead — it adds stock and tracks the debt.

### Correct stock (Kivu Control and higher)

1. **Adjust stock** (owners and managers) or **Request adjustment** (stock clerks).
2. Choose *Remove* or *Add*, the quantity and the **reason**.
3. Managers' adjustments apply immediately. Requests wait in **Approvals**; they appear as *Pending* here until approved or rejected.

Kivu will not let stock go below zero.

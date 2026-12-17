# Selling at the counter

Open **Point of sale** from the menu. On Kivu Business and higher, **cashiers must open their cash shift before selling**: without one, Kivu shows a red notice and **Charge** stays off. Owners and managers are reminded but can still sell.

## Add products to the sale

- **Tap** a product card to add one. Tap again to add another.
- **Search** by name or barcode (press **F2** to jump to the search box), or **scan** a barcode:
  - a USB or Bluetooth barcode scanner types into the search box and adds the product automatically;
  - on phones and tablets that support it, the **Scan** button uses the camera.
- **Categories** above the products filter the list.
- In the cart, use **+ / −** or type the quantity. The bin icon removes a line.
- **Sell by the crate (or carton):** if a product has a bulk unit, tap *sell by crate* under its name in the cart. The price becomes price × units per crate.

Kivu will not let you sell more than you have in stock. Cards show how many are left; *Out of stock* products cannot be added.

## Take payment

| Method | When |
|---|---|
| **Cash** | Enter **Cash received**; Kivu shows the **change**. The quick buttons fill the exact amount or the next round note. |
| **MoMo** | MTN Mobile Money or Airtel Money. You can type the **MoMo transaction ID** from the payment SMS (optional). |
| **Bank** | Card or bank transfer. You can type the **bank / card reference** from the slip or transfer (optional). |
| **Credit** | The customer pays later. Type their **name** (and phone if you can); the total becomes a **customer debt**. See *Customer debts*. Needs the internet. |
| **Split** | Part cash, part MoMo or bank. Enter each part, and, if you have it, the reference for each MoMo or bank part. **Charge** works only when the parts add up exactly to the total. Change is worked out on the cash part. |

The reference is optional, so a sale is never held up waiting for an SMS. When you enter it, it is printed on the receipt and can be searched in **Sales**, so the sale can be matched to the money that really arrived. In **Sales**, MoMo, bank and split sales without a reference show **No ID**. Kivu does not check the reference with MTN, Airtel or the bank: compare it with your statement.

**Discount** — owners and managers can enter a discount before charging. Cashiers cannot give discounts.

Press **Charge** (or **Ctrl + Enter**). On a phone, tap **Review items** at the bottom to jump to the cart. The receipt appears: **Print receipt**, then **New sale**.

## Park a sale

A customer goes to fetch money? Press **Park**, add a note (e.g. the customer's name), and serve the next person. Open **Parked** to resume or discard it later.

Parked sales are kept **on this device only**. Finish them on the same phone or computer.

## Selling without internet

When the connection drops, a yellow **Offline** notice appears. Keep selling:

- each sale is saved on the device with a unique reference;
- stock shown on the cards goes down as you sell;
- when the internet returns, sales are sent automatically and you see *"offline sales synced"*.

A sale is never recorded twice, even if it is sent again. If the server refuses a queued sale (for example not enough stock), the notice tells you why.

## Printing receipts

Kivu prints 80 mm (72 mm printable) receipts on thermal printers connected to the phone or computer. In the print window choose your receipt printer, set margins to *None* and scale to *100%*. Long receipts print in full.

> Kivu receipts are not RRA EBM fiscal receipts. Becoming an RRA-certified invoicing system needs RRA approval; the plan is in `docs/ebm-integration.md`.

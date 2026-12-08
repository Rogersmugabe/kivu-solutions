# RRA EBM fiscal receipts: what it takes

Status: **not implemented.** Kivu receipts say "not an RRA EBM fiscal receipt", and that line must stay
until the steps below are done. Nothing in the app imitates a fiscal receipt, and nothing should.

## Why this cannot be done in code alone

Rwandan law (Article 17 of Law 020/2023) says a taxable sale must be invoiced through an electronic
invoicing system **certified by RRA**. A private POS such as Kivu becomes a *Certified Invoicing System*
(CIS) only after RRA reviews it. Every receipt is then sent to a **VSDC** (Virtual Sales Data Controller),
which signs it. The receipt must print that signature and the other fiscal fields. Kivu cannot make up a
valid signature, and it may not print a receipt that looks fiscal before certification.

## Steps

1. **Business and paperwork (owner of Kivu, not the developer)**
   - Kivu's own TIN and a tax clearance certificate.
   - Apply to RRA for CIS certification. The RRA EBM page lists the documents: software description and
     documentation, the support agreement offered to shops, and contact details of the developer.
   - Read the current VSDC technical specification and API documentation linked from the RRA website. The
     2018 *Technical Specification of CIS for VSDC* is the public baseline but may be out of date: ask RRA
     for the current version (EBM 2.1).
2. **Per shop:** each shop needs its own TIN, its branch ID and a VSDC device/serial registered with RRA.
   A shop without these keeps printing ordinary Kivu receipts.
3. **Development (after RRA gives access to the test VSDC)** — see the data and design below.
4. **RRA technical review** of the integration on the test VSDC, then the certificate, then go live.

## Data Kivu would need (database changes, none made yet)

| Where | What |
|---|---|
| `shops` | TIN, branch ID, VSDC serial / device ID, EBM enabled flag |
| `products` | RRA item code and classification, **tax type** (A exempt, B 18 %, C, D …), packaging and quantity unit codes |
| `customers` / sale | optional buyer TIN (the receipt must show it when the buyer gives one) |
| `sales` (per receipt) | receipt type + transaction type (Normal Sale, Normal Refund, Copy, Training, Proforma), VSDC receipt number, internal data, receipt signature, SDC ID, SDC date/time, tax totals per tax type |
| `sale_returns` | the refund must be sent to the VSDC as a *Normal Refund* that references the original receipt |
| new `ebm_queue` | receipts waiting to be sent, attempts, last error |

Today Kivu stores one shop-wide `tax_rate`. EBM needs a tax type **per product**, so the receipt shows a
tax total per tax type.

## Design

- **Signing happens on the server, never in the browser.** The VSDC credentials and the shop's device keys
  must not be in the frontend (rule 6). Write a Supabase Edge Function `ebm-sign` that:
  1. is called by a database trigger or queue after `record_sale_cart_*` and `kivu_record_sale_return`;
  2. builds the VSDC request from the stored sale;
  3. sends it to the VSDC and stores the signature fields on the receipt;
  4. retries while the VSDC is unreachable. Receipts stay "waiting for EBM" and must not be printed as
     fiscal until they are signed.
- **Offline selling:** RRA requires the CIS to be online. Offline sales queued on the device can be
  recorded, but their fiscal receipt can only be printed after they sync and are signed. The Sell page must
  say so.
- **Receipt layout:** add a fiscal section (TIN, receipt type, tax per type, SDC ID, receipt number,
  internal data, signature, QR code) as given in the specification. Copies print "COPY".
- **Voids:** a signed receipt cannot be voided. Corrections go through a refund receipt
  (`kivu_record_sale_return`), which Kivu already has.

## Sources

- [RRA — About EBM](https://www.rra.gov.rw/en/about-ebm)
- [RRA — Technical Specification of CIS for VSDC (2018)](https://www.rra.gov.rw/fileadmin/user_upload/20180328_tspe_cis_v4.pdf)
- [Thomson Reuters — Rwanda e-invoicing overview](https://europe.thomsonreuters.com/compliance/world-map/rwanda/)

import { useEffect, useState, type FormEvent } from 'react';
import { Smartphone, Monitor } from 'lucide-react';
import { useShop } from '@/auth/AuthProvider';
import { useAction, useDevices } from '@/data/hooks';
import { useFeedback } from '@/components/feedback';
import { Badge, Button, Card, EmptyState, Field, Input, MoneyInput, PageHeader, Textarea } from '@/components/ui';
import { money } from '@/lib/format';
import { businessTypeLabel } from '@/lib/access';
import { formatDateTime } from '@/lib/format';
import { cleanMerchantCode, isValidMerchantCode, momoPayDial } from '@/lib/momo';
import { isMissingFunction, rpc } from '@/lib/supabase';

export default function Settings() {
  const { shop, reloadShop } = useShop();
  const { prompt } = useFeedback();
  const devices = useDevices();
  const [biz, setBiz] = useState({ name: '', phone: '', footer: '' });
  const [loc, setLoc] = useState({ province: '', district: '', sector: '', cell: '' });
  const [tax, setTax] = useState({ rate: 0, label: 'VAT', number: '' });
  const [momo, setMomo] = useState({ code: '', bar: '' });
  const [creditLimit, setCreditLimit] = useState(0);
  const hybrid = shop.business_type === 'shop_bar';
  const myKey = (() => { try { return localStorage.getItem('duka_device_key'); } catch { return null; } })();

  useEffect(() => {
    setBiz({ name: shop.name || '', phone: shop.phone || '', footer: shop.receipt_footer || '' });
    setLoc({ province: shop.province || '', district: shop.district || '', sector: shop.sector || '', cell: shop.cell || '' });
    setTax({ rate: Number(shop.tax_rate || 0), label: shop.tax_label || 'VAT', number: shop.tax_number || '' });
    setMomo({ code: shop.momo_merchant_code || '', bar: shop.bar_momo_merchant_code || '' });
    setCreditLimit(Number(shop.customer_credit_limit) > 0 ? Number(shop.customer_credit_limit) : 0);
  }, [shop]);

  const saveBiz = useAction(async () => {
    if (!biz.name.trim()) throw new Error('Enter the business name.');
    await rpc('update_shop_settings_v486', { p_name: biz.name.trim(), p_phone: biz.phone.trim() || null, p_receipt_footer: biz.footer.trim() || null, p_business_type: shop.business_type || 'retail' });
    await reloadShop();
  }, { success: 'Business details saved' });

  const saveLoc = useAction(async () => {
    await rpc('update_shop_profile_v41', { p_name: shop.name, p_province: loc.province || null, p_district: loc.district || null, p_sector: loc.sector || null, p_cell: loc.cell || null, p_language: shop.preferred_language || 'en' });
    await reloadShop();
  }, { success: 'Location saved' });

  const saveTax = useAction(async () => {
    if (tax.rate < 0 || tax.rate > 100) throw new Error('Tax rate must be between 0 and 100.');
    await rpc('update_shop_tax_settings', { p_tax_rate: tax.rate, p_tax_label: tax.label.trim() || 'VAT', p_tax_number: tax.number.trim() || null });
    await reloadShop();
  }, { success: 'Tax settings saved' });

  // Maximum debt per customer (migration 021). Empty = no limit; the database enforces it on every credit sale.
  const saveCreditLimit = useAction(async () => {
    try {
      await rpc('kivu_set_customer_credit_limit', { p_limit: creditLimit > 0 ? creditLimit : null });
    } catch (e) {
      if (isMissingFunction(e)) throw new Error('Customer debts need database update 021 (supabase/migrations/021_customer_debts.sql).');
      throw e;
    }
    await reloadShop();
  }, { success: 'Maximum debt saved' });

  const saveMomo = useAction(async () => {
    const code = cleanMerchantCode(momo.code), bar = cleanMerchantCode(momo.bar);
    if (code && !isValidMerchantCode(code)) throw new Error('The MoMo Pay merchant code must be 4 to 12 digits.');
    if (bar && !isValidMerchantCode(bar)) throw new Error("The bar's MoMo Pay merchant code must be 4 to 12 digits.");
    try {
      await rpc('update_shop_momo_codes', { p_code: code || null, p_bar_code: hybrid ? bar || null : null });
    } catch (e) {
      if (isMissingFunction(e)) throw new Error('MoMo Pay codes need database update 015 (supabase/migrations/015_momo_merchant_code.sql).');
      throw e;
    }
    await reloadShop();
  }, { success: 'MoMo Pay code saved' });

  const revoke = useAction(async ({ id, reason }: { id: string; reason: string }) => rpc('revoke_app_device', { p_device_id: id, p_reason: reason }), { invalidate: ['app_devices'], success: 'Device signed out' });
  const restore = useAction(async (id: string) => rpc('restore_app_device', { p_device_id: id }), { invalidate: ['app_devices'], success: 'Device allowed again' });

  const submit = (fn: { mutate: (v: never) => void }) => (e: FormEvent) => { e.preventDefault(); fn.mutate(undefined as never); };

  return (
    <>
      <PageHeader title="Settings" description="Business details printed on receipts, tax and signed-in devices." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Business" description="Name and phone are printed on receipts. The business type was chosen when you registered.">
          <form className="grid gap-4" onSubmit={submit(saveBiz)}>
            <Field label="Business name"><Input value={biz.name} onChange={e => setBiz(b => ({ ...b, name: e.target.value }))} required /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Phone"><Input type="tel" value={biz.phone} onChange={e => setBiz(b => ({ ...b, phone: e.target.value }))} /></Field>
              <Field label="Business type" hint="Chosen at registration. To change it, contact Kivu support."><Input value={businessTypeLabel(shop.business_type)} readOnly disabled /></Field>
            </div>
            <Field label="Receipt footer" hint="Printed at the bottom of every receipt."><Textarea value={biz.footer} onChange={e => setBiz(b => ({ ...b, footer: e.target.value }))} placeholder="Thank you for shopping with us!" /></Field>
            <div><Button variant="primary" type="submit" loading={saveBiz.isPending}>Save business</Button></div>
          </form>
        </Card>

        <div className="grid gap-4">
          <Card title="Tax" description="Prices include tax; receipts show the tax part.">
            <form className="grid gap-4" onSubmit={submit(saveTax)}>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Tax rate (%)"><Input type="number" min={0} max={100} step="0.01" value={tax.rate} onChange={e => setTax(t => ({ ...t, rate: Number(e.target.value) }))} /></Field>
                <Field label="Label"><Input value={tax.label} onChange={e => setTax(t => ({ ...t, label: e.target.value }))} /></Field>
              </div>
              <Field label="Tax number (TIN)"><Input value={tax.number} onChange={e => setTax(t => ({ ...t, number: e.target.value }))} /></Field>
              <div><Button variant="primary" type="submit" loading={saveTax.isPending}>Save tax</Button></div>
            </form>
          </Card>
          <Card title="Customer debts" description="The most one customer may owe from credit sales. Kivu refuses a credit sale that would take a customer above it.">
            <form className="grid gap-4" onSubmit={submit(saveCreditLimit)}>
              <Field label="Maximum debt per customer (RWF)" hint={creditLimit > 0 ? `No customer can owe more than ${money(creditLimit)}.` : 'Empty: no limit.'}>
                <MoneyInput value={creditLimit || ''} onChange={setCreditLimit} placeholder="No limit" />
              </Field>
              <div><Button variant="primary" type="submit" loading={saveCreditLimit.isPending}>Save maximum</Button></div>
            </form>
          </Card>
          <Card title="MoMo Pay on receipts" description="Your MTN MoMo Pay merchant code. Receipts and table bills print it so customers can dial and pay you.">
            <form className="grid gap-4" onSubmit={submit(saveMomo)}>
              <div className={hybrid ? 'grid gap-4 sm:grid-cols-2' : 'grid gap-4'}>
                <Field label={hybrid ? 'Shop merchant code' : 'Merchant code'} hint={cleanMerchantCode(momo.code) ? `Prints: MOMOPAY: ${momoPayDial(cleanMerchantCode(momo.code))}` : 'Leave empty to print no MoMo Pay line.'}>
                  <Input inputMode="numeric" value={momo.code} onChange={e => setMomo(m => ({ ...m, code: e.target.value }))} placeholder="e.g. 051810" />
                </Field>
                {hybrid && <Field label="Bar merchant code" hint={cleanMerchantCode(momo.bar) ? `Bar receipts print: ${momoPayDial(cleanMerchantCode(momo.bar))}` : 'Empty: the bar prints the shop code.'}>
                  <Input inputMode="numeric" value={momo.bar} onChange={e => setMomo(m => ({ ...m, bar: e.target.value }))} placeholder="e.g. 051811" />
                </Field>}
              </div>
              <div><Button variant="primary" type="submit" loading={saveMomo.isPending}>Save MoMo Pay code</Button></div>
            </form>
          </Card>
          <Card title="Location">
            <form className="grid gap-4" onSubmit={submit(saveLoc)}>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Province"><Input value={loc.province} onChange={e => setLoc(l => ({ ...l, province: e.target.value }))} /></Field>
                <Field label="District"><Input value={loc.district} onChange={e => setLoc(l => ({ ...l, district: e.target.value }))} /></Field>
                <Field label="Sector"><Input value={loc.sector} onChange={e => setLoc(l => ({ ...l, sector: e.target.value }))} /></Field>
                <Field label="Cell"><Input value={loc.cell} onChange={e => setLoc(l => ({ ...l, cell: e.target.value }))} /></Field>
              </div>
              <div><Button variant="primary" type="submit" loading={saveLoc.isPending}>Save location</Button></div>
            </form>
          </Card>
        </div>
      </div>

      <Card title="Signed-in devices" description="Phones and computers that have used your shop. Sign out a lost device or one a former employee used." className="mt-4" bodyClassName="p-0">
        {!(devices.data ?? []).length ? <EmptyState title="No devices recorded yet" /> : (
          <ul className="divide-y divide-zinc-100">
            {(devices.data ?? []).map(d => (
              <li key={d.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                {/phone/i.test(d.device_label || '') ? <Smartphone className="size-4 text-zinc-400" /> : <Monitor className="size-4 text-zinc-400" />}
                <div className="min-w-0 flex-1"><p className="text-sm font-medium">{d.device_label || 'Device'}{d.device_key === myKey && <Badge tone="info" className="ml-2">This device</Badge>}</p><p className="text-xs text-zinc-500">Last seen {formatDateTime(d.last_seen)}</p></div>
                {d.revoked_at ? <><Badge tone="bad">Signed out</Badge><Button size="sm" onClick={() => restore.mutate(d.id)}>Allow again</Button></>
                  : d.device_key !== myKey && <Button size="sm" variant="subtle-danger" onClick={async () => { const reason = await prompt({ title: 'Sign out this device', label: 'Reason', placeholder: 'Lost phone, staff left…', required: true, confirmLabel: 'Sign out device' }); if (reason) revoke.mutate({ id: d.id, reason }); }}>Sign out</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

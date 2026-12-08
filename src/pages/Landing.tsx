import { useState, type ReactNode } from 'react';
import {
  ArrowRight, Banknote, Barcode, Boxes, Check, ChefHat, ClipboardCheck, Clock, Menu, Package, Printer,
  ReceiptText, ShieldCheck, Smartphone, Store, Truck, UserRound, Users, WifiOff, X
} from 'lucide-react';
import { PLANS, type Feature } from '@/lib/access';
import { formatAmount } from '@/lib/format';
import { cx } from '@/components/ui';

/* Public landing page for visitors who are not signed in. Every claim here comes from what the app
   really does (README, help guides, src/lib/access.ts). No testimonials, logos or usage numbers. */

const SIGN_UP = '#/signup';
const SIGN_IN = '#/signin';

/** Hash routing owns the URL fragment, so in-page links scroll instead of changing the hash. */
function scrollToSection(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
}

const NAV = [['features', 'Features'], ['pricing', 'Pricing'], ['faq', 'FAQ']] as const;

function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <span className="grid size-9 place-items-center rounded-xl bg-ink text-base font-bold text-white" aria-hidden>K</span>
      <span className="text-lg font-semibold tracking-tight">Kivu POS</span>
    </span>
  );
}

function CtaLink({ href, children, tone = 'money', className }: { href: string; children: ReactNode; tone?: 'money' | 'light' | 'outline'; className?: string }) {
  return (
    <a
      href={href}
      className={cx(
        'inline-flex h-12 items-center justify-center gap-2 rounded-xl px-5 text-base font-medium transition-colors [&_svg]:size-4',
        tone === 'money' && 'bg-money-600 text-white shadow-xs hover:bg-money-700',
        tone === 'outline' && 'border border-zinc-300 bg-white text-zinc-900 hover:border-zinc-400 hover:bg-zinc-50',
        tone === 'light' && 'bg-white text-ink hover:bg-zinc-100',
        className
      )}
    >
      {children}
    </a>
  );
}

/* ------------------------------ Header ------------------------------ */

function Header() {
  const [open, setOpen] = useState(false);
  // Close the menu first: its height change would cancel a scroll started in the same frame.
  const go = (id: string) => { setOpen(false); requestAnimationFrame(() => requestAnimationFrame(() => scrollToSection(id))); };
  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200/70 bg-zinc-50/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <a href="#/welcome" onClick={e => { e.preventDefault(); window.scrollTo({ top: 0 }); }} aria-label="Kivu POS, back to top"><Logo /></a>
        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map(([id, label]) => (
            <button key={id} type="button" onClick={() => go(id)} className="rounded-lg px-3 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900">{label}</button>
          ))}
        </nav>
        <div className="hidden items-center gap-2 md:flex">
          <a href={SIGN_IN} className="rounded-lg px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900">Sign in</a>
          <a href={SIGN_UP} className="inline-flex h-9 items-center rounded-lg bg-ink px-4 text-sm font-medium text-white hover:bg-ink-soft">Start free trial</a>
        </div>
        <button type="button" className="grid size-10 place-items-center rounded-lg text-zinc-700 hover:bg-zinc-100 md:hidden" aria-expanded={open} aria-controls="mobile-nav" aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen(o => !o)}>
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </div>
      {open && (
        <nav id="mobile-nav" aria-label="Main" className="border-t border-zinc-200 bg-white px-5 pb-5 pt-2 md:hidden">
          {NAV.map(([id, label]) => (
            <button key={id} type="button" onClick={() => go(id)} className="block w-full rounded-lg px-2 py-3 text-left text-base font-medium text-zinc-800 hover:bg-zinc-50">{label}</button>
          ))}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <a href={SIGN_IN} className="inline-flex h-11 items-center justify-center rounded-lg border border-zinc-300 text-sm font-medium">Sign in</a>
            <a href={SIGN_UP} className="inline-flex h-11 items-center justify-center rounded-lg bg-ink text-sm font-medium text-white">Start free trial</a>
          </div>
        </nav>
      )}
    </header>
  );
}

/* ------------------------------ Hero ------------------------------ */

const DEMO_TILES = [
  { name: 'Primus 72cl', price: 1000, left: '140 left' },
  { name: 'Fanta 30cl', price: 600, left: '96 left' },
  { name: 'Brochette', price: 1500, left: '60 left' },
  { name: 'Sugar 1kg', price: 1600, left: '8 left', low: true }
];

/** An illustration built from the app's own interface pieces, with sample products. */
function SellIllustration() {
  return (
    <div className="relative sm:mb-20" role="img" aria-label="Illustration of the Kivu sell screen: product tiles, a cart of three items and a Charge button, with a balanced cash shift.">
      <div className="card overflow-hidden" aria-hidden>
        <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3">
          <span className="text-sm font-semibold">Point of sale</span>
          <span className="rounded-full bg-money-500/10 px-2 py-0.5 text-[11px] font-medium text-money-700">Shift open</span>
        </div>
        <div className="grid gap-3 p-4 sm:grid-cols-[1fr_190px] lg:grid-cols-1 xl:grid-cols-[1fr_190px]">
          <div className="grid grid-cols-2 gap-2.5">
            {DEMO_TILES.map(t => (
              <div key={t.name} className="rounded-lg border border-zinc-200 bg-white p-2.5">
                <p className="text-[13px] font-medium leading-snug">{t.name}</p>
                <p className="mt-0.5 whitespace-nowrap text-sm font-semibold tabular">{formatAmount(t.price)} RWF</p>
                <p className={cx('text-[11px] tabular', t.low ? 'text-amber-600' : 'text-zinc-500')}>{t.left}</p>
              </div>
            ))}
          </div>
          <div className="flex flex-col rounded-lg border border-zinc-200 bg-zinc-50/60 p-3">
            <p className="text-xs font-semibold text-zinc-500">Current sale</p>
            <ul className="mt-2 space-y-1.5 text-[13px]">
              <li className="flex justify-between"><span>2 × Primus</span><span className="tabular">2,000</span></li>
              <li className="flex justify-between"><span>1 × Fanta</span><span className="tabular">600</span></li>
              <li className="flex justify-between"><span>1 × Brochette</span><span className="tabular">1,500</span></li>
            </ul>
            <div className="mt-3 grid grid-cols-3 gap-1 text-center text-[10px] font-medium">
              <span className="rounded-md bg-ink py-1 text-white">Cash</span>
              <span className="rounded-md border border-zinc-200 bg-white py-1">MoMo</span>
              <span className="rounded-md border border-zinc-200 bg-white py-1">Bank</span>
            </div>
            <div className="mt-auto pt-3">
              <div className="flex justify-between text-sm font-semibold"><span>Total</span><span className="tabular">4,100 RWF</span></div>
              <div className="mt-2 rounded-lg bg-money-600 py-2 text-center text-sm font-medium text-white">Charge 4,100 RWF</div>
            </div>
          </div>
        </div>
      </div>
      <div className="card absolute -bottom-24 left-4 hidden w-56 p-3.5 sm:block lg:-left-6" aria-hidden>
        <p className="flex items-center gap-1.5 text-xs font-semibold text-zinc-500"><ClipboardCheck className="size-3.5" /> Shift closed</p>
        <div className="mt-2 space-y-1 text-[13px]">
          <div className="flex justify-between"><span className="text-zinc-500">Expected cash</span><span className="tabular">84,500</span></div>
          <div className="flex justify-between"><span className="text-zinc-500">Counted</span><span className="tabular">84,500</span></div>
        </div>
        <p className="mt-2 text-sm font-semibold text-money-700">Balanced</p>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-20 pt-12 sm:px-8 md:pt-20 lg:grid-cols-[1.05fr_1fr] lg:gap-16">
      <div>
        <p className="text-sm font-medium text-brand-600">For shops, bars and restaurants in Rwanda</p>
        <h1 className="mt-3 text-4xl font-semibold leading-[1.08] tracking-tight text-ink sm:text-5xl lg:text-[56px]">
          Every franc and every item, accounted for.
        </h1>
        <p className="mt-5 max-w-xl text-lg leading-relaxed text-zinc-600">
          Kivu is a point of sale with stock control and cash control built in. Sell at the counter, see every movement of stock and money, and give each person on your team their own login.
        </p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          <CtaLink href={SIGN_UP}>Start your 7-day free trial <ArrowRight /></CtaLink>
          <CtaLink href={SIGN_IN} tone="outline">Sign in</CtaLink>
        </div>
        <p className="mt-4 text-sm text-zinc-500">No payment needed to start. Works on the phone, tablet or computer you already have.</p>
      </div>
      <SellIllustration />
    </section>
  );
}

/* ------------------------------ Features ------------------------------ */

const PILLARS = [
  {
    icon: Store, title: 'Sell fast at the counter',
    text: 'Tap a product, search or scan a barcode, take payment and print the receipt.',
    points: ['Barcode scanner or phone camera', 'Cash, Mobile Money, bank or card', 'Sell by the piece or by the crate', 'Keeps selling when the internet drops']
  },
  {
    icon: Boxes, title: 'Stock you can trust',
    text: 'Stock only changes through a recorded movement, so every number has a reason behind it.',
    points: ['One ledger of sales, deliveries and adjustments', 'Low-stock alerts', 'Suppliers, purchases and what you owe', 'Opening stock is recorded as a movement too']
  },
  {
    icon: Banknote, title: 'Cash under control',
    text: 'Each cashier runs their own shift, from the opening float to the final count.',
    points: ['Cashiers count blind', 'Expected cash worked out for you', 'Shortages need a reason', 'Z-reports to print and sign']
  }
];

function Features() {
  return (
    <section id="features" tabIndex={-1} className="scroll-mt-20 border-y border-zinc-200/70 bg-white py-20 outline-none">
      <div className="mx-auto max-w-6xl px-5 sm:px-8">
        <h2 className="max-w-2xl text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Selling, stock and cash in one place</h2>
        <p className="mt-3 max-w-2xl text-lg text-zinc-600">The things that go missing in a busy shop are the things Kivu keeps a record of.</p>
        <div className="mt-12 grid gap-6 md:grid-cols-3">
          {PILLARS.map(({ icon: Icon, title, text, points }) => (
            <article key={title} className="rounded-2xl border border-zinc-200 bg-zinc-50/50 p-6">
              <span className="grid size-10 place-items-center rounded-xl bg-ink text-white"><Icon className="size-5" /></span>
              <h3 className="mt-5 text-lg font-semibold">{title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-zinc-600">{text}</p>
              <ul className="mt-5 space-y-2.5">
                {points.map(p => (
                  <li key={p} className="flex items-start gap-2.5 text-[15px] text-zinc-700"><Check className="mt-0.5 size-4 shrink-0 text-money-600" />{p}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------ Roles ------------------------------ */

const ROLES = [
  { icon: ShieldCheck, role: 'Owner', text: 'Sees everything: sales, profit, stock, cash and the activity of every person.' },
  { icon: UserRound, role: 'Manager', text: 'Runs the shop day to day: stock, suppliers, expenses, approvals and reports.' },
  { icon: ReceiptText, role: 'Cashier', text: 'Sells and runs their own cash shift. Cannot give discounts, and voids need a manager.' },
  { icon: Package, role: 'Stock clerk', text: 'Receives deliveries and asks for stock adjustments, without seeing money totals.' },
  { icon: Users, role: 'Waiter', text: 'Opens table bills and sends orders, in bars and restaurants.' },
  { icon: ChefHat, role: 'Kitchen / bar', text: 'Sees the order queue and marks items as served.' }
];

function Roles() {
  return (
    <section className="py-20">
      <div className="mx-auto grid max-w-6xl gap-12 px-5 sm:px-8 lg:grid-cols-[0.9fr_1.1fr]">
        <div>
          <h2 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Everyone signs in as themselves</h2>
          <p className="mt-3 text-lg leading-relaxed text-zinc-600">
            Staff sign in with their phone number and a 6-digit PIN. Each person sees only what their job needs, and every sale, void and stock change carries their name.
          </p>
          <p className="mt-4 text-[15px] leading-relaxed text-zinc-500">
            On Kivu Control, voids and stock adjustments by staff wait for a manager’s approval.
          </p>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2">
          {ROLES.map(({ icon: Icon, role, text }) => (
            <li key={role} className="card p-4">
              <p className="flex items-center gap-2 font-semibold"><Icon className="size-4 text-zinc-500" />{role}</p>
              <p className="mt-1.5 text-sm leading-relaxed text-zinc-600">{text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ------------------------------ Local fit ------------------------------ */

const LOCAL = [
  { icon: Smartphone, title: 'MTN and Airtel Mobile Money', text: 'Record how each customer paid, and see cash, MoMo and bank totals at the end of the day.' },
  { icon: Clock, title: 'Kigali business days', text: 'Days start and end on Kigali time, whatever the clock on the device says.' },
  { icon: WifiOff, title: 'Built for patchy internet', text: 'Sales made offline are kept on the device and sent once, when the connection returns.' },
  { icon: Printer, title: '80 mm thermal receipts', text: 'Print receipts and shift reports on the receipt printer connected to your phone or computer.' },
  { icon: Barcode, title: 'Scan what you sell', text: 'Use a USB or Bluetooth scanner, or the camera on supported phones and tablets.' },
  { icon: Truck, title: 'Suppliers and deliveries', text: 'Receive stock against a supplier and keep track of what you still owe them.' }
];

function LocalFit() {
  return (
    <section className="bg-ink py-20 text-white">
      <div className="mx-auto max-w-6xl px-5 sm:px-8">
        <h2 className="max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">Made for how Rwanda sells and pays</h2>
        <p className="mt-3 max-w-2xl text-lg text-zinc-400">Prices in whole Rwandan Francs, the payment methods your customers use, and a shop that keeps working when the network does not.</p>
        <div className="mt-12 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
          {LOCAL.map(({ icon: Icon, title, text }) => (
            <div key={title}>
              <span className="grid size-9 place-items-center rounded-lg bg-white/10"><Icon className="size-4" /></span>
              <h3 className="mt-4 font-semibold">{title}</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-zinc-400">{text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------ Pricing ------------------------------ */

const FEATURE_LABEL: Record<Feature, string> = {
  expenses: 'Expenses',
  suppliers: 'Suppliers and purchases',
  staff: 'Staff accounts and roles',
  shifts: 'Cash shifts and Z-reports',
  tables: 'Tables and orders for bars and restaurants',
  approvals: 'Approvals for voids and stock changes',
  audit: 'Activity log and exceptions'
};

function Pricing() {
  const monthly = PLANS.filter(p => !p.oneTime);
  const oneTime = PLANS.find(p => p.oneTime);
  return (
    <section id="pricing" tabIndex={-1} className="scroll-mt-20 py-20 outline-none">
      <div className="mx-auto max-w-6xl px-5 sm:px-8">
        <div className="max-w-2xl">
          <h2 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Simple monthly plans</h2>
          <p className="mt-3 text-lg text-zinc-600">Every new business starts with 7 days of Kivu Control for free. Then pick the plan that fits, and pay with Mobile Money.</p>
        </div>
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {monthly.map(p => {
            const popular = p.key === 'business';
            return (
              <article key={p.key} className={cx('relative flex flex-col rounded-2xl border bg-white p-6', popular ? 'border-ink shadow-[var(--shadow-pop)]' : 'border-zinc-200')}>
                {popular && <span className="absolute -top-3 left-6 rounded-full bg-ink px-2.5 py-1 text-xs font-medium text-white">For shops with staff</span>}
                <h3 className="font-semibold">{p.label}</h3>
                <p className="mt-1 min-h-10 text-sm text-zinc-600">{p.tagline}</p>
                <p className="mt-5"><span className="text-3xl font-semibold tracking-tight tabular">{formatAmount(p.price)}</span> <span className="text-sm text-zinc-500">RWF / month</span></p>
                <ul className="mt-6 flex-1 space-y-2.5 text-sm">
                  <li className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-money-600" />Point of sale, stock and reports</li>
                  {p.features.map(f => <li key={f} className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-money-600" />{FEATURE_LABEL[f]}</li>)}
                  {p.key === 'pro' && <li className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-money-600" />Priority support</li>}
                </ul>
                <a href={SIGN_UP} className={cx('mt-6 inline-flex h-10 items-center justify-center rounded-lg text-sm font-medium', popular ? 'bg-ink text-white hover:bg-ink-soft' : 'border border-zinc-300 hover:bg-zinc-50')}>Start free trial</a>
              </article>
            );
          })}
        </div>
        {oneTime && (
          <p className="mt-6 rounded-xl border border-zinc-200 bg-white px-5 py-4 text-[15px] text-zinc-600">
            <span className="font-semibold text-zinc-900">{oneTime.label}: {formatAmount(oneTime.price)} RWF, paid once.</span> {oneTime.tagline}
          </p>
        )}
      </div>
    </section>
  );
}

/* ------------------------------ FAQ ------------------------------ */

const FAQ = [
  { q: 'Does it work without internet?', a: 'Yes, for selling. Sales made offline are saved on the device and sent automatically when the connection comes back, and a sale is never recorded twice. Signing in, reports and other pages need internet.' },
  { q: 'What do I need to run it?', a: 'A phone, tablet or computer with a modern browser. You can install Kivu on the home screen like an app. A barcode scanner and an 80 mm receipt printer are optional.' },
  { q: 'Which payment methods can I record?', a: 'Cash, MTN Mobile Money, Airtel Money, and bank or card. Kivu records how each customer paid so the end-of-day totals per channel are right. It does not take the payment itself.' },
  { q: 'How does Kivu help stop losses?', a: 'Each person has their own login, so every action has a name on it. Stock changes only through a recorded movement. Cashiers count their drawer without seeing the expected amount, and any shortage needs a reason. On Kivu Control, voids and stock adjustments need a manager’s approval.' },
  { q: 'Are Kivu receipts RRA EBM fiscal receipts?', a: 'No, not yet. Kivu prints business receipts. For tax invoices, keep using your RRA EBM.' },
  { q: 'Who sees my data?', a: 'Only the people in your business, each limited by their role. Read the privacy policy for the details.' }
];

function Faq() {
  return (
    <section id="faq" tabIndex={-1} className="scroll-mt-20 border-t border-zinc-200/70 bg-white py-20 outline-none">
      <div className="mx-auto grid max-w-6xl gap-10 px-5 sm:px-8 lg:grid-cols-[0.8fr_1.2fr]">
        <h2 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Questions</h2>
        <div className="divide-y divide-zinc-200 border-y border-zinc-200">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="group py-1">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-lg py-4 text-left text-base font-medium [&::-webkit-details-marker]:hidden">
                {q}
                <span className="grid size-6 shrink-0 place-items-center rounded-full border border-zinc-300 text-zinc-500 transition-transform group-open:rotate-45" aria-hidden>+</span>
              </summary>
              <p className="pb-5 pr-10 text-[15px] leading-relaxed text-zinc-600">
                {a}{q === 'Who sees my data?' && <> <a className="font-medium text-brand-600 underline underline-offset-2" href="./legal/privacy.html">Privacy policy</a>.</>}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------ Closing ------------------------------ */

function Closing() {
  return (
    <section className="px-5 py-20 sm:px-8">
      <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-ink px-6 py-14 text-center text-white sm:px-12">
        <div className="absolute -right-24 -top-24 size-80 rounded-full bg-brand-600/30 blur-3xl" aria-hidden />
        <div className="absolute -bottom-28 -left-16 size-80 rounded-full bg-money-600/25 blur-3xl" aria-hidden />
        <div className="relative">
          <h2 className="mx-auto max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">Know where every franc went today.</h2>
          <p className="mx-auto mt-3 max-w-xl text-lg text-zinc-400">Create your business, add your products and make your first sale in minutes.</p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <CtaLink href={SIGN_UP}>Start your 7-day free trial <ArrowRight /></CtaLink>
            <CtaLink href={SIGN_IN} tone="light">Sign in</CtaLink>
          </div>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-zinc-200/70">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-5 py-8 text-sm text-zinc-500 sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <Logo />
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          <a className="hover:text-zinc-900" href="./legal/terms.html">Terms</a>
          <a className="hover:text-zinc-900" href="./legal/privacy.html">Privacy</a>
          <a className="hover:text-zinc-900" href={SIGN_IN}>Staff sign in</a>
          <span>By Platinum Tech</span>
        </p>
      </div>
    </footer>
  );
}

export default function Landing() {
  return (
    <div className="min-h-dvh bg-zinc-50">
      <a href="#main" onClick={e => { e.preventDefault(); scrollToSection('main'); }} className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:shadow">Skip to content</a>
      <Header />
      <main id="main" tabIndex={-1} className="outline-none">
        <Hero />
        <Features />
        <Roles />
        <LocalFit />
        <Pricing />
        <Faq />
        <Closing />
      </main>
      <Footer />
    </div>
  );
}

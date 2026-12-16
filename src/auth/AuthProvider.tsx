import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isMissingFunction, rpc, rows, supabase, friendlyError } from '@/lib/supabase';
import { useQueryClient } from '@tanstack/react-query';
import { enabledFeatures, planFor, roleCan, subscriptionAllowsAccess, subscriptionStatus, visiblePages, type Action, type Feature, type PageKey } from '@/lib/access';
import { watchShop } from '@/lib/liveShop';
import { useFeedback } from '@/components/feedback';
import type { Profile, Role, Section, Shop } from '@/lib/types';

type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'blocked'; message: string }
  | { status: 'ready' };

interface AuthContextValue {
  state: AuthState;
  session: Session | null;
  profile: Profile | null;
  shop: Shop | null;
  role: Role | null;
  isPlatformAdmin: boolean;
  features: Set<Feature>;
  /** Shop & bar businesses: the section this person works in ('both' for owners and staff not limited). */
  mySection: Section;
  pages: PageKey[];
  can: (action: Action) => boolean;
  hasFeature: (feature: Feature) => boolean;
  reloadShop: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** What decides access: when any of it changes, every page's data is fetched again. */
const accessKey = (sh: Shop | null, f: Record<string, boolean>) => sh
  ? JSON.stringify([sh.plan, subscriptionStatus(sh), sh.current_period_end, sh.trial_ends_at, sh.grace_ends_at, sh.platform_suspended, f])
  : '';

/** How often an open app checks its shop again, as a backup to Realtime. Faster while locked, so a
 *  payment opens it within seconds even where the live connection is blocked. */
const RECHECK_LOCKED_MS = 15_000;
const RECHECK_MS = 60_000;

async function loadOrCreateProfile(session: Session): Promise<Profile> {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
  if (error) throw error;
  if (data) return data as Profile;
  // First sign-in after sign-up: create the owner's shop, or join the shop that invited this staff member.
  const meta = (session.user.user_metadata || {}) as Record<string, string>;
  const invite = (meta.staff_invite_code || '').trim().toUpperCase();
  if (invite) await rpc('claim_staff_invite', { p_code: invite, p_full_name: meta.full_name || '' });
  else {
    const base = { p_shop_name: meta.shop_name || '', p_full_name: meta.full_name || '' };
    try {
      await rpc('create_owner_shop', { ...base, p_business_type: meta.business_type || 'retail', p_phone: meta.shop_phone || null, p_province: meta.province || null, p_district: meta.district || null });
    } catch (e) {
      // Database without migration 018: create the shop the old way (it starts as a retail shop).
      if (!isMissingFunction(e)) throw e;
      await rpc('create_owner_shop', base);
    }
  }
  const created = await supabase.from('profiles').select('*').eq('id', session.user.id).single();
  if (created.error) throw created.error;
  return created.data as Profile;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [mySection, setMySection] = useState<Section>('both');
  const loadedFor = useRef<string | null>(null);
  const lastAccess = useRef('');
  /** Bumped when the subscription dates alone change what is allowed (a plan ending while open). */
  const [clock, setClock] = useState(0);
  const qc = useQueryClient();
  const { toast } = useFeedback();

  /** silent: re-check in the background (no spinner, and a failure keeps what is on screen). */
  const load = useCallback(async (s: Session, silent = false) => {
    try {
      const p = await loadOrCreateProfile(s);
      const { data: shopRow, error } = await supabase.from('shops').select('*').eq('id', p.shop_id).single();
      if (error) throw error;
      const sh = shopRow as Shop;

      const flagRows = await rows<{ feature_key: string; enabled: boolean }>(
        supabase.from('shop_feature_flags').select('feature_key,enabled').eq('shop_id', sh.id)
      ).catch(() => []);
      const f: Record<string, boolean> = {};
      for (const r of flagRows) f[r.feature_key] = !!r.enabled;

      if (p.role !== 'owner') {
        if (!subscriptionAllowsAccess(sh)) throw new Error('This business subscription has ended. Ask the owner to renew Kivu.');
        if (!enabledFeatures(sh, f).has('staff')) throw new Error('Staff accounts need the Kivu Business plan or higher. Ask the owner to upgrade.');
        // select('*'): the section column only exists after migration 011.
        const { data: emp, error: empErr } = await supabase.from('employees').select('*').eq('shop_id', p.shop_id).eq('user_id', s.user.id).maybeSingle();
        if (empErr) throw empErr;
        if (!emp || emp.active === false) throw new Error('This staff account has been disabled. Ask the owner or a manager to reactivate it.');
        setMySection(emp.section === 'shop' || emp.section === 'bar' ? emp.section : 'both');
      } else setMySection('both');

      const admin = await supabase.rpc('is_duka_admin');
      setIsPlatformAdmin(!admin.error && admin.data === true);
      setProfile(p);
      setShop(sh);
      setFlags(f);
      setState({ status: 'ready' });
      loadedFor.current = s.user.id;
    } catch (err) {
      if (silent) return;
      loadedFor.current = null;
      setState({ status: 'blocked', message: friendlyError(err) });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const apply = (s: Session | null) => {
      if (cancelled) return;
      setSession(s);
      if (!s) {
        loadedFor.current = null;
        setProfile(null); setShop(null); setFlags({}); setIsPlatformAdmin(false);
        setState({ status: 'signed-out' });
        return;
      }
      // Token refreshes and repeat events for the same user: nothing to reload.
      if (loadedFor.current === s.user.id) return;
      loadedFor.current = s.user.id;
      setState({ status: 'loading' });
      void load(s);
    };
    supabase.auth.getSession().then(({ data }) => apply(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => apply(s));
    return () => { cancelled = true; sub.subscription.unsubscribe(); };
  }, [load]);

  /** Reads the shop row (and its feature switches) again. Called by Realtime, by the payment page
   *  and on a timer, so a payment or plan change shows on every open device without a refresh. */
  const reloadShop = useCallback(async () => {
    if (!profile) return;
    const { data } = await supabase.from('shops').select('*').eq('id', profile.shop_id).single();
    if (!data) return;
    const flagRows = await rows<{ feature_key: string; enabled: boolean }>(
      supabase.from('shop_feature_flags').select('feature_key,enabled').eq('shop_id', profile.shop_id)
    ).catch(() => null);
    // Keep the same objects when nothing changed, so a routine check does not redraw every page.
    const sh = data as Shop;
    setShop(prev => (JSON.stringify(prev) === JSON.stringify(sh) ? prev : sh));
    if (flagRows) {
      const f: Record<string, boolean> = {};
      for (const r of flagRows) f[r.feature_key] = !!r.enabled;
      setFlags(prev => (JSON.stringify(prev) === JSON.stringify(f) ? prev : f));
    }
    // Staff: the owner may have moved them to another section (Shop & bar).
    if (profile.role !== 'owner') {
      const emp = await supabase.from('employees').select('*').eq('shop_id', profile.shop_id).eq('user_id', profile.id).maybeSingle();
      const sec = emp.data?.section;
      if (!emp.error) setMySection(sec === 'shop' || sec === 'bar' ? sec : 'both');
    }
  }, [profile]);

  // When the plan, its status or a feature switch changes (a payment, an upgrade, the end of a
  // subscription), fetch every page's data again so newly unlocked things show straight away.
  useEffect(() => {
    if (state.status !== 'ready' || !shop) return;
    const key = accessKey(shop, flags);
    const before = lastAccess.current;
    lastAccess.current = key;
    if (!before || before === key) return;
    void qc.invalidateQueries();
    const prev = JSON.parse(before) as [string, string];
    const nowAllowed = subscriptionAllowsAccess(shop);
    const wasAllowed = ['trial', 'active', 'grace'].includes(prev[1]);
    if (nowAllowed && (!wasAllowed || prev[0] !== shop.plan)) {
      toast('success', `${planFor(shop.plan).label} is active`, 'Everything in your plan is unlocked.');
    }
  }, [state.status, shop, flags, qc, toast, clock]);

  // Live updates: Realtime first, then a check whenever the app comes back to the screen or back
  // online, and on a timer (which also notices a subscription running out while the app is open).
  useEffect(() => {
    if (state.status !== 'ready' || !shop?.id) return;
    const stop = watchShop(shop.id, () => { void reloadShop(); });
    const recheck = () => { if (document.visibilityState === 'visible') void reloadShop(); };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('online', recheck);
    return () => { stop(); document.removeEventListener('visibilitychange', recheck); window.removeEventListener('online', recheck); };
  }, [state.status, shop?.id, reloadShop]);
  const locked = !!shop && !subscriptionAllowsAccess(shop);
  const shopNow = useRef<Shop | null>(null);
  const shownStatus = useRef('');
  shopNow.current = shop;
  shownStatus.current = subscriptionStatus(shop);
  useEffect(() => {
    if (state.status !== 'ready') return;
    const timer = window.setInterval(() => {
      void reloadShop();
      // The dates alone can end a trial or a month while the app is open: redraw only then.
      if (subscriptionStatus(shopNow.current) !== shownStatus.current) setClock(c => c + 1);
    }, locked ? RECHECK_LOCKED_MS : RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [state.status, locked, reloadShop]);

  // A staff member stopped at sign-in ("subscription has ended", "account disabled") gets in as soon
  // as the owner renews or turns the account back on, without signing in again.
  useEffect(() => {
    if (state.status !== 'blocked' || !session) return;
    const retry = () => { if (document.visibilityState === 'visible') void load(session, true); };
    const timer = window.setInterval(retry, RECHECK_LOCKED_MS);
    document.addEventListener('visibilitychange', retry);
    window.addEventListener('online', retry);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', retry); window.removeEventListener('online', retry); };
  }, [state.status, session, load]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const role = profile?.role ?? null;
    const features = enabledFeatures(shop, flags);
    return {
      state, session, profile, shop, role, isPlatformAdmin, features, mySection,
      pages: role ? visiblePages(role, shop, features, isPlatformAdmin, mySection) : [],
      can: (action: Action) => roleCan(role ?? undefined, action),
      hasFeature: (feature: Feature) => features.has(feature),
      reloadShop, signOut
    };
    // clock: re-evaluate the subscription dates as time passes (a plan ending while the app is open).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, session, profile, shop, flags, isPlatformAdmin, mySection, reloadShop, signOut, clock]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Signed-in, fully loaded context. Only call inside routes rendered when state is 'ready'. */
export function useShop() {
  const auth = useAuth();
  if (!auth.shop || !auth.profile || !auth.role || !auth.session) throw new Error('Shop context is not ready');
  return { ...auth, shop: auth.shop, profile: auth.profile, role: auth.role, session: auth.session };
}

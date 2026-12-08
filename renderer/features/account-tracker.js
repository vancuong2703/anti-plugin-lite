// Tracks Antigravity signed-in account, sign-out transitions, and quota snapshots for Account History.
import { extractQuotaGroups } from './quota.js';

export function readAuthSnapshot(state) {
  const authState = state?.authState?.current?.state ?? null;
  const us = state?.userStatus ?? {};
  const email = typeof us.email === 'string' ? us.email.trim() : '';
  const name = typeof us.name === 'string' ? us.name.trim() : '';
  const planName = String(us.planStatus?.planInfo?.planName ?? us.userTier?.name ?? '').trim();
  const signedIn = authState === 'signedIn' || (authState == null && Boolean(email));
  const explicitSignedOut = Boolean(authState && authState !== 'signedIn');
  return { authState, signedIn, explicitSignedOut, email, name, planName };
}

export const accountTrackerFeature = {
  id: 'account-tracker',
  settingKey: 'accountHistory',
  requires: ['store'],
  mount(ctx) {
    const callRpc = (m, p) => (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc.call(m, p));
    let disposed = false;
    let scheduled = false;
    let lastSig = '';
    let lastEmail = '';
    let lastGroups = [];
    let quotaFetchedForEmail = '';
    let fetchingQuota = false;

    function dispatchSynced() {
      try {
        const Ev = globalThis.CustomEvent;
        if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:accounts-synced'));
      } catch { /* ignore */ }
    }

    async function fetchQuotaAndSync(force = false) {
      if (disposed || fetchingQuota) return;
      const snap = readAuthSnapshot(ctx.caps.store?.getState?.());
      if (!snap.signedIn || !snap.email) return;
      if (!force && quotaFetchedForEmail === snap.email) return;
      const svc = ctx.caps.service;
      if (typeof svc?.retrieveUserQuotaSummary !== 'function') return;
      fetchingQuota = true;
      try {
        const summary = await svc.retrieveUserQuotaSummary({});
        if (disposed) return;
        const groups = extractQuotaGroups(summary);
        if (groups.length) {
          lastGroups = groups;
          quotaFetchedForEmail = snap.email;
        }
        await syncNow(true);
      } catch { /* ignore quota fetch errors */ } finally {
        fetchingQuota = false;
      }
    }

    async function syncNow(force = false) {
      if (disposed) return;
      let state = null;
      try { state = ctx.caps.store?.getState?.(); } catch { state = null; }
      const snap = readAuthSnapshot(state);

      if (snap.explicitSignedOut) {
        lastGroups = [];
        lastEmail = '';
        quotaFetchedForEmail = '';
        const sig = 'signed_out';
        if (!force && sig === lastSig) return;
        lastSig = sig;
        try {
          await callRpc('accounts.sync', { signedIn: false });
          dispatchSynced();
        } catch { /* ignore */ }
        return;
      }

      if (!snap.signedIn || !snap.email) return;

      if (snap.email !== lastEmail) {
        lastEmail = snap.email;
        lastGroups = [];
        quotaFetchedForEmail = '';
      }

      const payload = {
        signedIn: true,
        email: snap.email,
        name: snap.name,
        planName: snap.planName,
        groups: lastGroups,
      };
      const sig = JSON.stringify(payload);
      if (!force && sig === lastSig) return;
      lastSig = sig;
      try {
        await callRpc('accounts.sync', payload);
        dispatchSynced();
      } catch { /* ignore */ }

      if (!lastGroups.length && quotaFetchedForEmail !== snap.email) {
        void fetchQuotaAndSync(false);
      }
    }

    function scheduleSync() {
      if (scheduled || disposed) return;
      scheduled = true;
      Promise.resolve().then(() => {
        scheduled = false;
        void syncNow(false);
      });
    }

    const onQuotaUpdated = (ev) => {
      const summary = ev?.detail?.summary;
      if (!summary) return;
      const groups = extractQuotaGroups(summary);
      if (!groups.length) return;
      const snap = readAuthSnapshot(ctx.caps.store?.getState?.());
      if (snap.signedIn && snap.email) {
        lastEmail = snap.email;
        lastGroups = groups;
        quotaFetchedForEmail = snap.email;
        void syncNow(false);
      }
    };

    const onRefresh = () => {
      void fetchQuotaAndSync(true);
    };

    document.addEventListener?.('agy-lite:quota-updated', onQuotaUpdated);
    document.addEventListener?.('agy-lite:accounts-refresh', onRefresh);
    const unsubStore = typeof ctx.caps.store?.subscribe === 'function'
      ? ctx.caps.store.subscribe(scheduleSync)
      : null;

    void syncNow(false);

    return () => {
      disposed = true;
      unsubStore?.();
      document.removeEventListener?.('agy-lite:quota-updated', onQuotaUpdated);
      document.removeEventListener?.('agy-lite:accounts-refresh', onRefresh);
    };
  },
};

// Automatic background runtime tracker for Quota Bar USD Value Meter.
// Feeds live auth & quota snapshots into sidecar `quotaMeter.tick` with zero extra network polling.
import { readAuthSnapshot } from './account-tracker.js';
import { extractQuotaGroups } from './quota.js';

export const quotaMeterFeature = {
  id: 'quota-meter',
  settingKey: 'quotaMeter',
  requires: ['store'],
  mount(ctx) {
    const callRpc = (m, p) => (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc.call(m, p));
    let disposed = false;
    let scheduled = false;
    let lastEmail = '';
    let lastAuthSig = '';
    let lastGroups = [];
    let quotaFetchedForEmail = '';
    let fetchingQuota = false;

    function dispatchUpdated() {
      try {
        const Ev = globalThis.CustomEvent;
        if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:quota-meter-updated'));
      } catch { /* ignore */ }
    }

    async function fetchQuotaAndTick(force = false) {
      if (disposed || fetchingQuota) return;
      let state = null;
      try { state = ctx.caps.store?.getState?.(); } catch { state = null; }
      const snap = readAuthSnapshot(state);
      if (!snap.signedIn || !snap.email) return;
      if (!force && quotaFetchedForEmail === snap.email) return;
      const svc = ctx.caps.quota;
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
        await tickNow(true);
      } catch { /* ignore quota fetch errors */ } finally {
        fetchingQuota = false;
      }
    }

    async function tickNow(force = false) {
      if (disposed) return;
      let state = null;
      try { state = ctx.caps.store?.getState?.(); } catch { state = null; }
      const snap = readAuthSnapshot(state);

      if (snap.explicitSignedOut) {
        lastGroups = [];
        lastEmail = '';
        quotaFetchedForEmail = '';
        const authSig = 'signed_out';
        if (!force && authSig === lastAuthSig) return;
        lastAuthSig = authSig;
        try {
          await callRpc('quotaMeter.tick', { signedIn: false });
          dispatchUpdated();
        } catch { /* ignore */ }
        return;
      }

      if (!snap.signedIn || !snap.email) return;

      if (snap.email !== lastEmail) {
        lastEmail = snap.email;
        lastGroups = [];
        quotaFetchedForEmail = '';
      }

      const authSig = `${snap.email}|${snap.planName}|${lastGroups.length}`;
      if (!force && authSig === lastAuthSig) return;
      lastAuthSig = authSig;

      try {
        await callRpc('quotaMeter.tick', {
          signedIn: true,
          email: snap.email,
          name: snap.name,
          planName: snap.planName,
          groups: lastGroups,
        });
        dispatchUpdated();
      } catch { /* ignore */ }

      if (!lastGroups.length && quotaFetchedForEmail !== snap.email) {
        void fetchQuotaAndTick(false);
      }
    }

    function scheduleTick() {
      if (scheduled || disposed) return;
      scheduled = true;
      Promise.resolve().then(() => {
        scheduled = false;
        void tickNow(false);
      });
    }

    const onQuotaUpdated = (ev) => {
      const summary = ev?.detail?.summary;
      if (!summary) return;
      const groups = extractQuotaGroups(summary);
      if (!groups.length) return;
      let state = null;
      try { state = ctx.caps.store?.getState?.(); } catch { state = null; }
      const snap = readAuthSnapshot(state);
      if (snap.signedIn && snap.email) {
        lastEmail = snap.email;
        lastGroups = groups;
        quotaFetchedForEmail = snap.email;
        // Always tick on fresh quota poll so WAL-grace generations and time-passed resets are processed.
        void tickNow(true);
      }
    };

    const onRefresh = () => {
      void fetchQuotaAndTick(true);
    };

    document.addEventListener?.('agy-lite:quota-updated', onQuotaUpdated);
    document.addEventListener?.('agy-lite:quota-meter-refresh', onRefresh);
    const unsubStore = typeof ctx.caps.store?.subscribe === 'function'
      ? ctx.caps.store.subscribe(scheduleTick)
      : null;

    void tickNow(false);

    return () => {
      disposed = true;
      unsubStore?.();
      document.removeEventListener?.('agy-lite:quota-updated', onQuotaUpdated);
      document.removeEventListener?.('agy-lite:quota-meter-refresh', onRefresh);
    };
  },
};

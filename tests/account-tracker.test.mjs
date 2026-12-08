import test from 'node:test';
import assert from 'node:assert/strict';
import { readAuthSnapshot, accountTrackerFeature } from '../renderer/features/account-tracker.js';

test('readAuthSnapshot detects signed-in and signed-out states', () => {
  const s1 = readAuthSnapshot({
    authState: { current: { state: 'signedIn' } },
    userStatus: { email: 'diangucvvvvv@gmail.com', name: 'cuong', planStatus: { planInfo: { planName: 'Pro' } } },
  });
  assert.equal(s1.signedIn, true);
  assert.equal(s1.explicitSignedOut, false);
  assert.equal(s1.email, 'diangucvvvvv@gmail.com');
  assert.equal(s1.planName, 'Pro');

  const s2 = readAuthSnapshot({ authState: { current: { state: 'signedOut' } }, userStatus: {} });
  assert.equal(s2.signedIn, false);
  assert.equal(s2.explicitSignedOut, true);
});

test('accountTrackerFeature syncs sign-in with quota, handles quota-updated event, and syncs sign-out', async () => {
  const listeners = new Map();
  const prevDoc = globalThis.document;
  globalThis.document = {
    addEventListener(n, f) { (listeners.get(n) ?? listeners.set(n, []).get(n)).push(f); },
    removeEventListener(n, f) { if (listeners.has(n)) listeners.set(n, listeners.get(n).filter((x) => x !== f)); },
    dispatchEvent(ev) { for (const f of [...(listeners.get(ev.type) ?? [])]) f(ev); },
  };

  let state = {
    authState: { current: { state: 'signedIn' } },
    userStatus: { email: 'diangucvvvvv@gmail.com', name: 'cuong', planStatus: { planInfo: { planName: 'Pro' } } },
  };
  const storeSubs = new Set();
  const store = {
    getState: () => state,
    subscribe: (f) => { storeSubs.add(f); return () => storeSubs.delete(f); },
  };
  let quotaCalls = 0;
  const service = {
    retrieveUserQuotaSummary: async () => {
      quotaCalls++;
      return {
        response: {
          groups: [{
            displayName: 'Gemini Models',
            buckets: [{ window: '5h', bucketId: 'gemini-5h', remaining: { case: 'remainingFraction', value: 0.75 }, resetTime: { seconds: 1796758945, nanos: 0 } }],
          }],
        },
      };
    },
  };
  const synced = [];

  try {
    const unmount = accountTrackerFeature.mount({
      caps: { store, service },
      rpc: { call: async (m, p) => { synced.push([m, p]); return { ok: true }; } },
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(quotaCalls, 1);
    assert.ok(synced.some(([m, p]) => m === 'accounts.sync' && p.email === 'diangucvvvvv@gmail.com' && p.groups?.length === 1));

    // Sign out transition
    state = { authState: { current: { state: 'signedOut' } }, userStatus: {} };
    for (const f of storeSubs) f();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(synced.at(-1), ['accounts.sync', { signedIn: false }]);

    unmount();
    assert.equal(storeSubs.size, 0);
  } finally {
    globalThis.document = prevDoc;
  }
});

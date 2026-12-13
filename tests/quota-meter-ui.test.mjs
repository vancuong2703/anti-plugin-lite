import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuotaMeterUi } from '../renderer/features/quota-meter-ui.js';

function fakeNode(tag) {
  return {
    nodeType: 1, tag, attrs: {}, children: [], parentNode: null, style: {}, className: '', listeners: {}, value: '', disabled: false,
    get textContent() { return this._t ?? this.children.map((c) => (c.nodeType === 3 ? c.t : c.textContent)).join(''); },
    set textContent(v) { this._t = v; },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'disabled') this.disabled = true;
    },
    getAttribute(k) { return this.attrs[k] ?? null; },
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'disabled') this.disabled = false;
    },
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    },
    addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
    click() { for (const f of [...(this.listeners.click ?? [])]) f({ target: this, stopPropagation() {} }); },
    trigger(type, ev = {}) { for (const f of [...(this.listeners[type] ?? [])]) f({ target: this, ...ev }); },
    append(...c) {
      for (const x of c) {
        if (x.nodeType === 3) { this.children.push(x); continue; }
        if (x.parentNode) {
          const idx = x.parentNode.children.indexOf(x);
          if (idx >= 0) x.parentNode.children.splice(idx, 1);
        }
        x.parentNode = this;
        this.children.push(x);
      }
    },
    replaceChildren(...c) {
      for (const x of this.children) if (x.nodeType === 1) x.parentNode = null;
      this.children = [];
      this.append(...c);
    },
  };
}

function find(root, attr, val = undefined) {
  if (!root || !root.children) return null;
  for (const c of root.children) {
    if (c.nodeType !== 1) continue;
    if (attr in c.attrs && (val === undefined || c.attrs[attr] === String(val))) return c;
    const hit = find(c, attr, val);
    if (hit) return hit;
  }
  return null;
}

function installFakeDom() {
  const prevDoc = globalThis.document;
  const body = fakeNode('body');
  const head = fakeNode('head');
  globalThis.document = {
    body,
    head,
    documentElement: body,
    getElementById: (id) => find(head, 'id', id),
    createElement: fakeNode,
    createElementNS: (_ns, t) => fakeNode(t),
    createTextNode: (t) => ({ nodeType: 3, t }),
  };
  return {
    body,
    restore: () => { globalThis.document = prevDoc; },
  };
}

const tick = () => new Promise((r) => setImmediate(r));

test('quotaMeterUi renders disabled card when setting is off and triggers enable callback', () => {
  const dom = installFakeDom();
  let enabled = false;
  try {
    const ui = createQuotaMeterUi({
      rpc: { call: async () => ({ ok: true }) },
      getLang: () => 'vi',
      getSettings: () => ({ quotaMeter: false }),
      onEnableQuotaMeter: () => { enabled = true; },
      C: { btn: 'b', btnPrimary: 'bp', badge: 'bg' },
    });
    const root = ui.render();
    assert.match(root.textContent, /Đo giá trị quota đang tắt/);
    const btn = find(root, 'data-agy-lite-qm-enable');
    assert.ok(btn);
    btn.click();
    assert.equal(enabled, true);
    ui.unmount();
  } finally {
    dom.restore();
  }
});

test('quotaMeterUi launcher & 880x620 modal: overview, history filter/expand/delete, pricing edit, account switch, close', async () => {
  const dom = installFakeDom();
  const calls = [];
  let runsAcc1 = [
    {
      id: 'run_1',
      email: 'acc1@example.com',
      planName: 'Pro',
      groupKey: 'gemini',
      groupName: 'Gemini Models',
      window: '5h',
      startedAt: 1796800000000,
      endedAt: 1796803600000,
      endReason: 'reset',
      startRemaining: 1.0,
      endRemaining: 0.4,
      quotaUsed: 0.6,
      costUsd: 18,
      estimatedFullBarUsd: 30,
      unpricedRequests: 0,
      tokens: { input: 1_000_000, output: 1_000_000, cacheRead: 0, requests: 12 },
      models: [{ modelKey: 'gemini-4-neon', label: 'Gemini 4 Neon', input: 1_000_000, output: 1_000_000, cacheRead: 0, requests: 12, costUsd: 18, priced: true }],
    },
    {
      id: 'run_2',
      email: 'acc1@example.com',
      planName: 'Pro',
      groupKey: 'claude',
      groupName: 'Claude and GPT models',
      window: 'weekly',
      startedAt: 1796800000000,
      endedAt: 1796805600000,
      endReason: 'account_switch',
      startRemaining: 1.0,
      endRemaining: 0.9,
      quotaUsed: 0.1,
      costUsd: 20,
      estimatedFullBarUsd: 200,
      unpricedRequests: 0,
      tokens: { input: 5_000_000, output: 0, cacheRead: 0, requests: 5 },
      models: [{ modelKey: 'claude-opus-5-5', label: 'Claude Opus 5.5', input: 5_000_000, output: 0, cacheRead: 0, requests: 5, costUsd: 20, priced: true }],
    },
  ];
  const pricing = {
    defaults: [
      { model: 'gemini-4-neon', group: 'gemini', input: 3, cache: 0.15, output: 15 },
      { model: 'claude-opus-5-5', group: 'claude', input: 4, cache: 0.2, output: 20 },
    ],
    overrides: {},
    discoveredModels: [],
  };

  const rpc = {
    call: async (method, params) => {
      calls.push([method, params]);
      if (method === 'quotaMeter.summary') {
        return {
          ok: true,
          activeAccount: 'acc1@example.com',
          pricing,
          accounts: [
            {
              email: 'acc1@example.com',
              isActive: true,
              planName: 'Pro',
              runCount: runsAcc1.length,
              totalCostUsd: 38,
              liveBars: [{
                id: 'live_1', email: 'acc1@example.com', groupKey: 'gemini', groupName: 'Gemini Models', window: '5h',
                startRemaining: 1, lastRemaining: 0.8, confirmedQuotaUsed: 0.2, confirmedCostUsd: 6, pendingCostUsd: 0,
                liveEstimatedFullBarUsd: 30, canFinalize: true, exhaustedRecorded: false, confirmedTokens: { requests: 4 },
              }],
              summaries: [
                {
                  groupKey: 'gemini', groupName: 'Gemini Models', window: '5h', runCount: 1, fullRunCount: 0, partialRunCount: 1,
                  totalQuotaUsed: 0.6, totalCostUsd: 18, weightedAvgFullBarUsd: 30, simpleAvgFullBarUsd: 30, minFullBarUsd: 30, maxFullBarUsd: 30,
                  totalTokens: { input: 1_000_000, output: 1_000_000, cacheRead: 0, requests: 12, unpricedRequests: 0 },
                },
              ],
            },
            {
              email: 'acc2@example.com',
              isActive: false,
              planName: 'Ultra',
              runCount: 0,
              totalCostUsd: 0,
              liveBars: [],
              summaries: [],
            },
          ],
        };
      }
      if (method === 'quotaMeter.accountDetail') {
        const isAcc1 = params.email === 'acc1@example.com';
        return {
          ok: true,
          email: params.email,
          isActive: isAcc1,
          planName: isAcc1 ? 'Pro' : 'Ultra',
          totalCostUsd: isAcc1 ? 38 : 0,
          liveBars: isAcc1 ? [{
            id: 'live_1', email: 'acc1@example.com', groupKey: 'gemini', groupName: 'Gemini Models', window: '5h',
            startRemaining: 1, lastRemaining: 0.8, confirmedQuotaUsed: 0.2, confirmedCostUsd: 6, pendingCostUsd: 0,
            liveEstimatedFullBarUsd: 30, canFinalize: true, exhaustedRecorded: false,
            confirmedTokens: { input: 2_000_000, output: 0, cacheRead: 500_000, requests: 4 },
            confirmedModels: [{
              modelKey: 'gemini-4-neon-xhigh', pricingKey: 'gemini-4-neon', label: 'Gemini 4 Neon (XHigh)', role: '',
              input: 2_000_000, output: 0, cacheRead: 500_000, thinking: 0, requests: 4,
              rate: { input: 3, cache: 0.15, output: 15 }, costUsd: 6.075, priced: true,
            }],
            pendingTokens: { input: 0, output: 0, cacheRead: 0, requests: 0 },
            pendingModels: [],
          }] : [],
          summaries: isAcc1 ? [{
            groupKey: 'gemini', groupName: 'Gemini Models', window: '5h', runCount: runsAcc1.length, fullRunCount: 0, partialRunCount: runsAcc1.length,
            totalQuotaUsed: 0.6, totalCostUsd: 18, weightedAvgFullBarUsd: 30, simpleAvgFullBarUsd: 30, minFullBarUsd: 30, maxFullBarUsd: 30,
            totalTokens: { input: 1_000_000, output: 1_000_000, cacheRead: 0, requests: 12, unpricedRequests: 0 },
            models: [{
              modelKey: 'gemini-4-neon-xhigh', pricingKey: 'gemini-4-neon', label: 'Gemini 4 Neon (XHigh)', role: '',
              input: 1_000_000, output: 1_000_000, cacheRead: 0, thinking: 0, requests: 12,
              rate: { input: 3, cache: 0.15, output: 15 }, costUsd: 18, priced: true,
            }],
          }] : [],
          runs: isAcc1 ? [...runsAcc1] : [],
          pricing,
        };
      }
      if (method === 'quotaMeter.deleteRun') {
        runsAcc1 = runsAcc1.filter((r) => r.id !== params.runId);
        return { ok: true, removed: true };
      }
      if (method === 'quotaMeter.setPricing') {
        pricing.overrides = params.resetDefaults ? {} : (params.overrides || {});
        return { ok: true, pricing };
      }
      return { ok: true };
    },
  };

  try {
    const ui = createQuotaMeterUi({
      rpc,
      getLang: () => 'vi',
      getSettings: () => ({ quotaMeter: true }),
      C: { btn: 'b', btnPrimary: 'bp', btnGhost: 'bg', badge: 'bd', navSel: 'ns', navUns: 'nu', navSelSpan: 'nss', navUnsSpan: 'nus', segWrap: 'sw', segActive: 'sa', segIdle: 'si' },
    });

    await ui.load();
    const root = ui.getRoot();
    assert.ok(find(root, 'data-agy-lite-qm-account', 'acc1@example.com'));
    assert.ok(find(root, 'data-agy-lite-qm-account', 'acc2@example.com'));
    assert.match(root.textContent, /\$30\.00/);

    // Open dedicated modal for acc1
    find(root, 'data-agy-lite-qm-open', 'acc1@example.com').click();
    await tick(); await tick();
    const modal = find(dom.body, 'data-agy-lite-qm-modal', 'true');
    assert.ok(modal);
    assert.equal(ui.isModalOpen(), true);
    assert.match(modal.textContent, /acc1@example\.com/);
    // Overview tab shows per-model In / Cache / Out breakdown on both Live bars and Bucket summaries
    const liveModels = find(modal, 'data-agy-lite-qm-live-models', 'true');
    assert.ok(liveModels);
    assert.match(liveModels.textContent, /Gemini 4 Neon \(XHigh\)/);
    assert.match(liveModels.textContent, /In 2\.00M/);
    assert.match(liveModels.textContent, /Cache 500\.0K/);
    const sumModels = find(modal, 'data-agy-lite-qm-summary-models', 'true');
    assert.ok(sumModels);
    assert.match(sumModels.textContent, /Gemini 4 Neon \(XHigh\)/);
    assert.match(sumModels.textContent, /In 1\.00M/);

    // Switch to History tab -> filter by weekly -> detail is expanded by default -> toggle collapse & re-expand -> delete run_2
    find(modal, 'data-agy-lite-qm-tab', 'history').click();
    const run1El = find(modal, 'data-agy-lite-qm-run', 'run_1');
    const run2El = find(modal, 'data-agy-lite-qm-run', 'run_2');
    assert.ok(run1El);
    assert.ok(run2El);
    // Small sample badge appears on run_2 (quotaUsed 0.1 < 0.15) and NOT on run_1 (quotaUsed 0.6)
    assert.doesNotMatch(run1El.textContent, /Mẫu nhỏ/);
    assert.match(run2El.textContent, /Mẫu nhỏ/);
    find(modal, 'data-agy-lite-qm-filter-window', 'weekly').click();
    assert.equal(find(modal, 'data-agy-lite-qm-run', 'run_1'), null);
    assert.ok(find(modal, 'data-agy-lite-qm-run', 'run_2'));
    // Expanded by default: full per-model In/Cache/Out detail visible immediately
    assert.ok(find(modal, 'data-agy-lite-qm-run-detail', 'run_2'));
    assert.match(find(modal, 'data-agy-lite-qm-run-detail', 'run_2').textContent, /Claude Opus 5\.5/);
    assert.match(find(modal, 'data-agy-lite-qm-run-detail', 'run_2').textContent, /In 5\.00M/);
    // Toggle collapses and re-expands cleanly
    find(modal, 'data-agy-lite-qm-run-toggle', 'run_2').click();
    assert.equal(find(modal, 'data-agy-lite-qm-run-detail', 'run_2'), null);
    find(modal, 'data-agy-lite-qm-run-toggle', 'run_2').click();
    assert.ok(find(modal, 'data-agy-lite-qm-run-detail', 'run_2'));
    find(modal, 'data-agy-lite-qm-run-del', 'run_2').click();
    await tick(); await tick();
    assert.equal(find(modal, 'data-agy-lite-qm-run', 'run_2'), null);

    // Switch to Pricing tab -> edit gemini-4-neon input -> save
    find(modal, 'data-agy-lite-qm-tab', 'pricing').click();
    const inp = find(modal, 'data-agy-lite-qm-price-input', 'gemini-4-neon:input');
    assert.ok(inp);
    inp.value = '5';
    inp.trigger('input');
    find(modal, 'data-agy-lite-qm-price-save').click();
    await tick(); await tick();
    const saveCall = calls.find(([m]) => m === 'quotaMeter.setPricing');
    assert.ok(saveCall);
    assert.deepEqual(saveCall[1].overrides['gemini-4-neon'], { input: 5, cache: 0.15, output: 15 });

    // Switch account via header <select>
    const switcher = find(modal, 'data-agy-lite-qm-account-switch');
    assert.ok(switcher);
    switcher.value = 'acc2@example.com';
    switcher.trigger('change');
    await tick(); await tick();
    assert.match(modal.textContent, /acc2@example\.com/);

    // Close modal
    assert.equal(ui.closeModal(), true);
    assert.equal(ui.isModalOpen(), false);
    assert.equal(find(dom.body, 'data-agy-lite-qm-modal'), null);
    ui.unmount();
  } finally {
    dom.restore();
  }
});

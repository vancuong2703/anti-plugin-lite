import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sidebarQuotaModel, fmtCompactCountdown } from '../renderer/features/quota.js';
import { sidebarQuotaFeature, buildSidebarQuotaCss } from '../renderer/features/sidebar-quota.js';

test('sidebarQuotaFeature ignores older account RPC responses and responses after disposal', async () => {
  const head = fakeNode('head');
  const body = fakeNode('body');
  const sidebar = fakeNode('nav');
  body.append(sidebar);
  const listeners = new Map();
  const savedDoc = globalThis.document;
  globalThis.document = {
    head, documentElement: head, body,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t),
    createTextNode: (t) => ({ nodeType: 3, t }), getElementById: () => null,
    querySelector: (sel) => sel.includes('Sidebar') ? sidebar : null,
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t), dispatchEvent: () => {},
  };
  const pending = [];
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const payload = (email) => ({ recommendation: {
    shouldSwitch: true, urgency: 'high', activeUsable: 0,
    recommended: { email, targetUsable: 100 },
  } });
  let un;
  try {
    un = sidebarQuotaFeature.mount({
      caps: { quota: { retrieveUserQuotaSummary: async () => fixture } },
      rpc: () => new Promise((resolve) => pending.push(resolve)),
      ticker: { subscribe: () => () => {} },
    });
    await flush();
    assert.equal(pending.length, 2);
    pending[1](payload('fresh@example.com'));
    await flush();
    const hint = () => findAll(sidebar).find((n) => 'data-agy-lite-switch-hint' in n.attrs);
    assert.equal(hint().attrs['data-agy-lite-switch-hint'], 'fresh@example.com');
    pending[0](payload('stale@example.com'));
    await flush();
    assert.equal(hint().attrs['data-agy-lite-switch-hint'], 'fresh@example.com');
    listeners.get('agy-lite:accounts-synced')();
    un();
    pending[2](payload('disposed@example.com'));
    await flush();
    assert.equal(sidebar.children.length, 0);
  } finally {
    un?.();
    globalThis.document = savedDoc;
  }
});

const fixture = JSON.parse(readFileSync(new URL('./fixtures/quota-summary.json', import.meta.url), 'utf8'));

function fakeNode(tag) {
  const n = {
    nodeType: 1, tag, attrs: {}, children: [], parentNode: null, _t: '', style: {}, className: '', listeners: {},
    get textContent() { return this._t || this.children.map((c) => (c.nodeType === 3 ? c.t : c.textContent)).join(''); },
    set textContent(v) { this._t = v; if (v === '') { for (const c of this.children) c.parentNode = null; this.children = []; } },
    get isConnected() { return !!this.parentNode; },
    get previousSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) - 1] ?? null : null; },
    get nextSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
    append(...c) { for (const x of c) { if (x.nodeType === 3) { this.children.push(x); continue; } x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1); x.parentNode = this; this.children.push(x); } },
    insertBefore(x, ref) {
      x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1);
      x.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : this.children.length;
      this.children.splice(i < 0 ? this.children.length : i, 0, x);
    },
    remove() { if (this.parentNode) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; } },
    contains(o) { for (let e = o; e; e = e.parentNode) if (e === this) return true; return false; },
    closest(sel) {
      const vals = [...sel.matchAll(/data-agy-lite-item="(\w+)"/g)].map((m) => m[1]);
      for (let e = this; e; e = e.parentNode) if (vals.includes(e.attrs?.['data-agy-lite-item'])) return e;
      return null;
    },
    getBoundingClientRect() { return { left: 14, top: 640 }; },
    get lastChild() { return this.children[this.children.length - 1]; },
  };
  return n;
}

const findAll = (n, out = []) => {
  for (const c of n.children ?? []) {
    if (c.nodeType === 1) { out.push(c); findAll(c, out); }
  }
  return out;
};

test('sidebarQuotaModel and fmtCompactCountdown produce 5H/WEEK items with compact subtext', () => {
  const base = Date.UTC(2026, 11, 8, 12, 0, 0);
  assert.equal(fmtCompactCountdown(new Date(base + 88 * 60e3).toISOString(), base, 'vi'), '1g 28p');
  assert.equal(fmtCompactCountdown(new Date(base + 88 * 60e3).toISOString(), base, 'en'), '1h 28m');
  assert.equal(fmtCompactCountdown(new Date(base + (2 * 86400 + 3 * 3600) * 1000).toISOString(), base, 'vi'), '2n 3g');
  assert.equal(fmtCompactCountdown(new Date(base + (2 * 86400 + 3 * 3600) * 1000).toISOString(), base, 'en'), '2d 3h');

  const itemsVi = sidebarQuotaModel({
    quota: {
      fiveHour: { remaining: 0.89, resetAtIso: new Date(base + 88 * 60e3).toISOString() },
      weekly: { remaining: 1, resetAtIso: null },
    },
    lang: 'vi',
    nowMs: base,
  });
  assert.equal(itemsVi.length, 2);
  assert.equal(itemsVi[0].kind, 'quota5h');
  assert.equal(itemsVi[0].label, '5H');
  assert.equal(itemsVi[0].percent, 89);
  assert.equal(itemsVi[0].subtext, '1g 28p');
  assert.match(itemsVi[0].tooltip, /5H · Còn 89%/);
  assert.equal(itemsVi[1].kind, 'quotaWeek');
  assert.equal(itemsVi[1].label, 'WEEK');
  assert.equal(itemsVi[1].percent, 100);
  assert.equal(itemsVi[1].subtext, 'Đầy');

  const itemsEn = sidebarQuotaModel({
    quota: {
      fiveHour: { remaining: 0.5, resetAtIso: new Date(base + (2 * 86400 + 3 * 3600) * 1000).toISOString() },
      weekly: { remaining: 1, resetAtIso: null },
    },
    lang: 'en',
    nowMs: base,
  });
  assert.equal(itemsEn[0].subtext, '2d 3h');
  assert.equal(itemsEn[1].subtext, 'Full');
  assert.deepEqual(sidebarQuotaModel({ quota: null }), []);
});

test('buildSidebarQuotaCss and contract fields', () => {
  assert.equal(sidebarQuotaFeature.id, 'sidebar-quota');
  assert.equal(sidebarQuotaFeature.settingKey, 'sidebarQuota');
  assert.deepEqual(sidebarQuotaFeature.extraSettingKeys, ['language', 'quotaPollSeconds', 'quota5hColor', 'quotaWeekColor', 'accountHistory', 'accountSwitchRecommend']);
  assert.deepEqual(sidebarQuotaFeature.requires, ['quota']);

  const defCss = buildSidebarQuotaCss();
  assert.match(defCss, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(defCss, /margin:0 0 4px/);
  assert.match(defCss, /background:transparent/);
  assert.match(defCss, /@media \(prefers-reduced-motion: reduce\).*\.agy-lite-spin\{animation:none\}/);
  assert.match(defCss, /width:38px;height:38px/);
  assert.match(defCss, /quota5h.*#22c55e/);
  assert.match(defCss, /quotaWeek.*#22c55e/);

  const custom = buildSidebarQuotaCss({ quota5hColor: '#3b82f6', quotaWeekColor: 'bad' });
  assert.match(custom, /quota5h.*#3b82f6/);
  assert.match(custom, /quotaWeek.*#22c55e/);
});

test('sidebarQuotaFeature mounts above footer row, renders 38px rings, polls, dispatches quota-updated, opens/closes popover', async () => {
  const head = fakeNode('head');
  const body = fakeNode('body');
  const sidebar = fakeNode('nav');
  sidebar.attrs = { role: 'navigation', 'aria-label': 'Sidebar' };
  const footerRow = fakeNode('div');
  const entryBtn = fakeNode('button');
  entryBtn.attrs['data-agy-lite-entry'] = 'true';
  const settingsBtn = fakeNode('button');
  settingsBtn.attrs['data-testid'] = 'settings-button';
  footerRow.append(entryBtn, settingsBtn);
  sidebar.append(footerRow);

  const trigger = fakeNode('button');
  trigger.textContent = 'Gemini 4 Neon (XHigh)';
  body.append(sidebar, trigger);

  let inserts = 0;
  const origInsert = sidebar.insertBefore.bind(sidebar);
  sidebar.insertBefore = (x, ref) => { inserts++; return origInsert(x, ref); };

  const docListeners = new Map();
  const dispatched = [];
  const doc = {
    head, documentElement: head, body,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: (sel) => {
      if (sel.includes('settings-button')) return settingsBtn.parentNode ? settingsBtn : null;
      if (sel.includes('data-agy-lite-entry')) return entryBtn.parentNode ? entryBtn : null;
      if (sel.includes('Sidebar')) return sidebar;
      if (sel.includes('model-selector-trigger')) return trigger.parentNode ? trigger : null;
      return null;
    },
    addEventListener: (t, f) => docListeners.set(t, f),
    removeEventListener: (t, f) => { if (docListeners.get(t) === f) docListeners.delete(t); },
    dispatchEvent: (ev) => dispatched.push(ev),
  };

  const savedDoc = globalThis.document;
  const savedH = globalThis.innerHeight;
  globalThis.document = doc;
  globalThis.innerHeight = 800;

  try {
    const subs = new Set();
    const ticker = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
    const calls = [];
    let fail = false;
    const service = {
      retrieveUserQuotaSummary: async (a) => {
        calls.push(a);
        if (fail) throw new Error('err');
        return fixture;
      },
    };
    const un = sidebarQuotaFeature.mount({
      caps: { quota: service, store: { getState: () => ({ userStatus: { email: 'me@example.com' } }) } },
      ticker,
      settings: { quotaPollSeconds: 60, quota5hColor: '#3b82f6', quotaWeekColor: '#22c55e' },
    });

    const tick = async () => { for (const f of subs) f(); await new Promise((r) => setImmediate(r)); };
    await new Promise((r) => setImmediate(r));

    const root = sidebar.children[0];
    assert.equal(root.attrs['data-agy-lite-root'], 'sidebar-quota');
    assert.equal(root.nextSibling, footerRow);
    assert.equal(inserts, 1);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { forceRefresh: false });
    assert.equal(dispatched.some((e) => e.type === 'agy-lite:quota-updated'), true);

    assert.equal(root.children.length, 2);
    assert.equal(root.children[0].attrs['data-agy-lite-item'], 'quota5h');
    assert.equal(root.children[1].attrs['data-agy-lite-item'], 'quotaWeek');
    const svgs = findAll(root).filter((n) => n.tag === 'svg');
    assert.equal(svgs.length, 2);
    for (const svg of svgs) {
      assert.equal(svg.attrs.viewBox, '0 0 44 44');
      assert.equal(svg.attrs.width, '38');
      assert.equal(svg.attrs.height, '38');
      assert.equal(svg.attrs['shape-rendering'], 'geometricPrecision');
      assert.equal(svg.children[0].attrs.r, '17.5');
      assert.equal(svg.children[1].attrs['stroke-width'], '4');
    }
    assert.match(root.children[0].textContent, /89%5H/);
    assert.match(root.children[1].textContent, /68%WEEK/);

    // Idempotent ticks don't re-insert; 60s = 30 ticks -> wait before poll
    for (let i = 0; i < 29; i++) await tick();
    assert.equal(inserts, 1);
    assert.equal(calls.length, 1);
    await tick();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { forceRefresh: true });

    // Error retries in 5 ticks
    fail = true;
    for (let i = 0; i < 30; i++) await tick();
    const errCalls = calls.length;
    for (let i = 0; i < 4; i++) await tick();
    assert.equal(calls.length, errCalls);
    fail = false;
    await tick();
    assert.equal(calls.length, errCalls + 1);

    // Click 5H opens popover positioned above widget
    const q5h = root.children[0];
    docListeners.get('click')({ target: q5h.children[0] });
    const pop = () => body.children.find((c) => c.attrs['data-agy-lite-popover'] === 'quota');
    assert.ok(pop());
    assert.equal(pop().style.bottom, '166px');
    assert.match(pop().textContent, /Hạn mức sử dụng/);
    assert.match(pop().textContent, /Gemini Models/);
    assert.match(pop().textContent, /me@example\.com/);

    // Refresh button inside popover
    const refreshBtn = findAll(pop()).find((n) => 'data-agy-lite-quota-refresh' in n.attrs);
    const beforeRefresh = calls.length;
    refreshBtn.listeners.click[0]({});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.length, beforeRefresh + 1);

    // Accounts button dispatches open-panel and closes popover
    const accBtn = findAll(pop()).find((n) => 'data-agy-lite-quota-accounts' in n.attrs);
    accBtn.listeners.click[0]({});
    assert.equal(pop(), undefined);
    assert.equal(dispatched.at(-1)?.type, 'agy-lite:open-panel');
    assert.equal(dispatched.at(-1)?.detail?.page, 'accounts');

    // Escape & outside click close
    docListeners.get('click')({ target: root.children[1] });
    assert.ok(pop());
    docListeners.get('keydown')({ key: 'Escape' });
    assert.equal(pop(), undefined);
    docListeners.get('click')({ target: q5h });
    assert.ok(pop());
    docListeners.get('click')({ target: fakeNode('div') });
    assert.equal(pop(), undefined);

    // React drops root -> re-attaches on next tick
    root.remove();
    assert.equal(root.parentNode, null);
    await tick();
    assert.equal(sidebar.children[0], root);

    un();
    assert.equal(subs.size, 0);
    assert.equal(root.parentNode, null);
    assert.equal(docListeners.size, 0);
  } finally {
    globalThis.document = savedDoc;
    globalThis.innerHeight = savedH;
  }
});

test('sidebarQuotaFeature falls back to Sidebar append when settings-button and entry are absent', async () => {
  const head = fakeNode('head');
  const body = fakeNode('body');
  const sidebar = fakeNode('nav');
  sidebar.attrs = { role: 'navigation', 'aria-label': 'Sidebar' };
  body.append(sidebar);

  const doc = {
    head, documentElement: head, body,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: (sel) => (sel.includes('Sidebar') ? sidebar : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const savedDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const subs = new Set();
    const ticker = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
    const un = sidebarQuotaFeature.mount({
      caps: { quota: { retrieveUserQuotaSummary: async () => fixture } },
      ticker,
    });
    assert.equal(sidebar.children[0].attrs['data-agy-lite-root'], 'sidebar-quota');
    un();
  } finally {
    globalThis.document = savedDoc;
  }
});

test('sidebarQuotaFeature displays switch hint and popover recommendation when active quota is low, and hides when disabled', async () => {
  const lowFixture = structuredClone(fixture);
  for (const g of lowFixture.response?.groups ?? []) {
    for (const b of g.buckets ?? []) {
      if (b.remaining && typeof b.remaining === 'object') b.remaining.value = 0.1;
    }
  }
  const accListPayload = {
    active: {
      email: 'cur@gmail.com',
      status: 'active',
      groups: [{ name: 'Claude', buckets: [{ window: '5h', lastPercent: 10 }, { window: 'weekly', lastPercent: 50 }] }],
    },
    history: [
      {
        email: 'ready@gmail.com',
        status: 'signed_out',
        recoveryState: 'ready',
        isReady: true,
        groups: [{ name: 'Claude', buckets: [{ window: '5h', projectedPercent: 100 }, { window: 'weekly', projectedPercent: 100 }] }],
      },
    ],
    readyCount: 1,
    globalResets: [],
  };

  async function runCase(accountSwitchRecommend, checkCopy) {
    const head = fakeNode('head');
    const body = fakeNode('body');
    const sidebar = fakeNode('nav');
    sidebar.attrs = { role: 'navigation', 'aria-label': 'Sidebar' };
    body.append(sidebar);
    const docListeners = new Map();
    // Both live groups are depleted; explicitly select the Claude group covered by history.
    const trigger = fakeNode('button');
    trigger.textContent = 'Claude Opus';
    const doc = {
      head, documentElement: head, body,
      createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t }),
      getElementById: () => null,
      querySelector: (sel) => sel.includes('model-selector-trigger') ? trigger : (sel.includes('Sidebar') ? sidebar : null),
      addEventListener: (t, fn) => { docListeners.set(t, fn); },
      removeEventListener: (t) => { docListeners.delete(t); },
      dispatchEvent: () => {},
    };
    const savedDoc = globalThis.document;
    globalThis.document = doc;
    try {
      const subs = new Set();
      const ticker = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
      const un = sidebarQuotaFeature.mount({
        settings: { language: 'vi', accountHistory: true, accountSwitchRecommend },
        caps: {
          quota: { retrieveUserQuotaSummary: async () => lowFixture },
          store: { getState: () => ({ userStatus: { email: 'cur@gmail.com' } }) },
        },
        rpc: { call: async (m) => (m === 'accounts.list' ? accListPayload : null) },
        ticker,
      });
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      const root = sidebar.children[0];
      const hint = findAll(root).find((n) => 'data-agy-lite-switch-hint' in n.attrs) || null;
      // Open popover
      const q5h = findAll(root).find((n) => n.attrs['data-agy-lite-item'] === 'quota5h');
      docListeners.get('click')({ target: q5h });
      const pop = body.children.find((n) => n.attrs['data-agy-lite-popover'] === 'quota');
      const popRec = pop ? (findAll(pop).find((n) => 'data-agy-lite-popover-recommend' in n.attrs) || null) : null;
      try {
        if (checkCopy) await checkCopy(findAll(popRec).find((n) => 'data-agy-lite-popover-copy' in n.attrs));
        return { hint, popRec };
      } finally { un(); }
    } finally {
      globalThis.document = savedDoc;
    }
  }

  const onRes = await runCase(true, async (btn) => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const nav = {};
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: nav });
    try {
      const click = () => btn.listeners.click[0]({ stopPropagation() {} });
      await click();
      assert.equal(btn.textContent, 'Lỗi sao chép'); // no clipboard
      nav.clipboard = { writeText: async () => { throw new Error('denied'); } };
      await click();
      assert.equal(btn.textContent, 'Lỗi sao chép');
      assert.equal(btn.disabled, false);
      const writes = [];
      let finish;
      nav.clipboard.writeText = (email) => {
        writes.push(email);
        return new Promise((resolve) => { finish = resolve; });
      };
      const pending = click();
      assert.equal(btn.disabled, true);
      assert.equal(btn.textContent, 'Đang chép…');
      await click();
      assert.deepEqual(writes, ['ready@gmail.com']);
      finish();
      await pending;
      assert.equal(btn.disabled, false);
      assert.equal(btn.textContent, 'Đã chép');
    } finally {
      if (saved) Object.defineProperty(globalThis, 'navigator', saved);
      else delete globalThis.navigator;
    }
  });
  assert.equal(onRes.hint?.attrs['data-agy-lite-switch-hint'], 'ready@gmail.com');
  assert.equal(onRes.popRec?.attrs['data-agy-lite-popover-recommend'], 'ready@gmail.com');

  const offRes = await runCase(false);
  assert.equal(offRes.hint, null);
  assert.equal(offRes.popRec, null);
});

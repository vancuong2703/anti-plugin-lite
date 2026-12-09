import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickQuotaBuckets, barModel, fmtTokens, fmtCountdown, fmtPollInterval, quotaGroupsModel } from '../renderer/features/quota.js';
import { composerBarFeature, flexAnchor, buildCss } from '../renderer/features/composer-bar.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/quota-summary.json', import.meta.url), 'utf8'));

test('pickQuotaBuckets: picks group by model label (base name) from the fixture', () => {
  const b = pickQuotaBuckets(fixture, 'Gemini 4 Neon (XHigh)');
  assert.ok(b.fiveHour.remaining >= 0 && b.fiveHour.remaining <= 1);
  assert.ok(b.weekly.remaining >= 0 && b.weekly.remaining <= 1);
  assert.equal(b.fiveHour.remaining, 0.8912322);
  assert.equal(b.weekly.resetAtIso, new Date(1797224644 * 1000).toISOString());
  assert.equal(b.fiveHour.resetAtIso, new Date(1796729626 * 1000).toISOString());
  const c = pickQuotaBuckets(fixture, 'Claude Sonnet 5.5');
  assert.equal(c.weekly.remaining, 0.9925998);
});

test('pickQuotaBuckets: fallback to first group, missing resetTime, bad input', () => {
  assert.equal(pickQuotaBuckets(fixture, 'Unknown').fiveHour.remaining, 0.8912322);
  const s = { response: { groups: [{ description: 'x', buckets: [{ window: '5h', remaining: { case: 'remainingFraction', value: 1 } }] }] } };
  assert.deepEqual(pickQuotaBuckets(s, ''), { fiveHour: { remaining: 1, resetAtIso: null }, weekly: null });
  assert.deepEqual(pickQuotaBuckets(null, 'x'), { fiveHour: null, weekly: null });
});

test('barModel: fixed order and text', () => {
  const items = barModel({
    quota: { fiveHour: { remaining: 0.62, resetAtIso: null }, weekly: { remaining: 0.4, resetAtIso: null } },
    state: { context: { usedPercent: 86.7 }, latestTps: 133.5, totals: { input: 1200, output: 3400000, cacheRead: 50 } },
  });
  assert.deepEqual(items.map((i) => i.kind), ['quota5h', 'quotaWeek', 'context', 'speed']);
  assert.deepEqual(items.map((i) => i.text), ['62%', '40%', '86.7%', '133.5 tok/s']);
  assert.equal(items[0].tooltip, 'Còn 62%');
  assert.match(items[2].tooltip, /Input 1\.2K · Output 3\.4M · Cache 50/);
});

test('barModel: reset tooltip, null state, null quota', () => {
  const q = { fiveHour: { remaining: 0.5, resetAtIso: new Date(2026, 11, 8, 9, 5).toISOString() }, weekly: { remaining: 0.4, resetAtIso: null } };
  const two = barModel({ quota: q, state: null });
  assert.deepEqual(two.map((i) => i.kind), ['quota5h', 'quotaWeek']);
  assert.equal(two[0].tooltip, 'Còn 50% · reset lúc 09:05 08/12');
  const noq = barModel({ quota: null, state: { context: { usedPercent: 10 }, latestTps: null, totals: {} } });
  assert.deepEqual(noq.map((i) => i.kind), ['context']);
  assert.equal(fmtTokens(999), '999');
});

test('barModel: context with null usedPercent is omitted', () => {
  const quota = { fiveHour: { remaining: 0.5, resetAtIso: null }, weekly: { remaining: 0.4, resetAtIso: null } };
  const items = barModel({ quota, state: { context: { usedTokens: 1000, maxTokens: null, usedPercent: null }, latestTps: 12 } });
  assert.deepEqual(items.map((i) => i.kind), ['quota5h', 'quotaWeek', 'speed']);
});

// Minimal fake DOM for the mount test.
function fakeNode(tag) {
  const n = {
    nodeType: 1, tag, attrs: {}, children: [], parentNode: null, _t: '', style: {}, className: '', listeners: {},
    get textContent() { return this._t || this.children.map((c) => (c.nodeType === 3 ? c.t : c.textContent)).join(''); },
    set textContent(v) { this._t = v; if (v === '') { for (const c of this.children) c.parentNode = null; this.children = []; } },
    get isConnected() { return !!this.parentNode; },
    get previousSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) - 1] ?? null : null; },
    get nextSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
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
    getBoundingClientRect() { return { left: 120, top: 600 }; },
    classList: { contains: (c) => (n.cls ?? '').split(' ').includes(c) },
    get lastChild() { return this.children[this.children.length - 1]; },
  };
  return n;
}

test('composer-bar mount: attaches next to trigger, re-attaches after re-render, polls via ticks, unmounts', async () => {
  const head = fakeNode('head');
  const parent = fakeNode('div');
  const trigger = fakeNode('button');
  trigger.textContent = 'Gemini 4 Neon (XHigh)';
  parent.append(trigger);
  const doc = {
    head, documentElement: head,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: () => (trigger.parentNode ? trigger : null),
  };
  const saved = globalThis.document;
  const savedGcs = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = (n) => ({ display: n.display ?? 'flex' });
  try {
    const subs = new Set();
    const ticker = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
    let sessionFn;
    const session = { subscribe: (f) => { sessionFn = f; return () => { sessionFn = null; }; } };
    let calls = []; let fail = false;
    const service = { retrieveUserQuotaSummary: async (a) => { calls.push(a); if (fail) throw new Error('x'); return fixture; } };
    const un = composerBarFeature.mount({ caps: { quota: service }, ticker, session });
    const tick = async () => { for (const f of subs) f(); await new Promise((r) => setImmediate(r)); };
    const root = parent.children[1];
    assert.equal(root.attrs['data-agy-lite-root'], 'composer-bar');
    await tick();
    assert.deepEqual(calls[0], { forceRefresh: false });
    assert.equal(root.children.length, 2); // quota5h + quotaWeek
    const ringSvg = root.children[0].children[0];
    assert.equal(ringSvg.attrs.viewBox, '0 0 32 32');
    assert.equal(ringSvg.attrs['shape-rendering'], 'geometricPrecision');
    assert.equal(ringSvg.children[0].attrs['stroke-width'], '3');
    assert.equal(ringSvg.children[1].attrs['stroke-width'], '4');
    sessionFn({ context: { usedPercent: 50 }, latestTps: 10, totals: {} });
    assert.equal(root.children.length, 4);
    // React re-rendered the composer: a new parent, root detached.
    root.remove();
    const p2 = fakeNode('div'); trigger.remove(); p2.append(trigger);
    await tick();
    assert.equal(p2.children[1], root);
    // default 30 s = 15 ticks: 13 ticks without polling, then periodic poll with forceRefresh:true
    const before = calls.length;
    for (let i = 0; i < 13; i++) await tick();
    assert.equal(calls.length, before);
    fail = true;
    await tick(); await tick();
    assert.equal(calls.length, before + 1);
    assert.deepEqual(calls.at(-1), { forceRefresh: true });
    // after error: retry in 5 ticks
    for (let i = 0; i < 3; i++) await tick();
    assert.equal(calls.length, before + 1);
    await tick();
    assert.equal(calls.length, before + 2);
    un();
    assert.equal(subs.size, 0);
    assert.equal(root.parentNode, null);
  } finally {
    globalThis.document = saved;
    globalThis.getComputedStyle = savedGcs;
  }
});

function chain(displays, cls) {
  // displays: from trigger's parent upward; returns {trigger, nodes}
  const trigger = fakeNode('button');
  let child = trigger;
  const nodes = [];
  displays.forEach((d, i) => {
    const n = fakeNode('div');
    n.display = d;
    if (cls?.[i]) n.cls = cls[i];
    n.append(child);
    nodes.push(n);
    child = n;
  });
  return { trigger, nodes };
}
const disp = (n) => n.display ?? 'block';

test('flexAnchor: walks past block ancestors, returns child of first flex ancestor', () => {
  const { trigger, nodes } = chain(['block', 'block', 'flex', 'flex', 'flex']);
  assert.equal(flexAnchor(trigger, disp), nodes[1]);
  assert.equal(nodes[1].parentNode, nodes[2]);
});

test('flexAnchor: direct flex parent returns trigger; inline-flex counts as flex', () => {
  const a = chain(['flex']);
  assert.equal(flexAnchor(a.trigger, disp), a.trigger);
  const b = chain(['block', 'inline-flex']);
  assert.equal(flexAnchor(b.trigger, disp), b.nodes[0]);
});

test('flexAnchor: no flex ancestor before .surface-composer-card falls back to trigger', () => {
  const { trigger } = chain(['block', 'block', 'flex'], [null, null, null]);
  const c = chain(['block', 'block', 'flex'], [null, 'surface-composer-card', null]);
  assert.equal(flexAnchor(c.trigger, disp), c.trigger);
  assert.equal(flexAnchor(trigger, disp), flexAnchor(trigger, disp));
});

test('composer-bar mount: bar is next sibling of the flex anchor; re-attach does not move it', async () => {
  const head = fakeNode('head');
  const { trigger, nodes } = chain(['block', 'block', 'flex']);
  trigger.textContent = 'Gemini 4 Neon (XHigh)';
  const flexRow = nodes[2];
  let inserts = 0;
  const orig = flexRow.insertBefore;
  flexRow.insertBefore = function (...a) { inserts++; return orig.apply(this, a); };
  const doc = {
    head, documentElement: head,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: () => trigger,
  };
  const saved = globalThis.document;
  const savedGcs = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = (n) => ({ display: n.display ?? 'block' });
  try {
    const subs = new Set();
    const ticker = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
    const session = { subscribe: () => () => {} };
    const service = { retrieveUserQuotaSummary: async () => fixture };
    const un = composerBarFeature.mount({ caps: { quota: service }, ticker, session });
    const root = flexRow.children[1];
    assert.equal(root.attrs['data-agy-lite-root'], 'composer-bar');
    assert.equal(root.previousSibling, nodes[1]);
    assert.equal(inserts, 1);
    for (let i = 0; i < 3; i++) { for (const f of subs) f(); await new Promise((r) => setImmediate(r)); }
    assert.equal(inserts, 1);
    assert.equal(flexRow.children[1], root);
    un();
  } finally {
    globalThis.document = saved;
    globalThis.getComputedStyle = savedGcs;
  }
});

test('fmtCountdown, fmtPollInterval, quotaGroupsModel, and buildCss colors', () => {
  const base = Date.UTC(2026, 11, 8, 12, 0, 0);
  assert.equal(fmtCountdown(new Date(base + 2 * 86400e3 + 3 * 3600e3).toISOString(), base), '2 ngày 3 giờ');
  assert.equal(fmtCountdown(new Date(base + 90 * 60e3).toISOString(), base), '1 giờ 30 phút');
  assert.equal(fmtCountdown(new Date(base + 5 * 60e3).toISOString(), base), '5 phút');
  assert.equal(fmtCountdown(new Date(base - 1000).toISOString(), base), '');
  assert.equal(fmtPollInterval(30), '30 giây');
  assert.equal(fmtPollInterval(120), '2 phút');

  const groups = quotaGroupsModel(fixture, 'Gemini 4 Neon (XHigh)', 1796729626 * 1000 - 88 * 60e3);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].name, 'Gemini Models');
  assert.equal(groups[0].active, true);
  assert.deepEqual(groups[0].buckets.map((b) => b.window), ['5h', 'weekly']);
  assert.equal(groups[0].buckets[0].percent, 89);
  assert.equal(groups[0].buckets[0].countdown, '1 giờ 28 phút');
  assert.equal(groups[1].active, false);

  const defCss = buildCss();
  assert.match(defCss, /font-family:var\(--font-sans,/);
  assert.match(defCss, /font-size:var\(--text-sm,12px\)/);
  assert.match(defCss, /font-weight:var\(--font-weight-medium,500\)/);
  assert.match(defCss, /font-variant-numeric:tabular-nums/);
  assert.match(defCss, /color:var\(--secondary-foreground,/);
  assert.match(defCss, /\.agy-lite-track\{stroke:var\(--muted-foreground,currentColor\);opacity:\.4\}/);
  assert.match(defCss, /quota5h.*#22c55e/);
  assert.match(defCss, /quotaWeek.*#22c55e/);
  assert.match(defCss, /context.*#22c55e/);
  const custom = buildCss({ quota5hColor: '#3b82f6', quotaWeekColor: 'bad', contextColor: '#a855f7' });
  assert.match(custom, /quota5h.*#3b82f6/);
  assert.match(custom, /quotaWeek.*#22c55e/);
  assert.match(custom, /context.*#a855f7/);
});

test('custom quotaPollSeconds and interactive quota popover open, refresh, close', async () => {
  const head = fakeNode('head');
  const body = fakeNode('body');
  const parent = fakeNode('div');
  const trigger = fakeNode('button');
  trigger.textContent = 'Gemini 4 Neon (XHigh)';
  parent.append(trigger);
  body.append(parent);
  const docListeners = new Map();
  const dispatched = [];
  const doc = {
    head, documentElement: head, body,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: () => trigger,
    addEventListener: (t, f) => docListeners.set(t, f),
    removeEventListener: (t, f) => { if (docListeners.get(t) === f) docListeners.delete(t); },
    dispatchEvent: (ev) => { dispatched.push(ev); },
  };
  const saved = globalThis.document;
  const savedGcs = globalThis.getComputedStyle;
  const savedH = globalThis.innerHeight;
  globalThis.document = doc;
  globalThis.getComputedStyle = () => ({ display: 'flex' });
  globalThis.innerHeight = 800;
  try {
    const subs = new Set();
    const ticker = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
    const session = { subscribe: () => () => {} };
    const calls = [];
    const service = { retrieveUserQuotaSummary: async (a) => { calls.push(a); return fixture; } };
    const un = composerBarFeature.mount({
      caps: { quota: service }, ticker, session,
      settings: { quotaPollSeconds: 60, quota5hColor: '#22c55e', quotaWeekColor: '#3b82f6', contextColor: '#22c55e' },
    });
    const tick = async () => { for (const f of subs) f(); await new Promise((r) => setImmediate(r)); };
    await tick();
    // 60s = 30 ticks -> 28 more ticks should not poll yet
    for (let i = 0; i < 28; i++) await tick();
    assert.equal(calls.length, 1);
    await tick(); await tick();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { forceRefresh: true });

    const root = parent.children[1];
    const q5h = root.children.find((c) => c.attrs['data-agy-lite-item'] === 'quota5h');
    docListeners.get('click')({ target: q5h.children[1] });
    const pop = () => body.children.find((c) => c.attrs['data-agy-lite-popover'] === 'quota');
    assert.ok(pop());
    const txt = pop().textContent;
    assert.match(txt, /Hạn mức sử dụng/);
    assert.match(txt, /Gemini Models/);
    assert.match(txt, /Claude and GPT models/);
    assert.match(txt, /89%/);
    assert.match(txt, /68%/);
    assert.match(txt, /Đang dùng/);
    assert.match(txt, /Tự động cập nhật mỗi 60 giây|Tự động cập nhật mỗi 1 phút/);

    // click refresh inside popover
    const findAll = (n, out = []) => { for (const c of n.children ?? []) { if (c.nodeType === 1) { out.push(c); findAll(c, out); } } return out; };
    const allPopNodes = findAll(pop());
    const quotaRows = allPopNodes.filter((n) => 'data-agy-lite-quota-row' in n.attrs);
    assert.ok(quotaRows.length >= 2);
    const popRings = allPopNodes.filter((n) => n.tag === 'svg' && n.attrs.class === 'agy-lite-ring');
    assert.equal(popRings.length, quotaRows.length);
    for (const svg of popRings) {
      assert.equal(svg.attrs.viewBox, '0 0 32 32');
      assert.equal(svg.attrs['shape-rendering'], 'geometricPrecision');
    }
    assert.equal(allPopNodes.some((n) => /\bbg-muted\b/.test(n.className || '')), false);

    const refreshBtn = allPopNodes.find((n) => 'data-agy-lite-quota-refresh' in n.attrs);
    refreshBtn.listeners.click[0]({});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2], { forceRefresh: true });

    // Accounts footer row closes popover and opens accounts panel
    const accountsBtn = findAll(pop()).find((n) => 'data-agy-lite-quota-accounts' in n.attrs);
    assert.ok(accountsBtn);
    accountsBtn.listeners.click[0]({});
    assert.equal(pop(), undefined);
    assert.equal(dispatched.at(-1)?.type, 'agy-lite:open-panel');
    assert.equal(dispatched.at(-1)?.detail?.page, 'accounts');

    // re-open, then Escape closes
    docListeners.get('click')({ target: q5h.children[1] });
    assert.ok(pop());
    docListeners.get('keydown')({ key: 'Escape' });
    assert.equal(pop(), undefined);
    // re-open and close on outside click
    docListeners.get('click')({ target: q5h });
    assert.ok(pop());
    docListeners.get('click')({ target: fakeNode('div') });
    assert.equal(pop(), undefined);
    un();
    assert.equal(docListeners.size, 0);
  } finally {
    globalThis.document = saved;
    globalThis.getComputedStyle = savedGcs;
    globalThis.innerHeight = savedH;
  }
});

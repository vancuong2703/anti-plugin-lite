import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickQuotaBuckets, barModel, fmtTokens } from '../renderer/features/quota.js';
import { composerBarFeature, flexAnchor } from '../renderer/features/composer-bar.js';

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
    tag, attrs: {}, children: [], parentNode: null, _t: '',
    get textContent() { return this._t; },
    set textContent(v) { this._t = v; if (v === '') { for (const c of this.children) c.parentNode = null; this.children = []; } },
    get isConnected() { return !!this.parentNode; },
    get previousSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) - 1] ?? null : null; },
    get nextSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    append(...c) { for (const x of c) { x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1); x.parentNode = this; this.children.push(x); } },
    insertBefore(x, ref) {
      x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1);
      x.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : this.children.length;
      this.children.splice(i < 0 ? this.children.length : i, 0, x);
    },
    remove() { if (this.parentNode) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; } },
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
    let calls = 0, fail = false;
    const service = { retrieveUserQuotaSummary: async (a) => { calls++; assert.deepEqual(a, { forceRefresh: false }); if (fail) throw new Error('x'); return fixture; } };
    const un = composerBarFeature.mount({ caps: { service }, ticker, session });
    const tick = async () => { for (const f of subs) f(); await new Promise((r) => setImmediate(r)); };
    const root = parent.children[1];
    assert.equal(root.attrs['data-agy-lite-root'], 'composer-bar');
    await tick();
    assert.equal(root.children.length, 2); // quota5h + quotaWeek
    sessionFn({ context: { usedPercent: 50 }, latestTps: 10, totals: {} });
    assert.equal(root.children.length, 4);
    // React re-rendered the composer: a new parent, root detached.
    root.remove();
    const p2 = fakeNode('div'); trigger.remove(); p2.append(trigger);
    await tick();
    assert.equal(p2.children[1], root);
    // no poll for 60 s of ticks
    const before = calls;
    for (let i = 0; i < 28; i++) await tick();
    assert.equal(calls, before);
    fail = true;
    await tick(); await tick();
    assert.equal(calls, before + 1);
    // after error: retry in 5 ticks
    for (let i = 0; i < 3; i++) await tick();
    assert.equal(calls, before + 1);
    await tick();
    assert.equal(calls, before + 2);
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
    const un = composerBarFeature.mount({ caps: { service }, ticker, session });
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

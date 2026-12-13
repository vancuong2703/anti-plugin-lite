import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  pickQuotaBuckets,
  barModel,
  calcCacheHitRate,
  fmtTokens,
  fmtCountdown,
  fmtPollInterval,
  quotaGroupsModel,
} from '../renderer/features/quota.js';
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

test('calcCacheHitRate: 1-decimal percentage or null', () => {
  assert.equal(calcCacheHitRate(1000, 0), null);
  assert.equal(calcCacheHitRate(0, 0), null);
  assert.equal(calcCacheHitRate(1000, -5), null);
  assert.equal(calcCacheHitRate(1000, 3000), 75);
  assert.equal(calcCacheHitRate(1500, 2500000), 99.9);
  assert.equal(calcCacheHitRate(200, 100), 33.3);
  assert.equal(calcCacheHitRate(0, 500), 100);
});

test('barModel: emits context, cacheHit, speed (no quota items)', () => {
  const items = barModel({
    quota: { fiveHour: { remaining: 0.62, resetAtIso: null }, weekly: { remaining: 0.4, resetAtIso: null } },
    state: { context: { usedPercent: 86.7 }, latestTps: 133.5, totals: { input: 1000, output: 3400000, cacheRead: 3000 } },
  });
  assert.deepEqual(items.map((i) => i.kind), ['context', 'cacheHit', 'speed']);
  assert.deepEqual(items.map((i) => i.text), ['86.7%', '75% cache', '133.5 tok/s']);
  assert.match(items[0].tooltip, /Input 1K · Output 3\.4M · Cache 3K \(75% hit\)/);
  assert.match(items[1].tooltip, /75%/);
});

test('barModel: showCacheHit=false, null state, no cacheRead, null usedPercent', () => {
  assert.deepEqual(barModel({ state: null }), []);
  const hiddenCache = barModel({
    state: { context: { usedPercent: 50 }, latestTps: 40, totals: { input: 100, cacheRead: 300 } },
    showCacheHit: false,
  });
  assert.deepEqual(hiddenCache.map((i) => i.kind), ['context', 'speed']);
  const noCache = barModel({ state: { context: { usedPercent: 10 }, latestTps: null, totals: { input: 100, cacheRead: 0 } } });
  assert.deepEqual(noCache.map((i) => i.kind), ['context']);
  assert.doesNotMatch(noCache[0].tooltip, /hit/);
  assert.equal(fmtTokens(999), '999');

  const nullPct = barModel({ state: { context: { usedTokens: 1000, maxTokens: null, usedPercent: null }, latestTps: 12, totals: {} } });
  assert.deepEqual(nullPct.map((i) => i.kind), ['speed']);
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
    classList: { contains: (c) => (n.cls ?? '').split(' ').includes(c) },
    get lastChild() { return this.children[this.children.length - 1]; },
  };
  return n;
}

test('composer-bar mount: attaches next to trigger, renders context/cacheHit/speed without quota, re-attaches, unmounts', async () => {
  assert.equal(composerBarFeature.id, 'composer-bar');
  assert.equal(composerBarFeature.settingKey, 'composerBar');
  assert.deepEqual(composerBarFeature.extraSettingKeys, ['language', 'contextColor', 'cacheHitBadge']);
  assert.deepEqual(composerBarFeature.requires, []);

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
    const un = composerBarFeature.mount({ ticker, session, settings: { contextColor: '#a855f7', cacheHitBadge: true } });
    const tick = async () => { for (const f of subs) f(); await new Promise((r) => setImmediate(r)); };
    const root = parent.children[1];
    assert.equal(root.attrs['data-agy-lite-root'], 'composer-bar');
    assert.equal(root.children.length, 0);

    sessionFn({ context: { usedPercent: 50 }, latestTps: 10, totals: { input: 1000, cacheRead: 3000 } });
    assert.deepEqual(root.children.map((c) => c.attrs['data-agy-lite-item']), ['context', 'cacheHit', 'speed']);
    const context = root.children[0];
    assert.equal(context.tag, 'button');
    assert.equal(context.attrs.type, 'button');
    assert.equal(context.attrs['aria-expanded'], 'false');
    assert.equal(context.attrs['aria-label'], 'Ngữ cảnh 50%');
    const ringSvg = root.children[0].children[0];
    assert.equal(ringSvg.attrs['aria-hidden'], 'true');
    assert.equal(ringSvg.attrs.viewBox, '0 0 32 32');
    assert.equal(ringSvg.attrs['shape-rendering'], 'geometricPrecision');
    assert.equal(ringSvg.children[0].attrs['stroke-width'], '3');
    assert.equal(ringSvg.children[1].attrs['stroke-width'], '4');
    // cacheHit uses matching 16px SVG ring; speed has no SVG ring
    assert.equal(root.children[1].children.length, 2);
    assert.equal(root.children[1].children[0].attrs.viewBox, '0 0 32 32');
    assert.equal(root.children[1].textContent, '75% cache');
    assert.equal(root.children[2].children.length, 1);
    assert.equal(root.children[2].textContent, '10 tok/s');

    context.setAttribute('aria-expanded', 'true');
    sessionFn({ context: { usedPercent: 51 }, totals: {} });
    assert.deepEqual(root.children, [context]);
    assert.equal(root.children[0].attrs['aria-expanded'], 'true');
    assert.equal(context.attrs['aria-label'], 'Ngữ cảnh 51%');

    // React re-rendered the composer: a new parent, root detached.
    root.remove();
    const p2 = fakeNode('div'); trigger.remove(); p2.append(trigger);
    await tick();
    assert.equal(p2.children[1], root);

    un();
    assert.equal(subs.size, 0);
    assert.equal(root.parentNode, null);

    // cacheHitBadge: false hides cacheHit pill
    const un2 = composerBarFeature.mount({ ticker, session, settings: { cacheHitBadge: false, language: 'en' } });
    sessionFn({ context: { usedPercent: 40 }, latestTps: 20, totals: { input: 100, cacheRead: 900 } });
    const root2 = p2.children[1];
    assert.deepEqual(root2.children.map((c) => c.attrs['data-agy-lite-item']), ['context', 'speed']);
    assert.equal(root2.children[0].attrs['aria-label'], 'Context 40%');
    un2();
  } finally {
    globalThis.document = saved;
    globalThis.getComputedStyle = savedGcs;
  }
});

function chain(displays, cls) {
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
    const un = composerBarFeature.mount({ ticker, session });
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

test('fmtCountdown, fmtPollInterval, quotaGroupsModel, and buildCss contextColor', () => {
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
  assert.match(defCss, /font-family:var\(--agy-lite-font-family,var\(--font-sans,/);
  assert.match(defCss, /font-size:var\(--text-sm,12px\)/);
  assert.match(defCss, /font-weight:var\(--font-weight-normal,400\)/);
  assert.match(defCss, /font-variant-numeric:tabular-nums/);
  assert.match(defCss, /color:var\(--secondary-foreground,/);
  assert.match(defCss, /\.agy-lite-track\{stroke:var\(--muted-foreground,currentColor\);opacity:\.4\}/);
  assert.match(defCss, /context.*#22c55e/);
  assert.match(defCss, /cacheHit.*#3b82f6/);
  assert.doesNotMatch(defCss, /border-radius:9999px/);
  assert.doesNotMatch(defCss, /quota5h|quotaWeek/);
  const custom = buildCss({ contextColor: '#a855f7' });
  assert.match(custom, /context.*#a855f7/);
  assert.match(buildCss({ contextColor: 'bad' }), /context.*#22c55e/);
});

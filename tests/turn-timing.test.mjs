import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, timingLabel, completionTooltip, turnTimingFeature } from '../renderer/features/turn-timing.js';

test('formatDuration', () => {
  assert.equal(formatDuration(45000), '45s');
  assert.equal(formatDuration(83000), '1m 23s');
  assert.equal(formatDuration(3723000), '1h 2m');
  assert.equal(formatDuration(900), '<1s');
  assert.equal(formatDuration(83400.7), '1m 23s');
});

test('timingLabel', () => {
  assert.equal(timingLabel({ status: 'running', durationMs: 5000 }), null);
  assert.equal(timingLabel({ status: 'complete', durationMs: 83000 }), '⏱ 1m 23s');
  assert.equal(timingLabel({ status: 'complete', durationMs: null }), null);
  assert.equal(timingLabel(undefined), null);
});

test('completionTooltip format HH:mm:ss dd/MM', () => {
  const d = new Date(2026, 11, 8, 9, 5, 7);
  assert.equal(completionTooltip(d.toISOString()), '09:05:07 08/12');
  assert.equal(completionTooltip('nope'), null);
});

// ---- tiny fake DOM ----
class El {
  constructor(testid, text = '', tag = 'div') {
    this.tag = tag; this.attrs = new Map(); this.children = []; this.parent = null; this.own = text;
    this.listeners = new Map(); this.style = {}; this.clicks = 0;
    if (testid) this.attrs.set('data-testid', testid);
  }
  add(c) { c.parent = this; this.children.push(c); return c; }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.own; }
  set textContent(v) { this.children = []; this.own = v; }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  removeAttribute(n) { this.attrs.delete(n); }
  hasAttribute(n) { return this.attrs.has(n); }
  contains(o) { for (let e = o; e; e = e.parent) if (e === this) return true; return false; }
  addEventListener(n, f) { this.listeners.set(n, f); }
  removeEventListener(n, f) { if (this.listeners.get(n) === f) this.listeners.delete(n); }
  click() { this.clicks++; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) {
    const ids = [...sel.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]);
    if (ids.length) return this.all().filter((e) => ids.includes(e.getAttribute('data-testid')));
    return this.all().filter((e) => e.tag === sel);
  }
}

function collapsible(root, text) {
  const trig = root.add(new El('worked-for-collapsible', '', 'button'));
  const label = trig.add(new El(null, text, 'span'));
  return { trig, label };
}

function setup(settings = {}) {
  const root = new El(null);
  root.add(new El('user-input-step'));
  const a1 = collapsible(root, 'Worked for 5s');
  const a2 = collapsible(root, 'Worked for 9s'); // same turn, last one wins
  root.add(new El('user-input-step'));
  const b = collapsible(root, 'Worked for 3s');
  globalThis.document = root;
  let sessionCb; let tickCb; let unsubs = 0;
  const ctx = {
    settings,
    session: { subscribe: (f) => { sessionCb = f; return () => { unsubs++; }; } },
    ticker: { subscribe: (f) => { tickCb = f; return () => { unsubs++; }; } },
  };
  const iso = new Date(2026, 11, 8, 14, 30, 0).toISOString();
  const state = { turns: [
    { index: 0, status: 'complete', durationMs: 83000.4, completedAtIso: iso },
    { index: 1, status: 'running', durationMs: null, completedAtIso: null },
  ] };
  return { root, a1, a2, b, ctx, state, push: (s) => sessionCb(s), tick: () => tickCb(), unsubs: () => unsubs };
}

test('feature: labels last collapsible of each turn, tooltip, no rewrite loop, restore', () => {
  const t = setup({ toolToggle: false });
  const off = turnTimingFeature.mount(t.ctx);
  t.push(t.state);
  assert.equal(t.a2.label.textContent, '⏱ 1m 23s');
  assert.equal(t.a2.trig.getAttribute('title'), '14:30:00 08/12');
  assert.equal(t.a1.label.textContent, 'Worked for 5s');
  assert.equal(t.b.label.textContent, 'Worked for 3s'); // running: untouched
  assert.equal(t.a2.label.listeners.size, 0); // toolToggle off: no handler

  // React re-render resets text -> ticker re-applies; label found again via marker attr
  t.a2.label.textContent = 'Worked for 9s';
  t.tick();
  assert.equal(t.a2.label.textContent, '⏱ 1m 23s');

  // turn 2 completes
  t.push({ turns: [...t.state.turns.slice(0, 1), { index: 1, status: 'complete', durationMs: 45000, completedAtIso: t.state.turns[0].completedAtIso }] });
  assert.equal(t.b.label.textContent, '⏱ 45s');

  off();
  assert.equal(t.a2.label.textContent, 'Worked for 9s');
  assert.equal(t.b.label.textContent, 'Worked for 3s');
  assert.equal(t.a2.trig.getAttribute('title'), null);
  assert.equal(t.a2.label.hasAttribute('data-agy-lite-turn-timing'), false);
  assert.equal(t.unsubs(), 2);
});

test('feature: declares toolToggle as extra setting key', () => {
  assert.deepEqual(turnTimingFeature.extraSettingKeys, ['toolToggle']);
});

test('feature: toolToggle binds click on label, forwards to trigger only when outside it, removed on unmount', () => {
  const t = setup({ toolToggle: true });
  const off = turnTimingFeature.mount(t.ctx);
  t.push(t.state);
  const l = t.a2.label;
  assert.ok(l.listeners.get('click'));
  assert.equal(l.style.cursor, 'pointer');
  l.listeners.get('click')();
  assert.equal(t.a2.trig.clicks, 0); // label inside trigger: native handler toggles already
  // label detached from trigger -> forwards the click
  l.parent = null;
  l.listeners.get('click')();
  assert.equal(t.a2.trig.clicks, 1);
  l.parent = t.a2.trig;
  off();
  assert.equal(l.listeners.size, 0);
  assert.equal(l.style.cursor, '');
});

test('feature: tolerates null session state and unchanged text is not rewritten', () => {
  const t = setup();
  const off = turnTimingFeature.mount(t.ctx);
  t.push(null);
  assert.equal(t.a2.label.textContent, 'Worked for 9s');
  t.push(t.state);
  let writes = 0;
  const lbl = t.a2.label; const own = Object.getOwnPropertyDescriptor(El.prototype, 'textContent');
  Object.defineProperty(lbl, 'textContent', { get() { return own.get.call(this); }, set(v) { writes++; own.set.call(this, v); } });
  t.tick(); t.tick();
  assert.equal(writes, 0);
  off();
});

test('feature: a later collapsible in the same turn restores the former last one', () => {
  const t = setup({ toolToggle: true });
  const off = turnTimingFeature.mount(t.ctx);
  t.push(t.state);
  assert.equal(t.a2.label.textContent, '⏱ 1m 23s');
  // new collapsible appended to turn 0 (before the 2nd user step)
  const trig = new El('worked-for-collapsible', '', 'button');
  const label = trig.add(new El(null, 'Worked for 12s', 'span'));
  trig.parent = t.root;
  t.root.children.splice(t.root.children.indexOf(t.a2.trig) + 1, 0, trig);
  t.tick();
  assert.equal(t.a2.label.textContent, 'Worked for 9s');
  assert.equal(t.a2.trig.getAttribute('title'), null);
  assert.equal(t.a2.label.listeners.size, 0);
  assert.equal(t.a2.label.style.cursor, '');
  assert.equal(t.a2.label.hasAttribute('data-agy-lite-turn-timing'), false);
  assert.equal(label.textContent, '⏱ 1m 23s');
  assert.ok(label.listeners.get('click'));
  off();
  assert.equal(label.textContent, 'Worked for 12s');
});

test('feature: replaced (detached) label node record is dropped', () => {
  const t = setup({ toolToggle: true });
  t.a2.trig.setAttribute('title', 'native tip');
  const off = turnTimingFeature.mount(t.ctx);
  t.push(t.state);
  assert.equal(t.a2.trig.getAttribute('title'), '14:30:00 08/12');
  const old = t.a2.label;
  assert.ok(old.listeners.get('click'));
  t.a2.trig.children = [];
  const fresh = t.a2.trig.add(new El(null, 'Worked for 9s', 'span'));
  t.tick();
  assert.equal(fresh.textContent, '⏱ 1m 23s');
  assert.equal(t.a2.trig.getAttribute('title'), '14:30:00 08/12'); // tooltip kept right after apply
  assert.equal(old.listeners.size, 0);
  assert.equal(old.hasAttribute('data-agy-lite-turn-timing'), false);
  off();
  assert.equal(fresh.textContent, 'Worked for 9s');
  assert.equal(t.a2.trig.getAttribute('title'), 'native tip'); // true original, not the rewritten tooltip
});

test('feature: replaced label with no original title ends with no title', () => {
  const t = setup();
  const off = turnTimingFeature.mount(t.ctx);
  t.push(t.state);
  t.a2.trig.children = [];
  t.a2.trig.add(new El(null, 'Worked for 9s', 'span'));
  t.tick();
  assert.equal(t.a2.trig.getAttribute('title'), '14:30:00 08/12');
  off();
  assert.equal(t.a2.trig.getAttribute('title'), null);
});

test('feature: session with fewer turns than the DOM aligns from the end; earliest DOM turns get no label', () => {
  const t = setup({ toolToggle: false });
  const off = turnTimingFeature.mount(t.ctx);
  // DOM has 2 turns, session only 1 (partial / skipped prompt): the single turn is the LAST DOM turn.
  t.push({ partial: true, turns: [{ index: 0, status: 'complete', durationMs: 45000, completedAtIso: null }] });
  assert.equal(t.a2.label.textContent, 'Worked for 9s'); // earliest DOM turn: no confident match
  assert.equal(t.b.label.textContent, '⏱ 45s');
  off();
});

test('feature: session with more turns than the DOM aligns the last turns with the DOM', () => {
  const t = setup({ toolToggle: false });
  const off = turnTimingFeature.mount(t.ctx);
  const turns = [
    { index: 0, status: 'complete', durationMs: 1000, completedAtIso: null },
    { index: 1, status: 'complete', durationMs: 83000, completedAtIso: null },
    { index: 2, status: 'complete', durationMs: 45000, completedAtIso: null },
  ];
  t.push({ turns });
  assert.equal(t.a2.label.textContent, '⏱ 1m 23s');
  assert.equal(t.b.label.textContent, '⏱ 45s');
  off();
});

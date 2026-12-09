import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---- minimal fake DOM ----
class T { constructor(t) { this.nodeType = 3; this.textContent = String(t); this.parentNode = null; } }
class N {
  constructor(tag) {
    this.nodeType = 1; this.tag = tag; this.attrs = new Map(); this.childNodes = []; this.parentNode = null;
    this.listeners = new Map(); this.className = ''; this.clicks = 0; this.removed = false;
  }
  get textContent() { return this.childNodes.map((c) => c.textContent ?? '').join(''); }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  hasAttribute(n) { return this.attrs.has(n); }
  removeAttribute(n) { this.attrs.delete(n); }
  append(...cs) { for (const c of cs) { if (typeof c === 'string') c = new T(c); c.parentNode?.removeChild?.(c); c.parentNode = this; this.childNodes.push(c); } }
  removeChild(c) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; }
  insertBefore(c, ref) { c.parentNode?.removeChild?.(c); c.parentNode = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); }
  get nextSibling() { const s = this.parentNode?.childNodes ?? []; return s[s.indexOf(this) + 1] ?? null; }
  remove() { this.removed = true; this.parentNode?.removeChild(this); }
  addEventListener(n, f) { this.listeners.set(n, f); }
  removeEventListener(n) { this.listeners.delete(n); }
  click() { this.clicks++; const f = this.listeners.get('click'); f?.({ preventDefault() {}, stopPropagation() {} }); }
  all() { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); }
  matches(sel) {
    const attrs = [...sel.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
    if (!attrs.length) return this.tag === sel;
    return attrs.every(([, k, v]) => (v === undefined ? this.hasAttribute(k) : this.getAttribute(k) === v));
  }
  querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches?.(sel)) return e; return null; }
}
const origSet = N.prototype.setAttribute;
N.prototype.setAttribute = function (n, v) { if (n === 'class') this.className = String(v); origSet.call(this, n, v); };

function setup({ rpc, store, picker } = {}) {
  const doc = new N('#doc');
  doc.body = new N('body');
  doc.documentElement = new N('html');
  doc.head = new N('head');
  doc.createElement = (t) => new N(t);
  doc.createElementNS = (_ns, t) => new N(t);
  doc.createTextNode = (t) => new T(t);
  doc.getElementById = () => null;
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.events = [];
  const baseAdd = doc.addEventListener.bind(doc);
  doc.addEventListener = (n, f, cap) => { doc.captures = { ...(doc.captures ?? {}), [n]: cap }; baseAdd(n, f); };
  doc.dispatchEvent = (e) => { doc.events.push(e); return true; };
  let observers = [];
  class MO { constructor(cb) { this.cb = cb; this.on = false; observers.push(this); } observe() { this.on = true; } disconnect() { this.on = false; } }
  const saved = {};
  const set = (k, v) => { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  set('document', doc);
  set('MutationObserver', MO);
  set('KeyboardEvent', class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
  if (picker) set('showSaveFilePicker', picker); else set('showSaveFilePicker', undefined);
  const calls = [];
  const rpcImpl = rpc ?? (async (m, p) => ({ filename: 'x.md', markdown: '# x', turnCount: 1 }));
  const ctx = { rpc: { call: async (m, p) => { calls.push([m, p]); return rpcImpl(m, p); } }, caps: { store }, settings: {} };
  const restore = () => { while (pendingUnmounts.length) { try { pendingUnmounts.pop()(); } catch { /* already unmounted */ } } for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } };
  const flush = () => new Promise((r) => setImmediate(r));
  return { doc, ctx, calls, restore, flush, fire: (nodes) => { for (const o of observers) if (o.on) o.cb([{ addedNodes: nodes }]); } };
}

function row(doc, id, label) {
  const r = new N('div'); r.setAttribute('data-testid', 'conversation-row-sidebar'); r.setAttribute('data-cascade-id', id);
  const a = new N('a'); a.setAttribute('aria-label', label); r.append(a);
  const kebab = new N('button'); r.append(kebab);
  doc.body.append(r);
  return { r, kebab };
}

function menu(doc, { split = true } = {}) {
  const m = new N('div'); m.setAttribute('role', 'menu');
  const mk = (t, v) => { const e = new N('div'); e.setAttribute(t, v); return e; };
  const kids = [mk('data-testid', 'conversation-rename-menu-item'), mk('role', 'separator'), mk('data-testid', 'x-copy')];
  if (split) kids.push(mk('data-testid', 'conversation-split-submenu'));
  kids.push(mk('role', 'separator'), mk('data-testid', 'conversation-archive-menu-item'));
  m.append(...kids);
  doc.body.append(m);
  return m;
}

const { exportMenuFeature } = await import('../renderer/features/export-menu.js');
const pendingUnmounts = [];
const realMount = exportMenuFeature.mount.bind(exportMenuFeature);
exportMenuFeature.mount = (ctx) => { const un = realMount(ctx); pendingUnmounts.push(un); return un; };


test('feature metadata', () => {
  assert.equal(exportMenuFeature.id, 'export-menu');
  assert.equal(exportMenuFeature.settingKey, 'exportMarkdown');
  assert.deepEqual(exportMenuFeature.requires, []);
});

test('capture listeners, injection after split, B after A, unmount', async () => {
  const t = setup(); const { doc } = t;
  try {
    const un = exportMenuFeature.mount(t.ctx);
    assert.equal(doc.captures.pointerdown, true);
    assert.equal(doc.captures.contextmenu, true);
    const A = row(doc, 'aaa', 'Title A'); const B = row(doc, 'bbb', 'Title B');
    doc.listeners.get('pointerdown')({ target: A.kebab });
    const m1 = menu(doc); t.fire([m1]);
    const item = m1.querySelector('[data-agy-lite-export]');
    assert.ok(item);
    assert.equal(item.getAttribute('role'), 'menuitem');
    assert.match(item.className, /^agy-overlay-item group w-full/);
    assert.equal(item.textContent, 'Xuất Markdown');
    assert.equal(item.all().find((e) => e.tag === 'path').getAttribute('d').slice(0, 19), 'M480-320 280-520l56');
    const kids = m1.childNodes;
    assert.equal(kids[kids.indexOf(item) - 1].getAttribute('data-testid'), 'conversation-split-submenu');
    t.fire([m1]); // idempotent
    assert.equal(m1.querySelectorAll('[data-agy-lite-export]').length, 1);
    m1.remove();
    doc.listeners.get('contextmenu')({ target: B.kebab });
    const m2 = menu(doc); t.fire([m2]);
    m2.querySelector('[data-agy-lite-export]').click();
    await t.flush();
    assert.equal(doc.events[0].key, 'Escape');
    assert.deepEqual(t.calls[0], ['export.markdown', { id: 'bbb', title: 'Title B' }]);
    un();
    assert.equal(doc.listeners.has('pointerdown'), false);
    assert.equal(t.doc.body.querySelectorAll('[data-agy-lite-toast]').length, 0);
  } finally { t.restore(); }
});

test('fallback before last separator; store title preferred; no id => no item', async () => {
  const store = { getState: () => ({ trajectorySummaries: { summaries: { aaa: { summary: 'Store title' } } } }) };
  const t = setup({ store }); const { doc } = t;
  try {
    exportMenuFeature.mount(t.ctx);
    const m0 = menu(doc); t.fire([m0]);
    assert.equal(m0.querySelector('[data-agy-lite-export]'), null);
    const A = row(doc, 'aaa', 'Row title');
    doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(doc, { split: false }); t.fire([m]);
    const item = m.querySelector('[data-agy-lite-export]');
    const kids = m.childNodes;
    assert.equal(kids[kids.indexOf(item) + 1].getAttribute('role'), 'separator');
    item.click(); await t.flush();
    assert.equal(t.calls[0][1].title, 'Store title');
  } finally { t.restore(); }
});

test('save via picker, abort silent, errors toast', async () => {
  const written = [];
  const picker = async (opts) => { written.push(opts); return { createWritable: async () => ({ write: async (d) => written.push(d), close: async () => written.push('closed') }) }; };
  let t = setup({ picker }); let { doc } = t;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'T'); doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click(); await t.flush(); await t.flush();
    assert.equal(written[0].suggestedName, 'T.md');
    assert.deepEqual(written[0].types[0].accept, { 'text/markdown': ['.md'] });
    assert.deepEqual(written.slice(1), ['# x', 'closed']);
    const toast = doc.body.querySelector('[data-agy-lite-toast]');
    assert.equal(toast.textContent, 'Đã lưu x.md');
    assert.match(toast.className, /agy-overlay surface-glass/);
  } finally { t.restore(); }

  t = setup({ picker: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); } }); doc = t.doc;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'T'); doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click(); await t.flush(); await t.flush();
    assert.equal(doc.body.querySelector('[data-agy-lite-toast]'), null);
  } finally { t.restore(); }

  t = setup({ rpc: async () => { throw new Error('EMPTY_CONVERSATION'); } }); doc = t.doc;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'T'); doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click(); await t.flush();
    assert.equal(doc.body.querySelector('[data-agy-lite-toast]').textContent, 'Không xuất được: EMPTY_CONVERSATION');
  } finally { t.restore(); }
});

test('toast auto-dismisses after 4s', async (tc) => {
  tc.mock.timers.enable({ apis: ['setTimeout'] });
  const t = setup(); const { doc } = t;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'T'); doc.listeners.get('pointerdown')({ target: A.kebab });
    // use download fallback path would need Blob/URL; use error path instead
    t.ctx.rpc.call = async () => { throw new Error('boom'); };
    const m = menu(doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click();
    await Promise.resolve(); await Promise.resolve();
    assert.ok(doc.body.querySelector('[data-agy-lite-toast]'));
    tc.mock.timers.tick(4000);
    assert.equal(doc.body.querySelector('[data-agy-lite-toast]'), null);
  } finally { t.restore(); }
});

test('hover sets data-highlighted and Blob download fallback works when showSaveFilePicker is absent', async (tc) => {
  tc.mock.timers.enable({ apis: ['setTimeout'] });
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const created = [];
  const revoked = [];
  URL.createObjectURL = (blob) => { created.push(blob); return 'blob:agy-test'; };
  URL.revokeObjectURL = (u) => { revoked.push(u); };
  const t = setup(); const { doc } = t;
  let capturedAnchor = null;
  const origAppend = doc.body.append.bind(doc.body);
  doc.body.append = (...cs) => {
    for (const c of cs) if (c?.tag === 'a') capturedAnchor = c;
    return origAppend(...cs);
  };
  try {
    const un = exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'Title A');
    doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(doc); t.fire([m]);
    const item = m.querySelector('[data-agy-lite-export]');
    item.listeners.get('mouseenter')?.();
    assert.equal(item.hasAttribute('data-highlighted'), true);
    item.listeners.get('mouseleave')?.();
    assert.equal(item.hasAttribute('data-highlighted'), false);

    item.click();
    await t.flush(); await t.flush();
    assert.equal(doc.events[0].code, 'Escape');
    assert.equal(doc.events[0].keyCode, 27);
    assert.equal(doc.events[0].cancelable, true);
    assert.equal(created.length, 1);
    assert.equal(created[0].type, 'text/markdown');
    assert.ok(capturedAnchor);
    assert.equal(capturedAnchor.getAttribute('href'), 'blob:agy-test');
    assert.equal(capturedAnchor.getAttribute('download'), 'x.md');
    assert.equal(capturedAnchor.clicks, 1);
    assert.equal(capturedAnchor.removed, true);
    assert.equal(doc.body.querySelector('[data-agy-lite-toast]').textContent, 'Đã lưu x.md');
    tc.mock.timers.tick(1000);
    assert.deepEqual(revoked, ['blob:agy-test']);
    un();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    t.restore();
  }
});

test('E4: picker opens synchronously in click, before the RPC resolves', async () => {
  const order = [];
  let resolveRpc;
  const rpc = () => new Promise((r) => { order.push('rpc'); resolveRpc = r; });
  const picker = async () => { order.push('picker'); return { createWritable: async () => ({ write: async () => {}, close: async () => {} }) }; };
  const t = setup({ picker, rpc }); const { doc } = t;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'T'); doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click();
    assert.deepEqual(order, ['picker']);
    await t.flush();
    assert.deepEqual(order, ['picker', 'rpc']);
    assert.deepEqual(t.calls[0][1], { id: 'aaa', title: 'T' });
    resolveRpc({ filename: 'x.md', markdown: '# x' });
    await t.flush(); await t.flush();
    assert.equal(doc.body.querySelector('[data-agy-lite-toast]').textContent, 'Đã lưu x.md');
  } finally { t.restore(); }
});

test('E4: SecurityError from picker falls back to Blob download', async () => {
  const origCreate = URL.createObjectURL; const created = [];
  URL.createObjectURL = (b) => { created.push(b); return 'blob:x'; };
  const picker = async () => { throw Object.assign(new Error('gesture'), { name: 'SecurityError' }); };
  const t = setup({ picker }); const { doc } = t;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'T'); doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click();
    await t.flush(); await t.flush();
    assert.equal(created.length, 1);
    assert.equal(doc.body.querySelector('[data-agy-lite-toast]').textContent, 'Đã lưu x.md');
  } finally { URL.createObjectURL = origCreate; t.restore(); }
});

test('M1: menu acts on the row whose trigger controls it, not the last pointer row', async () => {
  const t = setup(); const { doc } = t;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'A'); const B = row(doc, 'bbb', 'B');
    doc.listeners.get('pointerdown')({ target: A.kebab }); // stale
    B.kebab.setAttribute('aria-controls', 'menu-1');
    const m = menu(doc); m.setAttribute('id', 'menu-1'); t.fire([m]);
    m.querySelector('[data-agy-lite-export]').click();
    await t.flush();
    assert.equal(t.calls[0][1].id, 'bbb');
  } finally { t.restore(); }
});

test('I1: cancelled picker -> no RPC; RPC failure removes the empty file and writes nothing', async () => {
  let t = setup({ picker: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); } });
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(t.doc, 'aaa', 'T'); t.doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(t.doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click();
    await t.flush(); await t.flush();
    assert.equal(t.calls.length, 0);
  } finally { t.restore(); }

  const log = [];
  const picker = async () => ({ remove: async () => log.push('remove'), createWritable: async () => { log.push('write'); return { write: async () => {}, close: async () => {} }; } });
  t = setup({ picker, rpc: async () => { throw new Error('TIMEOUT'); } });
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(t.doc, 'aaa', 'T'); t.doc.listeners.get('pointerdown')({ target: A.kebab });
    const m = menu(t.doc); t.fire([m]); m.querySelector('[data-agy-lite-export]').click();
    await t.flush(); await t.flush();
    assert.deepEqual(log, ['remove']);
    assert.equal(t.doc.body.querySelector('[data-agy-lite-toast]').textContent, 'Không xuất được: TIMEOUT');
  } finally { t.restore(); }
});

test('I2: exact aria-controls beats stale open row; ambiguous open rows -> no item', async () => {
  const t = setup(); const { doc } = t;
  try {
    exportMenuFeature.mount(t.ctx);
    const A = row(doc, 'aaa', 'A'); const B = row(doc, 'bbb', 'B');
    A.kebab.setAttribute('aria-expanded', 'true'); // stale open row, listed first
    B.kebab.setAttribute('aria-controls', 'm9');
    const m = menu(doc); m.setAttribute('id', 'm9'); t.fire([m]);
    m.querySelector('[data-agy-lite-export]').click();
    await t.flush();
    assert.equal(t.calls[0][1].id, 'bbb');
    m.remove();
    B.kebab.attrs.delete('aria-controls'); B.kebab.setAttribute('aria-expanded', 'true');
    const m2 = menu(doc); t.fire([m2]); // two open rows, no pointer, no exact match
    assert.equal(m2.querySelector('[data-agy-lite-export]'), null);
  } finally { t.restore(); }
});

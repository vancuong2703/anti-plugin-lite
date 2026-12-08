import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPanelFeature, AGY_LITE_ICON_PATHS } from '../renderer/features/panel.js';
import { svgEl } from '../renderer/core/dom.js';

function fakeNode(tag) {
  const n = {
    nodeType: 1, tag, attrs: {}, children: [], parentNode: null, style: {}, className: '', listeners: {},
    get textContent() { return this._t ?? this.children.map((c) => (c.nodeType === 3 ? c.t : c.textContent)).join(''); },
    set textContent(v) { this._t = v; },
    get previousSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) - 1] ?? null : null; },
    get nextSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(t, f, cap) { (this.listeners[t] ??= []).push(f); if (cap) (this.capture ??= []).push(f); },
    removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== f); this.capture = (this.capture ?? []).filter((x) => x !== f); },
    click() {
      const chain = []; for (let n = this.parentNode; n; n = n.parentNode) chain.unshift(n);
      for (const a of chain) for (const f of [...(a.capture ?? [])]) f({ target: this });
      for (const f of [...(this.listeners.click ?? [])]) f({ target: this });
    },
    append(...c) { for (const x of c) { if (x.nodeType === 3) { this.children.push(x); continue; } x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1); x.parentNode = this; this.children.push(x); } },
    replaceChildren(...c) { for (const x of this.children) x.parentNode = null; this.children = []; this.append(...c); },
    insertBefore(x, ref) {
      x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1);
      x.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : this.children.length;
      this.children.splice(i < 0 ? this.children.length : i, 0, x);
    },
    remove() { if (this.parentNode) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; } },
    getBoundingClientRect() { return this._rect ?? { right: 0 }; },
  };
  return n;
}

const matches = (n, sel) => {
  const pairs = [...sel.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
  return n.attrs && pairs.length > 0 && pairs.every(([, k, v]) => (v === undefined ? k in n.attrs : n.attrs[k] === v));
};
function find(root, sel) {
  for (const c of root.children) {
    if (c.nodeType === 3) continue;
    if (matches(c, sel)) return c;
    const r = find(c, sel);
    if (r) return r;
  }
  return null;
}
const walk = (n, out = []) => { for (const c of n.children) if (c.nodeType !== 3) { out.push(c); walk(c, out); } return out; };

function setup({ withSettings = true } = {}) {
  const head = fakeNode('head');
  const body = fakeNode('body');
  const side = fakeNode('nav');
  side.attrs = { role: 'navigation', 'aria-label': 'Sidebar' };
  side._rect = { right: 260 };
  const container = fakeNode('div');
  side.append(container);
  const settingsBtn = fakeNode('button');
  settingsBtn.attrs['data-testid'] = 'settings-button';
  settingsBtn.className = 'X Y';
  const wrap = fakeNode('span'); wrap.className = 'wrapC';
  const inner = fakeNode('span'); inner.className = 'innerC';
  wrap.append(inner); settingsBtn.append(wrap);
  if (withSettings) container.append(settingsBtn);
  body.append(side);
  const docListeners = {};
  const winListeners = {};
  const document_ = {
    head, documentElement: head, body,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: (sel) => find(body, sel),
    addEventListener: (t, f) => { (docListeners[t] ??= []).push(f); },
    removeEventListener: (t, f) => { docListeners[t] = (docListeners[t] ?? []).filter((x) => x !== f); },
  };
  const window_ = {
    addEventListener: (t, f) => { (winListeners[t] ??= []).push(f); },
    removeEventListener: (t, f) => { winListeners[t] = (winListeners[t] ?? []).filter((x) => x !== f); },
  };
  return { document: document_, window: window_, side, container, settingsBtn, body, docListeners, winListeners };
}

function mountPanel(env, over = {}) {
  const saved = { document: globalThis.document, window: globalThis.window };
  globalThis.document = env.document;
  globalThis.window = env.window;
  const subs = new Set();
  const ticker = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
  const rpc = { call: async (m, a) => { env.last = [m, a]; return { enabled: true, ...a.patch }; } };
  const registry = { registeredKeys: () => ['outline'], unavailable: () => [{ id: 'x', missing: ['y'] }] };
  const un = createPanelFeature().mount({ rpc, ticker, registry, settings: { enabled: true }, applySettings: () => {}, ...over });
  return { un, subs, restore: () => { globalThis.document = saved.document; globalThis.window = saved.window; } };
}

test('svgEl creates namespaced nodes and sets attributes', () => {
  const calls = [];
  const saved = globalThis.document;
  globalThis.document = { createElementNS: (ns, t) => { calls.push([ns, t]); return fakeNode(t); }, createTextNode: (t) => ({ nodeType: 3, t }) };
  try {
    const n = svgEl('svg', { viewBox: '0 0 24 24', class: 'c', skip: false }, svgEl('path', { d: 'M0 0' }));
    assert.deepEqual(calls.sort((a, b) => a[1].localeCompare(b[1])), [['http://www.w3.org/2000/svg', 'path'], ['http://www.w3.org/2000/svg', 'svg']]);
    assert.equal(n.attrs.viewBox, '0 0 24 24');
    assert.equal(n.attrs.class, 'c');
    assert.equal('skip' in n.attrs, false);
    assert.equal(n.children[0].attrs.d, 'M0 0');
  } finally { globalThis.document = saved; }
});

test('entry is inserted right above the settings button with copied classes, feather icon and label', () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    const entry = env.settingsBtn.previousSibling;
    assert.ok(entry && 'data-agy-lite-entry' in entry.attrs);
    assert.equal(entry.tag, 'button');
    assert.equal(entry.attrs.type, 'button');
    assert.equal(entry.className, 'X Y');
    assert.equal('data-testid' in entry.attrs, false);
    assert.equal(entry.children[0].className, 'wrapC');
    assert.equal(entry.children[0].children[0].className, 'innerC');
    const svg = find(entry, '[viewBox="0 0 24 24"]');
    assert.ok(svg);
    assert.equal(svg.attrs.width, '16');
    assert.equal(svg.attrs['aria-hidden'], 'true');
    assert.deepEqual(svg.children.map((p) => p.attrs.d), ['M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z', 'M16 8 2 22', 'M17.5 15H9']);
    assert.deepEqual(AGY_LITE_ICON_PATHS, svg.children.map((p) => p.attrs.d));
    assert.equal(entry.textContent, 'Agy Lite');
  } finally { m.un(); m.restore(); }
});

test('second attach does not duplicate or move; re-attaches after React drops it', () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    const entry = env.settingsBtn.previousSibling;
    for (const f of m.subs) f();
    assert.equal(env.container.children.length, 2);
    assert.equal(env.settingsBtn.previousSibling, entry);
    entry.remove();
    for (const f of m.subs) f();
    assert.equal(env.container.children.length, 2);
    assert.ok('data-agy-lite-entry' in env.settingsBtn.previousSibling.attrs);
  } finally { m.un(); m.restore(); }
});

test('without a settings button falls back to appending to the sidebar', () => {
  const env = setup({ withSettings: false });
  const m = mountPanel(env);
  try {
    const entry = env.side.children[env.side.children.length - 1];
    assert.ok('data-agy-lite-entry' in entry.attrs);
    assert.equal(entry.tag, 'button');
    assert.ok('data-agy-lite-fallback' in entry.attrs);
    assert.equal(entry.textContent, 'Agy Lite');
    for (const f of m.subs) f();
    assert.equal(env.side.children.filter((c) => 'data-agy-lite-entry' in c.attrs).length, 1);
  } finally { m.un(); m.restore(); }
});

test('click opens page panel aligned to sidebar edge, click again closes; Esc closes; resize follows', () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    const entry = env.settingsBtn.previousSibling;
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    entry.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    assert.ok(panel);
    assert.equal(panel.style.left, '260px');
    assert.equal(entry.attrs['aria-pressed'], 'true');
    assert.equal(entry.attrs['data-active'], 'true');
    env.side._rect = { right: 300 };
    for (const f of env.winListeners.resize) f();
    assert.equal(panel.style.left, '300px');
    entry.click();
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(entry.attrs['aria-pressed'], 'false');
    assert.equal(env.winListeners.resize.length, 0);
    entry.click();
    assert.ok(find(env.body, '[data-agy-lite-panel]'));
    for (const f of env.docListeners.keydown) f({ key: 'Escape' });
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(env.docListeners.keydown.length, 0);
  } finally { m.un(); m.restore(); }
});

test('panel content: tabs, close button, toggle, unavailable list, (chưa có)', async () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    const text = () => panel.textContent;
    assert.match(text(), /Agy Lite/);
    const close = find(panel, '[aria-label="Đóng"]');
    assert.equal(close.textContent, '×');
    const tabs = walk(panel).filter((n) => n.attrs.role === 'tab');
    assert.deepEqual(tabs.map((t) => t.textContent), ['Thống kê', 'Nhập hội thoại', 'Cài đặt']);
    assert.equal(tabs[2].attrs['aria-selected'], 'true');
    assert.match(text(), /Agy Lite đang bật/);
    assert.match(text(), /Tắt Agy Lite/);
    assert.match(text(), /\(chưa có\)/);
    assert.match(text(), /Không khả dụng/);
    assert.match(text(), /x: thiếu y/);
    tabs[0].click();
    assert.match(text(), /Sẽ có ở bản tiếp theo\./);
    const tabs2 = walk(panel).filter((n) => n.attrs.role === 'tab');
    assert.equal(tabs2[0].attrs['aria-selected'], 'true');
    tabs2[2].click();
    find(panel, '[data-agy-lite-toggle]').click();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(env.last, ['settings.set', { patch: { enabled: false } }]);
    close.click();
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
  } finally { m.un(); m.restore(); }
});

test('unmount removes entry, panel and listeners', () => {
  const env = setup();
  const m = mountPanel(env);
  env.settingsBtn.previousSibling.click();
  m.un();
  try {
    assert.equal(find(env.body, '[data-agy-lite-entry]'), null);
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(m.subs.size, 0);
    assert.equal(env.docListeners.keydown.length, 0);
    assert.equal(env.winListeners.resize.length, 0);
  } finally { m.restore(); }
});

test('sidebar navigation and path changes close the page; entry click still toggles', () => {
  const env = setup();
  const other = fakeNode('a');
  env.container.append(other);
  const saved = globalThis.location;
  globalThis.location = { pathname: '/a' };
  const m = mountPanel(env);
  try {
    const entry = env.settingsBtn.previousSibling;
    const nodeCount = () => env.side.capture?.length ?? 0;
    entry.click();
    assert.ok(find(env.body, '[data-agy-lite-panel]'));
    assert.equal(nodeCount(), 1);
    entry.click(); // toggles closed once, not close+reopen
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(nodeCount(), 0);
    entry.click();
    other.click();
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(nodeCount(), 0);
    entry.click();
    for (const f of m.subs) f();
    assert.ok(find(env.body, '[data-agy-lite-panel]'));
    globalThis.location = { pathname: '/b' };
    for (const f of m.subs) f();
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(env.winListeners.resize.length, 0);
  } finally { m.un(); m.restore(); globalThis.location = saved; }
});

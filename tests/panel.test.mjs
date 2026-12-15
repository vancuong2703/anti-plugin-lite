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
    removeAttribute(k) { delete this.attrs[k]; },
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

const navItems = (panel) => walk(panel).filter((n) => 'data-agy-lite-nav' in n.attrs);
const navBy = (panel, id) => find(panel, `[data-agy-lite-nav="${id}"]`);
const rowKeys = (panel) => walk(panel).filter((n) => 'data-agy-lite-setting' in n.attrs).map((n) => n.attrs['data-agy-lite-setting']);
const byClass = (root, c) => walk(root).find((n) => n.className === c) ?? null;
const TITLE = 'text-2xl m-0 font-medium truncate flex-1 text-foreground';
const title = (panel) => byClass(panel, TITLE).textContent;
const tick = () => new Promise((r) => setImmediate(r));

test('click opens dialog, click again closes; Esc closes', () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    const entry = env.settingsBtn.previousSibling;
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    entry.click();
    assert.ok(find(env.body, '[data-agy-lite-panel]'));
    assert.equal(entry.attrs['aria-pressed'], 'true');
    assert.equal(entry.attrs['data-active'], 'true');
    entry.click();
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(entry.attrs['aria-pressed'], 'false');
    entry.click();
    for (const f of env.docListeners.keydown) f({ key: 'Escape' });
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    assert.equal(env.docListeners.keydown.length, 0);
  } finally { m.un(); m.restore(); }
});

test('backdrop click closes; click inside dialog does not', () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    const dialog = find(panel, '[role="dialog"]');
    assert.ok(dialog);
    panel.listeners.click[0]({ target: dialog });
    assert.ok(find(env.body, '[data-agy-lite-panel]'));
    panel.click();
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
  } finally { m.un(); m.restore(); }
});

test('nav shows 10 items, general selected with toggle and "Không có."', async () => {
  const env = setup();
  const m = mountPanel(env, { registry: { registeredKeys: () => ['outline'], unavailable: () => [] }, version: '1.2.3' });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    const items = navItems(panel);
    assert.deepEqual(items.map((n) => n.attrs['data-agy-lite-nav']), ['general', 'ui', 'data', 'agent', 'conversation', 'accounts', 'providers', 'stats', 'quotaMeter', 'import']);
    assert.deepEqual(items.filter((n) => n.attrs['aria-current'] === 'page').map((n) => n.attrs['data-agy-lite-nav']), ['general']);
    assert.ok(find(panel, '[aria-label="Đóng"]'));
    assert.ok(find(panel, '[data-agy-lite-search]'));
    assert.equal(find(panel, '[data-agy-lite-search]').attrs.placeholder, 'Tìm cài đặt');
    const t = panel.textContent;
    assert.match(t, /Agy Lite đang bật/);
    assert.match(t, /Phiên bản 1\.2\.3/);
    assert.match(t, /Không có\./);
    assert.equal(find(panel, '[data-agy-lite-toggle]').textContent, 'Tắt Agy Lite');
    find(panel, '[data-agy-lite-toggle]').click();
    await tick();
    assert.deepEqual(env.last, ['settings.set', { patch: { enabled: false } }]);
  } finally { m.un(); m.restore(); }
});

test('general lists unavailable features', () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    assert.match(panel.textContent, /Không khả dụng/);
    assert.match(panel.textContent, /x: thiếu y/);
  } finally { m.un(); m.restore(); }
});

test('ui page collapses ring color pickers by default and expands on click; import renders wizard', async () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'ui').click();
    assert.deepEqual(rowKeys(panel), ['language', 'sidebarQuota', 'quotaPollSeconds', 'composerBar', 'cacheHitBadge', 'unreadBadge', 'thinkingBar', 'outline', 'vietnamese', 'turnTiming', 'toolToggle', 'compact']);
    const expandBtn = find(panel, '[data-agy-lite-color-expand]');
    assert.ok(expandBtn);
    assert.equal(expandBtn.attrs['aria-expanded'], 'false');
    expandBtn.click();
    assert.equal(find(panel, '[data-agy-lite-color-expand]').attrs['aria-expanded'], 'true');
    assert.deepEqual(rowKeys(panel), ['language', 'sidebarQuota', 'quotaPollSeconds', 'composerBar', 'cacheHitBadge', 'quota5hColor', 'quotaWeekColor', 'contextColor', 'unreadBadge', 'thinkingBar', 'outline', 'vietnamese', 'turnTiming', 'toolToggle', 'compact']);
    assert.equal(title(panel), 'Giao diện');
    assert.equal(navBy(panel, 'ui').attrs['aria-current'], 'page');
    assert.equal('aria-current' in navBy(panel, 'general').attrs, false);
    assert.match(panel.textContent, /\(chưa có\)/);
    navBy(panel, 'import').click();
    await tick();
    assert.ok(find(panel, '[data-agy-lite-import-wizard]'));
    // Opening the Import tab must NOT auto-scan; user picks a source first
    assert.notEqual(env.last?.[0], 'import.scan');
    const launchClaude = find(panel, '[data-agy-lite-import-launch="claude-code"]');
    assert.ok(launchClaude);
    assert.ok(find(panel, '[data-agy-lite-import-launch="codex"]'));
    assert.ok(find(panel, '[data-agy-lite-import-launch="deepseek-harness"]'));
    assert.ok(find(panel, '[data-agy-lite-import-launch="chatgpt"]'));
    launchClaude.click();
    await tick();
    assert.equal(env.last?.[0], 'import.scan');
    assert.deepEqual(env.last?.[1]?.sources, ['claude-code']);
    assert.ok(find(env.body, '[data-agy-lite-import-modal="claude-code"]'));
    // Pressing Escape closes only the dedicated Import modal while keeping the Agy Lite panel open
    for (const f of [...(env.docListeners.keydown ?? [])]) f({ key: 'Escape' });
    assert.equal(find(env.body, '[data-agy-lite-import-modal]'), null);
    assert.ok(find(env.body, '[data-agy-lite-panel]'));
    assert.deepEqual(rowKeys(panel), []);
  } finally { m.un(); m.restore(); }
});

test('toggling a switch calls settings.set and keeps the current page', async () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'ui').click();
    const sw = find(panel, '[data-agy-lite-setting="outline"]');
    assert.equal(sw.attrs.role, 'switch');
    assert.equal(sw.attrs['aria-checked'], 'false');
    assert.equal('disabled' in sw.attrs, false);
    sw.click();
    await tick();
    assert.deepEqual(env.last, ['settings.set', { patch: { outline: true } }]);
    assert.equal(title(panel), 'Giao diện');
    assert.equal(navBy(panel, 'ui').attrs['aria-current'], 'page');
    assert.ok('disabled' in find(panel, '[data-agy-lite-setting="vietnamese"]').attrs);
  } finally { m.un(); m.restore(); }
});

test('native markup: backdrop, dialog, close button, nav and switch classes', () => {
  const env = setup();
  const m = mountPanel(env, { settings: { enabled: true, outline: true } });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    assert.equal(panel.className, 'fixed inset-0 z-[5000] flex items-center justify-center settings-modal-backdrop bg-black/30 p-8');
    const dialog = find(panel, '[role="dialog"]');
    assert.equal(dialog.attrs['aria-modal'], 'true');
    assert.match(dialog.className, /max-w-5xl/);
    assert.match(dialog.className, /rounded-2xl/);
    const close = find(panel, '[aria-label="Đóng"]');
    assert.equal(dialog.children[0], close);
    assert.match(close.className, /top-4 right-4/);
    assert.ok(walk(close).find((n) => n.attrs.d?.startsWith('M480-437.85')));
    assert.match(navBy(panel, 'general').className, /bg-sidebar-secondary/);
    assert.match(navBy(panel, 'ui').className, /hover:bg-sidebar-muted/);
    navBy(panel, 'ui').click();
    const sw = find(panel, '[data-agy-lite-setting="outline"]');
    assert.equal(sw.attrs['aria-checked'], 'true');
    assert.match(sw.className, /bg-primary/);
    assert.equal(walk(sw)[0].attrs.style, 'transform: translateX(24px)');
    const off = find(panel, '[data-agy-lite-setting="composerBar"]');
    assert.match(off.className, /bg-secondary/);
    assert.equal(walk(off)[0].attrs.style, 'transform: translateX(4px)');
  } finally { m.un(); m.restore(); }
});

test('search ignores diacritics, shows empty state, clears back; input node is kept', () => {
  const env = setup();
  const m = mountPanel(env);
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'ui').click();
    const input = find(panel, '[data-agy-lite-search]');
    const type = (v) => { input.value = v; input.listeners.input[0]({ target: input }); };
    type('tieng viet');
    assert.equal(find(panel, '[data-agy-lite-search]'), input);
    assert.equal(title(panel), 'Kết quả tìm kiếm');
    assert.deepEqual(rowKeys(panel), ['language', 'vietnamese']);
    type('zzzqq');
    assert.match(panel.textContent, /Không tìm thấy cài đặt nào\./);
    assert.deepEqual(rowKeys(panel), []);
    type('');
    assert.equal(find(panel, '[data-agy-lite-search]'), input);
    assert.equal(title(panel), 'Giao diện');
    assert.equal(rowKeys(panel).length, 12);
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
  } finally { m.restore(); }
});

test('path change closes the dialog; entry click still toggles', () => {
  const env = setup();
  const saved = globalThis.location;
  globalThis.location = { pathname: '/a' };
  const m = mountPanel(env);
  try {
    const entry = env.settingsBtn.previousSibling;
    entry.click();
    for (const f of m.subs) f();
    assert.ok(find(env.body, '[data-agy-lite-panel]'));
    globalThis.location = { pathname: '/b' };
    for (const f of m.subs) f();
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
  } finally { m.un(); m.restore(); globalThis.location = saved; }
});

test('stats: English labels and empty breakdowns', async () => {
  const reply = { ...REPLY, byModel: [{ ...STAT_ROW, key: '' }, { ...STAT_ROW, key: '__other__' }], byProject: [] };
  const { m, panel } = statsMount(async () => reply, { settings: { enabled: true, tokenStats: true, language: 'en' } });
  try {
    navBy(panel, 'stats').click(); await tick(); await tick();
    assert.match(panel.textContent, /Unknown/);
    assert.match(panel.textContent, /Other/);
    find(panel, '[data-agy-lite-stats-tab="account"]').click();
    assert.match(panel.textContent, /External API \(0 Agy quota\)/);
    assert.match(panel.textContent, /older history appears under Unknown/);
    find(panel, '[data-agy-lite-stats-tab="provider"]').click();
    assert.match(panel.textContent, /Antigravity \(Native\)/);
    find(panel, '[data-agy-lite-stats-tab="project"]').click();
    assert.match(find(panel, '[data-agy-lite-stats-breakdown="project"]').textContent, /No data yet/);
  } finally { m.un(); m.restore(); }
});

test('stats: legacy numeric source totals remain supported', async () => {
  const { m, panel } = statsMount(async () => ({ ...REPLY, bySource: { native: 3000, external: 1100 } }));
  try {
    navBy(panel, 'stats').click(); await tick(); await tick();
    assert.match(panel.textContent, /Native 3\.0K · API ngoài 1\.1K/);
  } finally { m.un(); m.restore(); }
});

// ---- stats page ----
const STAT_ROW = { input: 1500, output: 2500, cacheRead: 100, total: 4100, requests: 7, share: 100, cacheHitRate: 6.3 };
const REPLY = { range: '7d', totals: STAT_ROW, bySource: { native: STAT_ROW, external: { total: 0 } }, byModel: [{ ...STAT_ROW, key: '__unknown__' }], byAccount: [{ ...STAT_ROW, key: '__external__' }], byProvider: [{ ...STAT_ROW, key: 'native' }], byProject: [{ ...STAT_ROW, key: '__none__' }], conversations: [{ id: 'abcdef123456', total: 3000 }], scanned: 5, cached: 1 };
const deferred = () => { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; };

function statsMount(call, over = {}) {
  const env = setup();
  const calls = [];
  const nav = [];
  const rpc = { call: (m, a) => { calls.push([m, a]); return call(m, a); } };
  const store = { getState: () => ({ trajectorySummaries: { summaries: { abcdef123456: { summary: 'Hello conv' } } } }) };
  const m = mountPanel(env, { rpc, settings: { enabled: true, tokenStats: true }, caps: { store, router: { navigate: async (a) => { nav.push(a); } } }, ...over });
  env.settingsBtn.previousSibling.click();
  const panel = find(env.body, '[data-agy-lite-panel]');
  return { env, m, calls, nav, panel };
}
const rangeBtn = (panel, v) => find(panel, `[data-agy-lite-range="${v}"]`);

test('stats: range row, default 7d, loading then totals and footer', async () => {
  const d = deferred();
  const { m, calls, panel } = statsMount(() => d.p);
  try {
    navBy(panel, 'stats').click();
    assert.deepEqual(calls, [['stats.usage', { range: '7d' }]]);
    assert.match(panel.textContent, /Đang quét…/);
    assert.deepEqual(['today', '7d', 'all'].map((v) => rangeBtn(panel, v).textContent), ['Hôm nay', '7 ngày', 'Tất cả']);
    assert.equal(find(panel, '[data-agy-lite-ranges]').attrs['data-slot'], 'toggle-group');
    assert.equal(rangeBtn(panel, '7d').attrs['data-pressed'], '');
    assert.equal('data-pressed' in rangeBtn(panel, 'all').attrs, false);
    assert.match(rangeBtn(panel, '7d').className, /bg-background text-foreground/);
    assert.match(rangeBtn(panel, 'all').className, /text-muted-foreground/);
    d.res(REPLY); await tick(); await tick();
    const t = panel.textContent;
    for (const x of ['Tổng', 'Đầu vào', 'Đầu ra', 'Cache', 'Số request', 'Ngày hoạt động', 'Chưa rõ', 'Model', 'Đã quét 5 hội thoại', '1.5K', '4.1K']) assert.ok(t.includes(x), x);
    assert.ok(find(panel, '[data-agy-lite-kpis]'));
    assert.ok(find(panel, '[data-agy-lite-heatmap]'));
    assert.doesNotMatch(t, /Đang quét/);
  } finally { m.un(); m.restore(); }
});

test('stats: machine-wide cumulative heatmap, cache hit KPI, hover readout, and archived conv guard', async () => {
  const fullReply = {
    range: 'all',
    totals: { input: 5000, output: 2000, cacheRead: 15000, total: 22000, requests: 18 },
    cacheHitRate: 75,
    machineCumulative: true,
    sourcesTracked: 3,
    activeDays: 2,
    bySource: { native: { total: 18000 }, external: { total: 4000 } },
    daily: [
      { date: '2026-12-11', input: 1000, output: 500, cacheRead: 3500, total: 5000, requests: 4, cacheHitRate: 77.8 },
      { date: '2026-12-12', input: 4000, output: 1500, cacheRead: 11500, total: 17000, requests: 14, cacheHitRate: 74.2 },
    ],
    conversations: [
      { id: 'abcdef123456', total: 12000, cacheRead: 9000, cacheHitRate: 81.8 },
      { id: 'archived-1', total: 4000, cacheRead: 0, archived: true },
    ],
    scanned: 2,
    cached: 2,
  };
  const { m, nav, panel } = statsMount(async () => fullReply, {
    settings: { enabled: true, tokenStats: true, language: 'vi' },
  });
  try {
    navBy(panel, 'stats').click(); await tick(); await tick();
    assert.ok(find(panel, '[data-agy-lite-cumulative]'));
    assert.match(panel.textContent, /Cộng dồn trên máy/);
    assert.match(panel.textContent, /75%/);
    assert.match(panel.textContent, /Native 18\.0K · API ngoài 4\.0K/);
    assert.match(panel.textContent, /Đã quét 2 hội thoại · 3 nguồn cộng dồn/);
    assert.equal(find(panel, '[data-agy-lite-conv]'), null);

    const cells = walk(panel).filter((n) => 'data-agy-lite-hm-cell' in n.attrs);
    assert.ok(cells.length >= 91 && cells.length % 7 === 0);
    const cell11 = find(panel, '[data-agy-lite-hm-cell="2026-12-11"]');
    const cell12 = find(panel, '[data-agy-lite-hm-cell="2026-12-12"]');
    assert.ok(cell11);
    assert.ok(cell12);
    assert.equal(cell12.attrs['data-level'], '4');
    assert.ok(Number(cell11.attrs['data-level']) >= 1);
    assert.ok(find(panel, '[data-agy-lite-hm-months]').textContent.includes('Tháng'));

    // Hovering a cell updates the interactive readout strip
    cell11.listeners.mouseenter[0]({});
    assert.match(find(panel, '[data-agy-lite-hm-readout]').textContent, /2026-12-11 · 5\.0K/);

    /* Old conversation navigation assertions removed.
    const archRow = find(panel, '[data-agy-lite-conv="archived-1"]');
    assert.equal(archRow.attrs['data-archived'], 'true');
    archRow.click();
    assert.equal(nav.length, 0);
    find(panel, '[data-agy-lite-conv="abcdef123456"]').click();
    */
    assert.ok(find(panel, '[data-agy-lite-stats-tabs]'));
  } finally { m.un(); m.restore(); }
});

test('stats: changing range calls rpc and ignores stale reply', async () => {
  const ds = [deferred(), deferred()];
  let i = 0;
  const { m, calls, panel } = statsMount(() => ds[i++].p);
  try {
    navBy(panel, 'stats').click();
    rangeBtn(panel, 'all').click();
    assert.deepEqual(calls.map((c) => c[1].range), ['7d', 'all']);
    ds[1].res({ ...REPLY, scanned: 9 }); await tick(); await tick();
    ds[0].res({ ...REPLY, scanned: 1 }); await tick(); await tick();
    assert.match(panel.textContent, /Đã quét 9 hội thoại/);
    assert.match(rangeBtn(panel, 'all').className, /bg-background text-foreground/);
  } finally { m.un(); m.restore(); }
});

test('stats: breakdown tabs switch; error shown; off state skips rpc', async () => {
  const { m, nav, panel, env } = statsMount(async () => REPLY);
  try {
    navBy(panel, 'stats').click(); await tick(); await tick();
    for (const [tab, label] of [['model', 'Chưa rõ'], ['account', 'API ngoài (0 quota Agy)'], ['provider', 'Antigravity (Gốc)'], ['project', 'Ngoài dự án']]) {
      const button = find(panel, `[data-agy-lite-stats-tab="${tab}"]`);
      assert.ok(button.textContent.includes('1'));
      button.click();
      assert.equal(find(panel, `[data-agy-lite-stats-tab="${tab}"]`).attrs['aria-pressed'], 'true');
      const breakdown = find(panel, `[data-agy-lite-stats-breakdown="${tab}"]`);
      assert.ok(breakdown.textContent.includes(label));
      assert.match(breakdown.textContent, /4\.1K · 100%/);
      assert.match(breakdown.textContent, /in 1\.5K · out 2\.5K · cache 6\.3% · 7 lượt/);
      if (tab === 'account') assert.match(panel.textContent, /lịch sử cũ/);
      assert.equal(walk(panel).filter((n) => 'data-agy-lite-stats-breakdown' in n.attrs).length, 1);
    }
    assert.deepEqual(nav, []);
    /*
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
    */
  } finally { m.un(); m.restore(); }
  const e = statsMount(async () => { throw new Error('boom'); });
  try {
    navBy(e.panel, 'stats').click(); await tick(); await tick();
    assert.match(e.panel.textContent, /Lỗi: boom/);
  } finally { e.m.un(); e.m.restore(); }
  const off = statsMount(async () => REPLY, { settings: { enabled: true, tokenStats: false } });
  try {
    navBy(off.panel, 'stats').click(); await tick();
    assert.match(off.panel.textContent, /Thống kê token đang tắt\./);
    assert.deepEqual(off.calls, []);
  } finally { off.m.un(); off.m.restore(); }
});

test('stats: old conversation ranking is absent', async () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ id: `conv-${i}`, total: (15 - i) * 1000 }));
  const { m, panel } = statsMount(async () => ({ ...REPLY, conversations: many }));
  try {
    navBy(panel, 'stats').click(); await tick(); await tick();
    const rows = walk(panel).filter((n) => 'data-agy-lite-conv' in n.attrs);
    assert.equal(rows.length, 0);
    assert.doesNotMatch(panel.textContent, /Top token conversations|Tốn nhiều token nhất/);

  } finally { m.un(); m.restore(); }
});

test('ui: quotaPollSeconds select and ring color controls depend on sidebarQuota and composerBar', async () => {
  const env = setup();
  const reg = { registeredKeys: () => ['sidebarQuota', 'composerBar', 'quotaPollSeconds', 'quota5hColor', 'quotaWeekColor', 'contextColor'], unavailable: () => [] };
  let cur = { enabled: true, sidebarQuota: true, composerBar: true, quotaPollSeconds: 30, quota5hColor: '#22c55e', quotaWeekColor: '#22c55e', contextColor: '#22c55e' };
  const rpc = { call: async (m, a) => { env.last = [m, a]; cur = { ...cur, ...a.patch }; return cur; } };
  const m = mountPanel(env, { registry: reg, rpc, settings: cur });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'ui').click();
    const pollTrigger = find(panel, '[data-agy-lite-setting="quotaPollSeconds"]');
    assert.equal(pollTrigger.attrs.role, 'combobox');
    assert.equal('disabled' in pollTrigger.attrs, false);
    assert.match(pollTrigger.textContent, /30 giây/);
    pollTrigger.click();
    const popup = find(env.body, '[data-agy-lite-select-popup="quotaPollSeconds"]');
    assert.ok(popup);
    assert.equal(pollTrigger.attrs['aria-expanded'], 'true');
    const opts = walk(popup).filter((n) => n.attrs.role === 'option');
    assert.equal(opts.length, 6);
    const opt30 = find(popup, '[data-agy-lite-option="30"]');
    const opt60 = find(popup, '[data-agy-lite-option="60"]');
    assert.equal(opt30.attrs['aria-selected'], 'true');
    assert.equal(opt30.attrs['data-highlighted'], '');
    assert.match(opt30.className, /bg-secondary text-foreground/);
    assert.ok(!popup.children[0].className.includes('scrollbar-none'), 'short list does not hide scrollbar');
    assert.ok(!popup.children[0].className.includes('max-h-60'), '6 options are never clipped');
    opt60.listeners.mouseenter[0]({});
    assert.equal('data-highlighted' in opt30.attrs, false);
    assert.equal(opt60.attrs['data-highlighted'], '');
    assert.match(opt60.className, /bg-secondary text-foreground/);
    assert.ok(walk(opt30).find((n) => n.attrs.d?.startsWith('M382-240')));
    assert.equal(walk(opt60).find((n) => n.attrs.d?.startsWith('M382-240')), undefined);
    assert.match(opt60.textContent, /Cập nhật mỗi phút/);

    opt60.click();
    await tick();
    assert.equal(find(env.body, '[data-agy-lite-select-popup="quotaPollSeconds"]'), null);
    assert.deepEqual(env.last, ['settings.set', { patch: { quotaPollSeconds: 60 } }]);
    assert.match(find(panel, '[data-agy-lite-setting="quotaPollSeconds"]').textContent, /60 giây/);

    // Escape closes only the open dropdown first, then second Escape closes the panel
    find(panel, '[data-agy-lite-setting="quotaPollSeconds"]').click();
    assert.ok(find(env.body, '[data-agy-lite-select-popup="quotaPollSeconds"]'));
    for (const f of [...(env.docListeners.keydown ?? [])]) f({ key: 'Escape' });
    assert.equal(find(env.body, '[data-agy-lite-select-popup="quotaPollSeconds"]'), null);
    assert.ok(find(env.body, '[data-agy-lite-panel]'));

    // Outside click closes dropdown
    find(panel, '[data-agy-lite-setting="quotaPollSeconds"]').click();
    assert.ok(find(env.body, '[data-agy-lite-select-popup="quotaPollSeconds"]'));
    for (const f of [...(env.docListeners.click ?? [])]) f({ target: env.body });
    assert.equal(find(env.body, '[data-agy-lite-select-popup="quotaPollSeconds"]'), null);

    find(panel, '[data-agy-lite-color-expand]').click();
    const colorInput = find(panel, '[data-agy-lite-setting="quota5hColor"]');
    assert.equal(colorInput.attrs.type, 'color');
    const presetBlue = find(colorInput.parentNode, '[data-agy-lite-color-preset="#3b82f6"]');
    presetBlue.click();
    await tick();
    assert.deepEqual(env.last, ['settings.set', { patch: { quota5hColor: '#3b82f6' } }]);

    const colorInput2 = find(panel, '[data-agy-lite-setting="quota5hColor"]');
    colorInput2.listeners.change[0]({ target: { value: '#10b981' } });
    await tick();
    assert.deepEqual(env.last, ['settings.set', { patch: { quota5hColor: '#10b981' } }]);
  } finally { m.un(); m.restore(); }

  const envOff = setup();
  const mOff = mountPanel(envOff, {
    registry: reg,
    settings: { enabled: true, sidebarQuota: false, composerBar: true, quotaPollSeconds: 30, quota5hColor: '#22c55e', contextColor: '#22c55e' },
  });
  try {
    envOff.settingsBtn.previousSibling.click();
    const panel = find(envOff.body, '[data-agy-lite-panel]');
    navBy(panel, 'ui').click();
    const disabledTrigger = find(panel, '[data-agy-lite-setting="quotaPollSeconds"]');
    assert.ok('disabled' in disabledTrigger.attrs);
    disabledTrigger.click();
    assert.equal(find(envOff.body, '[data-agy-lite-select-popup="quotaPollSeconds"]'), null);
    find(panel, '[data-agy-lite-color-expand]').click();
    const cIn = find(panel, '[data-agy-lite-setting="quota5hColor"]');
    assert.ok('disabled' in cIn.attrs);
    assert.ok('disabled' in find(cIn.parentNode, '[data-agy-lite-color-preset="#3b82f6"]').attrs);
    // contextColor remains enabled while composerBar is true
    const ctxIn = find(panel, '[data-agy-lite-setting="contextColor"]');
    assert.equal('disabled' in ctxIn.attrs, false);
  } finally { mOff.un(); mOff.restore(); }
});

test('providers page: lists providers, applies preset, tests, saves, and deletes', async () => {
  const env = setup();
  const providers = [];
  const rpcCalls = [];
  const calls = [];
  const rpc = {
    call: async (method, params) => {
      calls.push([method, params]);
      if (method === 'providers.list') {
        return {
          providers: [...providers],
          presets: [{ id: 'openrouter', label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', placeholderModel: 'anthropic/claude-sonnet-4' }],
        };
      }
      if (method === 'providers.test') {
        rpcCalls.push({ method, params });
        return { ok: true, latencyMs: 42, modelsCount: 2 };
      }
      if (method === 'providers.upsert') {
        rpcCalls.push({ method, params });
        const saved = { id: 'prov_1', name: params.name, protocol: params.protocol, baseUrl: params.baseUrl, hasApiKey: true, apiKeyPreview: 'sk-o…9999', models: ['anthropic/claude-sonnet-4'] };
        providers.splice(0, providers.length, saved);
        return { ok: true, provider: saved };
      }
      if (method === 'providers.delete') {
        providers.length = 0;
        return { ok: true, removed: true };
      }
      if (method === 'settings.set') return { enabled: true, externalModels: true, externalMode: 'native', externalPermission: 'workspace-write', ...params.patch };
      return { ok: true };
    },
  };
  const m = mountPanel(env, {
    rpc,
    settings: { enabled: true, externalModels: true, externalMode: 'native', externalDefaultModel: '', externalPermission: 'workspace-write' },
  });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    const search = find(panel, '[data-agy-lite-search]');
    search.value = 'model API mac dinh';
    search.listeners.input[0]({ target: search });
    const setting = find(panel, '[data-agy-lite-setting="externalDefaultModel"]');
    assert.ok(setting, 'model shortcut is present in search results');
    const choose = walk(setting.parentNode).find((n) => n.tag === 'button' && n.textContent === 'Chọn…');
    assert.ok(choose);
    choose.click();
    assert.equal(search.value, '');
    assert.equal(navBy(panel, 'providers').attrs['aria-current'], 'page');
    await tick(); await tick();
    find(panel, '[data-agy-lite-provider-add]').click();
    find(panel, '[data-agy-lite-preset="openrouter"]').click();
    assert.equal(find(panel, '[data-agy-lite-prov-name]').attrs.value, 'OpenRouter');
    assert.equal(find(panel, '[data-agy-lite-prov-url]').attrs.value, 'https://openrouter.ai/api/v1');
    const modelsBox = find(panel, '[data-agy-lite-prov-models]');
    modelsBox.value = Array.from({ length: 13 }, (_, i) => `manual-model-${i + 1}`).join('\n');
    modelsBox.listeners.input[0]({ target: modelsBox });
    assert.equal(find(panel, '[data-agy-lite-prov-models]'), modelsBox, 'typing does not replace the focused input');
    assert.ok(find(panel, '[data-agy-lite-prov-ctx="manual-model-13"]'), 'all typed models can be configured');
    const tierSel = find(panel, '[data-agy-lite-prov-service-tier]');
    const hdrArea = find(panel, '[data-agy-lite-prov-headers]');
    assert.ok(tierSel);
    assert.ok(hdrArea);
    for (const f of tierSel.listeners.change ?? []) f({ target: { value: 'ultrafast' } });
    for (const f of hdrArea.listeners.input ?? []) f({ target: { value: 'x-cockpit-instance-id: .codex' } });
    find(panel, '[data-agy-lite-prov-test]').click();
    await tick(); await tick();
    assert.match(find(panel, '[data-agy-lite-prov-msg]').textContent, /Kết nối thành công/);
    assert.equal(rpcCalls.at(-1).params.serviceTier, 'ultrafast');
    assert.equal(rpcCalls.at(-1).params.customHeaders, 'x-cockpit-instance-id: .codex');
    find(panel, '[data-agy-lite-prov-save]').click();
    await tick(); await tick(); await tick();
    assert.equal(rpcCalls.at(-1).params.serviceTier, 'ultrafast');
    assert.equal(rpcCalls.at(-1).params.customHeaders, 'x-cockpit-instance-id: .codex');
    assert.ok(find(panel, '[data-agy-lite-prov-del="prov_1"]'));
    find(panel, '[data-agy-lite-prov-del="prov_1"]').click();
    await tick(); await tick();
    assert.equal(find(panel, '[data-agy-lite-prov-del="prov_1"]'), null);
  } finally { m.un(); m.restore(); }
});

test('Dot Git is an opt-in special source and does not create an API provider or select a model', async () => {
  const env = setup();
  const calls = [];
  let settings = { enabled: true, dotGitEnabled: false, externalDefaultModel: 'existing::model' };
  const m = mountPanel(env, { settings, rpc: { call: async (method, params) => {
    calls.push([method, params]);
    if (method === 'settings.set') settings = { ...settings, ...params.patch };
    if (method === 'providers.list') return { providers: [], presets: [] };
    return settings;
  }}});
  try {
    find(env.body, '[data-agy-lite-entry]').click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'providers').click();
    await tick();
    const source = find(panel, '[data-agy-lite-dot-git-source]');
    const sw = find(source, '[data-agy-lite-setting="dotGitEnabled"]');
    assert.match(source.textContent, /Dot Git · Nguồn đặc biệt/);
    assert.equal(sw.attrs['aria-checked'], 'false');
    assert.equal('disabled' in sw.attrs, false);
    assert.equal(find(source, '[data-agy-lite-provider-form]'), null);
    sw.click();
    await tick();
    assert.equal(find(panel, '[data-agy-lite-setting="dotGitEnabled"]').attrs['aria-checked'], 'true');
    assert.deepEqual(calls.find(([method]) => method === 'settings.set')[1], { patch: { dotGitEnabled: true } });
    assert.equal(settings.externalDefaultModel, 'existing::model');
    assert.equal(calls.some(([method]) => method === 'providers.upsert'), false);
  } finally { m.un(); m.restore(); }
});

test('providers page toggles enabled/disabled per provider, switches default away, and hides disabled models in dropdown', async () => {
  const env = setup();
  const providers = [
    { id: 'prov_1', name: 'P1 Off Target', protocol: 'openai', baseUrl: 'https://p1.example.com/v1', enabled: true, hasApiKey: true, apiKeyPreview: '••••1111', models: ['m-p1'] },
    { id: 'prov_2', name: 'P2 Active', protocol: 'openai', baseUrl: 'https://p2.example.com/v1', enabled: true, hasApiKey: true, apiKeyPreview: '••••2222', models: ['m-p2'] },
  ];
  let curSettings = { enabled: true, externalModels: true, externalMode: 'native', externalDefaultModel: 'prov_1::m-p1', externalPermission: 'ask' };
  const rpc = {
    call: async (method, params) => {
      if (method === 'providers.list') return { providers: providers.map((p) => ({ ...p })), presets: [] };
      if (method === 'providers.upsert') {
        const idx = providers.findIndex((p) => p.id === params.id);
        if (idx >= 0) providers[idx] = { ...providers[idx], enabled: params.enabled !== false };
        return { ok: true, provider: providers[idx] };
      }
      if (method === 'settings.set') {
        curSettings = { ...curSettings, ...params.patch };
        return curSettings;
      }
      return { ok: true };
    },
  };
  const m = mountPanel(env, { rpc, settings: curSettings });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'providers').click();
    await tick(); await tick();

    const toggle1 = find(panel, '[data-agy-lite-prov-toggle="prov_1"]');
    assert.ok(toggle1);
    assert.equal(toggle1.attrs['aria-checked'], 'true');
    toggle1.click();
    await tick(); await tick(); await tick();

    assert.equal(providers[0].enabled, false);
    assert.equal(curSettings.externalDefaultModel, 'prov_2::m-p2');
    assert.ok(find(panel, '[data-agy-lite-prov-disabled-badge="prov_1"]'));
    assert.equal(find(panel, '[data-agy-lite-prov-toggle="prov_1"]').attrs['aria-checked'], 'false');

    // Open Default API model select -> disabled provider's model is filtered out, only enabled remains
    const sel = find(panel, '[data-agy-lite-setting="externalDefaultModel"]');
    sel.click();
    const popup = find(env.body, '[data-agy-lite-select-popup="externalDefaultModel"]');
    assert.ok(popup);
    assert.equal(find(popup, '[data-agy-lite-option="prov_1::m-p1"]'), null);
    assert.ok(find(popup, '[data-agy-lite-option="prov_2::m-p2"]'));
  } finally { m.un(); m.restore(); }
});

test('accounts page displays active account, signed-out recovering/ready accounts, and language switch VI <-> EN', async () => {
  const env = setup();
  let cur = { enabled: true, language: 'vi', vietnamese: true, accountHistory: true };
  let removed = false;
  let globalResets = [];
  const resetCalls = [];
  const undoCalls = [];
  const reset4d = new Date(Date.now() + 4 * 86400_000).toISOString();
  const rpc = {
    call: async (method, params) => {
      if (method === 'settings.set') {
        env.last = [method, params];
        cur = { ...cur, ...params.patch };
        return cur;
      }
      if (method === 'accounts.list') {
        return {
          active: {
            email: 'user@example.com',
            name: 'Test User',
            planName: 'Pro',
            status: 'active',
            recoveryState: 'active',
            groups: [
              { name: 'Gemini Models', buckets: [{ window: '5h', lastPercent: 45, projectedPercent: 45, resetAtIso: reset4d }, { window: 'weekly', lastPercent: 83, projectedPercent: 83, resetAtIso: reset4d }] },
              { name: 'Claude and GPT models', buckets: [{ window: '5h', lastPercent: 100, projectedPercent: 100, resetAtIso: null }, { window: 'weekly', lastPercent: 100, projectedPercent: 100, resetAtIso: null }] },
            ],
          },
          globalResets,
          readyCount: removed ? 0 : (globalResets.length ? 2 : 1),
          history: removed ? [] : [
            {
              email: 'ready@gmail.com',
              planName: 'Pro',
              status: 'signed_out',
              recoveryState: 'ready',
              isReady: true,
              recoveredByReset: globalResets.length > 0,
              globalResetSource: globalResets[0]?.source ?? null,
              groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', lastPercent: 50, projectedPercent: 100, recovered: true, recoveredByReset: globalResets.length > 0, globalResetAt: globalResets[0]?.at ?? null }] }],
            },
            {
              email: 'wait@gmail.com',
              planName: 'Free',
              status: 'signed_out',
              recoveryState: globalResets.length ? 'ready' : 'recovering',
              isReady: globalResets.length > 0,
              recoveredByReset: globalResets.length > 0,
              globalResetSource: globalResets[0]?.source ?? null,
              fullReadyAtIso: globalResets.length ? null : reset4d,
              groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', lastPercent: 40, projectedPercent: globalResets.length ? 100 : 40, recovered: globalResets.length > 0, recoveredByReset: globalResets.length > 0, resetAtIso: reset4d }] }],
            },
          ],
        };
      }
      if (method === 'accounts.resetQuota') {
        resetCalls.push(params);
        globalResets = [{ id: 'rst1', groupKey: params.groupKey, groupName: 'Gemini', scope: params.scope, at: Date.now(), source: 'manual' }];
        return { ok: true };
      }
      if (method === 'accounts.undoReset') {
        undoCalls.push(params);
        globalResets = globalResets.filter((r) => r.id !== params.id);
        return { ok: true, removed: true };
      }
      if (method === 'accounts.remove') { removed = true; return { ok: true, removed: true }; }
      return { ok: true };
    },
  };
  const m = mountPanel(env, { rpc, settings: cur });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');

    // Switch language to English from General page -> patches both language:'en' and vietnamese:false
    find(panel, '[data-agy-lite-setting="language"]').click();
    const langPopup = find(env.body, '[data-agy-lite-select-popup="language"]');
    assert.ok(langPopup);
    find(langPopup, '[data-agy-lite-option="en"]').click();
    await tick();
    assert.deepEqual(env.last, ['settings.set', { patch: { language: 'en', vietnamese: false } }]);
    assert.equal(title(panel), 'General');

    // Open Accounts page in English
    navBy(panel, 'accounts').click();
    await tick(); await tick();
    assert.equal(title(panel), 'Accounts');
    assert.ok(find(panel, '[data-agy-lite-account-active="user@example.com"]'));
    const activeCard = find(panel, '[data-agy-lite-account-active="user@example.com"]');
    assert.ok(find(activeCard, '[data-agy-lite-quota-pills]'));
    assert.ok(find(activeCard, '[data-agy-lite-quota-pill="Gemini"]'));
    assert.ok(find(activeCard, '[data-agy-lite-quota-pill="Claude"]'));
    assert.equal(walk(activeCard).filter((n) => 'data-agy-lite-quota-ring' in n.attrs).length, 4);
    assert.equal(find(panel, '[data-agy-lite-account-row="ready@gmail.com"]').attrs['data-agy-lite-account-status'], 'ready');
    assert.equal(find(panel, '[data-agy-lite-account-row="wait@gmail.com"]').attrs['data-agy-lite-account-status'], 'recovering');
    assert.ok(find(panel, '[data-agy-lite-account-recommend="ready@gmail.com"]'));
    assert.ok(find(panel, '[data-agy-lite-recommended-badge="ready@gmail.com"]'));
    assert.ok(find(panel, '[data-agy-lite-copy-email="ready@gmail.com"]'));
    assert.match(panel.textContent, /Ready/);
    assert.match(panel.textContent, /Recovering/);

    // Trigger manual Gemini global reset -> shows reset row + updates wait@gmail.com to ready, then Undo restores it
    find(panel, '[data-agy-lite-accounts-reset="gemini"]').click();
    await tick(); await tick();
    assert.deepEqual(resetCalls, [{ groupKey: 'gemini', scope: 'all' }]);
    assert.ok(find(panel, '[data-agy-lite-global-reset-row="rst1"]'));
    assert.equal(find(panel, '[data-agy-lite-account-row="wait@gmail.com"]').attrs['data-agy-lite-account-status'], 'ready');
    assert.match(panel.textContent, /manual global reset/);
    find(panel, '[data-agy-lite-accounts-undo-reset="rst1"]').click();
    await tick(); await tick();
    assert.deepEqual(undoCalls, [{ id: 'rst1' }]);
    assert.equal(find(panel, '[data-agy-lite-global-reset-row="rst1"]'), null);
    assert.equal(find(panel, '[data-agy-lite-account-row="wait@gmail.com"]').attrs['data-agy-lite-account-status'], 'recovering');

    // Remove account
    find(panel, '[data-agy-lite-account-del="ready@gmail.com"]').click();
    await tick(); await tick();
    assert.equal(find(panel, '[data-agy-lite-account-row="ready@gmail.com"]'), null);
  } finally { m.un(); m.restore(); }
});

test('T2: externalPermission shows Ask every time option and workspace approvals list with Revoke (VI & EN)', async () => {
  const env = setup();
  let grants = [
    { workspaceRoot: 'C:\\proj\\alpha', action: 'write', grantedAt: '2026-12-09T02:00:00.000Z' },
    { workspaceRoot: 'C:\\proj\\alpha', action: 'exec', grantedAt: '2026-12-09T02:05:00.000Z' },
  ];
  const calls = [];
  let cur = { enabled: true, language: 'vi', externalModels: true, externalMode: 'native', externalPermission: 'ask' };
  const rpc = {
    call: async (method, params) => {
      calls.push([method, params]);
      if (method === 'providers.list') return { providers: [], presets: [] };
      if (method === 'approvals.list') return { grants: [...grants] };
      if (method === 'approvals.revoke') {
        grants = grants.filter((g) => !(g.workspaceRoot === params.workspaceRoot && g.action === params.action));
        return { ok: true, removed: true, grants: [...grants] };
      }
      if (method === 'settings.set') { cur = { ...cur, ...params.patch }; return cur; }
      return { ok: true };
    },
  };
  const m = mountPanel(env, {
    rpc,
    settings: cur,
    registry: { registeredKeys: () => ['externalModels', 'externalMode', 'externalPermission', 'externalDefaultModel', 'externalSubagents'], unavailable: () => [] },
  });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'agent').click();
    await tick(); await tick();
    assert.match(panel.textContent, /Hỏi mỗi lần/);
    assert.match(panel.textContent, /Luôn cho workspace này/);
    assert.match(panel.textContent, /Ghi\/sửa file/);
    assert.match(panel.textContent, /Chạy lệnh/);
    const revokeWrite = find(panel, '[data-agy-lite-approval-revoke="C:\\proj\\alpha::write"]');
    assert.ok(revokeWrite);
    revokeWrite.click();
    await tick(); await tick();
    assert.equal(find(panel, '[data-agy-lite-approval-revoke="C:\\proj\\alpha::write"]'), null);
    assert.ok(find(panel, '[data-agy-lite-approval-revoke="C:\\proj\\alpha::exec"]'));

    // Switch to English and check Providers page also displays the section in English
    navBy(panel, 'general').click();
    find(panel, '[data-agy-lite-setting="language"]').click();
    find(find(env.body, '[data-agy-lite-select-popup="language"]'), '[data-agy-lite-option="en"]').click();
    await tick();
    navBy(panel, 'providers').click();
    await tick(); await tick();
    assert.match(panel.textContent, /Ask every time/);
    assert.match(panel.textContent, /Always for this workspace/);
    assert.match(panel.textContent, /Revoke/);
  } finally { m.un(); m.restore(); }
});

test('stats: range pill is compact and loading shows immediately on range change', async () => {
  const ds = [deferred(), deferred()];
  let i = 0;
  const { m, panel } = statsMount(() => ds[i++].p);
  try {
    navBy(panel, 'stats').click();
    assert.match(find(panel, '[data-agy-lite-ranges]').className, /inline-flex w-fit/);
    ds[0].res(REPLY); await tick(); await tick();
    assert.doesNotMatch(panel.textContent, /Đang quét/);
    rangeBtn(panel, 'all').click();
    assert.match(panel.textContent, /Đang quét…/);
  } finally { m.un(); m.restore(); }
});

test('quotaMeter page loads summary, opens detail modal, and Escape closes modal before panel', async () => {
  const env = setup();
  const rpc = {
    call: async (method) => {
      if (method === 'quotaMeter.summary') {
        return {
          ok: true,
          activeAccount: 'user@example.com',
          pricing: { defaults: [], overrides: {}, discoveredModels: [] },
          accounts: [{ email: 'user@example.com', isActive: true, planName: 'Pro', runCount: 1, totalCostUsd: 12, liveBars: [], summaries: [] }],
        };
      }
      if (method === 'quotaMeter.accountDetail') {
        return {
          ok: true,
          email: 'user@example.com',
          isActive: true,
          planName: 'Pro',
          totalCostUsd: 12,
          liveBars: [],
          summaries: [],
          runs: [],
          pricing: { defaults: [], overrides: {}, discoveredModels: [] },
        };
      }
      return { ok: true };
    },
  };
  const m = mountPanel(env, { rpc, settings: { enabled: true, quotaMeter: true, language: 'vi' } });
  try {
    env.settingsBtn.previousSibling.click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'quotaMeter').click();
    await tick(); await tick();
    assert.equal(title(panel), 'Đo giá trị quota');
    const openBtn = find(panel, '[data-agy-lite-qm-open="user@example.com"]');
    assert.ok(openBtn);
    openBtn.click();
    await tick(); await tick();
    assert.ok(find(env.body, '[data-agy-lite-qm-modal="true"]'));

    // First Escape closes only the detail modal, keeping main panel open
    for (const f of [...env.docListeners.keydown]) f({ key: 'Escape', stopPropagation() {} });
    assert.equal(find(env.body, '[data-agy-lite-qm-modal="true"]'), null);
    assert.ok(find(env.body, '[data-agy-lite-panel]'));

    // Second Escape closes main panel
    for (const f of [...env.docListeners.keydown]) f({ key: 'Escape', stopPropagation() {} });
    assert.equal(find(env.body, '[data-agy-lite-panel]'), null);
  } finally { m.un(); m.restore(); }
});

test('Dot Git checks only on request; localized status is safe, and late checks cannot replace current results', async () => {
  const env = setup();
  const pending = [];
  let settings = { enabled: true, dotGitEnabled: false, language: 'en' };
  const m = mountPanel(env, { settings, rpc: { call: async (method, params) => {
    if (method === 'settings.set') return (settings = { ...settings, ...params.patch });
    if (method === 'dotGit.status') {
      assert.deepEqual(params, {});
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    }
    return { providers: [], presets: [] };
  } } });
  try {
    find(env.body, '[data-agy-lite-entry]').click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    const check = () => find(panel, '[data-agy-lite-dot-git-check]');
    const status = () => find(panel, '[data-agy-lite-dot-git-status]');
    const toggle = () => find(panel, '[data-agy-lite-setting="dotGitEnabled"]').click();
    navBy(panel, 'providers').click();
    assert.equal(check().textContent, 'Test connection');
    assert.ok('disabled' in check().attrs);
    check().click();
    assert.equal(pending.length, 0);
    toggle(); await tick();
    assert.equal(status().attrs['data-agy-lite-dot-git-status'], 'idle');
    check().click();
    assert.ok('disabled' in check().attrs);
    assert.match(status().textContent, /Checking/);
    check().click();
    assert.equal(pending.length, 1);
    navBy(panel, 'general').click();
    navBy(panel, 'providers').click();
    check().click();
    pending[1].reject(new Error('secret-token'));
    await tick();
    assert.match(status().textContent, /Could not connect/);
    assert.doesNotMatch(panel.textContent, /secret-token/);
    pending[0].resolve({ enabled: true, status: 'ready' }); await tick();
    assert.match(status().textContent, /Could not connect/);
    check().click();
    pending[2].resolve({ enabled: true, status: 'ready', extra: 'hidden' }); await tick();
    assert.match(status().textContent, /Connected.*PR #1/);
    assert.doesNotMatch(panel.textContent, /hidden/);
    check().click();
    toggle(); await tick(); toggle(); await tick();
    pending[3].resolve({ enabled: true, status: 'ready' }); await tick();
    assert.equal(status().attrs['data-agy-lite-dot-git-status'], 'idle');
  } finally { m.un(); m.restore(); }
});

test('Dot Git implementation and allowlist controls validate, save, disable, and preserve dirty drafts', async () => {
  const env = setup();
  assert.deepEqual(createPanelFeature().liveSettingKeys, ['dotGitEnabled', 'dotGitAllowImplement', 'dotGitAllowedRepos']);
  const calls = [];
  const defaultRepo = 'vancuong2703/anti-plugin-lite';
  let settings = { enabled: true, dotGitEnabled: false, dotGitAllowImplement: false, dotGitAllowedRepos: defaultRepo, language: 'en' };
  let update;
  let failSave = false;
  let release;
  const m = mountPanel(env, { settings, onSettings: (fn) => { update = fn; }, rpc: { call: async (method, params) => {
    if (method === 'settings.set') {
      calls.push(params.patch);
      if (failSave) throw Error('save failed');
      if ('dotGitAllowedRepos' in params.patch && release === null) await new Promise((resolve) => { release = resolve; });
      return (settings = { ...settings, ...params.patch });
    }
    return { providers: [], presets: [] };
  } } });
  try {
    find(env.body, '[data-agy-lite-entry]').click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'providers').click(); await tick();
    const control = (key) => find(panel, `[data-agy-lite-setting="${key}"]`);
    const repos = () => find(panel, '[data-agy-lite-dot-git-repos]');
    const save = () => find(panel, '[data-agy-lite-dot-git-repos-save]');
    const msg = () => find(panel, '[data-agy-lite-dot-git-repos-msg]').textContent;
    const input = (value) => { repos().value = value; repos().listeners.input[0]({ target: repos() }); };
    for (const node of [control('dotGitAllowImplement'), repos(), save()]) assert.ok('disabled' in node.attrs);
    save().click(); control('dotGitAllowImplement').click(); await tick();
    assert.equal(calls.length, 0);
    assert.equal(repos().value, defaultRepo);
    control('dotGitEnabled').click(); await tick();
    control('dotGitAllowImplement').click(); await tick();
    assert.equal(control('dotGitAllowImplement').attrs['aria-checked'], 'true');
    assert.deepEqual(calls[1], { dotGitAllowImplement: true });
    const count = calls.length;
    for (const invalid of ['other/repo', 'vancuong2703/dot-gpt-mailbox', 'bad format', 'x'.repeat(1501),
      Array.from({ length: 21 }, (_, i) => `vancuong2703/repo-${i}`).join(',')]) {
      input(invalid); save().click(); await tick();
      assert.match(msg(), /Invalid repositories/);
      assert.equal(calls.length, count);
      assert.equal(repos().value, invalid);
    }
    input('  vancuong2703/one,\nvancuong2703/two  ');
    release = null;
    save().click();
    for (const node of [control('dotGitAllowImplement'), repos(), save()]) assert.ok('disabled' in node.attrs);
    save().click();
    assert.equal(calls.length, count + 1);
    release(); await tick();
    assert.equal(settings.dotGitAllowedRepos, 'vancuong2703/one,\nvancuong2703/two');
    assert.equal(msg(), 'Saved.');
    settings = { ...settings, dotGitAllowedRepos: 'vancuong2703/external' }; update(settings);
    assert.equal(repos().value, 'vancuong2703/external');
    input('vancuong2703/unsaved');
    settings = { ...settings, dotGitAllowedRepos: 'vancuong2703/changed' }; update(settings);
    assert.equal(repos().value, 'vancuong2703/unsaved');
    failSave = true; save().click(); await tick();
    assert.equal(msg(), '');
    assert.equal(repos().value, 'vancuong2703/unsaved');
    assert.match(panel.textContent, /save failed/);
    failSave = false;
    input('   '); save().click(); await tick();
    assert.equal(settings.dotGitAllowedRepos, defaultRepo);
    assert.equal(repos().value, defaultRepo);
    settings = { ...settings, language: 'vi', dotGitAllowImplement: false }; update(settings);
    input('not-a-repo'); save().click(); await tick();
    assert.match(msg(), /Repo không hợp lệ/);
    input(defaultRepo); save().click(); await tick();
    assert.equal(msg(), 'Đã lưu.');
    settings = { ...settings, enabled: false }; update(settings);
    for (const node of [control('dotGitAllowImplement'), repos(), save()]) assert.ok('disabled' in node.attrs);
  } finally { m.un(); m.restore(); }
});

test('Dot Git allowlist search summary opens Configure and clears the search', async () => {
  const env = setup();
  const m = mountPanel(env, { settings: { enabled: true, dotGitEnabled: true, language: 'en', dotGitAllowedRepos: 'vancuong2703/one,vancuong2703/two' } });
  try {
    find(env.body, '[data-agy-lite-entry]').click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    const search = find(panel, '[data-agy-lite-search]');
    search.value = 'Allowlisted'; search.listeners.input[0]({ target: search });
    assert.equal(find(panel, '[data-agy-lite-setting="dotGitAllowedRepos"]').textContent, '2 repositories');
    walk(panel).find((n) => n.tag === 'button' && n.textContent === 'Configure…').click(); await tick();
    assert.ok(find(panel, '[data-agy-lite-dot-git-repos]'));
    assert.equal(search.value, '');
  } finally { m.un(); m.restore(); }
});

test('Dot Git handles a disabled sidecar and unavailable mailbox in Vietnamese', async () => {
  const env = setup();
  const replies = [{ enabled: false, status: 'disabled' }, { enabled: true, status: 'unavailable' }];
  const m = mountPanel(env, { settings: { enabled: true, dotGitEnabled: true }, rpc: {
    call: async (method) => method === 'dotGit.status' ? replies.shift() : {},
  } });
  try {
    find(env.body, '[data-agy-lite-entry]').click();
    const panel = find(env.body, '[data-agy-lite-panel]');
    navBy(panel, 'providers').click();
    const check = () => find(panel, '[data-agy-lite-dot-git-check]');
    assert.equal(check().textContent, 'Kiểm tra kết nối');
    check().click(); await tick();
    assert.match(find(panel, '[data-agy-lite-dot-git-status]').textContent, /Bật Agy Lite/);
    check().click(); await tick();
    assert.match(find(panel, '[data-agy-lite-dot-git-status]').textContent, /Chưa kết nối được/);
  } finally { m.un(); m.restore(); }
});

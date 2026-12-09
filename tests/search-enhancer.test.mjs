import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchEnhancerFeature, splitSnippet, queryReady, kindLabel } from '../renderer/features/search-enhancer.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeNode(tag) {
  const n = {
    nodeType: 1, tag, attrs: {}, children: [], parentNode: null, _t: '', className: '', hidden: false, listeners: {}, value: '',
    get textContent() { return this._t + this.children.map((c) => c.textContent ?? c.t ?? '').join(''); },
    set textContent(v) { for (const c of this.children) c.parentNode = null; this.children = []; this._t = v; },
    get isConnected() { return n.root === true || (!!n.parentNode && n.parentNode.isConnected); },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
    removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== f); },
    dispatchEvent(e) { (this.listeners[e.type] ?? []).forEach((f) => f(e)); (this.sent ??= []).push(e); return true; },
    append(...c) { for (const raw of c) { const x = typeof raw === 'string' ? { nodeType: 3, t: raw, textContent: raw } : raw; x.parentNode?.children?.splice(x.parentNode.children.indexOf(x), 1); x.parentNode = this; this.children.push(x); } },
    insertBefore(x, ref) {
      x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1);
      x.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : this.children.length;
      this.children.splice(i < 0 ? this.children.length : i, 0, x);
    },
    get nextSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null : null; },
    remove() { if (this.parentNode) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; } },
    matches(sel) { return sel === `[data-testid="${this.attrs['data-testid']}"]` || (sel === '[role="listbox"]' && this.attrs.role === 'listbox'); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (x) => { for (const c of x.children) { if (c.nodeType === 1) { if (c.matches(sel) || (sel === '[role="option"]' && c.attrs.role === 'option') || (sel === 'mark' && c.tag === 'mark') || (sel === '[data-agy-lite-search-panel]' && 'data-agy-lite-search-panel' in c.attrs)) out.push(c); walk(c); } } };
      walk(this);
      return out;
    },
  };
  return n;
}
const all = (node, pred, out = []) => { for (const c of node.children) { if (c.nodeType === 1) { if (pred(c)) out.push(c); all(c, pred, out); } } return out; };

function setup() {
  const body = fakeNode('body'); body.root = true;
  const saved = { document: globalThis.document, MO: globalThis.MutationObserver, KE: globalThis.KeyboardEvent, location: globalThis.location };
  let moCb; let disconnected = false;
  globalThis.MutationObserver = class { constructor(cb) { moCb = cb; } observe() {} disconnect() { disconnected = true; } };
  globalThis.KeyboardEvent = class { constructor(type, o) { this.type = type; Object.assign(this, o); } };
  globalThis.location = { pathname: '/c/other', assign: () => {} };
  const step = { scrolled: 0, scrollIntoView() { this.scrolled++; } };
  globalThis.document = {
    body, head: fakeNode('head'), location: globalThis.location,
    createElement: fakeNode, createElementNS: (_, t) => fakeNode(t), createTextNode: (t) => ({ nodeType: 3, t, textContent: t }),
    getElementById: () => null,
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => (s === '[data-testid="user-input-step"]' ? [step, step] : []),
  };
  const fastpick = fakeNode('div'); fastpick.attrs['data-testid'] = 'fastpick';
  const input = fakeNode('input'); input.attrs['data-testid'] = 'fastpick-input';
  const wrap = fakeNode('div');
  const outer = fakeNode('div');
  const listParent = fakeNode('div');
  const listbox = fakeNode('div'); listbox.attrs.role = 'listbox';
  listParent.append(listbox); outer.append(listParent); fastpick.append(input, outer);
  const open = () => { wrap.append(fastpick); body.append(wrap); moCb([{ addedNodes: [wrap] }]); };
  return {
    fastpick, input, listbox, listParent, outer, step, open, mutate: (r) => moCb(r), body, wrap,
    get disconnected() { return disconnected; },
    restore() { globalThis.document = saved.document; globalThis.MutationObserver = saved.MO; globalThis.KeyboardEvent = saved.KE; globalThis.location = saved.location; },
  };
}

const hit = (o) => ({ conversationId: 'c1', fallbackTitle: 'FB', turnNumber: 2, stepIndexStart: 5, stepIndex: 6, kind: 'response', snippet: 'abc foo def', matchIndex: 4, matchLength: 3, timestampMs: 1, ...o });

test('helpers', () => {
  assert.deepEqual(splitSnippet('abc foo def', 4, 3), ['abc ', 'foo', ' def']);
  assert.deepEqual(splitSnippet('abc', -1, 0), ['abc', '', '']);
  assert.ok(!queryReady('a') && queryReady('ab') && queryReady('ế') && !queryReady(' a '));
  assert.equal(kindLabel('output'), 'Kết quả lệnh');
  assert.equal(kindLabel('prompt'), 'Bạn hỏi');
});

test('mount: panel placed after listbox parent, debounce, excludeIds, stale ignored, tabs, rows, click, unmount', async () => {
  const t = setup();
  try {
    const calls = []; const resolvers = [];
    const rpc = { call: (m, p) => new Promise((res) => { calls.push({ m, p }); resolvers.push(res); }) };
    const store = { getState: () => ({ trajectorySummaries: { summaries: { sub1: { parentConversationId: 'c0' }, c1: { summary: 'Tiêu đề store' } } } }) };
    const navs = [];
    const router = { navigate: async (a) => { navs.push(a); globalThis.location.pathname = `/c/${a.params.cascadeId}`; } };
    const un = searchEnhancerFeature.mount({ rpc, caps: { store, router } });
    assert.equal(searchEnhancerFeature.settingKey, 'fullTextSearch');
    t.open();
    const panel = t.outer.children[1];
    assert.ok('data-agy-lite-search-panel' in panel.attrs);
    assert.equal(panel.parentNode, t.outer);
    assert.equal(panel.hidden, true);

    t.input.value = 'a'; t.fastpick.listeners.input[0]({});
    await sleep(260);
    assert.equal(calls.length, 0);
    t.input.value = 'fo'; t.fastpick.listeners.input[0]({});
    t.input.value = 'foo'; t.fastpick.listeners.input[0]({});
    await sleep(120); assert.equal(calls.length, 0);
    await sleep(150);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { m: 'search.query', p: { query: 'foo', scope: 'all', excludeIds: ['sub1'] } });
    assert.match(panel.textContent, /Đang tìm…/);

    // second query supersedes the first; the old reply is dropped
    t.input.value = 'foox'; t.fastpick.listeners.input[0]({});
    await sleep(260);
    assert.equal(calls.length, 2);
    resolvers[1]({ results: [hit({ kind: 'code' })] });
    await sleep(5);
    resolvers[0]({ results: [hit(), hit(), hit()] });
    await sleep(5);
    let rows = all(panel, (n) => n.attrs.role === 'option');
    assert.equal(rows.length, 1);
    assert.match(panel.textContent, /Trong nội dung/);
    assert.match(panel.textContent, /1 kết quả/);
    assert.match(panel.textContent, /Tất cả/); assert.match(panel.textContent, /Văn bản/); assert.match(panel.textContent, /Code/);
    assert.match(rows[0].textContent, /Tiêu đề store/);
    assert.match(rows[0].textContent, /Code: abc foo def/);
    assert.equal(all(rows[0], (n) => n.tag === 'mark')[0].textContent, 'foo');
    assert.equal(rows[0].className.startsWith('group px-2.5 cursor-pointer'), true);

    // tab switch re-queries with scope
    const tabs = all(panel, (n) => n.tag === 'button');
    tabs[2].listeners.click[0]({});
    await sleep(5);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].p.scope, 'code');
    resolvers[2]({ results: [] });
    await sleep(5);
    assert.match(panel.textContent, /Không tìm thấy trong nội dung\./);
    assert.match(panel.textContent, /0 kết quả/);

    // click a result: Escape, navigate, jump
    tabs[0].listeners.click[0]({});
    await sleep(5);
    resolvers[3]({ results: [hit({ fallbackTitle: 'FB', conversationId: 'zz' })] });
    await sleep(5);
    rows = all(panel, (n) => n.attrs.role === 'option');
    assert.match(rows[0].textContent, /FB/);
    rows[0].listeners.click[0]({});
    await sleep(30);
    const esc = t.input.sent.at(-1);
    assert.equal(esc.type, 'keydown'); assert.equal(esc.key, 'Escape');
    assert.deepEqual(navs, [{ to: '/c/$cascadeId', params: { cascadeId: 'zz' } }]);
    assert.equal(globalThis.location.pathname, '/c/zz');
    assert.equal(t.step.scrolled, 1);

    // unmount removes panel and observer
    un();
    assert.equal(panel.parentNode, null);
    assert.equal(t.disconnected, true);
    assert.equal(t.fastpick.listeners.input.length, 0);
  } finally { t.restore(); }
});

test('fastpick closed removes panel; reopening attaches a fresh one; non-fastpick mutations ignored', async () => {
  const t = setup();
  try {
    const rpc = { call: async () => ({ results: [] }) };
    const un = searchEnhancerFeature.mount({ rpc, caps: {} });
    t.mutate([{ addedNodes: [fakeNode('div')] }]);
    assert.equal(t.outer.children.length, 1);
    t.open();
    const panel = t.outer.children[1];
    assert.ok(panel);
    t.wrap.remove(); // fast-pick closed
    t.mutate([{ addedNodes: [], removedNodes: [t.wrap] }]);
    assert.equal(panel.parentNode, null);
    t.open();
    assert.equal(t.outer.children.length, 2);
    assert.notEqual(t.outer.children[1], panel);
    un();
    assert.equal(t.outer.children.length, 1);
  } finally { t.restore(); }
});

test('mount with an already-open fast-pick', () => {
  const t = setup();
  try {
    t.wrap.append(t.fastpick); t.body.append(t.wrap);
    const un = searchEnhancerFeature.mount({ rpc: { call: async () => ({}) }, caps: {} });
    assert.equal(t.outer.children.length, 2);
    un();
    assert.equal(t.outer.children.length, 1);
  } finally { t.restore(); }
});

test('switching tab during debounce cancels pending timer and fires only once with new scope', async () => {
  const t = setup();
  try {
    const calls = [];
    const rpc = { call: async (m, p) => { calls.push({ m, p }); return { results: [] }; } };
    const un = searchEnhancerFeature.mount({ rpc, caps: {} });
    t.open();
    const panel = t.outer.children[1];
    t.input.value = 'quux';
    t.fastpick.listeners.input[0]({});
    const tabs = all(panel, (n) => n.tag === 'button');
    tabs[1].listeners.click[0]({});
    await sleep(260);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { m: 'search.query', p: { query: 'quux', scope: 'text', excludeIds: [] } });
    un();
  } finally { t.restore(); }
});

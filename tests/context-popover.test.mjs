import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextPopoverFeature, subagentSubtitle } from '../renderer/features/context-popover.js';

class N {
  constructor(tag) { this.tag = tag; this.children = []; this.parent = null; this.attrs = new Map(); this.style = {}; this.className = ''; this._text = ''; this.l = new Map(); }
  append(...cs) { for (const c of cs) { const n = typeof c === 'string' ? Object.assign(new N('#text'), { _text: c }) : c; n.parent = this; this.children.push(n); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
  set textContent(v) { this.children = []; this._text = v; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  contains(o) { for (let e = o; e; e = e.parent) if (e === this) return true; return false; }
  closest(sel) { const m = /data-agy-lite-item="(\w+)"/.exec(sel); for (let e = this; e; e = e.parent) if (e.attrs.get('data-agy-lite-item') === m[1]) return e; return null; }
  getBoundingClientRect() { return { left: 100, top: 500 }; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
}

function setup({ settings = { subagentInfo: true }, rpc, summaries = {} } = {}) {
  const body = new N('body');
  const listeners = new Map();
  globalThis.document = {
    body,
    createElement: (t) => new N(t),
    addEventListener: (n, f) => listeners.set(n, f),
    removeEventListener: (n, f) => { if (listeners.get(n) === f) listeners.delete(n); },
  };
  globalThis.location = { pathname: '/c/abc' };
  globalThis.innerHeight = 800;
  const item = new N('span'); item.setAttribute('data-agy-lite-item', 'context');
  const inner = new N('span'); item.append(inner);
  const outside = new N('div');
  const calls = [];
  const ctx = {
    settings,
    rpc: { call: async (m, p) => { calls.push([m, p]); return rpc(m, p); } },
    caps: { store: { getState: () => ({ trajectorySummaries: { summaries } }) } },
  };
  const un = contextPopoverFeature.mount(ctx);
  const fire = (n, ev) => listeners.get(n)?.(ev);
  const pop = () => body.children.find((c) => c.getAttribute('data-agy-lite-popover') === 'context');
  const flush = () => new Promise((r) => setImmediate(r));
  return { body, item, inner, outside, calls, un, fire, pop, flush, listeners };
}

const okRpc = async (m) => m === 'session.state'
  ? { totals: { input: 1500, output: 200, cacheRead: 2500000, total: 4000 } }
  : { items: { s1: { shortModel: 'Opus', tokens: { total: 12000 }, context: { usedPercent: 41.6 }, costUsd: 0.5 }, s2: { shortModel: 'Haiku', tokens: { total: 90 }, context: null, costUsd: null } } };
const subs = { abc: {}, s1: { summary: 'Tìm file', parentConversationId: 'abc' }, s2: { summary: 'Đọc', parentConversationId: 'abc' } };

test('contract fields', () => {
  assert.equal(contextPopoverFeature.id, 'context-popover');
  assert.equal(contextPopoverFeature.settingKey, 'tokenStats');
  assert.deepEqual(contextPopoverFeature.extraSettingKeys, ['subagentInfo']);
  assert.deepEqual(contextPopoverFeature.requires, ['store']);
});

test('opens with totals and subagents; toggles, outside click, Esc close', async () => {
  const t = setup({ rpc: okRpc, summaries: subs });
  t.fire('click', { target: t.inner });
  assert.match(t.pop().textContent, /Đang tải…/);
  assert.match(t.pop().className, /agy-overlay surface-glass/);
  await t.flush();
  const txt = t.pop().textContent;
  assert.match(txt, /Token của hội thoại này/);
  assert.match(txt, /Đầu vào1\.5K/);
  assert.match(txt, /Đầu ra200/);
  assert.match(txt, /Cache2\.50M/);
  assert.match(txt, /Tổng4\.0K/);
  assert.match(txt, /Subagent/);
  assert.match(txt, /Opus · Tìm file/);
  assert.match(txt, /context 42% · tổng 12\.0K · ~\$0\.50/);
  assert.match(txt, /Haiku · Đọc/);
  assert.match(txt, /context – · tổng 90$/);
  assert.deepEqual(t.calls[1], ['subagents.stats', { ids: ['s1', 's2'] }]);
  assert.equal(t.pop().style.bottom, '306px');
  t.fire('click', { target: t.item });
  assert.equal(t.pop(), undefined);
  t.fire('click', { target: t.item });
  assert.ok(t.pop());
  t.fire('click', { target: t.pop().children[0] });
  assert.ok(t.pop());
  t.fire('click', { target: t.outside });
  assert.equal(t.pop(), undefined);
  t.fire('click', { target: t.item });
  t.fire('keydown', { key: 'Escape' });
  assert.equal(t.pop(), undefined);
});

test('no subagents message; subagentInfo off hides section', async () => {
  let t = setup({ rpc: okRpc, summaries: { abc: {} } });
  t.fire('click', { target: t.item });
  await t.flush();
  assert.match(t.pop().textContent, /Không có subagent\./);
  t = setup({ settings: {}, rpc: okRpc, summaries: subs });
  t.fire('click', { target: t.item });
  await t.flush();
  assert.doesNotMatch(t.pop().textContent, /Subagent/);
  assert.equal(t.calls.length, 1);
});

test('rpc error shows message', async () => {
  const t = setup({ rpc: async () => { throw new Error('boom'); } });
  t.fire('click', { target: t.item });
  await t.flush();
  assert.match(t.pop().textContent, /Lỗi: boom/);
});

test('unmount removes listeners and popover', async () => {
  const t = setup({ rpc: okRpc });
  t.fire('click', { target: t.item });
  t.un();
  assert.equal(t.pop(), undefined);
  assert.equal(t.listeners.size, 0);
});

test('subagentSubtitle omits cost when absent', () => {
  assert.equal(subagentSubtitle({ tokens: { total: 5 }, context: { usedPercent: 10 }, costUsd: null }), 'context 10% · tổng 5');
});

test('empty shortModel falls back to ?', async () => {
  const t = setup({
    rpc: async (m) => (m === 'session.state'
      ? { totals: { input: 10, output: 20, cacheRead: 0, total: 30 } }
      : { items: { s1: { shortModel: '', tokens: { total: 50 }, context: null, costUsd: null } } }),
    summaries: { abc: {}, s1: { summary: 'Sub ẩn model', parentConversationId: 'abc' } },
  });
  t.fire('click', { target: t.item });
  await t.flush();
  assert.match(t.pop().textContent, /\? · Sub ẩn model/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextPopoverFeature, subagentSubtitle, fmtCtxTokens, readNativeContextUsage } from '../renderer/features/context-popover.js';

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

function setup({ settings = { tokenStats: true, subagentInfo: true }, rpc, summaries = {}, nativeIndicator = null } = {}) {
  const body = new N('body');
  const listeners = new Map();
  globalThis.document = {
    body,
    createElement: (t) => new N(t),
    querySelector: (sel) => (sel === '[data-testid="context-usage-indicator"]' ? nativeIndicator : null),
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
  assert.equal(contextPopoverFeature.settingKey, 'composerBar');
  assert.deepEqual(contextPopoverFeature.extraSettingKeys, ['tokenStats', 'subagentInfo']);
  assert.deepEqual(contextPopoverFeature.requires, []);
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
  t = setup({ settings: { tokenStats: true, subagentInfo: false }, rpc: okRpc, summaries: subs });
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

function makeNativeIndicator(usage) {
  return {
    __reactFiber$x: {
      return: {
        memoizedState: {
          memoizedState: { getState: () => ({ contextWindowUsage: usage }) },
          next: null,
        },
      },
    },
  };
}

test('native context window breakdown renders above totals and subagents; fallback and tokenStats off work', async () => {
  assert.equal(fmtCtxTokens(999), '999');
  assert.equal(fmtCtxTokens(264655), '264.7K');
  assert.equal(fmtCtxTokens(512000), '512K');
  assert.equal(fmtCtxTokens(1000000), '1M');

  const indicator = makeNativeIndicator({
    estimatedTokensUsed: 264655,
    maxContextTokens: 512000,
    estimatedAfterCompaction: false,
    tokenGroups: [
      { name: 'System Prompt', type: 1, numTokens: 31951 },
      { name: 'Chat Messages', type: 7, numTokens: 232704 },
    ],
  });
  const parsed = readNativeContextUsage({ querySelector: () => indicator });
  assert.equal(parsed.percent, 52);
  assert.equal(parsed.instructionTokens, 31951);
  assert.equal(parsed.conversationTokens, 232704);
  assert.equal(parsed.freeTokens, 247345);

  const t = setup({ rpc: okRpc, summaries: subs, nativeIndicator: indicator });
  t.fire('click', { target: t.item });
  await t.flush();
  const txt = t.pop().textContent;
  assert.match(txt, /Cửa sổ ngữ cảnh/);
  assert.match(txt, /52% đã dùng/);
  assert.match(txt, /264\.7K \/ 512K token/);
  assert.match(txt, /Hướng dẫn và công cụ32K/);
  assert.match(txt, /Hội thoại232\.7K/);
  assert.match(txt, /Còn trống247\.3K/);
  assert.match(txt, /Token của hội thoại này/);
  assert.match(txt, /Subagent/);
  assert.ok(txt.indexOf('Cửa sổ ngữ cảnh') < txt.indexOf('Token của hội thoại này'));
  t.un();

  // Fallback to session.state.context when native indicator is absent
  const tFb = setup({
    rpc: async () => ({ context: { usedTokens: 100000, maxTokens: 500000, usedPercent: 20 }, totals: { input: 100, output: 50, cacheRead: 0, total: 150 } }),
    settings: { tokenStats: true, subagentInfo: false },
  });
  tFb.fire('click', { target: tFb.item });
  await tFb.flush();
  const fbTxt = tFb.pop().textContent;
  assert.match(fbTxt, /Cửa sổ ngữ cảnh/);
  assert.match(fbTxt, /20% đã dùng/);
  assert.match(fbTxt, /100K \/ 500K token/);
  assert.match(fbTxt, /Đã dùng100K/);
  assert.match(fbTxt, /Còn trống400K/);
  tFb.un();

  // tokenStats off & subagentInfo off: still shows native context window without RPC
  const tOff = setup({
    rpc: async () => { throw new Error('should not call rpc'); },
    settings: { tokenStats: false, subagentInfo: false },
    nativeIndicator: indicator,
  });
  tOff.fire('click', { target: tOff.item });
  await tOff.flush();
  assert.equal(tOff.calls.length, 0);
  assert.match(tOff.pop().textContent, /Cửa sổ ngữ cảnh/);
  assert.doesNotMatch(tOff.pop().textContent, /Token của hội thoại này/);
  tOff.un();
});

test('subagents.stats failure keeps the token section (M6)', async () => {
  const rpc = async (m) => { if (m === 'subagents.stats') throw new Error('nope'); return okRpc(m); };
  const t = setup({ rpc, summaries: subs });
  t.fire('click', { target: t.item });
  await t.flush();
  const txt = t.pop().textContent;
  assert.match(txt, /Tổng4\.0K/);
  assert.match(txt, /Lỗi: nope/);
});

test('session.state failure keeps the subagent section (M6)', async () => {
  const rpc = async (m, p) => { if (m === 'session.state') throw new Error('sfail'); return okRpc(m, p); };
  const t = setup({ rpc, summaries: subs });
  t.fire('click', { target: t.item });
  await t.flush();
  const txt = t.pop().textContent;
  assert.match(txt, /Lỗi: sfail/);
  assert.match(txt, /Opus · Tìm file/);
});

test('subagentDisplayName: title, summary, index fallback, never a full id', async () => {
  const { subagentDisplayName } = await import('../renderer/features/context-popover.js');
  const id = '123e4567-e89b-12d3-a456-426614174000';
  const st = (e) => ({ trajectorySummaries: { summaries: { [id]: e } } });
  assert.equal(subagentDisplayName(st({ annotations: { title: 'T' }, summary: 'S' }), id, 0), 'T');
  assert.equal(subagentDisplayName(st({ summary: 'S' }), id, 0), 'S');
  assert.equal(subagentDisplayName(st({}), id, 2), 'Subagent 3');
  assert.equal(subagentDisplayName({}, id, 0), '123e4567');
});

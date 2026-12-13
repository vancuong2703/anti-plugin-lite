import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextPopoverFeature, subagentSubtitle, externalSubagentSubtitle, fmtCtxTokens, readNativeContextUsage, summaryTimestampMs } from '../renderer/features/context-popover.js';

class N {
  constructor(tag) { this.tag = tag; this.children = []; this.parent = null; this.attrs = new Map(); this.style = {}; this.className = ''; this._text = ''; this.l = new Map(); }
  append(...cs) { for (const c of cs) { const n = typeof c === 'string' ? Object.assign(new N('#text'), { _text: c }) : c; n.parent = this; this.children.push(n); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
  set textContent(v) { this.children = []; this._text = v; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  focus() { document.activeElement = this; }
  removeAttribute(k) { this.attrs.delete(k); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  addEventListener(n, f) { this.l.set(n, f); }
  removeEventListener(n, f) { if (this.l.get(n) === f) this.l.delete(n); }
  contains(o) { for (let e = o; e; e = e.parent) if (e === this) return true; return false; }
  closest(sel) {
    const m = /data-agy-lite-item="(\w+)"/.exec(sel);
    if (!m) return null;
    for (let e = this; e; e = e.parent) if (e.attrs.get('data-agy-lite-item') === m[1]) return e;
    return null;
  }
  getBoundingClientRect() { return { left: 100, top: 500 }; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
}

function setup({ settings = { tokenStats: true, subagentInfo: true }, rpc, summaries = {}, nativeIndicator = null, innerWidth, innerHeight = 800 } = {}) {
  const body = new N('body');
  const listeners = new Map();
  const winListeners = new Map();
  globalThis.document = {
    body,
    createElement: (t) => new N(t),
    querySelector: (sel) => (sel === '[data-testid="context-usage-indicator"]' ? nativeIndicator : null),
    addEventListener: (n, f) => listeners.set(n, f),
    removeEventListener: (n, f) => { if (listeners.get(n) === f) listeners.delete(n); },
  };
  globalThis.window = {
    addEventListener: (n, f) => winListeners.set(n, f),
    removeEventListener: (n, f) => { if (winListeners.get(n) === f) winListeners.delete(n); },
  };
  globalThis.location = { pathname: '/c/abc' };
  globalThis.innerHeight = innerHeight;
  globalThis.innerWidth = innerWidth;
  const item = new N('button'); item.setAttribute('data-agy-lite-item', 'context');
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
  const fireWin = (n, ev) => winListeners.get(n)?.(ev);
  const pop = () => body.children.find((c) => c.getAttribute('data-agy-lite-popover') === 'context');
  const flush = () => new Promise((r) => setImmediate(r));
  return { body, item, inner, outside, calls, un, fire, fireWin, pop, flush, listeners, winListeners };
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
  assert.match(txt, /Cache2\.50M \(99\.9% hit\)/);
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

test('keyboard activation announces expanded context, Escape restores focus without stealing it from the editor', async () => {
  const t = setup({ rpc: okRpc, summaries: subs });
  try {
    t.fire('click', { target: t.item, detail: 0 });
    await t.flush();
    assert.equal(document.activeElement, t.pop());
    assert.equal(t.pop().getAttribute('role'), 'region');
    assert.equal(t.pop().getAttribute('aria-label'), 'Chi tiết ngữ cảnh');
    assert.equal(t.item.getAttribute('aria-controls'), t.pop().getAttribute('id'));
    assert.equal(t.item.getAttribute('aria-expanded'), 'true');
    t.fire('keydown', { key: 'Escape' });
    assert.equal(document.activeElement, t.item);
    assert.equal(t.item.getAttribute('aria-expanded'), 'false');
    assert.equal(t.item.getAttribute('aria-controls'), null);
    t.fire('click', { target: t.item, detail: 1 });
    assert.equal(document.activeElement, t.item);
    t.outside.focus();
    t.fire('keydown', { key: 'Escape' });
    assert.equal(document.activeElement, t.outside);
  } finally { t.un(); }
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
  assert.doesNotMatch(fbTxt, /% hit/);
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

test('subagentSubtitle shows tok/s and external subagent sessions render with tok/s when externalModels is enabled', async () => {
  assert.equal(
    subagentSubtitle({ tokens: { total: 500 }, context: { usedPercent: 25 }, avgTps: 48.2, costUsd: 0.03 }),
    'context 25% · tổng 500 · 48.2 tok/s · ~$0.03',
  );
  const t = setup({
    settings: { tokenStats: true, subagentInfo: true, externalModels: true },
    rpc: async (m, p) => {
      if (m === 'external.sessions') {
        return {
          sessions: [{
            sessionId: 'ext_1',
            model: 'qwen4',
            role: 'Code Reviewer',
            providerName: 'Colab',
            status: 'completed',
            contextWindow: 524288,
            lastInputTokens: 52429,
            usage: { input: 52429, output: 1200, total: 53629 },
            avgTps: 62.5,
          }],
        };
      }
      return okRpc(m, p);
    },
    summaries: subs,
  });
  t.fire('click', { target: t.item });
  await t.flush();
  const txt = t.pop().textContent;
  assert.match(txt, /Subagent ngoài \(API\)/);
  assert.match(txt, /qwen4 · Code Reviewer/);
  assert.match(txt, /62\.5 tok\/s/);
  assert.deepEqual(t.calls.find((c) => c[0] === 'external.sessions'), [
    'external.sessions',
    { conversationId: 'abc', subagentIds: ['s1', 's2'] },
  ]);
  t.un();
});

test('sorts subagents by recency, collapses to 3 by default, expands into scroll box without closing, and guards viewport bounds', async () => {
  assert.equal(summaryTimestampMs({ lastModifiedTime: '2026-01-02T00:00:00Z' }), Date.parse('2026-01-02T00:00:00Z'));
  assert.equal(summaryTimestampMs({ trajectoryMetadata: { createdAt: { seconds: 1700000000, nanos: 500_000_000 } } }), 1700000000500);
  assert.equal(summaryTimestampMs({}), 0);

  const manySubs = {
    abc: {},
    old1: { summary: 'Cũ nhất', parentConversationId: 'abc', lastModifiedTime: '2026-01-01T00:00:00Z' },
    mid2: { summary: 'Thứ ba', parentConversationId: 'abc', lastModifiedTime: '2026-03-01T00:00:00Z' },
    noName3: { parentConversationId: 'abc' }, // ordinal 2 -> "Subagent 3", updatedAtMs from stats makes it newest!
    new4: { summary: 'Thứ nhì', parentConversationId: 'abc', updatedAt: { seconds: 1780000000, nanos: 0 } },
    old5: { summary: 'Thứ tư', parentConversationId: 'abc', createdTime: '2026-02-01T00:00:00Z' },
  };
  const extList = Array.from({ length: 8 }, (_, i) => ({
    sessionId: `ext_0000000${i}`,
    model: 'qwen4',
    role: `Worker ${i + 1}`,
    status: 'completed',
    contextWindow: 100000,
    lastInputTokens: 1000,
    usage: { input: 1000, output: 100, total: 1100 },
    updatedAt: 1700000000000 + i * 1000,
  }));

  const t = setup({
    settings: { tokenStats: true, subagentInfo: true, externalModels: true },
    innerWidth: 380,
    innerHeight: 800,
    summaries: manySubs,
    rpc: async (m) => {
      if (m === 'session.state') return { totals: { input: 10, output: 10, cacheRead: 0, total: 20 } };
      if (m === 'subagents.stats') {
        return {
          items: {
            old1: { shortModel: 'M', tokens: { total: 1 }, updatedAtMs: 100 },
            mid2: { shortModel: 'M', tokens: { total: 2 }, updatedAtMs: 200 },
            noName3: { shortModel: 'M', tokens: { total: 3 }, updatedAtMs: 1800000000000 },
            new4: { shortModel: 'M', tokens: { total: 4 } },
            old5: { shortModel: 'M', tokens: { total: 5 } },
          },
        };
      }
      if (m === 'external.sessions') return { sessions: extList };
      return {};
    },
  });

  t.fire('click', { target: t.item });
  await t.flush();
  const p = t.pop();
  assert.ok(p);
  // Viewport bounds + resize listener + no scrollbar-none
  assert.doesNotMatch(p.className, /scrollbar-none/);
  assert.equal(p.style.maxHeight, '486px');
  assert.equal(p.style.overflowY, 'auto');
  assert.equal(p.style.left, '52px'); // clamped: 380 - 320 - 8 = 52
  assert.equal(t.winListeners.size, 1);

  // Collapsed native & external sections show 3 newest + toggle buttons
  const txtCollapsed = p.textContent;
  assert.match(txtCollapsed, /Subagent3\/5/);
  assert.match(txtCollapsed, /Subagent 3/); // noName3 kept original ordinal 2 -> Subagent 3, sorted first
  assert.match(txtCollapsed, /Thứ nhì/);
  assert.match(txtCollapsed, /Thứ ba/);
  assert.doesNotMatch(txtCollapsed, /Thứ tư/);
  assert.doesNotMatch(txtCollapsed, /Cũ nhất/);
  assert.match(txtCollapsed, /Xem thêm 2 subagent \(tổng 5\) ▾/);
  // Ordering: Subagent 3 before Thứ nhì before Thứ ba
  assert.ok(txtCollapsed.indexOf('Subagent 3') < txtCollapsed.indexOf('Thứ nhì'));
  assert.ok(txtCollapsed.indexOf('Thứ nhì') < txtCollapsed.indexOf('Thứ ba'));

  assert.match(txtCollapsed, /Subagent ngoài \(API\)3\/8/);
  assert.match(txtCollapsed, /Worker 8/);
  assert.match(txtCollapsed, /Worker 7/);
  assert.match(txtCollapsed, /Worker 6/);
  assert.doesNotMatch(txtCollapsed, /Worker 1/);
  assert.match(txtCollapsed, /Xem thêm 5 subagent ngoài \(tổng 8\) ▾/);

  // Expand native subagents via document click: popover must stay open!
  const nativeBtn = p.all().find((n) => n.getAttribute('data-agy-lite-toggle') === 'subagents');
  assert.ok(nativeBtn);
  assert.equal(nativeBtn.getAttribute('aria-expanded'), 'false');
  t.fire('click', { target: nativeBtn });
  assert.ok(t.pop());
  const scrollBox = t.pop().all().find((n) => n.getAttribute('data-agy-lite-scroll-box') === 'subagents');
  assert.ok(scrollBox);
  assert.equal(scrollBox.style.maxHeight, '220px');
  assert.equal(scrollBox.style.overflowY, 'auto');
  assert.equal(scrollBox.style.overscrollBehavior, 'contain');
  assert.match(t.pop().textContent, /Subagent5/);
  assert.match(t.pop().textContent, /Cũ nhất/);
  assert.match(t.pop().textContent, /Thu gọn \(hiện 3 gần nhất\) ▴/);

  // Collapse native back
  const collapseBtn = t.pop().all().find((n) => n.getAttribute('data-agy-lite-toggle') === 'subagents');
  assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true');
  t.fire('click', { target: collapseBtn });
  assert.ok(t.pop());
  assert.equal(t.pop().all().find((n) => n.getAttribute('data-agy-lite-scroll-box') === 'subagents'), undefined);
  assert.doesNotMatch(t.pop().textContent, /Cũ nhất/);

  // Expand external subagents (all 8 kept, no 6-cap) via button listener
  const extBtn = t.pop().all().find((n) => n.getAttribute('data-agy-lite-toggle') === 'external-subagents');
  assert.ok(extBtn);
  extBtn.l.get('click')?.({ target: extBtn, stopPropagation() {} });
  assert.ok(t.pop());
  const extBox = t.pop().all().find((n) => n.getAttribute('data-agy-lite-scroll-box') === 'external-subagents');
  assert.ok(extBox);
  assert.equal(extBox.style.maxHeight, '220px');
  assert.equal(extBox.style.overflowY, 'auto');
  assert.match(t.pop().textContent, /Worker 1/);
  assert.match(t.pop().textContent, /Worker 8/);

  // Resize updates position; unmount cleans up resize listener
  globalThis.innerHeight = 600;
  t.fireWin('resize', {});
  assert.equal(t.pop().style.bottom, '106px');
  t.un();
  assert.equal(t.winListeners.size, 0);
});

test('externalSubagentSubtitle displays cache hit percentage when cacheRead > 0 and omits it otherwise', () => {
  const withCache = externalSubagentSubtitle({
    contextWindow: 100_000,
    lastInputTokens: 20_000,
    usage: { input: 20_000, output: 1000, total: 21_000, cacheRead: 16_000 },
    avgTps: 50,
    status: 'completed',
  });
  assert.match(withCache, /cache 80%/);
  assert.match(withCache, /50 tok\/s/);

  const withoutCache = externalSubagentSubtitle({
    contextWindow: 100_000,
    lastInputTokens: 20_000,
    usage: { input: 20_000, output: 1000, total: 21_000 },
    avgTps: 50,
    status: 'completed',
  });
  assert.doesNotMatch(withoutCache, /cache/);
});

test('English context popover localizes loading and token totals', async () => {
  const t = setup({ settings: { tokenStats: true, language: 'en' }, rpc: okRpc });
  try {
    t.fire('click', { target: t.inner });
    assert.match(t.pop().textContent, /Loading…/);
    await t.flush();
    const txt = t.pop().textContent;
    assert.match(txt, /Conversation tokens/);
    assert.match(txt, /Input1\.5K/);
    assert.match(txt, /Output200/);
    assert.match(txt, /Total4\.0K/);
    assert.doesNotMatch(txt, /Đầu vào|Tổng|Cửa sổ ngữ cảnh/);
  } finally { t.un(); }
});

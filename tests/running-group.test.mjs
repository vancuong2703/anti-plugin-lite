import test from 'node:test';
import assert from 'node:assert/strict';
import { collectRunningItems, completedGroupFeature, runningGroupFeature, updateUnseenCompletions } from '../renderer/features/running-group.js';

test('collectRunningItems matches Antigravity status enum, waitingSteps, notFullyIdle, and exclusions', () => {
  const state = {
    trajectorySummaries: {
      summaries: {
        bg: { summary: 'Background', trajectoryType: 23, status: 2, updatedAt: 900 },
        bgMeta: { summary: 'Background Meta', trajectoryMetadata: { trajectoryType: 23 }, status: 2, updatedAt: 900 },
        arch: { summary: 'Archived', annotations: { archived: true }, status: 2, updatedAt: 900 },
        dead: { summary: 'Killed', killed: true, status: 2, updatedAt: 900 },
        idleTerm: { summary: 'Idle Terminal', status: 1, notFullyIdle: true, terminationReason: 1, updatedAt: 900 },
        idleLive: { summary: 'Not Fully Idle', status: 1, notFullyIdle: true, terminationReason: 0, updatedAt: 80 },
        rSubFlag: { summary: 'Has Subagents', status: 1, hasRunningSubagents: true, updatedAt: 70 },
        r4: { summary: 'Status 4 Running', status: 4, updatedAt: 400 },
        r2: { summary: 'Status 2 Running', status: 2, updatedAt: 300 },
        wSteps: { summary: 'Waiting Steps', status: 2, waitingSteps: [{ stepIndex: 1 }], updatedAt: 50 },
        sOne: { summary: 'Stopping', status: 3, updatedAt: 500 },
      },
    },
  };

  const items = collectRunningItems(state, 'r2');
  assert.deepEqual(items.map((x) => [x.id, x.status, x.isCurrent]), [
    ['wSteps', 'waiting', false],
    ['r4', 'running', false],
    ['r2', 'running', true],
    ['idleLive', 'running', false],
    ['rSubFlag', 'running', false],
    ['sOne', 'stopping', false],
  ]);
});

test('collectRunningItems rolls up subagents via trajectoryMetadata, skips orphan children, and survives cycles', () => {
  const state = {
    trajectorySummaries: {
      summaries: {
        root: { summary: 'Parent Task', status: 1, updatedAt: 100 },
        sub1: { summary: 'Sub 1', trajectoryMetadata: { parentConversationId: 'root' }, status: 2, updatedAt: 200 },
        sub2: { summary: 'Sub 2', trajectoryMetadata: { rootConversationId: 'root' }, status: 2, waitingSteps: [{}], updatedAt: 300 },
        orphanSub: { summary: 'Orphan', nestingDepth: 1, status: 2, updatedAt: 400 },
        orphanSq: { summary: 'Orphan SQ', trajectoryType: 22, status: 2, updatedAt: 400 },
        cycA: { summary: 'Cycle A', parentCascadeId: 'cycB', status: 2, updatedAt: 50 },
        cycB: { summary: 'Cycle B', parentCascadeId: 'cycA', status: 1, updatedAt: 40 },
      },
    },
  };

  const items = collectRunningItems(state, null);
  const rootItem = items.find((x) => x.id === 'root');
  assert.ok(rootItem);
  assert.equal(rootItem.status, 'waiting');
  assert.equal(rootItem.activeSubagents, 2);
  assert.equal(items.some((x) => ['sub1', 'sub2', 'orphanSub', 'orphanSq'].includes(x.id)), false);
  // Cycle resolves cleanly without infinite loop
  assert.equal(items.length, 2);
});

class FakeNode {
  constructor(tag) {
    this.nodeType = 1;
    this.tag = tag;
    this.attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.className = '';
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { const s = this.parentNode?.childNodes ?? []; return s[s.indexOf(this) + 1] ?? null; }
  get textContent() { return this.childNodes.map((c) => c.textContent ?? '').join(''); }
  set textContent(v) { this.childNodes = v ? [{ nodeType: 3, textContent: String(v) }] : []; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  append(...cs) {
    for (const c of cs) {
      const n = typeof c === 'string' ? { nodeType: 3, textContent: c } : c;
      n.parentNode?.removeChild?.(n);
      n.parentNode = this;
      this.childNodes.push(n);
    }
  }
  insertBefore(c, ref) {
    c.parentNode?.removeChild?.(c);
    c.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c);
    else this.childNodes.splice(i, 0, c);
  }
  removeChild(c) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; }
  remove() { this.parentNode?.removeChild(this); }
  addEventListener(n, f) { (this.listeners.get(n) ?? this.listeners.set(n, []).get(n)).push(f); }
  removeEventListener(n, f) { if (this.listeners.has(n)) this.listeners.set(n, this.listeners.get(n).filter((x) => x !== f)); }
  fire(n, ev = {}) { for (const f of [...(this.listeners.get(n) ?? [])]) f({ preventDefault() {}, stopPropagation() {}, ...ev }); }
  all() { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); }
  matches(sel) {
    return sel.split(',').some((part) => {
      const p = part.trim();
      const attrs = [...p.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
      if (!attrs.length) return this.tag === p;
      return attrs.every(([, k, v]) => (v === undefined ? this.hasAttribute(k) : this.getAttribute(k) === v));
    });
  }
  querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

test('runningGroupFeature mounts after sidebar nav, reacts to store, navigates, and unmounts cleanly', async () => {
  const doc = new FakeNode('#doc');
  doc.head = new FakeNode('head');
  doc.body = new FakeNode('body');
  doc.documentElement = doc.head;
  doc.createElement = (t) => new FakeNode(t);
  doc.createElementNS = (_ns, t) => new FakeNode(t);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.getElementById = (id) => doc.head.all().find((e) => e.getAttribute('id') === id) ?? null;
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);

  const sidebar = doc.createElement('aside');
  const nav = doc.createElement('div'); nav.setAttribute('data-testid', 'sidebar-navigation-items');
  const listAfter = doc.createElement('div');
  sidebar.append(nav, listAfter);
  doc.body.append(sidebar);

  let state = { trajectorySummaries: { summaries: {} } };
  const listeners = new Set();
  const navigated = [];
  const store = {
    getState: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const router = {
    navigate: (opts) => navigated.push(opts),
  };

  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const unmount = runningGroupFeature.mount({
      caps: { store, router },
      ticker: { subscribe: () => () => {} },
    });

    const group = doc.querySelector('[data-agy-lite-running-group]');
    assert.ok(group);
    assert.equal(nav.nextSibling, group);
    assert.equal(group.hasAttribute('hidden'), true);

    // Update store with active & waiting items
    state = {
      trajectorySummaries: {
        summaries: {
          c1: { summary: 'Fix Build', status: 'CASCADE_RUN_STATUS_WAITING_FOR_USER', updatedAt: 200 },
          sub1: { summary: 'Child', parentCascadeId: 'c1', status: 'CASCADE_RUN_STATUS_RUNNING', updatedAt: 210 },
        },
      },
    };
    for (const fn of listeners) fn();
    await Promise.resolve();

    assert.equal(group.hasAttribute('hidden'), false);
    const rows = group.querySelectorAll('[role="listitem"]');
    assert.equal(rows.length, 1);
    assert.ok(rows[0].textContent.includes('Fix Build'));
    assert.ok(rows[0].textContent.includes('Chờ duyệt'));
    assert.ok(rows[0].textContent.includes('1 subagent'));

    // Click row navigates
    rows[0].fire('click');
    assert.equal(navigated.length, 1);

    // Toggle collapse
    const hdr = group.querySelector('[aria-expanded="true"]');
    assert.ok(hdr);
    hdr.fire('click');
    assert.equal(group.getAttribute('data-collapsed'), 'true');

    unmount();
    assert.equal(doc.querySelector('[data-agy-lite-running-group]'), null);
    assert.equal(listeners.size, 0);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('running-group: unchanged signature keeps row nodes; throttled to 250ms; status helper shared', async (tc) => {
  const { classifyStatus: cs } = await import('../renderer/core/status.js');
  assert.equal(cs({ status: 2 }), 'running');
  assert.equal(cs({ status: 3 }), 'stopping');
  tc.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const doc = new FakeNode('#doc');
  doc.head = new FakeNode('head'); doc.body = new FakeNode('body'); doc.documentElement = doc.head;
  doc.createElement = (t) => new FakeNode(t);
  doc.createElementNS = (_n, t) => new FakeNode(t);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.getElementById = () => null;
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  const nav = doc.createElement('div'); nav.setAttribute('data-testid', 'sidebar-navigation-items');
  const side = doc.createElement('aside'); side.append(nav); doc.body.append(side);
  let state = { trajectorySummaries: { summaries: { c1: { summary: 'A', status: 2, updatedAt: 1 } } } };
  const listeners = new Set();
  const store = { getState: () => state, subscribe: (f) => { listeners.add(f); return () => listeners.delete(f); } };
  const prev = globalThis.document; globalThis.document = doc;
  try {
    const un = runningGroupFeature.mount({ caps: { store, router: {} }, ticker: { subscribe: () => () => {} } });
    const group = doc.querySelector('[data-agy-lite-running-group]');
    const row1 = group.querySelectorAll('[role="listitem"]')[0];
    assert.ok(row1);
    for (const f of listeners) f();
    await Promise.resolve();
    assert.equal(group.querySelectorAll('[role="listitem"]')[0], row1);
    // new state within throttle window is deferred
    state = { trajectorySummaries: { summaries: { c1: { summary: 'A2', status: 2, updatedAt: 1 } } } };
    for (const f of listeners) f();
    await Promise.resolve();
    assert.ok(!group.textContent.includes('A2'));
    tc.mock.timers.tick(250);
    assert.ok(group.textContent.includes('A2'));
    assert.equal(group.querySelectorAll('[role="listitem"]')[0], row1);
    un();
  } finally { globalThis.document = prev; }
});

test('running-group syncs sidebar computed typography onto rootEl and localizes VI/EN labels', async () => {
  const doc = new FakeNode('#doc');
  doc.head = new FakeNode('head'); doc.body = new FakeNode('body'); doc.documentElement = doc.head;
  const withStyle = (tag) => {
    const n = new FakeNode(tag);
    const props = new Map();
    n.style = { setProperty: (k, v) => props.set(k, v), getPropertyValue: (k) => props.get(k) ?? '' };
    return n;
  };
  doc.createElement = withStyle;
  doc.createElementNS = (_ns, t) => withStyle(t);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.getElementById = () => null;
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);

  const side = withStyle('div'); side.setAttribute('role', 'navigation'); side.setAttribute('aria-label', 'Sidebar');
  const nav = withStyle('div'); nav.setAttribute('data-testid', 'sidebar-navigation-items');
  const h2 = withStyle('h2'); h2.textContent = 'Dự án';
  const convRow = withStyle('div'); convRow.setAttribute('data-testid', 'conversation-row-sidebar');
  const titleSpan = withStyle('span'); titleSpan.textContent = 'Sample thread';
  convRow.append(titleSpan);
  side.append(nav, h2, convRow);
  doc.body.append(side);

  let pushSettings = null;
  const store = {
    getState: () => ({ trajectorySummaries: { summaries: { c1: { summary: 'Task 1', status: 'CASCADE_RUN_STATUS_WAITING_FOR_USER', updatedAt: 1 } } } }),
    subscribe: () => () => {},
  };
  const prevDoc = globalThis.document;
  const prevCS = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = (el) => {
    if (el === h2) return { fontFamily: 'Inter, sans-serif', fontSize: '12px', fontWeight: '500', lineHeight: '16px', letterSpacing: '-0.18px', color: 'rgb(0, 0, 0)', opacity: '0.5' };
    if (el === convRow) return { padding: '5px 8px 6px 10px', borderRadius: '8px', fontFamily: 'Inter, sans-serif', fontSize: '14px' };
    if (el === titleSpan) return { fontFamily: 'Inter, sans-serif', fontSize: '14px', fontWeight: '400', lineHeight: '20px', letterSpacing: 'normal', color: 'rgb(39, 39, 42)' };
    return { fontFamily: 'Inter, sans-serif', fontSize: '14px', lineHeight: '20px' };
  };
  try {
    const un = runningGroupFeature.mount({
      caps: { store, router: {} },
      settings: { language: 'vi' },
      onSettings: (fn) => { pushSettings = fn; },
      ticker: { subscribe: () => () => {} },
    });
    const group = doc.querySelector('[data-agy-lite-running-group]');
    assert.equal(group.style.getPropertyValue('--agy-lite-sb-row-font'), 'Inter, sans-serif');
    assert.equal(group.style.getPropertyValue('--agy-lite-sb-row-size'), '14px');
    assert.equal(group.style.getPropertyValue('--agy-lite-sb-hdr-size'), '12px');
    assert.ok(group.textContent.includes('Đang chạy'));
    assert.ok(group.textContent.includes('Chờ duyệt'));

    pushSettings({ language: 'en' });
    assert.ok(group.textContent.includes('Running'));
    assert.ok(group.textContent.includes('Waiting'));
    un();
  } finally {
    globalThis.document = prevDoc;
    globalThis.getComputedStyle = prevCS;
  }
});

test('only newly finished roots count; viewed, restarted, removed and archived chats do not count', () => {
  const summaries = { old: { status: 1 }, done: { status: 1 }, viewed: { status: 1 },
    rerun: { status: 2 }, archived: { status: 1, archived: true }, child: { status: 1, parentId: 'done' } };
  const next = updateUnseenCompletions(new Set(['done', 'viewed', 'archived', 'child', 'removed']),
    [{ id: 'rerun' }], summaries, ['archived', 'rerun'], 'viewed');
  assert.deepEqual(next.unseen, ['done']);
  assert.deepEqual(next.items.map(x => x.id), ['done']);
  assert.deepEqual([...next.active], ['rerun']);
});

test('completed group follows Running, keeps unseen results, and clears only after viewing', async (tc) => {
  tc.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const doc = new FakeNode('#doc');
  doc.head = new FakeNode('head');
  doc.body = new FakeNode('body');
  doc.createElement = t => new FakeNode(t);
  doc.createElementNS = (_ns, t) => new FakeNode(t);
  doc.createTextNode = t => ({ nodeType: 3, textContent: String(t) });
  doc.getElementById = () => null;
  doc.querySelector = sel => doc.body.querySelector(sel);
  const nav = doc.createElement('div');
  nav.setAttribute('data-testid', 'sidebar-navigation-items');
  doc.body.append(nav);
  let focused = true;
  doc.hasFocus = () => focused;
  const saved = new Map();
  const listeners = new Set();
  const store = {
    getState: () => state,
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  };
  let state;
  const publish = summaries => {
    state = { trajectorySummaries: { summaries } };
    for (const fn of listeners) fn();
  };
  const router = { navigate: ({ params: { cascadeId } }) => { globalThis.location.pathname = '/c/' + cascadeId; } };
  const old = { document: globalThis.document, location: globalThis.location, localStorage: globalThis.localStorage };
  let stopRunning, stopCompleted;
  try {
    globalThis.document = doc;
    globalThis.location = { pathname: '/c/other' };
    globalThis.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
    const ctx = { caps: { store, router } };
    publish({ prior: { status: 1, title: 'Prior idle chat' } });
    stopRunning = runningGroupFeature.mount(ctx);
    stopCompleted = completedGroupFeature.mount(ctx);
    let group = doc.querySelector('[data-agy-lite-completed-group]');
    assert.equal(nav.nextSibling.nextSibling, group);
    assert.equal(group.hasAttribute('hidden'), true);

    // A short run happens entirely before the first scheduled UI refresh.
    publish({ work: { status: 2, title: 'New result' } });
    publish({ work: { status: 1, title: 'New result' } });
    await Promise.resolve();
    assert.equal(group.hasAttribute('hidden'), false);
    assert.match(group.textContent, /Đã xong, chưa xem1New result/);

    stopCompleted();
    assert.equal(doc.querySelector('[data-agy-lite-completed-group]'), null);
    stopCompleted = completedGroupFeature.mount(ctx);
    group = doc.querySelector('[data-agy-lite-completed-group]');
    const row = group.querySelector('[data-conversation-id="work"]');
    assert.ok(row);
    focused = false;
    row.fire('click');
    publish({ work: { status: 1, title: 'New result' } });
    await Promise.resolve();
    assert.equal(group.hasAttribute('hidden'), false);
    focused = true;
    publish({ work: { status: 1, title: 'New result' } });
    tc.mock.timers.tick(250);
    assert.equal(group.hasAttribute('hidden'), true);
  } finally {
    stopCompleted?.();
    stopRunning?.();
    Object.assign(globalThis, old);
  }
  assert.equal(listeners.size, 0);
});

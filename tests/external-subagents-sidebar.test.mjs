import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  externalSubagentsSidebarFeature,
  formatWorkerSubline,
  selectVisibleExternalWorkers,
} from '../renderer/features/external-subagents-sidebar.js';

class Node {
  constructor(tag) {
    this.tag = tag;
    this.nodeType = tag === '#text' ? 3 : 1;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.style = {};
    this.className = '';
    this._text = '';
    this.listeners = new Map();
  }
  getBoundingClientRect() { return { left: Node.sidebarLeft || 0 }; }
  get isConnected() {
    for (let e = this; e; e = e.parentNode) if (e.tag === '#root') return true;
    return false;
  }
  append(...kids) {
    for (const c of kids) {
      if (c == null || c === false) continue;
      const n = typeof c === 'string' ? Object.assign(new Node('#text'), { _text: c }) : c;
      n.parentNode = this;
      this.children.push(n);
    }
  }
  appendChild(c) { this.append(c); return c; }
  replaceChild(next, old) {
    const idx = this.children.indexOf(old);
    if (idx < 0) return next;
    old.parentNode = null;
    next.parentNode = this;
    this.children[idx] = next;
    return old;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
  set textContent(v) { this.children = []; this._text = String(v ?? ''); }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === 'class') this.className = String(v);
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  addEventListener(n, f) { this.listeners.set(n, f); }
  removeEventListener(n, f) { if (this.listeners.get(n) === f) this.listeners.delete(n); }
  contains(o) { for (let e = o; e; e = e.parentNode) if (e === this) return true; return false; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelector(sel) {
    for (const n of this.all()) {
      if (sel.startsWith('.') && n.className.split(' ').includes(sel.slice(1))) return n;
      if (sel.includes('overview-panel-row-terminal') && n.getAttribute('data-testid') === 'overview-panel-row-terminal') return n;
      if (sel.includes('overview-panel-host') && n.getAttribute('data-testid') === 'overview-panel-host') return n;
    }
    return null;
  }
}

function createFakeDoc({ withOverviewPanel = true } = {}) {
  const root = new Node('#root');
  const head = new Node('head');
  const body = new Node('body');
  root.append(head, body);
  if (withOverviewPanel) {
    const host = new Node('div');
    host.setAttribute('data-testid', 'overview-panel-host');
    const row = new Node('button');
    row.setAttribute('data-testid', 'overview-panel-row-terminal');
    row.textContent = 'Terminal';
    host.append(row);
    body.append(host);
  }
  const docListeners = new Map();
  const doc = {
    head,
    body,
    documentElement: root,
    createElement: (tag) => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    createTextNode: (t) => Object.assign(new Node('#text'), { _text: t }),
    getElementById: (id) => root.all().find((n) => n.getAttribute('id') === id) || null,
    querySelector: (sel) => root.querySelector(sel),
    addEventListener: (k, f) => docListeners.set(k, f),
    removeEventListener: (k, f) => { if (docListeners.get(k) === f) docListeners.delete(k); },
  };
  return { doc, root, body, docListeners };
}

test('drawer positions left of Overview and clamps to the viewport; steps defaults and toggles survive updates', async () => {
  const prevDoc = globalThis.document;
  const prevWidth = globalThis.innerWidth;
  const { doc, root, body } = createFakeDoc();
  globalThis.document = doc;
  globalThis.innerWidth = 1440;
  Node.sidebarLeft = 1120;
  let updateSettings;
  const session = {
    sessionId: 'position-worker', status: 'running', role: 'Worker',
    usage: { input: 453600, cacheRead: 359900, output: 3600 },
    avgTps: 30.8, durationMs: 117300, text: 'Result',
    steps: Array.from({ length: 31 }, () => ({ tool: 'read_file', summary: 'file.js', ok: true })),
    cwd: '/workspace', touchedFiles: Array.from({ length: 10 }, (_, i) => `file${i}.js`),
  };
  let unmount;
  const drawer = () => body.all().find((n) => n.getAttribute('data-agy-lite-ext-drawer') !== null);
  const toggle = () => drawer().querySelector('.agy-es-steps').children[0];
  try {
    unmount = externalSubagentsSidebarFeature.mount({
      settings: { language: 'en' },
      callRpc: async () => ({ sessions: [session, { ...session, sessionId: 'second-worker' }] }),
      onSettings: (cb) => { updateSettings = cb; },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    root.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === session.sessionId).listeners.get('click')();
    assert.equal(drawer().style.right, '332px');
    assert.equal(toggle().getAttribute('aria-expanded'), 'true');
    assert.match(drawer().querySelector('.agy-es-dmetrics').textContent, /in 453\.6Kcache 359\.9K \(79%\)out 3\.6K30\.8 tok\/s117\.3s31 steps/);
    assert.equal(drawer().querySelector('.agy-es-cwd').getAttribute('title'), '/workspace');
    assert.equal(drawer().querySelector('.agy-es-files').children.length, 9);
    assert.match(drawer().querySelector('.agy-es-files').textContent, /\+2$/);
    const selectedRow = root.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === session.sessionId);
    const stop = selectedRow.all().find((n) => n.getAttribute('data-agy-lite-ext-cancel') !== null);
    for (const key of ['Enter', ' ']) {
      selectedRow.listeners.get('keydown')({ key, target: stop, currentTarget: selectedRow, preventDefault() { assert.fail('Stop keyboard event must not be swallowed'); } });
      assert.ok(drawer(), 'Stop keyboard event must not toggle drawer');
    }
    drawer().querySelector('.agy-es-dscroll').scrollTop = 80;
    drawer().querySelector('.agy-es-dtext').scrollTop = 40;
    toggle().listeners.get('click')();
    assert.equal(drawer().querySelector('.agy-es-dscroll').scrollTop, 80);
    assert.equal(drawer().querySelector('.agy-es-dtext').scrollTop, 40);
    session.durationMs = 118000;
    updateSettings({});
    assert.equal(toggle().getAttribute('aria-expanded'), 'false', 'explicit toggle survives live updates');
    assert.match(drawer().textContent, /118\.0s/);
    root.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === 'second-worker').listeners.get('click')();
    assert.equal(drawer().querySelector('.agy-es-dscroll').scrollTop, 0);
    assert.equal(drawer().querySelector('.agy-es-dtext').scrollTop, 0);
    root.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === session.sessionId).listeners.get('click')();
    Node.sidebarLeft = 200;
    updateSettings({});
    assert.equal(drawer().style.right, '16px', 'insufficient left space uses viewport inset');
    assert.equal(drawer().style.maxWidth, '1408px');
    Node.sidebarLeft = 0;
    updateSettings({});
    assert.equal(drawer().style.right, '16px', 'missing geometry uses viewport fallback');
    assert.equal(drawer().style.maxWidth, '420px');
    globalThis.innerWidth = 360;
    Node.sidebarLeft = 300;
    updateSettings({});
    assert.equal(drawer().style.right, '72px');
    assert.equal(drawer().style.maxWidth, '276px');
    assert.ok(globalThis.innerWidth - parseFloat(drawer().style.right) <= Node.sidebarLeft - 12, 'drawer stays left of Overview');
    assert.ok(globalThis.innerWidth - parseFloat(drawer().style.right) - parseFloat(drawer().style.maxWidth) >= 0, 'drawer stays inside viewport');
    Node.sidebarLeft = 250;
    updateSettings({});
    assert.equal(drawer().style.right, '16px', 'very narrow left space uses viewport inset');
    assert.equal(drawer().style.maxWidth, '328px');
    drawer().all().find((n) => n.getAttribute('data-agy-lite-ext-close') !== null).listeners.get('click')();
    session.status = 'completed';
    session.text = '';
    updateSettings({});
    root.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === session.sessionId).listeners.get('click')();
    assert.equal(toggle().getAttribute('aria-expanded'), 'true', 'no output defaults to expanded');
    root.all().find((n) => n.getAttribute('data-testid') === 'overview-panel-host').remove();
    updateSettings({});
    assert.equal(drawer().style.right, '16px', 'floating mode uses viewport inset');
    assert.equal(drawer().style.maxWidth, '328px');
    globalThis.innerWidth = 0;
    updateSettings({});
    assert.equal(drawer().style.maxWidth, '420px', 'unknown viewport uses safe default width');
  } finally {
    unmount?.();
    Node.sidebarLeft = 0;
    globalThis.document = prevDoc;
    globalThis.innerWidth = prevWidth;
  }
});

test('formatWorkerSubline and selectVisibleExternalWorkers prioritize running workers and show cache/TPS', () => {
  const line = formatWorkerSubline({
    steps: [{ tool: 'batch_search', ok: true }, { tool: 'apply_edits', ok: true }],
    usage: { input: 20_000, output: 500, total: 20_500, cacheRead: 16_000 },
    avgTps: 28.4,
    status: 'running',
  }, 'vi');
  assert.equal(line, '2 bước · cache 80% · 28.4 tok/s');

  const picked = selectVisibleExternalWorkers([
    { sessionId: 'old', conversationId: 'c2', status: 'completed' },
    { sessionId: 'same', conversationId: 'c1', status: 'completed' },
    { sessionId: 'run1', conversationId: 'c9', status: 'running' },
  ], 'c1');
  assert.deepEqual(picked.map((x) => x.sessionId), ['run1', 'same', 'old']);
});

test('externalSubagentsSidebarFeature mounts in right sidebar, opens inspector drawer, cancels worker, and falls back to floating pill', async () => {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const rpcCalls = [];
  const sessions = [
    {
      sessionId: 'ext_live1',
      conversationId: 'conv-1',
      role: 'Task 4 Implementer',
      model: 'gpt-6.3-astra',
      providerName: 'GPT',
      cwd: 'C:\\TOOL\\studio_art',
      status: 'running',
      steps: [{ tool: 'batch_search', summary: '3 queries', ok: true }],
      touchedFiles: ['src/selectOps.ts'],
      usage: { input: 40_000, output: 1200, total: 41_200, cacheRead: 32_000 },
      avgTps: 27.1,
      text: 'Đang chạy kiểm thử...',
      durationMs: 12500,
    },
  ];

  const { doc, root, body } = createFakeDoc({ withOverviewPanel: true });
  globalThis.document = doc;
  globalThis.location = { pathname: '/conversation/conv-1' };

  let unmount = null;
  let unmount2 = null;
  try {
    unmount = externalSubagentsSidebarFeature.mount({
      settings: { language: 'vi', externalModels: true, externalSubagents: true },
      callRpc: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'external.sessions') return { sessions };
        return { ok: true };
      },
      onSettingsChange: () => () => {},
    });

    await new Promise((r) => setTimeout(r, 20));
    const sidebar = root.all().find((n) => n.getAttribute('data-agy-lite-ext-sidebar') !== null);
    assert.ok(sidebar, 'should mount inside right sidebar overview panel');
    assert.match(sidebar.textContent, /Subagent ngoài/);
    assert.match(sidebar.textContent, /1 chạy/);
    assert.match(sidebar.textContent, /Task 4 Implementer/);
    assert.match(sidebar.textContent, /cache 80%/);
    assert.match(sidebar.textContent, /27\.1 tok\/s/);

    // Click row to open inspector drawer
    const row = sidebar.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === 'ext_live1');
    assert.ok(row);
    row.listeners.get('click')?.();
    const drawer = body.all().find((n) => n.getAttribute('data-agy-lite-ext-drawer') === 'ext_live1');
    assert.ok(drawer, 'should open inspector drawer on row click');
    assert.match(drawer.textContent, /src\/selectOps\.ts/);
    assert.match(drawer.textContent, /batch_search: 3 queries/);

    // Click Stop button -> calls external.cancel RPC
    const stopBtn = drawer.all().find((n) => n.getAttribute('data-agy-lite-ext-cancel') === 'ext_live1');
    assert.ok(stopBtn);
    stopBtn.listeners.get('click')?.({ stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(rpcCalls.some(([m, p]) => m === 'external.cancel' && p?.sessionId === 'ext_live1'));

    unmount();
    unmount = null;
    assert.equal(root.all().find((n) => n.getAttribute('data-agy-lite-ext-sidebar') !== null), undefined);

    // Fallback floating pill when right overview panel is absent while worker is running
    const fake2 = createFakeDoc({ withOverviewPanel: false });
    globalThis.document = fake2.doc;
    unmount2 = externalSubagentsSidebarFeature.mount({
      settings: { language: 'vi', externalModels: true, externalSubagents: true },
      callRpc: async (method) => (method === 'external.sessions' ? { sessions } : { ok: true }),
      onSettingsChange: () => () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    const pill = fake2.body.all().find((n) => n.getAttribute('data-agy-lite-ext-float') !== null);
    assert.ok(pill, 'should show floating pill fallback when right sidebar is collapsed');
    assert.match(pill.textContent, /1 Subagent ngoài/);
    unmount2();
    unmount2 = null;
  } finally {
    unmount?.();
    unmount2?.();
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
});

test('MutationObserver does not loop when right sidebar is collapsed and worker is running, and keyboard Enter/Escape work', async () => {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const prevObs = globalThis.MutationObserver;
  let obsCallback = null;
  let replaceCount = 0;

  globalThis.MutationObserver = class FakeObserver {
    constructor(cb) { obsCallback = cb; }
    observe() {}
    disconnect() { obsCallback = null; }
  };

  const sessions = [{
    sessionId: 'ext_loop1',
    conversationId: 'conv-1',
    role: 'Loop Guard Worker',
    model: 'gpt-6.3-astra',
    status: 'running',
    steps: [],
    usage: { input: 1000, output: 100, total: 1100, cacheRead: 800 },
    avgTps: 30,
  }];

  const fakeCollapsed = createFakeDoc({ withOverviewPanel: false });
  const origReplace = fakeCollapsed.body.replaceChild.bind(fakeCollapsed.body);
  fakeCollapsed.body.replaceChild = (next, old) => {
    replaceCount++;
    const res = origReplace(next, old);
    // Simulate browser firing MutationObserver synchronously/asynchronously after DOM mutation
    obsCallback?.();
    return res;
  };
  globalThis.document = fakeCollapsed.doc;
  globalThis.location = { pathname: '/conversation/conv-1' };

  let un1 = null;
  let un2 = null;
  try {
    un1 = externalSubagentsSidebarFeature.mount({
      settings: { language: 'vi', externalModels: true, externalSubagents: true },
      callRpc: async (m) => (m === 'external.sessions' ? { sessions } : { ok: true }),
      onSettingsChange: () => () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    // Trigger 20 external DOM mutations while right sidebar is collapsed
    for (let i = 0; i < 20; i++) obsCallback?.();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(replaceCount, 0, 'must not repeatedly re-render floating pill on body mutations');
    un1();
    un1 = null;

    // Verify Enter opens drawer and Escape closes it & clears row selection
    const fakeOpen = createFakeDoc({ withOverviewPanel: true });
    globalThis.document = fakeOpen.doc;
    un2 = externalSubagentsSidebarFeature.mount({
      settings: { language: 'vi', externalModels: true, externalSubagents: true },
      callRpc: async (m) => (m === 'external.sessions' ? { sessions } : { ok: true }),
      onSettingsChange: () => () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    const row = fakeOpen.root.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === 'ext_loop1');
    assert.ok(row);
    row.listeners.get('keydown')?.({ key: 'Enter', preventDefault() {} });
    assert.ok(fakeOpen.body.all().find((n) => n.getAttribute('data-agy-lite-ext-drawer') === 'ext_loop1'));
    fakeOpen.docListeners.get('keydown')?.({ key: 'Escape' });
    assert.equal(fakeOpen.body.all().find((n) => n.getAttribute('data-agy-lite-ext-drawer') === 'ext_loop1'), undefined);
    const updatedRow = fakeOpen.root.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === 'ext_loop1');
    assert.equal(updatedRow?.getAttribute('data-selected'), 'false');
    un2();
    un2 = null;
  } finally {
    un1?.();
    un2?.();
    globalThis.MutationObserver = prevObs;
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
});

test('externalSubagentsSidebarFeature respects externalSubagentsSidebar settingKey and stops polling/hides when externalModels is false', async () => {
  assert.equal(externalSubagentsSidebarFeature.settingKey, 'externalSubagentsSidebar');
  assert.deepEqual(externalSubagentsSidebarFeature.liveSettingKeys, ['language', 'externalModels', 'externalSubagents']);

  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const { doc, root } = createFakeDoc({ withOverviewPanel: true });
  globalThis.document = doc;
  globalThis.location = { pathname: '/conversation/conv-1' };

  let rpcCalls = 0;
  let settingsCb = null;
  const sessions = [{
    sessionId: 'ext_hide1',
    conversationId: 'conv-1',
    role: 'Worker',
    model: 'gpt-6.3-astra',
    status: 'running',
    steps: [],
    usage: { input: 1000, output: 100, total: 1100 },
  }];

  let un = null;
  try {
    // Initially externalModels: false -> does not poll or render
    un = externalSubagentsSidebarFeature.mount({
      settings: { language: 'vi', externalModels: false, externalSubagents: true, externalSubagentsSidebar: true },
      callRpc: async () => { rpcCalls++; return { sessions }; },
      onSettings: (cb) => { settingsCb = cb; },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rpcCalls, 0);
    assert.equal(root.all().find((n) => n.getAttribute('data-agy-lite-ext-sidebar') !== null), undefined);

    // Turn externalModels on -> polls and renders
    settingsCb({ externalModels: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rpcCalls, 1);
    assert.ok(root.all().find((n) => n.getAttribute('data-agy-lite-ext-sidebar') !== null));

    // Turn externalModels off -> removes sidebar immediately
    settingsCb({ externalModels: false });
    assert.equal(root.all().find((n) => n.getAttribute('data-agy-lite-ext-sidebar') !== null), undefined);
  } finally {
    un?.();
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
});

test('externalSubagentsSidebarFeature works with real runtime ctx.rpc.call (without ctx.callRpc)', async () => {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const { doc, root, body } = createFakeDoc({ withOverviewPanel: true });
  globalThis.document = doc;
  globalThis.location = { pathname: '/c/conv-real' };

  const rpcCalls = [];
  const sessions = [{
    sessionId: 'ext_real_1',
    conversationId: 'conv-real',
    role: 'Audit Worker',
    providerName: 'GPT',
    model: 'gpt-6.3-astra',
    status: 'completed',
    steps: [{ tool: 'batch_search', summary: '4 queries', ok: true }],
    touchedFiles: [],
    usage: { input: 20000, output: 1500, total: 21500, cacheRead: 16000 },
    avgTps: 31.2,
    durationMs: 12000,
    text: 'Done',
  }];

  let un = null;
  try {
    un = externalSubagentsSidebarFeature.mount({
      settings: { language: 'en', externalModels: true, externalSubagents: true, externalSubagentsSidebar: true },
      rpc: {
        call: async (method, params) => {
          rpcCalls.push([method, params]);
          if (method === 'external.sessions') return { sessions };
          return { ok: true };
        },
      },
      onSettings: () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(rpcCalls.some(([m]) => m === 'external.sessions'));
    const sidebar = root.all().find((n) => n.getAttribute('data-agy-lite-ext-sidebar') !== null);
    assert.ok(sidebar, 'should mount inside overview panel via ctx.rpc.call');
    assert.match(sidebar.textContent, /External Subagents/);
    assert.match(sidebar.textContent, /Audit Worker/);
    assert.match(sidebar.textContent, /cache 80%/);
    assert.match(sidebar.textContent, /31\.2 tok\/s/);

    const row = sidebar.all().find((n) => n.getAttribute('data-agy-lite-ext-row') === 'ext_real_1');
    row.listeners.get('click')?.();
    const drawer = body.all().find((n) => n.getAttribute('data-agy-lite-ext-drawer') === 'ext_real_1');
    assert.ok(drawer);
    assert.match(drawer.textContent, /in 20\.0K/);
    assert.match(drawer.textContent, /out 1\.5K/);
    const grid = drawer.querySelector('.agy-es-dmetrics');
    assert.equal(grid.children.length, 4);
    assert.match(grid.children[0].textContent, /in 20\.0Kcache 16\.0K \(80%\)/);
    assert.match(grid.children[1].textContent, /out 1\.5K/);
    assert.match(grid.children[2].textContent, /31\.2 tok\/s/);
    assert.match(grid.children[3].textContent, /12\.0s1 steps/);
    const output = drawer.querySelector('.agy-es-output');
    const steps = drawer.querySelector('.agy-es-steps');
    assert.ok(output.parentNode.children.indexOf(output) < steps.parentNode.children.indexOf(steps));
    const toggle = steps.children[0];
    assert.equal(toggle.getAttribute('data-agy-lite-ext-steps-toggle'), 'ext_real_1');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(steps.children[1].getAttribute('hidden'), '');
    toggle.listeners.get('click')();
    const updated = body.all().find((n) => n.getAttribute('data-agy-lite-ext-drawer') === 'ext_real_1');
    assert.equal(updated.querySelector('.agy-es-steps').children[0].getAttribute('aria-expanded'), 'true');
    assert.equal(updated.querySelector('.agy-es-steps').children[1].getAttribute('hidden'), null);
  } finally {
    un?.();
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
});

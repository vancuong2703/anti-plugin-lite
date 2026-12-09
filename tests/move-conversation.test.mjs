import test from 'node:test';
import assert from 'node:assert/strict';
import {
  uriToDisplayPath,
  isLocalMovableConversation,
  listLocalTargetProjects,
  buildAnnotations,
  moveConversationInPlace,
  moveConversationFeature,
} from '../renderer/features/move-conversation.js';

test('uriToDisplayPath decodes Windows file URIs with UTF-8 Vietnamese paths and POSIX paths', () => {
  assert.equal(uriToDisplayPath('file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD'), 'C:\\MÔN_HỌC\\LSD');
  assert.equal(uriToDisplayPath('file:///c:/TOOL/anti-mode-frontend'), 'C:\\TOOL\\anti-mode-frontend');
  assert.equal(uriToDisplayPath('file:///home/dev/project'), '/home/dev/project');
  assert.equal(uriToDisplayPath(''), '');
});

test('isLocalMovableConversation allows idle local conversations and rejects cloud/remote/subagent/internal', () => {
  const localOk = isLocalMovableConversation({
    cloud: false,
    trajectoryType: 4,
    status: 1,
    notFullyIdle: false,
    trajectoryMetadata: { projectId: 'proj-a', workspaceUris: ['file:///c%3A/WEB'] },
  });
  assert.equal(localOk.movable, true);
  assert.equal(localOk.isLocal, true);
  assert.equal(localOk.currentProjectId, 'proj-a');
  assert.deepEqual(localOk.workspaceUris, ['file:///c%3A/WEB']);

  assert.equal(isLocalMovableConversation({ cloud: true }).isLocal, false);
  assert.equal(isLocalMovableConversation({ cloud: true }).reason, 'cloud');
  assert.equal(isLocalMovableConversation({ trajectoryMetadata: { projectId: 'rc~abc' } }).reason, 'remote');
  assert.equal(isLocalMovableConversation({ trajectoryType: 22 }).reason, 'internal');
  assert.equal(isLocalMovableConversation({ trajectoryType: 23 }).reason, 'internal');
  assert.equal(isLocalMovableConversation({ parentConversationId: 'parent-1' }).reason, 'subagent');
  assert.equal(isLocalMovableConversation(null).reason, 'not_found');

  const running = isLocalMovableConversation({
    cloud: false,
    trajectoryType: 4,
    notFullyIdle: true,
    trajectoryMetadata: { projectId: 'proj-a' },
  });
  assert.equal(running.isLocal, true);
  assert.equal(running.movable, false);
  assert.equal(running.reason, 'running');
});

test('listLocalTargetProjects filters out cloud/plugin/empty-folder projects and appends standalone option', () => {
  const state = {
    sidebarProjects: {
      projects: [
        { id: 'proj-web', name: 'WEB', folderUris: ['file:///c%3A/WEB'] },
        { id: 'proj-app', name: 'anti-mode-frontend', folderUris: ['file:///c%3A/TOOL/anti-mode-frontend'] },
        { id: 'cloud-repo', name: 'user/cloud-repo', folderUris: [] },
        { id: 'agy-plugin', name: 'agy-lite/host', folderUris: [] },
        { id: 'outside-of-project', name: 'Outside of Project', folderUris: [] },
      ],
    },
  };

  const list = listLocalTargetProjects(state, 'proj-web', 'vi');
  assert.deepEqual(list.map((p) => [p.id, p.isCurrent, p.isStandalone]), [
    ['proj-web', true, false],
    ['proj-app', false, false],
    ['outside-of-project', false, true],
  ]);
  assert.equal(list[1].displayPath, 'C:\\TOOL\\anti-mode-frontend');

  const standaloneList = listLocalTargetProjects(state, 'outside-of-project', 'en');
  assert.deepEqual(standaloneList.map((p) => p.id), ['proj-web', 'proj-app']);
});

test('moveConversationInPlace runs dryRun preflight, updates live annotation, then moves on disk (with rollback & standalone safety)', async () => {
  const order = [];
  const schema = {
    YF: { ConversationAnnotationsSchema: { name: 'AnnSchema' } },
    Wb: (s, v) => ({ __schema: s.name, ...v }),
  };
  assert.deepEqual(buildAnnotations({ projectId: 'p2' }, schema), { __schema: 'AnnSchema', projectId: 'p2' });

  const service = {
    updateConversationAnnotations: async (ids, ann, merge) => { order.push(['ann', ids, ann, merge]); },
    startCascade: async () => { throw new Error('MUST_NOT_CALL_START_CASCADE'); },
    sendUserCascadeMessage: async () => { throw new Error('MUST_NOT_SEND_PROMPT'); },
  };
  const rpc = {
    call: async (m, p) => {
      order.push(['rpc', m, p]);
      return { ok: true, cascadeId: p.cascadeId, targetProjectId: p.targetProjectId, ...(p.dryRun ? { dryRun: true } : {}) };
    },
  };

  const res = await moveConversationInPlace({
    service,
    rpc,
    cascadeId: 'cid-1',
    targetProjectId: 'proj-lsd',
    previousProjectId: 'proj-old',
    schema,
    settleMs: 0,
  });
  assert.equal(res.ok, true);
  assert.equal(res.annotatedLive, true);
  assert.deepEqual(order, [
    ['rpc', 'conversations.move', { cascadeId: 'cid-1', targetProjectId: 'proj-lsd', dryRun: true }],
    ['ann', ['cid-1'], { __schema: 'AnnSchema', projectId: 'proj-lsd' }, true],
    ['rpc', 'conversations.move', { cascadeId: 'cid-1', targetProjectId: 'proj-lsd' }],
  ]);

  // Preflight failure aborts BEFORE updateConversationAnnotations is called
  order.length = 0;
  await assert.rejects(
    moveConversationInPlace({
      service,
      rpc: { call: async (_m, p) => { order.push(['rpc', p]); throw new Error('PROJECT_NOT_LOCAL'); } },
      cascadeId: 'cid-1',
      targetProjectId: 'proj-bad',
      previousProjectId: 'proj-old',
      schema,
      settleMs: 0,
    }),
    /PROJECT_NOT_LOCAL/,
  );
  assert.deepEqual(order, [['rpc', { cascadeId: 'cid-1', targetProjectId: 'proj-bad', dryRun: true }]]);

  // Moving to outside-of-project skips updateConversationAnnotations (never writes literal "outside-of-project")
  order.length = 0;
  const outRes = await moveConversationInPlace({
    service,
    rpc,
    cascadeId: 'cid-1',
    targetProjectId: 'outside-of-project',
    previousProjectId: 'proj-old',
    schema,
    settleMs: 0,
  });
  assert.equal(outRes.ok, true);
  assert.equal(outRes.annotatedLive, false);
  assert.deepEqual(order, [
    ['rpc', 'conversations.move', { cascadeId: 'cid-1', targetProjectId: 'outside-of-project', dryRun: true }],
    ['rpc', 'conversations.move', { cascadeId: 'cid-1', targetProjectId: 'outside-of-project' }],
  ]);

  // Real write failure after live annotation rolls back live annotation to previousProjectId
  order.length = 0;
  await assert.rejects(
    moveConversationInPlace({
      service,
      rpc: {
        call: async (_m, p) => {
          order.push(['rpc', p]);
          if (p.dryRun) return { ok: true, dryRun: true };
          throw new Error('SQLITE_BUSY');
        },
      },
      cascadeId: 'cid-1',
      targetProjectId: 'proj-lsd',
      previousProjectId: 'proj-old',
      schema,
      settleMs: 0,
    }),
    /SQLITE_BUSY/,
  );
  assert.deepEqual(order, [
    ['rpc', { cascadeId: 'cid-1', targetProjectId: 'proj-lsd', dryRun: true }],
    ['ann', ['cid-1'], { __schema: 'AnnSchema', projectId: 'proj-lsd' }, true],
    ['rpc', { cascadeId: 'cid-1', targetProjectId: 'proj-lsd' }],
    ['ann', ['cid-1'], { __schema: 'AnnSchema', projectId: 'proj-old' }, true],
  ]);
});

function makeNode(tag) {
  const n = {
    nodeType: 1,
    tag,
    attrs: {},
    children: [],
    parentNode: null,
    className: '',
    style: {},
    listeners: {},
    _text: '',
    get textContent() { return this._text || this.children.map((c) => (c.nodeType === 3 ? c.t : c.textContent)).join(''); },
    set textContent(v) { this._text = v; if (v === '') { for (const c of this.children) c.parentNode = null; this.children = []; } },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
    removeEventListener(t, f) { const a = this.listeners[t]; if (a) this.listeners[t] = a.filter((x) => x !== f); },
    append(...cs) {
      for (const c of cs) {
        if (c.nodeType === 3) { this.children.push(c); continue; }
        c.parentNode?.children.splice(c.parentNode.children.indexOf(c), 1);
        c.parentNode = this;
        this.children.push(c);
      }
    },
    insertBefore(x, ref) {
      x.parentNode?.children.splice(x.parentNode.children.indexOf(x), 1);
      x.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : this.children.length;
      this.children.splice(i < 0 ? this.children.length : i, 0, x);
    },
    remove() { if (this.parentNode) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; } },
    matches(sel) {
      const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (m) return m[2] !== undefined ? this.attrs[m[1]] === m[2] : (m[1] in this.attrs);
      return false;
    },
    closest(sel) {
      for (let e = this; e; e = e.parentNode) if (e.matches(sel)) return e;
      return null;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (x) => {
        for (const c of x.children ?? []) {
          if (c.nodeType !== 1) continue;
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    click() { for (const f of this.listeners.click ?? []) f({ target: this, preventDefault() {}, stopPropagation() {} }); },
  };
  return n;
}

test('moveConversationFeature injects menu on local rows only, moves in-place via RPC without prompt, and cleans up', async () => {
  const head = makeNode('head');
  const body = makeNode('body');
  const docListeners = new Map();
  let observerCb = null;
  const savedDoc = globalThis.document;
  const savedMO = globalThis.MutationObserver;

  globalThis.MutationObserver = class {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { observerCb = null; }
  };
  globalThis.document = {
    head,
    documentElement: head,
    body,
    createElement: makeNode,
    createElementNS: (_, t) => makeNode(t),
    createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener: (t, f) => { (docListeners.get(t) ?? docListeners.set(t, []).get(t)).push(f); },
    removeEventListener: (t, f) => { const a = docListeners.get(t); if (a) docListeners.set(t, a.filter((x) => x !== f)); },
    dispatchEvent: () => {},
  };

  try {
    const annCalls = [];
    const rpcCalls = [];
    const storeState = {
      sidebarProjects: {
        projects: [
          { id: 'proj-a', name: 'Project A', folderUris: ['file:///c%3A/ProjA'] },
          { id: 'proj-b', name: 'Project B', folderUris: ['file:///c%3A/ProjB'] },
          { id: 'cloud-p', name: 'Cloud', folderUris: [] },
        ],
      },
      trajectorySummaries: {
        summaries: {
          'local-1': { cloud: false, trajectoryType: 4, status: 1, summary: 'Local Chat', trajectoryMetadata: { projectId: 'proj-a' } },
          'cloud-1': { cloud: true, trajectoryType: 4, status: 1, summary: 'Cloud Chat', trajectoryMetadata: { projectId: 'cloud-p' } },
        },
      },
    };
    const service = {
      updateConversationAnnotations: async (ids, ann, merge) => { annCalls.push({ ids, ann, merge }); },
      startCascade: async () => { throw new Error('MUST_NOT_CALL_START_CASCADE'); },
      sendUserCascadeMessage: async () => { throw new Error('MUST_NOT_SEND_PROMPT'); },
    };
    const rpc = {
      call: async (m, p) => { rpcCalls.push([m, p]); return { ok: true }; },
    };

    const un = moveConversationFeature.mount({
      settings: { language: 'vi', moveConversation: true },
      caps: { service, store: { getState: () => storeState }, router: null },
      rpc,
    });

    function openMenuFor(id) {
      const row = makeNode('div');
      row.setAttribute('data-testid', 'conversation-row-sidebar');
      row.setAttribute('data-cascade-id', id);
      body.append(row);
      for (const f of docListeners.get('pointerdown') ?? []) f({ target: row });
      const menu = makeNode('div');
      menu.setAttribute('role', 'menu');
      const ren = makeNode('div');
      ren.setAttribute('data-testid', 'conversation-rename-menu-item');
      menu.append(ren);
      body.append(menu);
      observerCb([{ addedNodes: [menu] }]);
      return menu;
    }

    // Cloud conversation -> NO move menu item injected
    assert.equal(openMenuFor('cloud-1').querySelector('[data-agy-lite-move]'), null);

    // Local conversation -> move menu item IS injected
    const moveItem = openMenuFor('local-1').querySelector('[data-agy-lite-move]');
    assert.ok(moveItem);
    moveItem.click();

    const modal = body.querySelector('[data-agy-lite-move-modal]');
    assert.ok(modal);
    assert.equal(modal.querySelector('[data-agy-lite-move-target="cloud-p"]'), null);
    assert.equal(modal.querySelector('[data-agy-lite-move-mode]'), null); // no fake-prompt mode toggle

    modal.querySelector('[data-agy-lite-move-target="proj-b"]').click();
    modal.querySelector('[data-agy-lite-move-confirm]').click();
    await new Promise((r) => setTimeout(r, 200));

    assert.equal(annCalls.length, 1);
    assert.deepEqual(annCalls[0].ids, ['local-1']);
    assert.equal(annCalls[0].ann.projectId, 'proj-b');
    assert.deepEqual(rpcCalls, [
      ['conversations.move', { cascadeId: 'local-1', targetProjectId: 'proj-b', dryRun: true }],
      ['conversations.move', { cascadeId: 'local-1', targetProjectId: 'proj-b' }],
    ]);
    assert.equal(body.querySelector('[data-agy-lite-move-modal]'), null);

    // Re-open modal and verify Escape closes it
    moveItem.click();
    assert.ok(body.querySelector('[data-agy-lite-move-modal]'));
    for (const f of docListeners.get('keydown') ?? []) f({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.equal(body.querySelector('[data-agy-lite-move-modal]'), null);

    un();
    assert.equal(body.querySelector('[data-agy-lite-move]'), null);
  } finally {
    globalThis.document = savedDoc;
    globalThis.MutationObserver = savedMO;
  }
});

test('moveConversationFeature search input keeps DOM node (no focus loss) and updates selection to filtered projects', async () => {
  const head = makeNode('head');
  const body = makeNode('body');
  const docListeners = new Map();
  let observerCb = null;
  const savedDoc = globalThis.document;
  const savedMO = globalThis.MutationObserver;

  globalThis.MutationObserver = class {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { observerCb = null; }
  };
  globalThis.document = {
    head,
    documentElement: head,
    body,
    createElement: makeNode,
    createElementNS: (_, t) => makeNode(t),
    createTextNode: (t) => ({ nodeType: 3, t }),
    getElementById: () => null,
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener: (t, f) => { (docListeners.get(t) ?? docListeners.set(t, []).get(t)).push(f); },
    removeEventListener: (t, f) => { const a = docListeners.get(t); if (a) docListeners.set(t, a.filter((x) => x !== f)); },
    dispatchEvent: () => {},
  };

  try {
    const rpcCalls = [];
    const storeState = {
      sidebarProjects: {
        projects: [
          { id: 'proj-alpha', name: 'Alpha', folderUris: ['file:///c%3A/Alpha'] },
          { id: 'proj-beta', name: 'Beta', folderUris: ['file:///c%3A/Beta'] },
          { id: 'proj-gamma', name: 'Gamma', folderUris: ['file:///c%3A/Gamma'] },
          { id: 'proj-delta', name: 'Delta', folderUris: ['file:///c%3A/Delta'] },
          { id: 'proj-epsilon', name: 'Epsilon', folderUris: ['file:///c%3A/Epsilon'] },
          { id: 'proj-zeta', name: 'Zeta', folderUris: ['file:///c%3A/Zeta'] },
        ],
      },
      trajectorySummaries: {
        summaries: {
          'local-6': { cloud: false, trajectoryType: 4, status: 1, summary: 'Search Chat', trajectoryMetadata: { projectId: 'proj-alpha' } },
        },
      },
    };
    const service = { updateConversationAnnotations: async () => {} };
    const rpc = { call: async (m, p) => { rpcCalls.push([m, p]); return { ok: true }; } };

    const un = moveConversationFeature.mount({
      settings: { language: 'vi', moveConversation: true },
      caps: { service, store: { getState: () => storeState }, router: null },
      rpc,
    });

    const row = makeNode('div');
    row.setAttribute('data-testid', 'conversation-row-sidebar');
    row.setAttribute('data-cascade-id', 'local-6');
    body.append(row);
    for (const f of docListeners.get('pointerdown') ?? []) f({ target: row });
    const menu = makeNode('div');
    menu.setAttribute('role', 'menu');
    const ren = makeNode('div');
    ren.setAttribute('data-testid', 'conversation-rename-menu-item');
    menu.append(ren);
    body.append(menu);
    observerCb([{ addedNodes: [menu] }]);

    menu.querySelector('[data-agy-lite-move]').click();
    const modal = body.querySelector('[data-agy-lite-move-modal]');
    const inputBefore = modal.querySelector('[data-agy-lite-move-search]');
    const confirmBtn = modal.querySelector('[data-agy-lite-move-confirm]');
    assert.ok(inputBefore, 'search input should render when > 5 projects');

    // Type no-match query -> same input node preserved, confirm button disabled
    for (const f of inputBefore.listeners.input ?? []) f({ target: { value: 'no-such-project' } });
    assert.strictEqual(modal.querySelector('[data-agy-lite-move-search]'), inputBefore);
    assert.equal(confirmBtn.disabled, true);
    assert.equal(confirmBtn.getAttribute('disabled'), '');

    // Type "Delta" -> same input node preserved, selection moves to visible proj-delta, confirm enabled
    for (const f of inputBefore.listeners.input ?? []) f({ target: { value: 'Delta' } });
    assert.strictEqual(modal.querySelector('[data-agy-lite-move-search]'), inputBefore);
    assert.equal(confirmBtn.disabled, false);
    assert.equal(confirmBtn.getAttribute('disabled'), null);
    assert.equal(modal.querySelector('[data-agy-lite-move-target="proj-beta"]'), null);
    assert.equal(modal.querySelector('[data-agy-lite-move-target="proj-delta"]')?.getAttribute('data-selected'), 'true');

    // Clicking confirm without clicking row moves to filtered proj-delta (not hidden proj-beta)
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(rpcCalls, [
      ['conversations.move', { cascadeId: 'local-6', targetProjectId: 'proj-delta', dryRun: true }],
      ['conversations.move', { cascadeId: 'local-6', targetProjectId: 'proj-delta' }],
    ]);

    un();
  } finally {
    globalThis.document = savedDoc;
    globalThis.MutationObserver = savedMO;
  }
});

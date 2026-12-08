import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextBranchTitle,
  resolveForkPoint,
  forkWithFallback,
  renameForkedConversation,
  branchingFeature,
} from '../renderer/features/branching.js';

test('nextBranchTitle strips existing suffix and picks next free number', () => {
  assert.equal(nextBranchTitle('My Chat', ['My Chat']), 'My Chat (1)');
  assert.equal(nextBranchTitle('My Chat (1)', ['My Chat (1)', 'My Chat (2)']), 'My Chat (3)');
  assert.equal(nextBranchTitle('', []), 'Hội thoại phân nhánh (1)');
});

test('resolveForkPoint returns step before next userInput or -1 at end', async () => {
  const HU = (m) => m?.stepIndex;
  const service = {
    getCascadeTrajectory: async () => ({
      trajectory: {
        steps: [
          { metadata: { stepIndex: 0 }, step: { case: 'userInput' } },
          { metadata: { stepIndex: 3 }, step: { case: 'plannerResponse' } },
          { metadata: { stepIndex: 5 }, step: { case: 'userInput' } },
          { metadata: { stepIndex: 7 }, step: { case: 'plannerResponse' } },
        ],
      },
    }),
  };
  assert.equal(await resolveForkPoint(service, 'c1', -1, HU), -1);
  assert.equal(await resolveForkPoint(service, 'c1', 3, HU), 4);
  assert.equal(await resolveForkPoint(service, 'c1', 7, HU), -1);
});

test('forkWithFallback uses normal fork and falls back to side-question on invoked subagents error', async () => {
  const calls = [];
  const svcOk = {
    forkConversation: async (p) => { calls.push(p); return { newCascadeId: 'new-1', newProjectId: 'p1', forkedAtStepIndex: -1 }; },
  };
  const r1 = await forkWithFallback(svcOk, 'src1', -1);
  assert.equal(r1.conversationId, 'new-1');
  assert.equal(r1.promotedViaSideQuestion, false);
  assert.deepEqual(calls[0], { sourceCascadeId: 'src1', forkAtStepIndex: -1, targetForkWorkspace: 1 });

  const log = [];
  let attempt = 0;
  const svcSub = {
    forkConversation: async (p) => {
      log.push(['fork', p]);
      if (++attempt === 1) throw new Error('cannot fork: conversation invoked subagents');
      return { newCascadeId: 'new-2', forkedAtStepIndex: -1 };
    },
    startCascade: async (p) => { log.push(['start', p]); },
    deleteCascadeTrajectory: async (id) => { log.push(['del', id]); },
  };
  const r2 = await forkWithFallback(svcSub, 'src1', -1, {
    Wb: (s, o) => ({ $s: s, ...o }),
    YF: { BaseTrajectoryIdentifierSchema: 'BTI' },
  });
  assert.equal(r2.conversationId, 'new-2');
  assert.equal(r2.promotedViaSideQuestion, true);
  assert.equal(log[1][0], 'start');
  assert.equal(log[1][1].trajectoryType, 22);
  assert.equal(log[1][1].source, 1);
  assert.equal(log[2][0], 'fork');
  assert.equal(log[2][1].sourceCascadeId, log[1][1].cascadeId);
  assert.equal(log[3][0], 'del');
  assert.equal(log[3][1], log[1][1].cascadeId);
});

test('renameForkedConversation calls updateConversationAnnotations immediately and retries once', async (tc) => {
  tc.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const service = { updateConversationAnnotations: async (...a) => { calls.push(a); } };
  await renameForkedConversation(service, 'n1', 'Chat (1)', {
    Wb: (s, o) => ({ $s: s, ...o }),
    YF: { ConversationAnnotationsSchema: 'Ann' },
    delayMs: 450,
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [['n1'], { $s: 'Ann', title: 'Chat (1)' }, true]);
  tc.mock.timers.tick(450);
  assert.equal(calls.length, 2);
});

test('branchingFeature injects menu item before split, response footer button, and cleans up on unmount', async () => {
  class N {
    constructor(tag) { this.nodeType = 1; this.tag = tag; this.attrs = new Map(); this.childNodes = []; this.parentNode = null; this.listeners = new Map(); this.className = ''; }
    get parentElement() { return this.parentNode; }
    get textContent() { return this.childNodes.map((c) => c.textContent ?? '').join(''); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'class') this.className = String(v); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    append(...cs) { for (const c of cs) { const n = typeof c === 'string' ? { nodeType: 3, textContent: c } : c; n.parentNode = this; this.childNodes.push(n); } }
    insertBefore(c, ref) { c.parentNode = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); }
    remove() { if (this.parentNode) { this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this); this.parentNode = null; } }
    addEventListener(n, f) { this.listeners.set(n, f); }
    removeEventListener(n) { this.listeners.delete(n); }
    click() { this.listeners.get('click')?.({ preventDefault() {}, stopPropagation() {} }); }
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
    closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches?.(sel)) return e; return null; }
  }

  const doc = new N('#doc');
  doc.body = new N('body');
  doc.createElement = (t) => new N(t);
  doc.createElementNS = (_ns, t) => new N(t);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.dispatchEvent = () => true;

  const row = new N('div'); row.setAttribute('data-testid', 'conversation-row-sidebar'); row.setAttribute('data-cascade-id', 'convA');
  const kebab = new N('button'); row.append(kebab); doc.body.append(row);

  const turnWrap = new N('div');
  const resp = new N('div'); resp.setAttribute('data-testid', 'agent-response');
  const actions = new N('div');
  const copyBtn = new N('button'); copyBtn.setAttribute('aria-label', 'Sao chép');
  actions.append(copyBtn); turnWrap.append(resp, actions); doc.body.append(turnWrap);

  let moCb;
  const saved = { document: globalThis.document, MO: globalThis.MutationObserver, location: globalThis.location };
  globalThis.document = doc;
  globalThis.MutationObserver = class { constructor(cb) { moCb = cb; } observe() {} disconnect() {} };
  globalThis.location = { pathname: '/c/convA', assign() {} };

  const navs = [];
  const forks = [];
  const renames = [];
  try {
    const un = branchingFeature.mount({
      ticker: { subscribe: () => () => {} },
      caps: {
        service: {
          forkConversation: async (p) => { forks.push(p); return { newCascadeId: 'convB' }; },
          updateConversationAnnotations: async (...a) => { renames.push(a); },
        },
        store: { getState: () => ({ trajectorySummaries: { summaries: { convA: { summary: 'Chat A' } } } }) },
        router: { navigate: async (a) => { navs.push(a); } },
      },
    });
    // Response footer button attached
    assert.ok(actions.querySelector('[data-agy-lite-branch-turn]'));

    // Menu injection before split submenu
    doc.listeners.get('pointerdown')({ target: kebab });
    const m = new N('div'); m.setAttribute('role', 'menu');
    const ren = new N('div'); ren.setAttribute('data-testid', 'conversation-rename-menu-item');
    const split = new N('div'); split.setAttribute('data-testid', 'conversation-split-submenu');
    m.append(ren, split); doc.body.append(m);
    moCb([{ addedNodes: [m] }]);

    const item = m.querySelector('[data-agy-lite-branch]');
    assert.ok(item);
    assert.equal(item.textContent, 'Phân nhánh');
    assert.equal(m.childNodes.indexOf(item) + 1, m.childNodes.indexOf(split));
    item.click();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(forks[0], { sourceCascadeId: 'convA', forkAtStepIndex: -1, targetForkWorkspace: 1 });
    assert.equal(renames[0][1].title, 'Chat A (1)');
    assert.deepEqual(navs[0], { to: '/c/$cascadeId', params: { cascadeId: 'convB' } });

    un();
    assert.equal(actions.querySelector('[data-agy-lite-branch-turn]'), null);
    assert.equal(m.querySelector('[data-agy-lite-branch]'), null);
  } finally {
    globalThis.document = saved.document;
    globalThis.MutationObserver = saved.MO;
    globalThis.location = saved.location;
  }
});

test('E6: per-turn button with unresolved step index toasts and does not fork', async () => {
  class N {
    constructor(tag) { this.nodeType = 1; this.tag = tag; this.attrs = new Map(); this.childNodes = []; this.parentNode = null; this.listeners = new Map(); }
    get parentElement() { return this.parentNode; }
    get textContent() { return this.childNodes.map((c) => c.textContent ?? '').join(''); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    append(...cs) { for (const c of cs) { const n = typeof c === 'string' ? { nodeType: 3, textContent: c } : c; n.parentNode = this; this.childNodes.push(n); } }
    remove() { if (this.parentNode) { this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this); this.parentNode = null; } }
    addEventListener(n, f) { this.listeners.set(n, f); }
    removeEventListener(n) { this.listeners.delete(n); }
    click() { this.listeners.get('click')?.({ preventDefault() {}, stopPropagation() {} }); }
    all() { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); }
    matches(sel) { return sel.split(',').some((p) => { const a = [...p.trim().matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)]; if (!a.length) return this.tag === p.trim(); return a.every(([, k, v]) => (v === undefined ? this.hasAttribute(k) : this.getAttribute(k) === v)); }); }
    querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches?.(sel)) return e; return null; }
  }
  const doc = new N('#doc'); doc.body = new N('body');
  doc.createElement = (t) => new N(t); doc.createElementNS = (_n, t) => new N(t);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  const wrap = new N('div'); const resp = new N('div'); resp.setAttribute('data-testid', 'agent-response');
  const actions = new N('div'); const copy = new N('button'); copy.setAttribute('aria-label', 'Sao chép');
  actions.append(copy); wrap.append(resp, actions); doc.body.append(wrap);
  const saved = { document: globalThis.document, MO: globalThis.MutationObserver, location: globalThis.location };
  globalThis.document = doc;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.location = { pathname: '/c/convA' };
  const forks = [];
  try {
    const un = branchingFeature.mount({
      ticker: { subscribe: () => () => {} },
      caps: { service: { forkConversation: async (p) => { forks.push(p); return { newCascadeId: 'x' }; } }, store: null },
    });
    actions.querySelector('[data-agy-lite-branch-turn]').click();
    await new Promise((r) => setImmediate(r));
    assert.equal(forks.length, 0);
    assert.equal(doc.body.querySelector('[data-agy-lite-branch-toast]').textContent, 'Không xác định được lượt để phân nhánh.');
    un();
  } finally {
    globalThis.document = saved.document; globalThis.MutationObserver = saved.MO; globalThis.location = saved.location;
  }
});

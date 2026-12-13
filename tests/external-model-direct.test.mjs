import test from 'node:test';
import assert from 'node:assert/strict';
import { externalModelFeature } from '../renderer/features/external-model.js';

class FakeNode {
  constructor(tag) {
    this.nodeType = 1;
    this.tag = tag;
    this.attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.className = '';
    this.value = '';
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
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
  fire(n, ev = {}) {
    const e = { preventDefault() { e.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ev };
    for (const f of [...(this.listeners.get(n) ?? [])]) f(e);
    return e;
  }
  getBoundingClientRect() { return { left: 100, top: 500, bottom: 526, right: 200 }; }
  all() { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); }
  matches(sel) {
    return sel.split(',').some((part) => {
      const tokens = part.trim().split(/\s+/);
      const last = tokens[tokens.length - 1];
      const matchOne = (node, tok) => {
        const cls = [...tok.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        const attrs = [...tok.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
        const tagM = tok.match(/^([a-zA-Z0-9_-]+)/);
        if (tagM && node.tag !== tagM[1]) return false;
        if (cls.some((c) => !String(node.className || '').split(/\s+/).includes(c))) return false;
        return attrs.every(([, k, v]) => (v === undefined ? node.hasAttribute(k) : node.getAttribute(k) === v));
      };
      if (!matchOne(this, last)) return false;
      if (tokens.length === 1) return true;
      for (let p = this.parentNode; p; p = p.parentNode) {
        if (p.nodeType === 1 && matchOne(p, tokens[0])) return true;
      }
      return false;
    });
  }
  querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches?.(sel)) return e; return null; }
}

function setup(extraBody = () => {}) {
  const doc = new FakeNode('#doc');
  doc.head = new FakeNode('head');
  doc.body = new FakeNode('body');
  doc.documentElement = doc.head;
  doc.createElement = (t) => new FakeNode(t);
  doc.createElementNS = (_ns, t) => new FakeNode(t);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.getElementById = () => null;
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  const card = doc.createElement('div'); card.setAttribute('class', 'surface-composer-card');
  const row = doc.createElement('div'); row.setAttribute('class', 'flex-row');
  const trigger = doc.createElement('button'); trigger.setAttribute('data-testid', 'model-selector-trigger');
  row.append(trigger);
  const inputBox = doc.createElement('div'); inputBox.setAttribute('data-testid', 'agent-input-box');
  const ce = doc.createElement('div'); ce.setAttribute('contenteditable', 'true'); ce.textContent = 'hello';
  // Live Antigravity 2.38 nesting: agent-input-box wraps .surface-composer-card, which holds the trigger row.
  card.append(row, ce);
  inputBox.append(card);
  doc.body.append(inputBox);
  extraBody(doc);
  return { doc, trigger, inputBox, ce, row };
}

async function mountDirect(env, { onSettingsRef } = {}) {
  const rpcCalls = [];
  let pushSettings = null;
  const un = externalModelFeature.mount({
    settings: { enabled: true, externalModels: true, externalMode: 'direct', externalDefaultModel: 'p1::m' },
    caps: { store: null },
    ticker: { subscribe: () => () => {} },
    onSettings: (fn) => { pushSettings = fn; },
    rpc: async (method, params) => {
      rpcCalls.push([method, params]);
      if (method === 'providers.list') return { providers: [{ id: 'p1', name: 'P', protocol: 'openai', models: ['m'] }] };
      if (method === 'external.run') return { ok: true, sessionId: 's1', status: 'completed', messages: [{ role: 'user', content: params.prompt }] };
      return { ok: true };
    },
  });
  return { un, rpcCalls, push: (s) => pushSettings?.(s) };
}

function withDoc(env, fn) {
  const prevDoc = globalThis.document;
  const prevGcs = globalThis.getComputedStyle;
  globalThis.document = env.doc;
  globalThis.getComputedStyle = (n) => ({ display: n === env.row ? 'flex' : 'block' });
  return Promise.resolve(fn()).finally(() => { globalThis.document = prevDoc; globalThis.getComputedStyle = prevGcs; });
}

const tick = () => new Promise((r) => setTimeout(r, 10));

test('direct mode intercepts main composer, passes conversationId and clears the composer after success (E2)', async () => {
  const env = setup();
  await withDoc(env, async () => {
    const { un, rpcCalls } = await mountDirect(env);
    const ev = env.doc.fire('keydown', { key: 'Enter', target: env.ce });
    assert.equal(ev.defaultPrevented, true);
    await tick();
    const run = rpcCalls.find(([m]) => m === 'external.run');
    assert.equal(run[1].prompt, 'hello');
    assert.ok('conversationId' in run[1]);
    assert.equal(env.ce.textContent, '');
    un();
  });
});

test('direct mode does not intercept an inline message edit or a second composer (E2)', async () => {
  const env = setup();
  await withDoc(env, async () => {
    const { un, rpcCalls } = await mountDirect(env);
    // Inline edit active: composer moved into the slot of the editing step.
    const step = env.doc.createElement('div'); step.setAttribute('data-agy-editing-target', '');
    const slot = env.doc.createElement('div'); slot.setAttribute('data-agy-editor-slot', '');
    step.append(slot);
    env.doc.body.append(step);
    slot.append(env.inputBox);
    const ev = env.doc.fire('keydown', { key: 'Enter', target: env.ce });
    assert.equal(ev.defaultPrevented, undefined);
    await tick();
    assert.equal(rpcCalls.some(([m]) => m === 'external.run'), false);
    assert.equal(env.ce.textContent, 'hello');

    // Edit over; a secondary composer (not the first agent-input-box) is also ignored.
    step.remove();
    env.doc.body.append(env.inputBox);
    const other = env.doc.createElement('div'); other.setAttribute('data-testid', 'agent-input-box');
    const ce2 = env.doc.createElement('div'); ce2.setAttribute('contenteditable', 'true'); ce2.textContent = 'side';
    other.append(ce2);
    env.doc.body.append(other);
    const ev2 = env.doc.fire('keydown', { key: 'Enter', target: ce2 });
    assert.equal(ev2.defaultPrevented, undefined);
    un();
  });
});

test('mode/model changes update in place without remounting (M4)', async () => {
  const env = setup();
  await withDoc(env, async () => {
    const { un, push } = await mountDirect(env);
    assert.deepEqual(externalModelFeature.extraSettingKeys, []);
    assert.ok(externalModelFeature.liveSettingKeys.includes('externalMode'));
    const pill = env.doc.querySelector('[data-agy-lite-external-pill]');
    assert.equal(pill.getAttribute('data-mode'), 'direct');
    pill.fire('contextmenu');
    await tick();
    assert.ok(env.doc.querySelector('[data-agy-lite-external-popover]'));
    push({ enabled: true, externalModels: true, externalMode: 'native', externalDefaultModel: 'p1::m' });
    assert.equal(pill.getAttribute('data-mode'), 'native');
    assert.equal(env.doc.querySelector('[data-agy-lite-external-pill]'), pill);
    assert.ok(env.doc.querySelector('[data-agy-lite-external-popover]'));
    un();
  });
});

test('main composer is detected structurally, not by DOM order (I3)', async () => {
  const env = setup();
  await withDoc(env, async () => {
    const { un, rpcCalls } = await mountDirect(env);
    // A side composer BEFORE the main one in DOM order.
    const other = env.doc.createElement('div'); other.setAttribute('data-testid', 'agent-input-box');
    const ce2 = env.doc.createElement('div'); ce2.setAttribute('contenteditable', 'true'); ce2.textContent = 'side';
    other.append(ce2);
    env.doc.body.childNodes.unshift(other); other.parentNode = env.doc.body;
    const evSide = env.doc.fire('keydown', { key: 'Enter', target: ce2 });
    assert.equal(evSide.defaultPrevented, undefined);
    const evMain = env.doc.fire('keydown', { key: 'Enter', target: env.ce });
    assert.equal(evMain.defaultPrevented, true);
    await tick();
    assert.equal(rpcCalls.filter(([m]) => m === 'external.run').length, 1);
    un();
  });
});

test('Antigravity 2.39 permanent empty 0x0 Typeahead listbox does NOT block Direct Enter interception; real populated popup DOES', async () => {
  const env = setup();
  await withDoc(env, async () => {
    const { un, rpcCalls } = await mountDirect(env);
    // Permanent empty <div aria-label="Typeahead menu" role="listbox"></div> from Antigravity 2.39
    const emptyLb = env.doc.createElement('div');
    emptyLb.setAttribute('aria-label', 'Typeahead menu');
    emptyLb.setAttribute('role', 'listbox');
    emptyLb.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 });
    env.doc.body.append(emptyLb);

    const ev1 = env.doc.fire('keydown', { key: 'Enter', target: env.ce });
    assert.equal(ev1.defaultPrevented, true, 'empty Typeahead listbox must not block Enter');
    await tick();
    assert.equal(rpcCalls.filter(([m]) => m === 'external.run').length, 1);

    // Real open populated popup (e.g. @-mention list with option items) DOES pause Enter
    const openLb = env.doc.createElement('div');
    openLb.setAttribute('role', 'listbox');
    const opt = env.doc.createElement('div');
    opt.setAttribute('role', 'option');
    opt.textContent = '@file.js';
    openLb.append(opt);
    openLb.getBoundingClientRect = () => ({ width: 220, height: 120, top: 100, left: 40, right: 260, bottom: 220 });
    env.doc.body.append(openLb);

    const ev2 = env.doc.fire('keydown', { key: 'Enter', target: env.ce });
    assert.equal(ev2.defaultPrevented, undefined, 'real populated listbox pauses Enter');
    un();
  });
});

test('Direct inline thread queues follow-up prompt while running instead of failing with session-busy', async () => {
  const env = setup();
  await withDoc(env, async () => {
    const previousLocation = globalThis.location;
    globalThis.location = { pathname: '/c/alpha' };
    const rpcCalls = [];
    let pollCount = 0;
    const un = externalModelFeature.mount({
      settings: { enabled: true, externalModels: true, externalMode: 'direct', externalDefaultModel: 'p1::qwen4', externalThinkingLevel: 'xhigh' },
      caps: { store: { getState: () => ({ trajectorySummaries: { summaries: {
        alpha: { workspaces: [{ workspaceFolderAbsoluteUri: 'file:///C:/alpha' }] },
        beta: { workspaces: [{ workspaceFolderAbsoluteUri: 'file:///C:/beta' }] },
      } } }) } },
      ticker: { subscribe: () => () => {} },
      rpc: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'providers.list') return { providers: [{ id: 'p1', name: 'Colab', protocol: 'openai', models: ['qwen4'] }] };
        if (method === 'external.run') {
          if (params.prompt === 'first') {
            return { ok: true, sessionId: 'ext_busy', status: 'running', messages: [{ role: 'user', content: 'first' }] };
          }
          return {
            ok: true,
            sessionId: 'ext_busy',
            status: 'completed',
            messages: [
              { role: 'user', content: 'first' },
              { role: 'assistant', content: 'Reply 1' },
              { role: 'user', content: params.prompt },
              { role: 'assistant', content: 'Reply 2' },
            ],
            usage: { input: 20, output: 10, total: 30 },
          };
        }
        if (method === 'external.poll') {
          pollCount++;
          return {
            ok: true,
            sessionId: 'ext_busy',
            status: 'completed',
            messages: [
              { role: 'user', content: 'first' },
              { role: 'assistant', content: 'Reply 1' },
            ],
          };
        }
        return { ok: true };
      },
    });

    env.ce.textContent = 'first';
    env.doc.fire('keydown', { key: 'Enter', target: env.ce });
    await tick();
    const thread = env.doc.querySelector('[data-agy-lite-direct-thread]');
    assert.ok(thread);

    // Send second prompt BEFORE first finishes -> must queue optimistically & NOT show busy error!
    env.ce.textContent = 'second';
    env.doc.fire('keydown', { key: 'Enter', target: env.ce });
    await tick();
    assert.equal(env.ce.textContent, '');
    assert.ok(thread.textContent.includes('second'));
    assert.equal(/đang chạy\./.test(thread.textContent), false);

    try {
      // Background work should not acquire the foreground conversation's scope.
      globalThis.location = { pathname: '/c/beta' };
      await new Promise((r) => setTimeout(r, 700));
      assert.ok(pollCount >= 1);
      const runs = rpcCalls.filter(([method]) => method === 'external.run').map(([, params]) => params);
      assert.equal(runs.length, 2);
      assert.deepEqual(runs.map(({ conversationId, cwd, thinkingLevel }) => ({ conversationId, cwd, thinkingLevel })), [
        { conversationId: 'alpha', cwd: 'C:\\alpha', thinkingLevel: 'xhigh' },
        { conversationId: 'alpha', cwd: 'C:\\alpha', thinkingLevel: 'xhigh' },
      ]);
      assert.equal(runs[1].sessionId, 'ext_busy');
      assert.equal(runs[1].prompt, 'second');
      assert.doesNotMatch(thread.textContent, /Reply 2/);
    } finally {
      globalThis.location = previousLocation;
      un();
    }
  });
});

test('Welcome screen (.agy-home) mounts thread in upper scrollPane, resolves cwd from sidebarProjects, and retries transient poll failures', async () => {
  const doc = new FakeNode('#doc');
  doc.head = new FakeNode('head');
  doc.body = new FakeNode('body');
  doc.documentElement = doc.head;
  doc.createElement = (t) => new FakeNode(t);
  doc.createElementNS = (_ns, t) => new FakeNode(t);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.getElementById = () => null;
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);

  const home = doc.createElement('div'); home.setAttribute('class', 'agy-home flex w-full h-full');
  const mainCol = doc.createElement('div'); mainCol.setAttribute('class', 'w-full h-full flex flex-col overflow-hidden');
  const scrollPane = doc.createElement('div'); scrollPane.setAttribute('class', 'w-full flex-1 min-h-0 overflow-y-auto flex flex-col');
  const greeting = doc.createElement('div'); greeting.setAttribute('class', 'flex flex-col items-center select-none'); greeting.textContent = 'Welcome';
  scrollPane.append(greeting);

  const composerWrap = doc.createElement('div'); composerWrap.setAttribute('class', 'shrink-0 w-full flex flex-col');
  const inputBox = doc.createElement('div'); inputBox.setAttribute('data-testid', 'agent-input-box');
  const surfaceComposer = doc.createElement('div'); surfaceComposer.setAttribute('class', 'surface-composer flex flex-col');
  const card = doc.createElement('div'); card.setAttribute('class', 'surface-composer-card');
  const row = doc.createElement('div');
  const trigger = doc.createElement('button'); trigger.setAttribute('data-testid', 'model-selector-trigger');
  const ce = doc.createElement('div'); ce.setAttribute('contenteditable', 'true'); ce.textContent = 'inspect workspace';
  row.append(trigger);
  card.append(row, ce);
  surfaceComposer.append(card);
  inputBox.append(surfaceComposer);
  composerWrap.append(inputBox);
  mainCol.append(scrollPane, composerWrap);
  home.append(mainCol);
  doc.body.append(home);

  const env = { doc, trigger, inputBox, ce, row };
  const fakeStore = {
    getState: () => ({
      newConvoResourceSelector: { lastSelectedProjectId: 'proj_1' },
      sidebarProjects: { projects: [{ id: 'proj_1', name: 'anti-mode-frontend', folderUris: ['file:///c%3A/TOOL/anti-mode-frontend'] }] },
    }),
  };

  await withDoc(env, async () => {
    const rpcCalls = [];
    let pollAttempts = 0;
    const un = externalModelFeature.mount({
      settings: { enabled: true, externalModels: true, externalMode: 'direct', externalDefaultModel: 'p1::qwen4-L4' },
      caps: { store: fakeStore },
      ticker: { subscribe: () => () => {} },
      rpc: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'providers.list') return { providers: [{ id: 'p1', name: 'QWEN 4 L4', protocol: 'openai', enabled: true, models: ['qwen4-L4'] }] };
        if (method === 'external.run') return { ok: true, sessionId: 'ext_w', status: 'running', text: 'Partial live stream', reasoning: 'Checking tree', latestTps: 68.5, messages: [{ role: 'user', content: params.prompt }] };
        if (method === 'external.poll') {
          pollAttempts++;
          if (pollAttempts === 1) throw new Error('transient ipc hiccup');
          return { ok: true, sessionId: 'ext_w', status: 'completed', messages: [{ role: 'user', content: 'inspect workspace' }, { role: 'assistant', content: 'Workspace inspected!' }] };
        }
        return { ok: true };
      },
    });

    doc.fire('keydown', { key: 'Enter', target: ce });
    await tick();

    const run = rpcCalls.find(([m]) => m === 'external.run');
    assert.equal(run[1].cwd, 'c:\\TOOL\\anti-mode-frontend');

    const thread = doc.querySelector('[data-agy-lite-direct-thread]');
    const host = doc.querySelector('[data-agy-lite-direct-host="scroll-child"]');
    assert.ok(host && thread);
    assert.equal(host.parentNode, scrollPane, 'thread host mounts inside upper scrollPane, not inside .surface-composer');
    assert.equal(surfaceComposer.querySelector('[data-agy-lite-direct-thread]'), null);
    assert.equal(greeting.getAttribute('data-agy-lite-ext-welcome-hidden'), 'true');
    assert.ok(thread.querySelector('[data-agy-lite-dc-streaming="true"]'));
    assert.ok(thread.textContent.includes('Partial live stream'));
    assert.ok(thread.textContent.includes('68.5 tok/s'));

    // First poll fails transiently; second poll completes & updates UI
    await new Promise((r) => setTimeout(r, 1350));
    assert.ok(pollAttempts >= 2);
    assert.ok(thread.textContent.includes('Workspace inspected!'));

    // Clear restores welcome greeting & unmounts thread
    thread.querySelector('[data-agy-lite-dc-new]').fire('click');
    assert.equal(doc.querySelector('[data-agy-lite-direct-thread]'), null);
    assert.equal(greeting.hasAttribute('data-agy-lite-ext-welcome-hidden'), false);
    un();
  });
});

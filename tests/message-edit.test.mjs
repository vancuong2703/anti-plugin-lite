import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceText, extractEditorText, readUserMessageProps, messageEditFeature } from '../renderer/features/message-edit.js';

test('replaceText replaces first text chunk and preserves mentions', () => {
  const items = [
    { chunk: { case: 'text', value: 'old 1' } },
    { chunk: { case: 'contextScope', value: { uri: 'file:///a' } } },
    { chunk: { case: 'text', value: 'old 2' } },
  ];
  const res = replaceText(items, 'new text');
  assert.deepEqual(res, [
    { chunk: { case: 'text', value: 'new text' } },
    { chunk: { case: 'contextScope', value: { uri: 'file:///a' } } },
  ]);
  assert.deepEqual(replaceText([{ chunk: { case: 'contextScope', value: {} } }], 'hello')[0].chunk.value, 'hello');
});

test('extractEditorText reads Lexical JSON paragraphs', () => {
  const editor = {
    getEditorState: () => ({
      toJSON: () => ({
        root: {
          children: [
            { children: [{ text: 'line 1' }] },
            { children: [{ text: 'line 2' }] },
          ],
        },
      }),
    }),
  };
  assert.equal(extractEditorText(editor, null), 'line 1\nline 2');
});

class FakeNode {
  constructor(tag) {
    this.nodeType = 1; this.tag = tag; this.attrs = new Map(); this.childNodes = []; this.parentNode = null;
    this.listeners = new Map(); this.className = '';
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { const s = this.parentNode?.childNodes ?? []; return s[s.indexOf(this) + 1] ?? null; }
  get textContent() { return this.childNodes.map((c) => c.textContent ?? '').join(''); }
  set textContent(v) { this.childNodes = v ? [{ nodeType: 3, textContent: String(v) }] : []; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  append(...cs) { for (const c of cs) { const n = typeof c === 'string' ? { nodeType: 3, textContent: c } : c; n.parentNode?.removeChild?.(n); n.parentNode = this; this.childNodes.push(n); } }
  removeChild(c) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; }
  insertBefore(c, ref) { c.parentNode?.removeChild?.(c); c.parentNode = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); }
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
  closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches?.(sel)) return e; return null; }
}

function makeEnv({ sendShouldFail = false } = {}) {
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

  const composerHome = new FakeNode('div');
  const inputBox = new FakeNode('div'); inputBox.setAttribute('data-testid', 'agent-input-box');
  const ce = new FakeNode('div'); ce.setAttribute('contenteditable', 'true');
  const sendBtn = new FakeNode('button'); sendBtn.setAttribute('data-testid', 'send-button');
  inputBox.append(ce, sendBtn);
  composerHome.append(inputBox);
  doc.body.append(composerHome);

  const reverts = [];
  const sends = [];
  let editorState = { toJSON: () => ({ root: { children: [{ children: [{ text: 'original draft' }] }] } }) };
  let media = [{ id: 'draft-m' }];
  const editor = {
    getEditorState: () => editorState,
    setEditorState: (s) => { editorState = s; },
  };
  const box = {
    lexicalRef: { current: editor },
    getMediaAttachments: () => media,
    setMediaAttachments: (m) => { media = m; },
  };
  const chatCtx = {
    inputBoxRef: { current: box },
    stepHandler: {
      isViewOnlyMode: () => false,
      revertToIndex: async (...a) => { reverts.push(a); },
    },
    sendMessage: async (p) => {
      sends.push(p);
      if (sendShouldFail) throw new Error('network failed');
    },
    restoreReviewComments: () => {},
  };

  const stepEl = new FakeNode('div'); stepEl.setAttribute('data-testid', 'user-input-step');
  const actions = new FakeNode('div'); actions.setAttribute('data-testid', 'user-message-actions');
  stepEl.append(actions);
  doc.body.append(stepEl);
  stepEl.__reactFiber$x = {
    tag: 5,
    memoizedProps: { cascadeId: 'c1', metadata: { stepIndex: 4 }, step: { items: [{ chunk: { case: 'text', value: 'hello old' } }], media: [] }, status: 1 },
    return: { tag: 10, memoizedProps: { value: chatCtx }, return: null },
  };

  const savedDoc = globalThis.document;
  globalThis.document = doc;
  const lexical = {
    HU: (m) => m?.stepIndex,
    LN: (items) => JSON.stringify({ root: { children: [{ children: [{ text: items[0]?.chunk?.value ?? '' }] }] } }),
    IJ: (_ed, json) => ({ toJSON: () => JSON.parse(json) }),
    I: { CortexStepStatus: { CLEARED: 5 } },
  };
  return {
    doc, stepEl, actions, inputBox, composerHome, ce, sendBtn, editor, box, reverts, sends, lexical,
    getEditorText: () => extractEditorText(editor, inputBox),
    getMedia: () => media,
    restore: () => { globalThis.document = savedDoc; },
  };
}

test('messageEditFeature: beginEdit moves composer, Esc cancels and restores draft, submit reverts conversationOnly and resends', async () => {
  const t = makeEnv();
  try {
    assert.equal(readUserMessageProps(t.stepEl).cascadeId, 'c1');
    const un = messageEditFeature.mount({
      ticker: { subscribe: () => () => {} },
      caps: { service: {}, store: { getState: () => ({ trajectorySummaries: { summaries: {} } }) }, lexical: t.lexical },
    });
    const editBtn = t.actions.querySelector('[data-agy-lite-edit-btn]');
    assert.ok(editBtn);

    // Begin edit -> composer moves inline, original text loaded
    editBtn.fire('click');
    await new Promise((r) => setImmediate(r));
    const host = t.stepEl.querySelector('[data-agy-lite-edit-host]');
    assert.ok(host);
    assert.equal(t.stepEl.hasAttribute('data-agy-editing-target'), true);
    assert.equal(t.inputBox.parentNode, host);
    assert.equal(t.getEditorText(), 'hello old');

    // Escape cancels and restores composer home + original draft
    host.fire('keydown', { key: 'Escape' });
    assert.equal(t.inputBox.parentNode, t.composerHome);
    assert.equal(t.stepEl.hasAttribute('data-agy-editing-target'), false);
    assert.equal(t.getEditorText(), 'original draft');
    assert.deepEqual(t.getMedia(), [{ id: 'draft-m' }]);

    // Re-open, edit text, click send -> revertToIndex(..., {conversationOnly:true}) then sendMessage resend:'edit'
    editBtn.fire('click');
    await new Promise((r) => setImmediate(r));
    const host2 = t.stepEl.querySelector('[data-agy-lite-edit-host]');
    t.editor.setEditorState({ toJSON: () => ({ root: { children: [{ children: [{ text: 'edited prompt' }] }] } }) });
    host2.fire('click', { target: t.sendBtn });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(t.reverts, [['c1', 3, { conversationOnly: true }]]);
    assert.equal(t.sends.length, 1);
    assert.equal(t.sends[0].resend, 'edit');
    assert.equal(t.sends[0].items[0].chunk.value, 'edited prompt');
    assert.equal(t.inputBox.parentNode, t.composerHome);

    un();
    assert.equal(t.actions.querySelector('[data-agy-lite-edit-btn]'), null);
  } finally { t.restore(); }
});

test('messageEditFeature: restores edited draft to bottom composer if send fails after revert', async () => {
  const t = makeEnv({ sendShouldFail: true });
  try {
    const un = messageEditFeature.mount({
      ticker: { subscribe: () => () => {} },
      caps: { service: {}, store: { getState: () => ({ trajectorySummaries: { summaries: {} } }) }, lexical: t.lexical },
    });
    t.actions.querySelector('[data-agy-lite-edit-btn]').fire('click');
    await new Promise((r) => setImmediate(r));
    const host = t.stepEl.querySelector('[data-agy-lite-edit-host]');
    t.editor.setEditorState({ toJSON: () => ({ root: { children: [{ children: [{ text: 'unsent edited text' }] }] } }) });
    host.fire('click', { target: t.sendBtn });
    await new Promise((r) => setImmediate(r));
    assert.equal(t.reverts.length, 1);
    assert.equal(t.inputBox.parentNode, t.composerHome);
    assert.equal(t.getEditorText(), 'unsent edited text');
    assert.ok(t.doc.body.querySelector('[data-agy-lite-edit-toast]'));
    un();
  } finally { t.restore(); }
});

test('messageEditFeature: cancels the edit on route change and when the step is removed (C1)', async () => {
  const t = makeEnv();
  const savedLoc = globalThis.location;
  try {
    // isConnected: walk up to the fake document body
    for (const n of [t.stepEl, t.composerHome, t.inputBox]) {
      Object.defineProperty(n, 'isConnected', { get() { for (let e = n; e; e = e.parentNode) if (e === t.doc.body) return true; return false; } });
    }
    globalThis.location = { pathname: '/c/aaa' };
    let tick = null;
    const un = messageEditFeature.mount({
      ticker: { subscribe: (fn) => { tick = fn; return () => {}; } },
      caps: { service: {}, store: { getState: () => ({ trajectorySummaries: { summaries: {} } }) }, lexical: t.lexical },
    });
    const open = async () => {
      t.actions.querySelector('[data-agy-lite-edit-btn]').fire('click');
      await new Promise((r) => setImmediate(r));
    };

    // Route change -> cancelled, composer back home, draft restored
    await open();
    assert.ok(t.stepEl.querySelector('[data-agy-lite-edit-host]'));
    globalThis.location = { pathname: '/c/bbb' };
    tick();
    assert.equal(t.stepEl.querySelector('[data-agy-lite-edit-host]'), null);
    assert.equal(t.inputBox.parentNode, t.composerHome);
    assert.equal(t.getEditorText(), 'original draft');

    // Step removed from DOM and composer home detached too -> no move into detached parent
    globalThis.location = { pathname: '/c/bbb' };
    await open();
    assert.equal(t.inputBox.parentNode.hasAttribute('data-agy-lite-edit-host'), true);
    t.doc.body.removeChild(t.composerHome);
    t.doc.body.removeChild(t.stepEl);
    tick();
    assert.equal(t.composerHome.childNodes.includes(t.inputBox), false);
    un();
  } finally { globalThis.location = savedLoc; t.restore(); }
});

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
    pill.fire('click');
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

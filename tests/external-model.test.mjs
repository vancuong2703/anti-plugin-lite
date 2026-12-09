import test from 'node:test';
import assert from 'node:assert/strict';
import { shortModelName, externalModelFeature } from '../renderer/features/external-model.js';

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

test('shortModelName formats provider::model refs cleanly', () => {
  assert.equal(shortModelName('prov_1::anthropic/claude-sonnet-4'), 'claude-sonnet-4');
  assert.equal(shortModelName('prov_2::gpt-4.1-mini'), 'gpt-4.1-mini');
  assert.equal(shortModelName(''), '');
});

test('externalModelFeature mounts pill before anchor, switches modes, intercepts direct send, and unmounts', async () => {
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

  const card = doc.createElement('div'); card.setAttribute('class', 'surface-composer-card');
  const row = doc.createElement('div'); row.setAttribute('class', 'flex-row');
  const trigger = doc.createElement('button'); trigger.setAttribute('data-testid', 'model-selector-trigger');
  const barAfter = doc.createElement('div'); barAfter.setAttribute('data-agy-lite-root', 'composer-bar');
  row.append(trigger, barAfter);
  const inputBox = doc.createElement('div'); inputBox.setAttribute('data-testid', 'agent-input-box');
  const ce = doc.createElement('div'); ce.setAttribute('contenteditable', 'true'); ce.textContent = 'Hello external model';
  const sendBtn = doc.createElement('button'); sendBtn.setAttribute('data-testid', 'send-button');
  inputBox.append(ce, sendBtn);
  card.append(row, inputBox);
  doc.body.append(card);

  const prevDoc = globalThis.document;
  const prevGcs = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = (n) => ({ display: n === row ? 'flex' : 'block' });

  let curSettings = {
    enabled: true,
    externalModels: true,
    externalMode: 'native',
    externalDefaultModel: '',
    externalSubagents: true,
    externalPermission: 'workspace-write',
  };
  const rpcCalls = [];
  const applied = [];

  try {
    const unmount = externalModelFeature.mount({
      settings: curSettings,
      caps: { store: null },
      ticker: { subscribe: () => () => {} },
      applySettings: (s) => applied.push(s),
      rpc: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'providers.list') {
          return { providers: [{ id: 'p1', name: 'DeepSeek', protocol: 'openai', models: ['deepseek-chat'] }] };
        }
        if (method === 'settings.set') {
          curSettings = { ...curSettings, ...params.patch };
          return curSettings;
        }
        if (method === 'external.run') {
          return {
            ok: true,
            sessionId: 'ext_1',
            status: 'completed',
            messages: [
              { role: 'user', content: params.prompt },
              { role: 'assistant', content: 'External reply OK' },
            ],
            usage: { input: 10, output: 5, total: 15 },
          };
        }
        return { ok: true };
      },
    });

    const pill = doc.querySelector('[data-agy-lite-external-pill]');
    assert.ok(pill);
    // Pill is placed right before trigger, leaving trigger.nextSibling (composer-bar) untouched!
    assert.equal(pill.nextSibling, trigger);
    assert.equal(trigger.nextSibling, barAfter);

    // Open popover and pick model -> switches to direct mode
    pill.fire('click');
    await new Promise((r) => setTimeout(r, 10));
    const modelBtn = doc.querySelector('[data-agy-lite-ext-model="p1::deepseek-chat"]');
    assert.ok(modelBtn);
    modelBtn.fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(curSettings.externalMode, 'direct');
    assert.equal(curSettings.externalDefaultModel, 'p1::deepseek-chat');
    assert.equal(pill.getAttribute('data-mode'), 'direct');

    // Pressing Enter in native composer intercepts and opens Direct Chat drawer (0 Agy quota!)
    const ev = doc.fire('keydown', { key: 'Enter', target: ce });
    assert.equal(ev.defaultPrevented, true);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(rpcCalls.some(([m, p]) => m === 'external.run' && p.prompt === 'Hello external model'));
    const drawer = doc.querySelector('[data-agy-lite-direct-chat]');
    assert.ok(drawer);
    assert.ok(drawer.textContent.includes('External reply OK'));

    unmount();
    assert.equal(doc.querySelector('[data-agy-lite-external-pill]'), null);
    assert.equal(doc.querySelector('[data-agy-lite-direct-chat]'), null);

    // English mode renders popover completely in English (no Vietnamese leakage)
    const unEn = externalModelFeature.mount({
      settings: { enabled: true, language: 'en', externalModels: true, externalMode: 'native', externalDefaultModel: '' },
      caps: { store: null },
      ticker: { subscribe: () => () => {} },
      rpc: async () => ({ providers: [] }),
    });
    doc.querySelector('[data-agy-lite-external-pill]').fire('click');
    await new Promise((r) => setTimeout(r, 10));
    const popEn = doc.querySelector('[data-agy-lite-external-popover]');
    assert.ok(popEn);
    assert.match(popEn.textContent, /External API Models/);
    assert.match(popEn.textContent, /Open Direct Chat/);
    assert.match(popEn.textContent, /Manage API Keys/);
    assert.equal(/Quản lý|ngoài/.test(popEn.textContent), false);
    assert.equal(popEn.querySelector('input'), null, 'no dead search box when 0 models exist');
    assert.ok(popEn.querySelector('[data-agy-lite-open-direct-chat]').className.includes('agy-overlay-item'));
    assert.ok(popEn.querySelector('[data-agy-lite-manage-providers]').className.includes('agy-overlay-item'));
    unEn();
  } finally {
    globalThis.document = prevDoc;
    globalThis.getComputedStyle = prevGcs;
  }
});

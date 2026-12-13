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
    // Compact icon-only Key toggle button placed right before trigger, leaving trigger.nextSibling untouched!
    assert.equal(pill.textContent, '');
    assert.equal(pill.nextSibling, trigger);
    assert.equal(trigger.nextSibling, barAfter);
    assert.equal(pill.getAttribute('data-enabled'), 'true');

    await new Promise((r) => setTimeout(r, 10));
    // Left-click toggles External API OFF -> ON
    pill.fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(curSettings.externalInNativeMenu, false);
    assert.equal(curSettings.externalMode, 'native');
    assert.equal(pill.getAttribute('data-enabled'), 'false');

    pill.fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(curSettings.externalInNativeMenu, true);
    assert.equal(pill.getAttribute('data-enabled'), 'true');

    // Right-click opens compact quick-actions popover (no model list/search) -> switch to direct mode
    pill.fire('contextmenu');
    await new Promise((r) => setTimeout(r, 10));
    const pop = doc.querySelector('[data-agy-lite-external-popover]');
    assert.ok(pop);
    assert.equal(pop.querySelector('input'), null, 'no model search inside compact key popover');
    curSettings.externalDefaultModel = 'p1::deepseek-chat';
    pop.querySelector('[data-agy-lite-ext-mode="direct"]').fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(curSettings.externalMode, 'direct');
    assert.equal(pill.getAttribute('data-mode'), 'direct');
    // Selected Direct external model takes over the primary model slot cleanly (never hides trigger!)
    const faceEl = trigger.querySelector('[data-agy-lite-ext-face="p1::deepseek-chat"]');
    assert.ok(faceEl, 'Direct external model mounts inside primary trigger face');
    assert.match(faceEl.textContent, /deepseek-chat/);
    assert.equal(trigger.getAttribute('data-agy-lite-ext-active'), 'p1::deepseek-chat');
    assert.equal(trigger.hasAttribute('data-agy-lite-ext-hidden'), false);

    // Pressing Enter in native composer intercepts and renders INLINE inside the main chat view (no corner popup!)
    doc.fire('click', { target: doc.body }); // close popover first
    const ev = doc.fire('keydown', { key: 'Enter', target: ce });
    assert.equal(ev.defaultPrevented, true);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(rpcCalls.some(([m, p]) => m === 'external.run' && p.prompt === 'Hello external model'));
    assert.equal(doc.querySelector('[data-agy-lite-direct-chat]'), null, 'no separate floating chat popup');
    const thread = doc.querySelector('[data-agy-lite-direct-thread]');
    assert.ok(thread, 'Direct chat renders inline inside main chat area');
    assert.ok(thread.textContent.includes('External reply OK'));

    unmount();
    assert.equal(doc.querySelector('[data-agy-lite-external-pill]'), null);
    assert.equal(doc.querySelector('[data-agy-lite-direct-thread]'), null);
    assert.equal(trigger.hasAttribute('data-agy-lite-ext-active'), false);

    // English mode renders right-click quick-actions popover completely in English (no Vietnamese leakage)
    const unEn = externalModelFeature.mount({
      settings: { enabled: true, language: 'en', externalModels: true, externalMode: 'native', externalDefaultModel: '' },
      caps: { store: null },
      ticker: { subscribe: () => () => {} },
      rpc: async () => ({ providers: [] }),
    });
    doc.querySelector('[data-agy-lite-external-pill]').fire('contextmenu');
    await new Promise((r) => setTimeout(r, 10));
    const popEn = doc.querySelector('[data-agy-lite-external-popover]');
    assert.ok(popEn);
    assert.match(popEn.textContent, /External API/);
    assert.match(popEn.textContent, /Open Direct Chat/);
    assert.match(popEn.textContent, /Manage API Keys/);
    assert.equal(/Quản lý|ngoài/.test(popEn.textContent), false);
    assert.equal(popEn.querySelector('input'), null);
    assert.ok(popEn.querySelector('[data-agy-lite-open-direct-chat]').className.includes('agy-overlay-item'));
    assert.ok(popEn.querySelector('[data-agy-lite-manage-providers]').className.includes('agy-overlay-item'));
    unEn();
  } finally {
    globalThis.document = prevDoc;
    globalThis.getComputedStyle = prevGcs;
  }
});

test('externalModelFeature injects external models into native Composer & Orchestrator menus when externalInNativeMenu is enabled', async () => {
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

  const observers = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() {}
    disconnect() {}
    emit(nodes) { this.cb([{ addedNodes: nodes }]); }
  }

  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  const prevGcs = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = () => ({ display: 'flex' });
  globalThis.MutationObserver = FakeMutationObserver;

  let curSettings = {
    enabled: true,
    externalModels: true,
    externalInNativeMenu: true,
    externalMode: 'native',
    externalDefaultModel: '',
    externalSubagents: true,
  };

  try {
    const unmount = externalModelFeature.mount({
      settings: curSettings,
      caps: { store: null },
      ticker: { subscribe: () => () => {} },
      applySettings: (s) => { curSettings = s; },
      rpc: {
        call: async (m, p) => {
          if (m === 'providers.list') {
            return { providers: [{ id: 'p1', name: 'Colab', protocol: 'openai', brand: 'qwen', models: ['qwen4'], modelMeta: { qwen4: { contextWindow: 131072 } } }] };
          }
          if (m === 'settings.set') {
            curSettings = { ...curSettings, ...p.patch };
            return curSettings;
          }
          return { ok: true };
        },
      },
    });
    await new Promise((r) => setImmediate(r));

    // Simulate Antigravity native Composer Model Menu opening
    const menu = doc.createElement('div');
    menu.setAttribute('role', 'menu');
    const m1 = doc.createElement('button'); m1.setAttribute('role', 'menuitem'); m1.textContent = 'Gemini 4 Neon Medium';
    const m2 = doc.createElement('button'); m2.setAttribute('role', 'menuitem'); m2.textContent = 'Claude Opus 5.5 Medium';
    const sep = doc.createElement('div'); sep.setAttribute('role', 'separator');
    const usage = doc.createElement('button'); usage.setAttribute('role', 'menuitem'); usage.textContent = 'View Usage';
    menu.append(m1, m2, sep, usage);
    doc.body.append(menu);
    observers.at(-1).emit([menu]);

    const injected = menu.querySelector('[data-agy-lite-native-ext-item="p1::qwen4"]');
    assert.ok(injected, 'external model injected into native composer menu');
    assert.equal(injected.getAttribute('data-agy-lite-native-ext-mode'), 'direct');
    assert.match(injected.textContent, /qwen4/);
    assert.match(injected.textContent, /128K/);
    assert.ok(injected.querySelector('[data-agy-lite-brand="qwen"]'));
    assert.ok(injected.querySelector('[data-agy-lite-ext-effort-label]'), 'shows remembered effort label like native model rows');

    // Click right chevron > on external row -> opens click-sticky vertical Thinking effort list!
    const chevron = menu.querySelector('[data-agy-lite-ext-think-chevron="p1::qwen4"]');
    assert.ok(chevron, 'external model row has > chevron matching native rows');
    chevron.fire('click');
    const thinkPop = doc.querySelector('[data-agy-lite-thinking-popover]');
    assert.ok(thinkPop, 'clicking > opens vertical Thinking effort popover');
    assert.equal(thinkPop.querySelectorAll('[data-agy-lite-think-stop]').length, 4);
    thinkPop.querySelector('[data-agy-lite-think-stop="high"]').fire('click');
    await new Promise((r) => setImmediate(r));
    assert.equal(injected.querySelector('[data-agy-lite-ext-effort-label]').getAttribute('data-agy-lite-ext-effort-label'), 'high');

    // Click injected model -> switches to direct mode & applies remembered thinking level
    injected.fire('click');
    await new Promise((r) => setImmediate(r));
    assert.equal(curSettings.externalMode, 'direct');
    assert.equal(curSettings.externalDefaultModel, 'p1::qwen4');
    assert.equal(curSettings.externalThinkingLevel, 'high');

    // A Settings dropdown is not a model menu and must not change Direct mode.
    const language = doc.createElement('div');
    language.setAttribute('role', 'listbox');
    language.setAttribute('data-agy-lite-select-popup', 'language');
    const english = doc.createElement('div');
    english.setAttribute('role', 'option');
    english.textContent = 'English';
    language.append(english);
    doc.body.append(language);
    doc.fire('click', { target: english });
    await new Promise((r) => setImmediate(r));
    assert.equal(curSettings.externalMode, 'direct');

    // Click submenu leaf item (e.g. "Medium" inside Gemini Hydrogen tier submenu) -> switches back to native & removes external face!
    const subMenu = doc.createElement('div');
    subMenu.setAttribute('role', 'menu');
    subMenu.setAttribute('id', 'native-model-tier-menu');
    m1.setAttribute('aria-haspopup', 'menu');
    m1.setAttribute('aria-controls', 'native-model-tier-menu');
    const tierLeaf = doc.createElement('div');
    tierLeaf.setAttribute('role', 'menuitem');
    tierLeaf.textContent = 'Medium';
    subMenu.append(tierLeaf);
    doc.body.append(subMenu);
    doc.fire('click', { target: tierLeaf });
    await new Promise((r) => setImmediate(r));
    assert.equal(curSettings.externalMode, 'native');

    // Simulate Settings Executor dropdown opening -> injects in orchestrator mode
    const dialog = doc.createElement('div'); dialog.setAttribute('role', 'dialog');
    const execMenu = doc.createElement('div'); execMenu.setAttribute('role', 'menu');
    const e1 = doc.createElement('button'); e1.setAttribute('role', 'menuitem'); e1.textContent = 'Gemini 4 Neon Medium';
    const e2 = doc.createElement('button'); e2.setAttribute('role', 'menuitem'); e2.textContent = 'Claude Sonnet 5.5 Medium';
    execMenu.append(e1, e2);
    dialog.append(execMenu);
    doc.body.append(dialog);
    observers.at(-1).emit([execMenu]);

    const execInjected = execMenu.querySelector('[data-agy-lite-native-ext-item="p1::qwen4"]');
    assert.ok(execInjected);
    assert.equal(execInjected.getAttribute('data-agy-lite-native-ext-mode'), 'orchestrator');
    execInjected.fire('click');
    await new Promise((r) => setImmediate(r));
    assert.equal(curSettings.externalMode, 'orchestrator');

    // Live Antigravity 2.39 nested single-wrapper (xPd) menu: External API MUST land AFTER Claude Sonnet 5.5 and BEFORE View Usage (never above "Model")
    const nestedMenu = doc.createElement('div'); nestedMenu.setAttribute('role', 'menu');
    const wrapper = doc.createElement('div');
    const title = doc.createElement('div'); title.textContent = 'Model';
    const n1 = doc.createElement('div'); n1.setAttribute('role', 'menuitem'); n1.textContent = 'Gemini 4 Neon Medium';
    const n2 = doc.createElement('div'); n2.setAttribute('role', 'menuitem'); n2.textContent = 'Claude Sonnet 5.5 Medium';
    const nSep = doc.createElement('div'); nSep.setAttribute('class', 'h-px bg-border my-1');
    const nUsage = doc.createElement('div'); nUsage.setAttribute('role', 'menuitem');
    const nUsageSpan = doc.createElement('span'); nUsageSpan.textContent = 'View Usage';
    nUsage.append(nUsageSpan);
    wrapper.append(title, n1, n2, nSep, nUsage);
    nestedMenu.append(wrapper);
    doc.body.append(nestedMenu);
    observers.at(-1).emit([nestedMenu]);

    const extSec = wrapper.querySelector('[data-agy-lite-native-ext-section="direct"]');
    assert.ok(extSec, 'External API section inserted inside nested wrapper');
    assert.equal(extSec.parentNode, wrapper);
    const kids = wrapper.childNodes;
    assert.ok(kids.indexOf(title) < kids.indexOf(n2), 'Model header before Claude Sonnet 5.5');
    assert.ok(kids.indexOf(n2) < kids.indexOf(extSec), 'External API placed AFTER Claude Sonnet 5.5');
    assert.ok(kids.indexOf(extSec) < kids.indexOf(nUsage), 'External API placed BEFORE View Usage');

    unmount();
  } finally {
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
    globalThis.getComputedStyle = prevGcs;
  }
});

test('externalModelFeature filters out disabled providers from native Model menu', async () => {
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
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  const prevGcs = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = () => ({ display: 'flex' });
  const observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() {}
    disconnect() {}
    emit(added) { this.cb([{ addedNodes: added }]); }
  }
  globalThis.MutationObserver = FakeMO;

  try {
    const trigger = doc.createElement('button'); trigger.setAttribute('data-testid', 'model-selector-trigger');
    const card = doc.createElement('div'); card.setAttribute('class', 'surface-composer-card');
    const row = doc.createElement('div');
    row.append(trigger); card.append(row); doc.body.append(card);

    const unmount = externalModelFeature.mount({
      settings: { enabled: true, externalModels: true, externalInNativeMenu: true, externalMode: 'native', externalDefaultModel: 'p2::active-model' },
      caps: {},
      ticker: { subscribe: () => () => {} },
      rpc: async (method) => {
        if (method === 'providers.list') {
          return {
            providers: [
              { id: 'p1', name: 'Old Off', protocol: 'openai', enabled: false, models: ['off-model'] },
              { id: 'p2', name: 'Live On', protocol: 'openai', enabled: true, models: ['active-model'] },
            ],
          };
        }
        return { ok: true };
      },
    });
    await new Promise((r) => setImmediate(r));

    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const g = doc.createElement('button'); g.setAttribute('role', 'menuitem'); g.textContent = 'Gemini 4 Neon Medium';
    const c = doc.createElement('button'); c.setAttribute('role', 'menuitem'); c.textContent = 'Claude Sonnet 5.5 Medium';
    const v = doc.createElement('button'); v.setAttribute('role', 'menuitem'); v.textContent = 'View Usage';
    menu.append(g, c, v);
    doc.body.append(menu);
    observers.at(-1).emit([menu]);

    assert.equal(menu.querySelector('[data-agy-lite-native-ext-item="p1::off-model"]'), null, 'disabled provider hidden');
    assert.ok(menu.querySelector('[data-agy-lite-native-ext-item="p2::active-model"]'), 'enabled provider shown');

    unmount();
  } finally {
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
    globalThis.getComputedStyle = prevGcs;
  }
});

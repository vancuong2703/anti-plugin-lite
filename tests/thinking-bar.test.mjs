import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupNativeVariants,
  findViewUsageAnchor,
  thinkingBarFeature,
} from '../renderer/features/thinking-bar.js';
import { clearThinkingMemory, getThinkingMemory } from '../renderer/core/thinking-memory.js';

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
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get nextSibling() { const s = this.parentNode?.childNodes ?? []; return s[s.indexOf(this) + 1] ?? null; }
  get previousSibling() { const s = this.parentNode?.childNodes ?? []; return s[s.indexOf(this) - 1] ?? null; }
  get textContent() { return this.childNodes.map((c) => c.textContent ?? '').join(''); }
  set textContent(v) { this.childNodes = v ? [{ nodeType: 3, textContent: String(v) }] : []; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  append(...cs) {
    for (const c of cs) {
      if (!c) continue;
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
    const e = { target: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const f of [...(this.listeners.get(n) ?? [])]) f(e);
  }
  all() { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); }
  matches(sel) {
    return sel.split(',').some((part) => {
      const tokens = part.trim().split(/\s+/);
      const last = tokens[tokens.length - 1];
      const matchOne = (node, tok) => {
        const tagMatch = tok.match(/^([a-zA-Z0-9-]+)/);
        if (tagMatch && node.tag.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
        const cls = [...tok.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        const attrs = [...tok.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
        if (cls.some((c) => !String(node.className || '').split(/\s+/).includes(c))) return false;
        return attrs.every(([, k, v]) => (v === undefined ? node.hasAttribute(k) : node.getAttribute(k) === v));
      };
      if (!matchOne(this, last)) return false;
      if (tokens.length === 1) return true;
      for (let p = this.parentNode; p; p = p.parentNode) if (p.nodeType === 1 && matchOne(p, tokens[0])) return true;
      return false;
    });
  }
  querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

const SAMPLE_OPTIONS = [
  { label: 'Gemini 4 Neon (Low)', value: 1534 },
  { label: 'Gemini 4 Neon (Medium)', value: 1533 },
  { label: 'Gemini 4 Neon (High)', value: 1532 },
  { label: 'Gemini 4 Neon (XHigh)', value: 1535 },
  { label: 'Gemini 4 Carbon (Low)', value: 1438 },
  { label: 'Gemini 4 Carbon (Medium)', value: 1437 },
  { label: 'Gemini 4 Carbon (High)', value: 1427 },
  { label: 'Claude Opus 5.5 (Low)', value: 1400 },
  { label: 'Claude Opus 5.5 (Medium)', value: 1401 },
  { label: 'Claude Opus 5.5 (High)', value: 1402 },
  { label: 'Orchestrator (Neon)', value: 1537 },
];

test('groupNativeVariants detects 4 stops for Neon, 3 stops for Carbon/Claude, and null for Orchestrator', () => {
  const neon = groupNativeVariants(SAMPLE_OPTIONS, SAMPLE_OPTIONS[1], 'vi');
  assert.equal(neon.stops.length, 4);
  assert.deepEqual(neon.stops.map((s) => s.id), ['low', 'medium', 'high', 'xhigh']);
  assert.equal(neon.activeIndex, 1);

  const carbon = groupNativeVariants(SAMPLE_OPTIONS, SAMPLE_OPTIONS[5], 'vi');
  assert.equal(carbon.stops.length, 3);
  assert.deepEqual(carbon.stops.map((s) => s.id), ['low', 'medium', 'high']);

  const claude = groupNativeVariants(SAMPLE_OPTIONS, SAMPLE_OPTIONS[8], 'en');
  assert.equal(claude.stops.length, 3);

  assert.equal(groupNativeVariants(SAMPLE_OPTIONS, SAMPLE_OPTIONS[10], 'vi'), null);
});

test('thinkingBarFeature renders click-sticky vertical list slot (hidden for Orchestrator), remembers effort per model, and auto-restores on switch', async () => {
  clearThinkingMemory();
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
  const composerBar = doc.createElement('span'); composerBar.setAttribute('data-agy-lite-root', 'composer-bar');
  row.append(trigger, composerBar);
  card.append(row);
  doc.body.append(card);

  let selectedModel = SAMPLE_OPTIONS[1]; // Neon Medium
  const nativeSelections = [];
  trigger['__reactFiber$test'] = {
    memoizedProps: {
      get selectedModel() { return selectedModel; },
      modelOptions: SAMPLE_OPTIONS,
      setSelectedModel: (opt) => { selectedModel = opt; nativeSelections.push(opt); },
    },
    return: null,
  };

  const prevDoc = globalThis.document;
  const prevGcs = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = (n) => ({ display: n === row ? 'flex' : 'block' });

  let settings = { enabled: true, thinkingBar: true, externalModels: true, externalMode: 'native', externalDefaultModel: '', externalThinkingLevel: '' };
  let onSettingsCb = null;
  let tickCb = null;
  const rpcCalls = [];

  try {
    const unmount = thinkingBarFeature.mount({
      settings,
      ticker: { subscribe: (fn) => { tickCb = fn; return () => {}; } },
      onSettings: (fn) => { onSettingsCb = fn; },
      applySettings: (s) => { settings = s; },
      rpc: {
        call: async (m, p) => {
          rpcCalls.push([m, p]);
          if (m === 'providers.list') {
            return { providers: [{ id: 'p1', name: 'Colab', protocol: 'openai', models: ['qwen4'], contextWindow: 524288 }] };
          }
          if (m === 'settings.set') {
            settings = { ...settings, ...p.patch };
            return settings;
          }
          return { ok: true };
        },
      },
    });

    await new Promise((r) => setImmediate(r));
    // Old colorful bar is completely removed
    assert.equal(doc.querySelector('[data-agy-lite-thinking-panel]'), null);

    // Adjacent Thinking slot sits right after trigger, before composerBar
    const slot = doc.querySelector('[data-agy-lite-thinking-trigger]');
    assert.ok(slot);
    assert.equal(trigger.nextSibling, slot);
    assert.equal(slot.nextSibling, composerBar);

    // Click slot -> opens click-sticky vertical Thinking effort popover (4 options for Neon)
    slot.fire('click');
    const pop = doc.querySelector('[data-agy-lite-thinking-popover]');
    assert.ok(pop);
    assert.equal(pop.querySelectorAll('[data-agy-lite-think-stop]').length, 4);
    assert.equal(pop.querySelector('[data-agy-lite-think-stop="medium"]').getAttribute('aria-checked'), 'true');

    // Click XHigh -> switches native model, saves to memory, closes popover
    pop.querySelector('[data-agy-lite-think-stop="xhigh"]').fire('click');
    assert.equal(nativeSelections.at(-1)?.value, 1535);
    assert.equal(getThinkingMemory('Gemini 4 Neon'), 'xhigh');
    assert.equal(doc.querySelector('[data-agy-lite-thinking-popover]'), null);

    // Switch to Orchestrator -> adjacent Thinking slot MUST hide!
    selectedModel = SAMPLE_OPTIONS[10]; // Orchestrator (Neon)
    tickCb();
    assert.equal(doc.querySelector('[data-agy-lite-thinking-trigger]'), null);

    // Switch back to Gemini 4 Neon (Antigravity resets to Medium!) -> auto-restores remembered XHigh!
    selectedModel = SAMPLE_OPTIONS[1]; // Neon Medium (simulated native reset)
    tickCb();
    assert.equal(nativeSelections.at(-1)?.value, 1535);
    assert.equal(selectedModel.value, 1535);
    assert.ok(doc.querySelector('[data-agy-lite-thinking-trigger]'));

    // Switch to Carbon Medium -> 3 stops; pick High -> remembered
    selectedModel = SAMPLE_OPTIONS[5];
    tickCb();
    const slot2 = doc.querySelector('[data-agy-lite-thinking-trigger]');
    slot2.fire('click');
    const popCarbon = doc.querySelector('[data-agy-lite-thinking-popover]');
    assert.equal(popCarbon.querySelectorAll('[data-agy-lite-think-stop]').length, 3);
    popCarbon.querySelector('[data-agy-lite-think-stop="high"]').fire('click');
    assert.equal(getThinkingMemory('Gemini 4 Carbon'), 'high');

    // Switch to Direct External API mode (qwen4) -> slot shows clean effort label (no duplicate model name) + 4 stops
    settings = { ...settings, externalMode: 'direct', externalDefaultModel: 'p1::qwen4', externalThinkingLevel: 'medium' };
    onSettingsCb(settings);
    const slotExt = doc.querySelector('[data-agy-lite-thinking-trigger]');
    assert.ok(slotExt);
    assert.doesNotMatch(slotExt.textContent, /qwen4/, 'model name lives in primary slot, not duplicated in thinking slot');
    assert.match(slotExt.textContent, /Trung bình/);
    slotExt.fire('click');
    const popExt = doc.querySelector('[data-agy-lite-thinking-popover]');
    assert.equal(popExt.querySelectorAll('[data-agy-lite-think-stop]').length, 4);
    popExt.querySelector('[data-agy-lite-think-stop="high"]').fire('click');
    await new Promise((r) => setImmediate(r));
    assert.equal(getThinkingMemory('p1::qwen4'), 'high');
    assert.ok(rpcCalls.some(([m, p]) => m === 'settings.set' && p.patch?.externalThinkingLevel === 'high'));

    // Verify findViewUsageAnchor still locates nested wrapper before View Usage
    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const wrap = doc.createElement('div');
    const r1 = doc.createElement('div'); r1.textContent = 'Gemini 4 Neon Medium';
    const sep = doc.createElement('div'); sep.setAttribute('class', 'h-px bg-border my-1');
    const usage = doc.createElement('div'); usage.textContent = 'View Usage';
    wrap.append(r1, sep, usage);
    menu.append(wrap);
    const anchor = findViewUsageAnchor(menu);
    assert.equal(anchor.parent, wrap);
    assert.equal(anchor.before, sep);

    unmount();
    assert.equal(doc.querySelector('[data-agy-lite-thinking-trigger]'), null);
  } finally {
    globalThis.document = prevDoc;
    globalThis.getComputedStyle = prevGcs;
    clearThinkingMemory();
  }
});

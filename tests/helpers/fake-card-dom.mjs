// Minimal DOM fake for the approval card (lib/approval-card.mjs). Text can only be set through
// textContent: touching innerHTML/outerHTML/insertAdjacentHTML throws, so a test fails loudly.
// Mutations are recorded per MutationObserver (childList / attributes / characterData, with subtree).
export class FakeNode {
  constructor(doc, tagName) {
    this.ownerDocument = doc;
    this.tagName = String(tagName).toUpperCase();
    this.localName = String(tagName).toLowerCase();
    this.childNodes = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.listeners = {};
    this._text = '';
    this.open = false;
    this.shadow = null;
    this.focused = false;
    this.style = {};
    this.computed = null; // override getComputedStyle result
  }
  get children() { return this.childNodes; }
  get isConnected() {
    let n = this;
    while (n) { if (n === this.ownerDocument.documentElement) return true; n = n.parentNode || n.host || null; }
    return false;
  }
  _mut(type) { this.ownerDocument.notify(this, type); }
  get textContent() { return this._text + this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.childNodes = []; this._mut('childList'); this._mut('characterData'); }
  set innerHTML(_v) { throw new Error('innerHTML is forbidden'); }
  get innerHTML() { throw new Error('innerHTML is forbidden'); }
  set outerHTML(_v) { throw new Error('outerHTML is forbidden'); }
  insertAdjacentHTML() { throw new Error('insertAdjacentHTML is forbidden'); }
  get className() { return this.attrs.get('class') || ''; }
  set className(v) { this.attrs.set('class', String(v)); this._mut('attributes'); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); this._mut('attributes'); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); this._mut('attributes'); }
  hasAttribute(k) { return this.attrs.has(k); }
  appendChild(c) {
    if (c.parentNode) c.parentNode._detach(c);
    c.parentNode = this; this.childNodes.push(c);
    this._mut('childList');
    return c;
  }
  append(...cs) { for (const c of cs) this.appendChild(c); }
  _detach(c) {
    this.childNodes = this.childNodes.filter((x) => x !== c);
    c.parentNode = null;
    this._mut('childList');
  }
  remove() { if (this.parentNode) this.parentNode._detach(this); }
  attachShadow(init) {
    if (this.ownerDocument.attachShadowThrows) throw new Error('NotSupportedError');
    if (this.shadow) throw new Error('already has a shadow root');
    const root = new FakeNode(this.ownerDocument, '#shadow-root');
    root.mode = init?.mode; root.host = this;
    this.shadow = root; this.shadowMode = init?.mode;
    return root;
  }
  get shadowRoot() { return this.shadowMode === 'open' ? this.shadow : null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatch(type, ev = {}) {
    const e = { type, isTrusted: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ev };
    for (const fn of [...(this.listeners[type] || [])]) fn(e);
    if (this.parentNode && this.parentNode.tagName !== '#SHADOW-ROOT' && type === 'keydown') this.parentNode.dispatch(type, e);
    return e;
  }
  showModal() {
    if (!this.isConnected) throw new Error('InvalidStateError: not connected');
    this.open = true; this.attrs.set('open', ''); this._mut('attributes'); this.ownerDocument.modalCalls++;
  }
  close() { if (this.open) { this.open = false; this.attrs.delete('open'); this._mut('attributes'); } }
  focus() { this.focused = true; this.ownerDocument.activeElement = this; }
  all() { return this.childNodes.flatMap((c) => [c, ...c.all()]); }
  find(pred) { return this.all().find(pred) || null; }
}
export class FakeDivElement extends FakeNode {}

export class FakeMutationObserver {
  constructor(doc, cb) { this.doc = doc; this.cb = cb; this.targets = []; this.records = []; doc.observers.push(this); }
  observe(target, opts) { this.targets.push({ target, opts }); }
  disconnect() { this.targets = []; this.records = []; this.doc.pendingMutations.delete(this); }
  takeRecords() { const r = this.records; this.records = []; this.doc.pendingMutations.delete(this); return r; }
  _notify(node, type) {
    for (const { target, opts } of this.targets) {
      if (!opts?.[type]) continue;
      let hit = node === target;
      if (!hit && opts.subtree) { for (let n = node.parentNode; n; n = n.parentNode) if (n === target) { hit = true; break; } }
      if (hit) { this.records.push({ type, target: node }); this.doc.pendingMutations.add(this); return; }
    }
  }
  flush() { const r = this.takeRecords(); if (r.length) this.cb(r, this); }
}

export class FakeIntersectionObserver {
  constructor(cb, opts) {
    this.cb = cb; this.opts = opts; this.targets = [];
    this.trackVisibility = FakeIntersectionObserver.v2 ? opts?.trackVisibility === true : undefined;
    FakeIntersectionObserver.last = this;
  }
  observe(t) { this.targets.push(t); }
  disconnect() { this.targets = []; }
  emit(target, isVisible) { this.cb([{ target, isVisible }], this); }
}
FakeIntersectionObserver.v2 = true;

export function createFakeCardDom() {
  const doc = {
    observers: [], pendingMutations: new Set(), modalCalls: 0, listeners: {}, activeElement: null,
    visibilityState: 'visible',
    topLayer: [], // light-DOM elements the page put in the top layer
    unsupportedPseudos: [],
    hitOverride: undefined,
    attachShadowThrows: false,
  };
  doc.notify = (node, type) => { for (const mo of doc.observers) mo._notify(node, type); };
  doc.documentElement = new FakeNode(doc, 'html');
  doc.body = new FakeNode(doc, 'body');
  doc.documentElement.appendChild(doc.body);
  doc.createElement = (tag) => (String(tag).toLowerCase() === 'div' ? new FakeDivElement(doc, tag) : new FakeNode(doc, tag));
  doc.addEventListener = (type, fn) => { (doc.listeners[type] ||= []).push(fn); };
  doc.removeEventListener = (type, fn) => { doc.listeners[type] = (doc.listeners[type] || []).filter((f) => f !== fn); };
  doc.dispatch = (type, ev = {}) => { for (const fn of [...(doc.listeners[type] || [])]) fn({ type, isTrusted: true, ...ev }); };
  doc.host = () => doc.documentElement.childNodes.find((n) => n.shadow) || null;
  // Hit testing: by default every point lands on the card host (retargeted from the shadow tree).
  doc.elementFromPoint = () => (doc.hitOverride !== undefined ? doc.hitOverride : doc.host());
  doc.querySelectorAll = (sel) => {
    if (doc.unsupportedPseudos.includes(sel) || /,/.test(sel) && doc.unsupportedPseudos.some((p) => sel.includes(p))) throw new SyntaxError(sel);
    return /:modal|:popover-open|:fullscreen/.test(sel) ? doc.topLayer.filter((n) => !n.layer || n.layer === sel) : [];
  };
  doc.flushMutations = () => { const list = [...doc.pendingMutations]; for (const mo of list) mo.flush(); };

  let t = 1000;
  const reports = [];
  const intervals = [];
  const env = {
    document: doc,
    getComputedStyle: (el) => el.computed || { display: 'block', visibility: 'visible', opacity: '1' },
    MutationObserver: class extends FakeMutationObserver { constructor(cb) { super(doc, cb); } },
    HTMLDivElement: FakeDivElement,
    now: () => t,
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: (id) => { intervals[id - 1] = null; },
    report: (choice) => { reports.push(choice); },
    registry: new Map(),
  };
  return {
    doc, env, reports,
    advance(ms) { t += ms; },
    tick() { for (const fn of intervals) fn?.(); },
    dialog() { return doc.host()?.shadow?.find((n) => n.localName === 'dialog') || null; },
    buttons() { return doc.host()?.shadow?.all().filter((n) => n.localName === 'button') || []; },
    button(choice) { return this.buttons().find((b) => b.getAttribute('data-choice') === choice) || null; },
    style() { return doc.host()?.shadow?.all().find((n) => n.localName === 'style')?._text ?? null; },
    // A real mouse click: pointerdown then click, both trusted, at (10, 10).
    click(choice, ev = {}) {
      const b = this.button(choice);
      if (ev.isTrusted !== false && !ev.noDown) b.dispatch('pointerdown', { clientX: 10, clientY: 10, isTrusted: ev.isTrusted ?? true });
      return b.dispatch('click', { detail: 1, clientX: 10, clientY: 10, ...ev });
    },
  };
}

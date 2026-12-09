// Minimal DOM fake for the approval card (lib/approval-card.mjs). Text can only be set through
// textContent: touching innerHTML/outerHTML/insertAdjacentHTML throws, so a test fails loudly.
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
  get textContent() { return this._text + this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.childNodes = []; }
  set innerHTML(_v) { throw new Error('innerHTML is forbidden'); }
  get innerHTML() { throw new Error('innerHTML is forbidden'); }
  set outerHTML(_v) { throw new Error('outerHTML is forbidden'); }
  insertAdjacentHTML() { throw new Error('insertAdjacentHTML is forbidden'); }
  get className() { return this.attrs.get('class') || ''; }
  set className(v) { this.attrs.set('class', String(v)); }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    for (const mo of this.ownerDocument.observers) mo._notify(this, 'attributes');
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); for (const mo of this.ownerDocument.observers) mo._notify(this, 'attributes'); }
  hasAttribute(k) { return this.attrs.has(k); }
  appendChild(c) {
    if (c.parentNode) c.parentNode._detach(c);
    c.parentNode = this; this.childNodes.push(c);
    for (const mo of this.ownerDocument.observers) mo._notify(this, 'childList');
    return c;
  }
  append(...cs) { for (const c of cs) this.appendChild(c); }
  _detach(c) {
    this.childNodes = this.childNodes.filter((x) => x !== c);
    c.parentNode = null;
    for (const mo of this.ownerDocument.observers) mo._notify(this, 'childList');
  }
  remove() { if (this.parentNode) this.parentNode._detach(this); }
  attachShadow(init) {
    if (this.shadow) throw new Error('already has a shadow root');
    const root = new FakeNode(this.ownerDocument, '#shadow-root');
    root.mode = init?.mode; root.host = this;
    this.shadow = root; this.shadowMode = init?.mode;
    return init?.mode === 'open' ? root : root; // closed: element.shadowRoot stays null
  }
  get shadowRoot() { return this.shadowMode === 'open' ? this.shadow : null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatch(type, ev = {}) {
    const e = { type, isTrusted: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ev };
    for (const fn of [...(this.listeners[type] || [])]) fn(e);
    // bubble to the parent (inside the shadow tree only; enough for keydown on the dialog)
    if (this.parentNode && this.parentNode.tagName !== '#SHADOW-ROOT' && type === 'keydown') this.parentNode.dispatch(type, e);
    return e;
  }
  showModal() {
    if (!this.isConnected) throw new Error('InvalidStateError: not connected');
    this.open = true; this.ownerDocument.modalCalls++;
  }
  close() { this.open = false; }
  focus() { this.focused = true; this.ownerDocument.activeElement = this; }
  querySelectorAll(sel) { return this.all().filter((n) => n.localName === sel); }
  all() { return this.childNodes.flatMap((c) => [c, ...c.all()]); }
  find(pred) { return this.all().find(pred) || null; }
}

export class FakeMutationObserver {
  constructor(doc, cb) { this.doc = doc; this.cb = cb; this.targets = []; doc.observers.push(this); }
  observe(target, opts) { this.targets.push({ target, opts }); }
  disconnect() { this.targets = []; }
  _notify(node, type) {
    for (const { target, opts } of this.targets) {
      if (target === node && opts?.[type]) { this.doc.pendingMutations.add(this); return; }
    }
  }
  flush() { this.cb([], this); }
}

export function createFakeCardDom() {
  const doc = {
    observers: [], pendingMutations: new Set(), modalCalls: 0, listeners: {}, activeElement: null,
    visibilityState: 'visible',
    topLayer: [], // light-DOM elements the page put in the top layer
    hitOverride: undefined,
  };
  doc.documentElement = new FakeNode(doc, 'html');
  doc.body = new FakeNode(doc, 'body');
  doc.documentElement.appendChild(doc.body);
  doc.createElement = (tag) => new FakeNode(doc, tag);
  doc.addEventListener = (type, fn) => { (doc.listeners[type] ||= []).push(fn); };
  doc.removeEventListener = (type, fn) => { doc.listeners[type] = (doc.listeners[type] || []).filter((f) => f !== fn); };
  doc.dispatch = (type, ev = {}) => { for (const fn of [...(doc.listeners[type] || [])]) fn({ type, isTrusted: true, ...ev }); };
  doc.host = () => doc.documentElement.childNodes.find((n) => n.localName === 'agy-lite-approval') || null;
  // Hit testing: by default every point lands on the card host (retargeted from the shadow tree).
  doc.elementFromPoint = () => (doc.hitOverride !== undefined ? doc.hitOverride : doc.host());
  doc.querySelectorAll = (sel) => (/:modal|:popover-open|:fullscreen/.test(sel) ? doc.topLayer.slice() : []);
  doc.flushMutations = () => { const list = [...doc.pendingMutations]; doc.pendingMutations.clear(); for (const mo of list) mo.flush(); };

  let t = 1000;
  const reports = [];
  const intervals = [];
  const env = {
    document: doc,
    getComputedStyle: (el) => el.computed || { display: 'block', visibility: 'visible', opacity: '1' },
    MutationObserver: class extends FakeMutationObserver { constructor(cb) { super(doc, cb); } },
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
    click(choice, ev = {}) { return this.button(choice).dispatch('click', { detail: 1, clientX: 10, clientY: 10, ...ev }); },
  };
}

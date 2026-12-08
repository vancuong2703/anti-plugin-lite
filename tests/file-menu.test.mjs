import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFileTarget, attachFileToComposer, fileMenuFeature } from '../renderer/features/file-menu.js';

class FakeNode {
  constructor(tag) {
    this.nodeType = 1;
    this.tag = tag;
    this.attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.className = '';
    this.ownerDocument = null;
  }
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
      if (this.ownerDocument && n.nodeType === 1) n.ownerDocument = this.ownerDocument;
      this.childNodes.push(n);
    }
  }
  removeChild(c) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; }
  remove() { this.parentNode?.removeChild(this); }
  addEventListener(n, f) { (this.listeners.get(n) ?? this.listeners.set(n, []).get(n)).push(f); }
  removeEventListener(n, f) { if (this.listeners.has(n)) this.listeners.set(n, this.listeners.get(n).filter((x) => x !== f)); }
  fire(n, ev = {}) { for (const f of [...(this.listeners.get(n) ?? [])]) f({ preventDefault() {}, stopPropagation() {}, ...ev }); }
  getBoundingClientRect() { return { left: 100, right: 260, top: 80, bottom: 110, width: 160, height: 30 }; }
  all() { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); }
  matches(sel) {
    return sel.split(',').some((part) => {
      const p = part.trim();
      const tagMatch = p.match(/^([a-zA-Z0-9_-]+)/);
      if (tagMatch && this.tag !== tagMatch[1]) return false;
      const attrs = [...p.matchAll(/\[([\w-]+)(?:(\^?=)"([^"]*)")?\]/g)];
      if (!attrs.length && !tagMatch) return false;
      return attrs.every(([, k, op, v]) => {
        if (!op) return this.hasAttribute(k);
        const cur = this.getAttribute(k) ?? '';
        return op === '^=' ? cur.startsWith(v) : cur === v;
      });
    });
  }
  querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches?.(sel)) return e; return null; }
}

function makeDoc() {
  const doc = new FakeNode('#doc');
  doc.ownerDocument = doc;
  doc.head = new FakeNode('head'); doc.head.ownerDocument = doc;
  doc.body = new FakeNode('body'); doc.body.ownerDocument = doc;
  doc.documentElement = doc.head;
  doc.createElement = (t) => { const n = new FakeNode(t); n.ownerDocument = doc; return n; };
  doc.createElementNS = (_ns, t) => { const n = new FakeNode(t); n.ownerDocument = doc; return n; };
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: String(t) });
  doc.getElementById = (id) => doc.head.all().concat(doc.body.all()).find((e) => e.getAttribute('id') === id) ?? null;
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  return doc;
}

test('resolveFileTarget matches chat file:// links and Files tree rows', () => {
  const doc = makeDoc();
  const resp = doc.createElement('div'); resp.setAttribute('data-testid', 'agent-response');
  const btn = doc.createElement('button'); btn.setAttribute('data-uri', 'file:///c:/work/a.ts');
  const span = doc.createElement('span');
  btn.append(span); resp.append(btn); doc.body.append(resp);

  const hit1 = resolveFileTarget(span);
  assert.equal(hit1?.uri, 'file:///c:/work/a.ts');
  assert.equal(hit1?.source, 'chat');

  const outside = doc.createElement('a'); outside.setAttribute('href', 'file:///c:/work/b.ts');
  doc.body.append(outside);
  assert.equal(resolveFileTarget(outside), null);

  const treeItem = doc.createElement('div'); treeItem.setAttribute('role', 'treeitem');
  treeItem.__reactFiber$1 = {
    return: { memoizedProps: { entry: { uri: 'file:///c:/work/dir', fileType: 2 } } },
  };
  const label = doc.createElement('span');
  treeItem.append(label);
  doc.body.append(treeItem);

  const hit2 = resolveFileTarget(label);
  assert.equal(hit2?.uri, 'file:///c:/work/dir');
  assert.equal(hit2?.isDirectory, true);
  assert.equal(hit2?.source, 'tree');

  const treeItem2 = doc.createElement('div'); treeItem2.setAttribute('role', 'treeitem');
  const icon = doc.createElement('span'); icon.setAttribute('data-testid', 'file-tree-node-icon');
  icon.__reactFiber$1 = { child: { memoizedProps: { uri: 'file:///c:/work/readme.md', isDirectory: false } } };
  treeItem2.append(icon);
  doc.body.append(treeItem2);

  const hit3 = resolveFileTarget(treeItem2);
  assert.equal(hit3?.uri, 'file:///c:/work/readme.md');
  assert.equal(hit3?.isDirectory, false);
});

test('attachFileToComposer handles media and mention modes', async () => {
  const doc = makeDoc();
  const inputBox = doc.createElement('div'); inputBox.setAttribute('data-testid', 'agent-input-box');
  const attached = [];
  const editor = { id: 'ed' };
  const box = { attachFiles: async (files) => { attached.push(...files); }, lexicalRef: { current: editor } };
  inputBox.__reactFiber$1 = { tag: 10, memoizedProps: { value: { inputBoxRef: { current: box } } } };
  doc.body.append(inputBox);

  const mediaRes = await attachFileToComposer(
    { mode: 'media', uri: 'file:///c:/a.png', name: 'a.png', mimeType: 'image/png', base64: Buffer.from('PNG').toString('base64') },
    inputBox,
    null,
  );
  assert.equal(mediaRes.ok, true);
  assert.equal(mediaRes.mode, 'media');
  assert.equal(attached.length, 1);
  assert.equal(attached[0].name, 'a.png');

  const calls = [];
  const lexical = {
    MUa: (ed, uri) => calls.push(['MUa', ed, uri]),
    Shd: (kind, uri) => ({ kind, uri }),
    Gy: (ed, node) => calls.push(['Gy', ed, node]),
  };

  const fileMention = await attachFileToComposer(
    { mode: 'mention', uri: 'file:///c:/a.ts', isDirectory: false },
    inputBox,
    lexical,
  );
  assert.equal(fileMention.ok, true);
  assert.deepEqual(calls[0], ['MUa', editor, 'file:///c:/a.ts']);

  const dirMention = await attachFileToComposer(
    { mode: 'mention', uri: 'file:///c:/src', isDirectory: true, kind: 'directory' },
    inputBox,
    lexical,
  );
  assert.equal(dirMention.ok, true);
  assert.deepEqual(calls[1], ['Gy', editor, { kind: 'directory', uri: 'file:///c:/src' }]);
});

test('fileMenuFeature opens menu on right-click, runs RPC actions, and cleans up', async () => {
  const doc = makeDoc();
  const prevDoc = globalThis.document;
  const prevNav = globalThis.navigator;
  const copied = [];
  globalThis.document = doc;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (t) => { copied.push(t); } } },
  });

  try {
    const resp = doc.createElement('div'); resp.setAttribute('data-testid', 'agent-response');
    const link = doc.createElement('a'); link.setAttribute('href', 'file:///c:/work/app.js');
    resp.append(link); doc.body.append(resp);

    const rpcCalls = [];
    const ctx = {
      caps: { lexical: null },
      rpc: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'file.openWithList') {
          return {
            apps: [
              { id: 'vscode', label: 'VS Code', kind: 'editor' },
              { id: 'explorer', label: 'File Explorer', kind: 'system' },
            ],
          };
        }
        if (method === 'file.path') return { path: 'c:\\work\\app.js' };
        if (method === 'file.reveal') return { ok: true };
        if (method === 'file.openWith') return { ok: true };
        return { ok: true };
      },
    };

    const unmount = fileMenuFeature.mount(ctx);

    let prevented = false;
    doc.fire('contextmenu', { target: link, clientX: 50, clientY: 60, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);

    const menu = doc.querySelector('[data-agy-lite-file-menu]');
    assert.ok(menu);

    // Open submenu and click VS Code
    const openWithBtn = menu.querySelector('[data-agy-lite-file-open-with]');
    openWithBtn.fire('click');
    await new Promise((r) => setTimeout(r, 10));
    const sub = doc.querySelector('[data-agy-lite-file-open-with-menu]');
    assert.ok(sub);
    const vscodeBtn = sub.querySelector('[data-agy-lite-open-with-app="vscode"]');
    assert.ok(vscodeBtn);
    vscodeBtn.fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(rpcCalls[0], ['file.openWithList', {}]);
    assert.deepEqual(rpcCalls[1], ['file.openWith', { uri: 'file:///c:/work/app.js', appId: 'vscode' }]);
    assert.equal(doc.querySelector('[data-agy-lite-file-menu]'), null);

    // Re-open and test copy path
    doc.fire('contextmenu', { target: link, clientX: 50, clientY: 60 });
    doc.querySelector('[data-agy-lite-file-copy-path]').fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(copied, ['c:\\work\\app.js']);

    // Re-open and test reveal
    doc.fire('contextmenu', { target: link, clientX: 50, clientY: 60 });
    doc.querySelector('[data-agy-lite-file-reveal]').fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(rpcCalls.at(-1), ['file.reveal', { uri: 'file:///c:/work/app.js' }]);

    // Re-open and close with Escape
    doc.fire('contextmenu', { target: link, clientX: 50, clientY: 60 });
    assert.ok(doc.querySelector('[data-agy-lite-file-menu]'));
    doc.fire('keydown', { key: 'Escape' });
    assert.equal(doc.querySelector('[data-agy-lite-file-menu]'), null);

    // M7: scroll of an unrelated element keeps the menu; ancestor of the anchor closes it
    doc.fire('contextmenu', { target: link, clientX: 50, clientY: 60 });
    doc.fire('scroll', { target: { contains: () => false } });
    assert.ok(doc.querySelector('[data-agy-lite-file-menu]'));
    doc.fire('scroll', { target: { contains: (n) => n === link } });
    assert.equal(doc.querySelector('[data-agy-lite-file-menu]'), null);

    unmount();
  } finally {
    globalThis.document = prevDoc;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

test('file-menu: conversationId passed, revealed toast, PATH_DENIED toast', async () => {
  const doc = makeDoc();
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  globalThis.document = doc;
  globalThis.location = { pathname: '/c/conv123' };
  try {
    const resp = doc.createElement('div'); resp.setAttribute('data-testid', 'agent-response');
    const link = doc.createElement('a'); link.setAttribute('href', 'file:///c:/work/app.js');
    resp.append(link); doc.body.append(resp);
    const calls = [];
    let mode = 'revealed';
    const ctx = {
      caps: { lexical: null },
      rpc: async (method, params) => {
        calls.push([method, params]);
        if (method === 'file.openWithList') return { apps: [{ id: 'vscode', label: 'VS Code', kind: 'editor' }] };
        if (mode === 'denied' && (method === 'file.reveal' || method === 'file.attach' || method === 'file.openWith')) throw new Error('PATH_DENIED');
        if (method === 'file.openWith') return { ok: true, revealed: true };
        return { ok: true };
      },
    };
    const un = fileMenuFeature.mount(ctx);
    const toastText = () => doc.querySelector('[data-agy-lite-file-toast]')?.textContent;
    const wait = () => new Promise((r) => setTimeout(r, 10));

    doc.fire('contextmenu', { target: link, clientX: 1, clientY: 1 });
    doc.querySelector('[data-agy-lite-file-open-with]').fire('click'); await wait();
    doc.querySelector('[data-agy-lite-open-with-app="vscode"]').fire('click'); await wait();
    assert.deepEqual(calls.find((c) => c[0] === 'file.openWith')[1], { uri: 'file:///c:/work/app.js', appId: 'vscode', conversationId: 'conv123' });
    assert.equal(toastText(), 'Loại file này không mở trực tiếp được; đã mở thư mục chứa file.');

    mode = 'denied';
    doc.fire('contextmenu', { target: link, clientX: 1, clientY: 1 });
    doc.querySelector('[data-agy-lite-file-reveal]').fire('click'); await wait();
    assert.deepEqual(calls.at(-1), ['file.reveal', { uri: 'file:///c:/work/app.js', conversationId: 'conv123' }]);
    assert.equal(toastText(), 'Không có quyền với file ngoài workspace.');

    doc.fire('contextmenu', { target: link, clientX: 1, clientY: 1 });
    doc.querySelector('[data-agy-lite-file-attach]').fire('click'); await wait();
    assert.equal(calls.at(-1)[1].conversationId, 'conv123');
    assert.equal(toastText(), 'Không có quyền với file ngoài workspace.');

    doc.fire('contextmenu', { target: link, clientX: 1, clientY: 1 });
    doc.querySelector('[data-agy-lite-file-open-with]').fire('click'); await wait();
    doc.querySelector('[data-agy-lite-open-with-app="vscode"]').fire('click'); await wait();
    assert.equal(toastText(), 'Không có quyền với file ngoài workspace.');

    globalThis.location = { pathname: '/' };
    doc.fire('contextmenu', { target: link, clientX: 1, clientY: 1 });
    doc.querySelector('[data-agy-lite-file-reveal]').fire('click'); await wait();
    assert.deepEqual(calls.at(-1), ['file.reveal', { uri: 'file:///c:/work/app.js' }]);
    un();
  } finally {
    globalThis.document = prevDoc;
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
  }
});

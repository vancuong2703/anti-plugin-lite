import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { decideClick, cardLabels, mountApprovalCard, CARD_SOURCE, CLICK_DELAY_MS, HOST_TAG } from '../lib/approval-card.mjs';
import { createFakeCardDom } from './helpers/fake-card-dom.mjs';

const spec = (extra = {}) => ({ id: 'r1', title: 'Cho phép ghi file?', message: 'Model muốn ghi file.', detail: 'src/a.js (+3 dòng)', choices: ['once', 'deny'], lang: 'vi', ...extra });
const host = {};
const okState = (extra = {}) => ({ now: 2000, shownAt: 1000, visibilityState: 'visible', hit: host, host, ...extra });
const okEv = (extra = {}) => ({ isTrusted: true, detail: 1, clientX: 5, clientY: 5, ...extra });

test('decideClick accepts only trusted pointer clicks on the visible card after 500 ms', () => {
  assert.equal(CLICK_DELAY_MS, 500);
  assert.equal(decideClick(okEv(), okState()), null);
  assert.equal(decideClick(okEv({ isTrusted: false }), okState()), 'untrusted');
  assert.equal(decideClick(okEv({ isTrusted: 'true' }), okState()), 'untrusted');
  assert.equal(decideClick(null, okState()), 'untrusted');
  assert.equal(decideClick(okEv({ detail: 0 }), okState()), 'keyboard', 'Enter/Space activation has detail 0');
  assert.equal(decideClick(okEv(), okState({ now: 1499 })), 'too-soon');
  assert.equal(decideClick(okEv(), okState({ now: 1500 })), null);
  assert.equal(decideClick(okEv(), okState({ visibilityState: 'hidden' })), 'hidden-document');
  assert.equal(decideClick(okEv(), okState({ hit: {} })), 'obscured');
  assert.equal(decideClick(okEv(), okState({ hit: null })), 'obscured');
});

test('labels: three choices, two choices, English', () => {
  assert.deepEqual(cardLabels(['once', 'always', 'deny'], 'vi').map((l) => [l.choice, l.label]),
    [['deny', 'Từ chối'], ['always', 'Luôn cho workspace này'], ['once', 'Một lần']]);
  assert.deepEqual(cardLabels(['once', 'deny'], 'vi').map((l) => [l.choice, l.label]), [['deny', 'Từ chối'], ['once', 'Cho phép']]);
  assert.deepEqual(cardLabels(['once', 'deny'], 'en').map((l) => l.label), ['Deny', 'Allow']);
  assert.deepEqual(cardLabels(['once', 'always', 'deny'], 'en').map((l) => l.label), ['Deny', 'Always for this workspace', 'Once']);
  assert.equal(cardLabels(['once', 'deny'], 'vi').find((l) => l.choice === 'once').primary, true);
  assert.deepEqual(cardLabels(['bogus'], 'vi').map((l) => l.choice), ['deny', 'once'], 'unknown sets become once/deny');
});

test('renders into a closed shadow root on <html>, text only, as a modal', () => {
  const f = createFakeCardDom();
  const evil = '<img src=x onerror="alert(1)">';
  mountApprovalCard(spec({ title: evil, message: `${evil}\nline2`, detail: evil }), f.env);
  const h = f.doc.host();
  assert.ok(h, 'host attached to documentElement');
  assert.equal(h.localName, HOST_TAG);
  assert.equal(h.parentNode, f.doc.documentElement);
  assert.equal(h.shadowMode, 'closed');
  assert.equal(h.shadowRoot, null);
  assert.equal(f.dialog().open, true);
  assert.equal(f.doc.modalCalls, 1);
  const texts = h.shadow.all().map((n) => n._text);
  assert.ok(texts.includes(evil), 'title set as plain text');
  assert.ok(texts.includes(`${evil}\nline2`));
  assert.ok(h.shadow.all().some((n) => n.localName === 'pre' && n._text === evil), 'detail in a monospace block');
  assert.ok(!h.shadow.all().some((n) => n.localName === 'img'), 'no element created from text');
  assert.deepEqual(f.buttons().map((b) => b._text), ['Từ chối', 'Cho phép']);
  assert.ok(f.buttons().every((b) => !b.focused), 'no button focused by default (Enter must do nothing)');
  const style = h.shadow.all().find((n) => n.localName === 'style')._text;
  for (const v of ['--background', '--foreground', '--border', '--muted-foreground', '--primary', '--secondary']) assert.match(style, new RegExp(`var\\(${v},`), `${v} with a fallback`);
  // No detail -> no detail block.
  const g = createFakeCardDom();
  mountApprovalCard(spec({ detail: '' }), g.env);
  assert.ok(!g.doc.host().shadow.all().some((n) => n.localName === 'pre'));
});

test('three-choice card shows Một lần / Luôn cho workspace này / Từ chối', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec({ choices: ['once', 'always', 'deny'] }), f.env);
  assert.deepEqual(f.buttons().map((b) => b._text), ['Từ chối', 'Luôn cho workspace này', 'Một lần']);
  f.advance(600);
  f.click('always');
  assert.deepEqual(f.reports, ['always']);
  assert.equal(f.doc.host(), null, 'card removed after a choice');
});

test('clicks before 500 ms, untrusted, keyboard or obscured clicks are ignored', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.advance(499);
  f.click('once');
  f.advance(10);
  f.click('once', { isTrusted: false });
  f.click('once', { detail: 0 });
  f.doc.hitOverride = f.doc.body;
  f.click('once');
  f.doc.hitOverride = undefined;
  f.doc.visibilityState = 'hidden';
  f.click('once');
  assert.deepEqual(f.reports, []);
  f.doc.visibilityState = 'visible';
  f.doc.dispatch('visibilitychange');
  f.click('once');
  assert.deepEqual(f.reports, [], 'becoming visible restarts the 500 ms delay');
  f.advance(500);
  const denyBtn = f.button('deny');
  f.click('once');
  assert.deepEqual(f.reports, ['once']);
  assert.equal(f.doc.host(), null, 'card removed');
  denyBtn.dispatch('click', { detail: 1, clientX: 1, clientY: 1 });
  assert.deepEqual(f.reports, ['once'], 'only one answer');
});

test('Escape (keydown or dialog cancel) denies; Enter does nothing', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.advance(1000);
  const enter = f.dialog().dispatch('keydown', { key: 'Enter' });
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(f.reports, []);
  f.dialog().dispatch('keydown', { key: 'Escape' });
  assert.deepEqual(f.reports, ['deny']);
  const g = createFakeCardDom();
  mountApprovalCard(spec(), g.env);
  const c = g.dialog().dispatch('cancel', {});
  assert.equal(c.defaultPrevented, true);
  assert.deepEqual(g.reports, ['deny']);
});

test('a page that removes the card gets it back once, then a deny', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.advance(1000);
  f.doc.host().remove();
  f.doc.flushMutations();
  assert.ok(f.doc.host(), 're-attached');
  assert.equal(f.dialog().open, true);
  assert.equal(f.doc.modalCalls, 2);
  assert.deepEqual(f.reports, []);
  f.click('once');
  assert.deepEqual(f.reports, [], 'the delay restarts after re-attach');
  f.doc.host().remove();
  f.doc.flushMutations();
  assert.deepEqual(f.reports, ['deny']);
  assert.equal(f.doc.host(), null);
});

test('hiding the card (style tamper, computed visibility, closed dialog) counts as removal', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.doc.host().setAttribute('style', 'display:none');
  f.doc.flushMutations();
  assert.deepEqual(f.reports, []);
  assert.notEqual(f.doc.host().getAttribute('style'), 'display:none', 'inline style restored on re-attach');
  f.dialog().computed = { display: 'block', visibility: 'hidden', opacity: '1' };
  f.tick();
  assert.deepEqual(f.reports, ['deny']);

  const g = createFakeCardDom();
  mountApprovalCard(spec(), g.env);
  g.dialog().computed = { display: 'block', visibility: 'visible', opacity: '0' };
  g.advance(1000);
  g.click('once');
  assert.deepEqual(g.reports, [], 'a click on an invisible card is never accepted');
  assert.ok(g.doc.host(), 're-attached once');
  g.dialog().computed = null;
  g.dialog().open = false;
  g.tick();
  assert.deepEqual(g.reports, ['deny']);
});

test('another top-layer element on screen: the click is ignored and the card is raised', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.advance(1000);
  f.doc.topLayer.push(f.doc.body);
  f.click('once');
  assert.deepEqual(f.reports, []);
  assert.equal(f.doc.modalCalls, 2, 'card raised to the top again');
  f.doc.topLayer.length = 0;
  f.click('once');
  assert.deepEqual(f.reports, [], 'raising restarts the delay');
  f.advance(500);
  f.click('once');
  assert.deepEqual(f.reports, ['once']);
});

test('cancel() from the sidecar removes the card and reports deny; registry entry cleared', () => {
  const f = createFakeCardDom();
  const c = mountApprovalCard(spec({ id: 'abc' }), f.env);
  assert.equal(typeof f.env.registry.get('abc'), 'function');
  f.env.registry.get('abc')();
  assert.deepEqual(f.reports, ['deny']);
  assert.equal(f.doc.host(), null);
  assert.equal(f.env.registry.has('abc'), false);
  c.cancel();
  assert.deepEqual(f.reports, ['deny']);
});

test('CARD_SOURCE is self-contained: it runs in a bare context and reports through the binding', () => {
  const f = createFakeCardDom();
  const calls = [];
  const sandbox = {
    document: f.doc,
    getComputedStyle: f.env.getComputedStyle,
    MutationObserver: f.env.MutationObserver,
    performance: { now: () => 5000 + calls.length * 0 + (sandbox.extra || 0) },
    setInterval: () => 1, clearInterval: () => {},
    __agyLiteApproval: (payload) => { calls.push(payload); },
  };
  vm.createContext(sandbox);
  const fn = vm.runInContext(CARD_SOURCE, sandbox);
  assert.equal(fn({ ...spec({ id: 'req-9' }), binding: '__agyLiteApproval' }), true);
  assert.ok(f.doc.host());
  sandbox.extra = 600;
  f.button('once').dispatch('click', { detail: 1, clientX: 1, clientY: 1 });
  assert.deepEqual(calls.map((c) => JSON.parse(c)), [{ id: 'req-9', choice: 'once' }]);
  // Missing binding: mounting fails (sidecar treats this as NO_INAPP).
  const g = createFakeCardDom();
  const box2 = { document: g.doc, getComputedStyle: g.env.getComputedStyle, MutationObserver: g.env.MutationObserver, performance: { now: () => 1 }, setInterval: () => 1, clearInterval: () => {} };
  vm.createContext(box2);
  assert.throws(() => vm.runInContext(CARD_SOURCE, box2)({ ...spec(), binding: '__agyLiteApproval' }));
  assert.equal(g.doc.host(), null);
});

test('a top-layer element away from the click is ignored; one under the click is raised over once until it re-opens', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.advance(1000);
  const toast = f.doc.createElement('div');
  toast.getBoundingClientRect = () => ({ left: 500, right: 700, top: 0, bottom: 50 });
  f.doc.topLayer.push(toast);
  const overlay = f.doc.createElement('div');
  overlay.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 100 });
  f.doc.topLayer.push(overlay);
  f.click('once'); // (10,10) is under the overlay
  assert.deepEqual(f.reports, []);
  assert.equal(f.doc.modalCalls, 2);
  f.advance(600);
  f.doc.dispatch('toggle', { newState: 'open', target: overlay }); // the page re-opens it above the card
  f.click('once');
  assert.deepEqual(f.reports, []);
  assert.equal(f.doc.modalCalls, 3, 'raised again');
  f.advance(600);
  f.click('once');
  assert.deepEqual(f.reports, ['once'], 'card is above both now; the toast never blocked anything');
});

test('the card has no opacity animation (it would fail its own visibility check)', async () => {
  const { CARD_CSS } = await import('../lib/approval-card.mjs');
  const kf = /@keyframes[^{]*\{([\s\S]*?\})\s*\}/.exec(CARD_CSS)?.[1] || '';
  assert.ok(!/opacity/.test(kf), kf);
});

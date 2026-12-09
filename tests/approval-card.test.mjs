import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { decideClick, cardLabels, mountApprovalCard, CARD_SOURCE, CARD_CSS, CLICK_DELAY_MS, HOST_TAG, cardCss, buildTheme, isSafeColorText } from '../lib/approval-card.mjs';
import { createFakeCardDom, FakeDivElement, FakeNode, FakeIntersectionObserver } from './helpers/fake-card-dom.mjs';

const spec = (extra = {}) => ({ id: 'r1', title: 'Cho phép ghi file?', message: 'Model muốn ghi file.', detail: 'src/a.js (+3 dòng)', choices: ['once', 'deny'], lang: 'vi', ...extra });
const host = {};
const okState = (extra = {}) => ({ now: 2000, shownAt: 1000, downAt: 1600, visibilityState: 'visible', hit: host, host, ...extra });
const okEv = (extra = {}) => ({ isTrusted: true, detail: 1, clientX: 5, clientY: 5, ...extra });

test('decideClick accepts only trusted pointer clicks on the visible card after 500 ms', () => {
  assert.equal(CLICK_DELAY_MS, 500);
  assert.equal(decideClick(okEv(), okState()), null);
  assert.equal(decideClick(okEv({ isTrusted: false }), okState()), 'untrusted');
  assert.equal(decideClick(okEv({ isTrusted: 'true' }), okState()), 'untrusted');
  assert.equal(decideClick(null, okState()), 'untrusted');
  assert.equal(decideClick(okEv({ detail: 0 }), okState()), 'keyboard', 'Enter/Space activation has detail 0');
  assert.equal(decideClick(okEv(), okState({ now: 1499 })), 'too-soon');
  assert.equal(decideClick(okEv(), okState({ now: 1500, downAt: 1500 })), null);
  assert.equal(decideClick(okEv(), okState({ downAt: 1499 })), 'too-soon', 'm6: the press must also start after the delay');
  assert.equal(decideClick(okEv(), okState({ downAt: undefined })), 'too-soon', 'a click without a trusted pointerdown');
  assert.equal(decideClick(okEv(), okState({ ioVisible: false })), 'occluded', 'I1');
  assert.equal(decideClick(okEv(), okState({ ioVisible: true })), null);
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
  assert.equal(HOST_TAG, 'div', 'C2: a built-in element the page cannot define');
  assert.ok(h instanceof FakeDivElement);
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
  const style = f.style();
  assert.ok(style && !style.includes('var(') && !style.includes('inherit'), 'C1: literal colours only');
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
    HTMLDivElement: FakeDivElement,
    performance: { now: () => 5000 + calls.length * 0 + (sandbox.extra || 0) },
    setInterval: () => 1, clearInterval: () => {},
    __agyLiteApproval: (payload) => { calls.push(payload); },
  };
  vm.createContext(sandbox);
  const fn = vm.runInContext(CARD_SOURCE, sandbox);
  assert.equal(fn({ ...spec({ id: 'req-9' }), binding: '__agyLiteApproval' }), true);
  assert.ok(f.doc.host());
  sandbox.extra = 600;
  f.button('once').dispatch('pointerdown', { clientX: 1, clientY: 1 });
  f.button('once').dispatch('click', { detail: 1, clientX: 1, clientY: 1 });
  assert.deepEqual(calls.map((c) => JSON.parse(c)), [{ id: 'req-9', choice: 'once' }]);
  // Missing binding: mounting fails (sidecar treats this as NO_INAPP).
  const g = createFakeCardDom();
  const box2 = { document: g.doc, getComputedStyle: g.env.getComputedStyle, MutationObserver: g.env.MutationObserver, HTMLDivElement: FakeDivElement, performance: { now: () => 1 }, setInterval: () => 1, clearInterval: () => {} };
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

// ---- Fix round 1 ----

test('C1: the stylesheet has no var(), no inherit, resets inherited text tricks, generic fonts only', () => {
  for (const css of [CARD_CSS, cardCss(buildTheme({ read: () => '#123456', supports: () => true, toRgb: () => [18, 52, 86, 1] }))]) {
    assert.ok(!css.includes('var('), 'no var()');
    assert.ok(!/inherit/i.test(css), 'no inherit');
    assert.match(css, /:host\s*\{\s*all:\s*initial\s*!important/);
    for (const prop of ['text-transform: none', 'letter-spacing: normal', '-webkit-text-fill-color: currentColor', '-webkit-text-security: none']) assert.ok(css.includes(prop), prop);
    assert.ok(!/font-family:[^;]*["']/.test(css), 'no quoted family names a page @font-face could redefine');
    assert.ok(!/:hover[^}]*opacity/.test(css), 'hover must not change opacity (IO v2 isVisible)');
    assert.ok(!/url\(/i.test(css));
  }
});

test('C1: hostile colour values are rejected by the syntax allow-list', () => {
  const hostile = [
    'url("data:image/svg+xml,<svg/>")', 'url(x) center/100% 100%', 'var(--x)', 'inherit', 'initial', 'unset', 'revert', 'currentcolor', 'currentColor',
    'linear-gradient(red, blue)', 'image-set("a.png" 1x)', '-webkit-image-set(url(a) 1x)', 'cross-fade(red, blue)', 'element(#x)',
    'red; background: url(x)', 'rgb(0 0 0) url(x)', 'rgb(calc(1) 0 0)', 'light-dark(red, blue)', 'rgb(from red r g b)x(', 'color-mix(in srgb, red, blue)',
    'red !important', '"red"', 'red}', '', '   ', 'x'.repeat(200), null, 42,
  ];
  for (const v of hostile) assert.equal(isSafeColorText(v), false, String(v));
  for (const v of ['#1c1c1f', '#fff', 'rgb(10, 10, 10)', 'rgba(1,2,3,0.5)', 'hsl(240 10% 4%)', 'oklch(0.2 0.01 250)', 'oklab(0.5 0.1 -0.1)', 'color(srgb 0.1 0.2 0.3)', 'white', 'transparent']) {
    assert.equal(isSafeColorText(v), true, v);
  }
});

const io = (vars, { supports = () => true, prefersDark = true } = {}) => ({
  read: (n) => vars[n] ?? '',
  supports,
  // tiny resolver for the test values: #rrggbb and rgba(r,g,b,a)
  toRgb: (v) => {
    let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
    if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16), 1];
    m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(v);
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
    if (v === 'transparent') return [0, 0, 0, 0];
    return null;
  },
  prefersDark,
});
const lum = (c) => { const ch = (x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]); };
const ratio = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

test('C1: page colours are used when valid, text colours always reach 4.5:1', () => {
  const t = buildTheme(io({ '--background': '#102030', '--foreground': '#f0f0f0', '--primary': '#ffffff', '--secondary': 'rgba(128,128,128,0.18)', '--border': '#333333', '--muted': '#202020', '--muted-foreground': '#999999' }));
  assert.deepEqual(t.bg, [16, 32, 48, 1]);
  assert.deepEqual(t.text, [240, 240, 240, 1]);
  for (const [fg, bg] of [[t.text, t.bg], [t.mutedText, t.bg], [t.detailText, t.detailBg], [t.secondaryText, t.secondary], [t.primaryText, t.primary]]) {
    assert.ok(ratio(fg, bg) >= 4.5, `${fg} on ${bg}`);
  }
  // Hostile: invisible or same-as-background text, transparent buttons, url() everywhere.
  const h = buildTheme(io({
    '--background': '#ffffff', '--foreground': '#ffffff', '--muted-foreground': 'transparent', '--primary': 'transparent',
    '--secondary': 'url(x)', '--primary-foreground': 'transparent', '--muted': '#ffffff',
  }));
  for (const [fg, bg] of [[h.text, h.bg], [h.mutedText, h.bg], [h.detailText, h.detailBg], [h.secondaryText, h.secondary], [h.primaryText, h.primary]]) {
    assert.ok(ratio(fg, bg) >= 4.5, `${fg} on ${bg}`);
  }
  assert.notDeepEqual(h.primary, [255, 255, 255, 1].slice(0, 3), 'a transparent primary falls back to the palette');
  // Rejected by CSS.supports or unresolvable: palette by prefers-color-scheme.
  const bad = buildTheme(io({ '--background': '240 10% 3.9%' }, { supports: () => false, prefersDark: false }));
  assert.deepEqual(bad.bg, [255, 255, 255, 1], 'light palette');
  const bad2 = buildTheme(io({ '--background': 'url(x)' }));
  assert.deepEqual(bad2.bg, [28, 28, 31, 1], 'dark palette');
  const noRead = buildTheme({ read: () => { throw new Error('x'); } });
  assert.deepEqual(noRead.bg, [28, 28, 31, 1]);
});

test('C1: the mounted card writes resolved page colours literally, never the page value itself', () => {
  const f = createFakeCardDom();
  f.env.theme = io({ '--background': '#102030', '--foreground': '#f0f0f0' });
  mountApprovalCard(spec(), f.env);
  const css = f.style();
  assert.ok(css.includes('rgb(16, 32, 48)'));
  assert.ok(!css.includes('#102030'));
  assert.ok(!css.includes('var('));
});

test('m4: a constructed stylesheet is used when available (not subject to style-src CSP)', () => {
  const f = createFakeCardDom();
  const sheets = [];
  f.env.CSSStyleSheet = class { replaceSync(t) { this.text = t; sheets.push(this); } };
  FakeNode.prototype.adoptedStyleSheets = null; // makes 'adoptedStyleSheets' in root true
  try {
    mountApprovalCard(spec(), f.env);
  } finally { delete FakeNode.prototype.adoptedStyleSheets; }
  assert.equal(f.style(), null, 'no <style> element');
  assert.equal(sheets.length, 1);
  assert.deepEqual(f.doc.host().shadow.adoptedStyleSheets, sheets);
  assert.ok(sheets[0].text.includes(':host'));
});

test('C2: a host that is not this world\'s HTMLDivElement, or a failing attachShadow, is a deny', () => {
  const f = createFakeCardDom();
  f.env.HTMLDivElement = class Other {};
  mountApprovalCard(spec(), f.env);
  assert.deepEqual(f.reports, ['deny']);
  assert.equal(f.doc.host(), null);

  const g = createFakeCardDom();
  const proto = g.doc.createElement;
  g.doc.createElement = (tag) => { const n = proto(tag); if (tag === 'div') Object.setPrototypeOf(n, class extends FakeDivElement {}.prototype); return n; };
  mountApprovalCard(spec(), g.env);
  assert.deepEqual(g.reports, ['deny'], 'subclass (customized element) prototype is refused');

  const h = createFakeCardDom();
  h.doc.attachShadowThrows = true;
  mountApprovalCard(spec(), h.env);
  assert.deepEqual(h.reports, ['deny']);
  assert.equal(h.doc.host(), null);
});

test('C2: any mutation inside the shadow root not made by the card is a deny', () => {
  for (const tamper of [
    (f) => { f.button('once').textContent = 'Từ chối'; },
    (f) => { f.button('deny').setAttribute('class', 'primary'); },
    (f) => { f.dialog().appendChild(f.doc.createElement('style')); },
    (f) => { f.dialog().querySelector?.('x'); f.doc.host().shadow.childNodes[0].textContent = '.actions{flex-direction:row-reverse}'; },
  ]) {
    const f = createFakeCardDom();
    mountApprovalCard(spec(), f.env);
    f.advance(1000);
    tamper(f);
    f.doc.flushMutations();
    assert.deepEqual(f.reports, ['deny']);
    assert.equal(f.doc.host(), null);
  }
});

test('C2: the card\'s own mutations (show, raise, re-attach) are not tampering', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.doc.flushMutations();
  assert.deepEqual(f.reports, []);
  f.advance(1000);
  f.doc.topLayer.push(f.doc.body);
  f.click('once'); // raise: close() + showModal() change the open attribute
  f.doc.flushMutations();
  assert.deepEqual(f.reports, []);
  f.doc.host().remove();
  f.doc.flushMutations(); // re-attach
  f.doc.flushMutations();
  assert.deepEqual(f.reports, []);
  assert.ok(f.doc.host());
});

test('I1: with IntersectionObserver v2 a click counts only if the button was last seen as visible', () => {
  const f = createFakeCardDom();
  f.env.IntersectionObserver = FakeIntersectionObserver;
  mountApprovalCard(spec(), f.env);
  const obs = FakeIntersectionObserver.last;
  assert.deepEqual(obs.opts, { trackVisibility: true, delay: 100 });
  assert.ok(obs.targets.includes(f.dialog()));
  assert.ok(f.buttons().every((b) => obs.targets.includes(b)));
  f.advance(1000);
  f.click('once');
  assert.deepEqual(f.reports, [], 'no observation yet');
  obs.emit(f.button('once'), false);
  f.click('once');
  assert.deepEqual(f.reports, [], 'occluded (e.g. a popover inside a page shadow root)');
  obs.emit(f.button('once'), true);
  f.click('once');
  assert.deepEqual(f.reports, ['once']);
});

test('I1: without IntersectionObserver v2 the other checks decide', () => {
  FakeIntersectionObserver.v2 = false;
  try {
    const f = createFakeCardDom();
    f.env.IntersectionObserver = FakeIntersectionObserver;
    mountApprovalCard(spec(), f.env);
    f.advance(1000);
    f.click('once');
    assert.deepEqual(f.reports, ['once']);
  } finally { FakeIntersectionObserver.v2 = true; }
});

test('m6: the pointerdown must also come after the delay', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.advance(200);
  f.button('once').dispatch('pointerdown', { clientX: 10, clientY: 10 });
  f.advance(800);
  f.click('once', { noDown: true });
  assert.deepEqual(f.reports, [], 'pressed during the delay, released after it');
  f.button('once').dispatch('pointerdown', { clientX: 10, clientY: 10, isTrusted: false });
  f.click('once', { noDown: true });
  assert.deepEqual(f.reports, [], 'an untrusted pointerdown does not count');
  f.click('once');
  assert.deepEqual(f.reports, ['once']);
});

test('m2: a card nobody answers removes itself after expiresInMs', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec({ expiresInMs: 125_000 }), f.env);
  f.advance(124_000);
  f.tick();
  assert.deepEqual(f.reports, []);
  f.advance(2_000);
  f.tick();
  assert.deepEqual(f.reports, ['deny']);
  assert.equal(f.doc.host(), null);
});

test('m3: one unsupported top-layer pseudo-class does not disable the others', () => {
  const f = createFakeCardDom();
  f.doc.unsupportedPseudos = [':popover-open'];
  mountApprovalCard(spec(), f.env);
  f.advance(1000);
  const overlay = f.doc.createElement('dialog');
  overlay.layer = ':modal';
  f.doc.topLayer.push(overlay);
  f.click('once');
  assert.deepEqual(f.reports, []);
  assert.equal(f.doc.modalCalls, 2, 'the :modal overlay was still detected');
});

// ---- Fix round 2 (N1, N2, N4) ----

test('N1: overlay or IO v2 occlusion at pointerdown blocks click even if cleared before click', () => {
  // Shadow-DOM overlay cleared between pointerdown and click (IO v2 was false at pointerdown, true at click)
  const f = createFakeCardDom();
  f.env.IntersectionObserver = FakeIntersectionObserver;
  mountApprovalCard(spec(), f.env);
  const obs = FakeIntersectionObserver.last;
  f.advance(1000);
  obs.emit(f.button('once'), false);
  f.button('once').dispatch('pointerdown', { clientX: 10, clientY: 10 });
  obs.emit(f.button('once'), true);
  f.click('once', { noDown: true });
  assert.deepEqual(f.reports, [], 'IO v2 was occluded at pointerdown');
  // Fresh click while visible succeeds.
  f.click('once');
  assert.deepEqual(f.reports, ['once']);

  // Light-DOM overlay removed between pointerdown and click
  const g = createFakeCardDom();
  mountApprovalCard(spec(), g.env);
  g.advance(1000);
  const overlay = g.doc.createElement('div');
  overlay.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 100 });
  g.doc.topLayer.push(overlay);
  g.button('once').dispatch('pointerdown', { clientX: 10, clientY: 10 });
  g.doc.topLayer.length = 0; // page hides overlay during press
  g.click('once', { noDown: true });
  assert.deepEqual(g.reports, [], 'light-DOM overlay was present at pointerdown');

  // Synchronous hidePopover() in capture pointerdown fires beforetoggle(closed), restarting delay
  const h = createFakeCardDom();
  mountApprovalCard(spec(), h.env);
  h.advance(1000);
  h.doc.dispatch('beforetoggle', { newState: 'closed', target: h.doc.body });
  h.click('once');
  assert.deepEqual(h.reports, [], 'beforetoggle(closed) restarted the 500 ms delay');
  h.advance(500);
  h.click('once');
  assert.deepEqual(h.reports, ['once']);

  // Pointerdown on one button followed by click on another button is rejected
  const k = createFakeCardDom();
  mountApprovalCard(spec(), k.env);
  k.advance(1000);
  k.button('deny').dispatch('pointerdown', { clientX: 10, clientY: 10 });
  k.click('once', { noDown: true });
  assert.deepEqual(k.reports, [], 'pointerdown was on a different button');
});

test('N2: clicks are ignored while a view-transition is active', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.advance(1000);
  f.doc.activeViewTransition = {};
  f.click('once');
  assert.deepEqual(f.reports, [], 'blocked by document.activeViewTransition');
  f.doc.activeViewTransition = null;
  f.doc.documentElement.getAnimations = () => [{ effect: { pseudoElement: '::view-transition-old(root)' } }];
  f.click('once');
  assert.deepEqual(f.reports, [], 'blocked by ::view-transition animation');
  f.doc.documentElement.getAnimations = () => [];
  f.click('once');
  assert.deepEqual(f.reports, ['once']);
});

test('N4: inert/popover on host or extreme html zoom fails closed without hanging', () => {
  const f = createFakeCardDom();
  mountApprovalCard(spec(), f.env);
  f.doc.host().setAttribute('inert', '');
  f.doc.flushMutations();
  assert.equal(f.doc.host().hasAttribute('inert'), false, 'first tamper strips inert and re-attaches');
  assert.deepEqual(f.reports, []);
  f.doc.host().setAttribute('popover', 'manual');
  f.doc.flushMutations();
  assert.deepEqual(f.reports, ['deny'], 'second tamper denies cleanly');

  const g = createFakeCardDom();
  mountApprovalCard(spec(), g.env);
  g.doc.documentElement.computed = { display: 'block', visibility: 'visible', opacity: '1', zoom: '0.05' };
  g.tick(); // first check -> re-attach once
  assert.deepEqual(g.reports, []);
  g.tick(); // still zoomed -> deny cleanly
  assert.deepEqual(g.reports, ['deny']);
});

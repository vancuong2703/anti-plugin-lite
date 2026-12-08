import test from 'node:test';
import assert from 'node:assert/strict';
import viRef from '../.ref/agy-powertools/lib/locales/vi.mjs';
import dict from '../renderer/i18n/vi-dict.js';
import { createTranslator, EXCLUDE_SELECTOR, i18nViFeature } from '../renderer/features/i18n-vi.js';

const t = createTranslator(dict);

test('translates exact entries verbatim from vi.mjs', () => {
  for (const k of ['Bottom Panel', 'Dismiss suggestion', 'Hide name and email']) {
    assert.equal(t(k), viRef.entries[k]);
    assert.notEqual(t(k), k);
  }
  assert.equal(t('Bottom Panel'), 'Bảng điều khiển dưới');
});

test('falls back to uiEntries', () => {
  const [k, v] = Object.entries(viRef.uiEntries).find(([key]) => !Object.hasOwn(viRef.entries, key));
  assert.equal(t(k), v);
});

test('preserves leading and trailing whitespace', () => {
  assert.equal(t('  Bottom Panel\n'), '  Bảng điều khiển dưới\n');
});

test('unknown strings return null', () => {
  assert.equal(t('zzz definitely not in the dictionary'), null);
  assert.equal(t('   '), null);
  assert.equal(t(null), null);
});

test('patterns substitute captures', () => {
  assert.equal(t('Your plan: Pro'), 'Gói của bạn: Pro');
  assert.equal(t('Welcome back, Lan. Where should we pick up?'), 'Chào mừng trở lại, Lan. Bắt đầu từ đâu?');
  assert.match(t('Resets in 2h 5m'), /^Đặt lại sau 2g 5p$/);
});

test('cache is capped and still correct', () => {
  const tr = createTranslator({ entries: { A: 'a' }, patterns: [['^n([0-9]+)$', 'x$1']] });
  for (let i = 0; i < 5000; i++) assert.equal(tr(`n${i}`), `x${i}`);
  assert.equal(tr('A'), 'a');
  assert.equal(tr('n1'), 'x1');
});

test('exclusion selector covers chat, panel and code areas', () => {
  for (const s of ['[data-markdown-root]', '[translate="no"]', '[data-agy-lite-panel]', '[contenteditable]', 'textarea', 'input', '.xterm', '.monaco-editor', 'pre', 'code']) {
    assert.ok(EXCLUDE_SELECTOR.includes(s), s);
  }
});

test('feature shape', () => {
  assert.equal(i18nViFeature.id, 'i18n-vi');
  assert.equal(i18nViFeature.settingKey, 'vietnamese');
  assert.deepEqual(i18nViFeature.requires, []);
});

test('mount translates text/attrs and unmount restores originals', () => {
  const mk = (over) => ({ closest: () => null, matches: () => false, nodeType: 1, isConnected: true, ...over });
  const text = { nodeType: 3, nodeValue: ' Bottom Panel ', isConnected: true };
  const skipped = { nodeType: 3, nodeValue: 'Bottom Panel', isConnected: true };
  const btnAttrs = { title: 'Bottom Panel' };
  const btn = mk({
    getAttribute: (n) => btnAttrs[n] ?? null,
    setAttribute: (n, v) => { btnAttrs[n] = v; },
    matches: (s) => s.includes('[title]'),
  });
  const span = mk({});
  const md = mk({ closest: () => md });
  text.parentElement = span;
  skipped.parentElement = mk({ closest: (s) => (s.includes('[data-markdown-root]') ? md : null) });
  const body = mk({ nodeType: 1 });
  const saved = { document: globalThis.document, MO: globalThis.MutationObserver, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  let observer = null;
  globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; observer = this; } observe() { this.on = true; } disconnect() { this.on = false; } };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.document = {
    body,
    createTreeWalker(_root, _show, filter) {
      const list = [btn, text, skipped];
      let i = 0;
      return {
        nextNode() {
          while (i < list.length) {
            const n = list[i++];
            if (filter.acceptNode(n) === 1) return n;
          }
          return null;
        },
      };
    },
  };
  try {
    const unmount = i18nViFeature.mount({});
    assert.equal(text.nodeValue, ' Bảng điều khiển dưới ');
    assert.equal(skipped.nodeValue, 'Bottom Panel');
    assert.equal(btnAttrs.title, 'Bảng điều khiển dưới');
    assert.equal(observer.on, true);
    unmount();
    assert.equal(observer.on, false);
    assert.equal(text.nodeValue, ' Bottom Panel ');
    assert.equal(btnAttrs.title, 'Bottom Panel');
  } finally {
    globalThis.document = saved.document;
    globalThis.MutationObserver = saved.MO;
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.caf;
  }
});

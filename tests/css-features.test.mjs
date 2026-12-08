import test from 'node:test';
import assert from 'node:assert/strict';
import { CSS as COMPACT_CSS, compactFeature } from '../renderer/features/compact.js';
import { CSS as OUTLINE_CSS, outlineFeature } from '../renderer/features/outline.js';

function fakeDocument() {
  const attrs = new Map();
  const styles = [];
  const mkStyle = () => ({ id: '', textContent: '', remove() { const i = styles.indexOf(this); if (i >= 0) styles.splice(i, 1); } });
  return {
    attrs, styles,
    documentElement: {
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    },
    head: { append: (s) => styles.push(s) },
    getElementById: (id) => styles.find((s) => s.id === id) ?? null,
    createElement: () => mkStyle(),
  };
}

function splitTop(sel) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of sel) {
    if ('([' .includes(ch)) depth++;
    if (')]'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

// Every selector in a stylesheet must start with the given prefix.
function selectors(css) {
  const flat = css.replace(/@layer theme\s*\{/g, '').replace(/\}\s*\}/g, '}');
  return [...flat.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .flatMap((m) => splitTop(m[1]))
    .map((s) => s.trim()).filter(Boolean);
}

test('compact CSS: every selector is scoped under the attribute', () => {
  const sels = selectors(COMPACT_CSS);
  assert.ok(sels.length > 10);
  for (const s of sels) assert.ok(s.startsWith('html[data-agy-lite-compact]'), s);
  assert.ok(!COMPACT_CSS.includes('compact-turn-meta'));
});

test('outline CSS targets the conversation navigator, scoped', () => {
  assert.ok(OUTLINE_CSS.includes('[data-testid="conversation-navigator"]'));
  for (const s of selectors(OUTLINE_CSS)) assert.ok(s.startsWith('html[data-agy-lite-outline]'), s);
});

for (const [name, feature, attr, css] of [
  ['compact', compactFeature, 'data-agy-lite-compact', COMPACT_CSS],
  ['outline', outlineFeature, 'data-agy-lite-outline', OUTLINE_CSS],
]) {
  test(`${name}: shape and mount/unmount`, () => {
    assert.equal(feature.id, name);
    assert.equal(feature.settingKey, name);
    assert.deepEqual(feature.requires, []);
    const doc = fakeDocument();
    globalThis.document = doc;
    try {
      const unmount = feature.mount({});
      assert.ok(doc.attrs.has(attr));
      assert.equal(doc.styles.length, 1);
      assert.equal(doc.styles[0].textContent, css);
      unmount();
      assert.ok(!doc.attrs.has(attr));
      assert.equal(doc.styles.length, 0);
    } finally {
      delete globalThis.document;
    }
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { readAppTypography, readSidebarTypography, applyCssVars, syncTypography } from '../renderer/core/typography.js';

function mkNode(tag, { attrs = {}, text = '', computed = null } = {}) {
  const props = new Map();
  const node = {
    nodeType: 1,
    tag,
    attrs: new Map(Object.entries(attrs)),
    childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
    parentNode: null,
    computed,
    styleSetCount: 0,
    style: {
      setProperty(k, v) { node.styleSetCount++; props.set(k, v); },
      getPropertyValue(k) { return props.get(k) ?? ''; },
      _map: props,
    },
    get textContent() { return this.childNodes.map((c) => c.textContent ?? '').join(''); },
    hasAttribute(k) { return this.attrs.has(k); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    append(...cs) {
      for (const c of cs) {
        c.parentNode = this;
        this.childNodes.push(c);
      }
    },
    all() { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...c.all()] : [])); },
    matches(sel) {
      return sel.split(',').some((raw) => {
        const part = raw.trim();
        if (part === 'span.truncate') return this.tag === 'span' && (this.getAttribute('class') || '').split(/\s+/).includes('truncate');
        const attrsRe = [...part.matchAll(/\[([\w-]+)(?:([\^]?)=["']([^"']*)["'])?\]/g)];
        const tagM = part.match(/^([a-zA-Z0-9]+)/);
        if (tagM && this.tag !== tagM[1]) return false;
        if (!attrsRe.length && !tagM) return false;
        return attrsRe.every(([, k, op, v]) => {
          if (v === undefined) return this.hasAttribute(k);
          const cur = this.getAttribute(k) || '';
          return op === '^' ? cur.startsWith(v) : cur === v;
        });
      });
    },
    querySelectorAll(sel) { return this.all().filter((n) => n.matches(sel)); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
  };
  return node;
}

test('syncTypography reads app & sidebar computed fonts/sizes, skips running-group, and is idempotent', () => {
  const html = mkNode('html');
  const body = mkNode('body', { computed: { fontFamily: '"Google Sans", system-ui', fontSize: '14px', lineHeight: '20px' } });
  const sidebar = mkNode('div', { attrs: { role: 'navigation', 'aria-label': 'Sidebar' } });

  // Running group with its own fake h2/row that MUST be ignored as reference
  const rg = mkNode('section', { attrs: { 'data-agy-lite-running-group': '' } });
  rg.append(mkNode('h2', { text: 'Wrong', computed: { fontSize: '99px', fontFamily: 'Comic Sans' } }));

  const projHdr = mkNode('h2', {
    text: 'Dự án',
    computed: { fontFamily: '"Google Sans", system-ui', fontSize: '12px', fontWeight: '500', lineHeight: '16px', letterSpacing: '-0.18px', color: 'rgb(0, 0, 0)', opacity: '0.5' },
  });
  const convRow = mkNode('div', {
    attrs: { 'data-testid': 'conversation-row-sidebar' },
    computed: { padding: '5px 8px 6px 10px', borderRadius: '8px', fontFamily: '"Google Sans", system-ui', fontSize: '14px', fontWeight: '400', lineHeight: '20px', color: 'rgb(0, 0, 0)' },
  });
  const titleSpan = mkNode('span', {
    attrs: { class: 'truncate' },
    text: 'Giới thiệu chức năng',
    computed: { fontFamily: '"Google Sans", system-ui', fontSize: '14px', fontWeight: '400', lineHeight: '20px', letterSpacing: 'normal', color: 'rgb(39, 39, 42)' },
  });
  convRow.append(titleSpan);
  sidebar.append(rg, projHdr, convRow);
  body.append(sidebar);
  html.append(body);

  const doc = {
    documentElement: html,
    body,
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
  };
  const getCS = (el) => el?.computed || null;

  assert.equal(readAppTypography(doc, getCS)['--agy-lite-font-family'], '"Google Sans", system-ui');
  const sb = readSidebarTypography(doc, getCS);
  assert.equal(sb['--agy-lite-sb-hdr-size'], '12px');
  assert.equal(sb['--agy-lite-sb-hdr-opacity'], '0.5');
  assert.equal(sb['--agy-lite-sb-row-size'], '14px');
  assert.equal(sb['--agy-lite-sb-row-color'], 'rgb(39, 39, 42)');
  assert.equal(sb['--agy-lite-sb-row-pad'], '5px 8px 6px 10px');
  assert.equal(sb['--agy-lite-sb-row-radius'], '8px');

  syncTypography(doc, html, getCS);
  const countAfterFirst = html.styleSetCount;
  assert.ok(countAfterFirst > 0);
  assert.equal(html.style.getPropertyValue('--agy-lite-sb-row-size'), '14px');
  assert.equal(html.style.getPropertyValue('--agy-lite-sb-row-font'), '"Google Sans", system-ui');

  // Second call with unchanged values performs zero redundant writes
  syncTypography(doc, html, getCS);
  assert.equal(html.styleSetCount, countAfterFirst);
});

test('typography helpers tolerate missing DOM, style, or getComputedStyle', () => {
  assert.deepEqual(readAppTypography(null, null), {});
  assert.deepEqual(readSidebarTypography(null, null), {});
  assert.doesNotThrow(() => applyCssVars(null, { '--a': '1' }));
  assert.doesNotThrow(() => applyCssVars({}, { '--a': '1' }));
  assert.deepEqual(syncTypography(null, null, null), {});
});

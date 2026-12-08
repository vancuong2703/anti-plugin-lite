// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-i18n.js (localizer, translation, exclusions)
import viDict from '../i18n/vi-dict.js';

const CACHE_MAX = 4096;
const MAX_TEXT = 200;
const ATTRS = ['placeholder', 'title', 'aria-label'];
const ATTR_SELECTOR = '[placeholder],[title],[aria-label]';

const TERMINAL = '[data-testid*="terminal"]:not([data-testid="overview-panel-row-terminal"]):not([data-testid="aux-pane-terminals-section"]):not([data-testid="toggle-bottom-terminal-panel"]):not([data-testid="bottom-terminal-panel-new"]):not([data-testid="bottom-terminal-panel-close"]):not([data-testid="terminal-add-button"]):not([data-testid="new-tab-card-new-terminal"]):not([data-testid="shortcut-row-terminal.sendSelectionToAgent"]):not([data-testid="shortcut-row-terminalSelectAll"])';
const COMMON = `[data-agy-lite-panel],[data-agy-lite-entry],[translate="no"],[data-markdown-root],[data-testid="planner-response-text"],[data-testid="user-input-step"],pre,code,kbd,samp,script,style,[data-project-label],.monaco-editor,.monaco-diff-editor,.view-lines,.cm-editor,.cm-content,.xterm,.code-block,.font-mono,.shiki,.hljs,[data-testid*="diff"],[data-testid*="code-viewer"],[data-testid*="file-viewer"],[data-testid*="file-content"],[data-testid*="editor-content"],${TERMINAL}`;
// Text: also never touch editable content or input values.
export const EXCLUDE_SELECTOR = `${COMMON},[contenteditable],textarea,input`;
// Attributes: placeholders/titles of inputs are UI chrome, so inputs stay in.
export const ATTR_EXCLUDE_SELECTOR = COMMON;

// Words that are only UI labels in a given context (ambiguous elsewhere).
const MENU_ONLY = new Set(['Project', 'Sort Conversations', 'Sort Projects', 'Auto Pin', 'Archived Only', 'Subtitles', 'Decorations',
  'Hide', 'Move Up', 'Move Down', 'Resolve', 'Keep Open', 'Inbox Mode', 'Working Section', 'Auto-Resolve', 'Last Activity', 'Any time',
  '3 days', '7 days', '14 days', '21 days', 'Manual Order', 'Sort Workspaces', 'File', 'Show Automations', 'Show Plugins', 'Subtitle',
  'Project + Worktree', 'Workspace + Worktree', 'Repo', 'Only Unread', 'Only Archived', 'View Debug']);
const CONTROL_ONLY = new Set(['Narrow', 'Wide', 'Fill', 'Find', 'Skip', 'Create', 'Ready', 'Unknown', 'Preview', 'Send', 'Fork', 'Folders',
  'Download', 'Dismiss', 'Decline', 'Comment', 'Comments', 'Connectors', 'Voices', 'Show Less', 'Uncommitted', 'Branch', 'Inbox',
  'Resolved', 'Standalone', 'Themes']);
const MENU_ROLES = '[role="menu"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]';
const MENU_CONTEXT = `${MENU_ROLES},[role="listbox"],[role="tooltip"],label`;
const CONTROL_CONTEXT = `${MENU_ROLES},[role="listbox"],[role="combobox"],[role="tab"],[role="radio"],[role="tooltip"],button,label`;

const ROWS = '[data-testid="conversation-row-sidebar"],[data-testid="conversation-row-history"]';
const NAV = 'nav,aside,[role="navigation"],[data-testid="sidebar-navigation-items"],[data-testid*="sidebar"]';
const ROW_CONTROLS = '[role="menu"],[role="menuitem"],[role="tooltip"],[role="img"],[data-testid*="subtitle"],[data-testid*="status"],[data-testid*="draft"],.text-muted-foreground';

// Conversation titles are user content, never translated.
function isSidebarConversationTitle(el) {
  const row = el?.closest?.(ROWS);
  const link = el?.closest?.('a[href^="/c/"]');
  if ((!row && !link?.closest?.(NAV)) || el.closest?.(ROW_CONTROLS)) return false;
  if (link) return !el.closest?.('button,[role="button"]');
  return Boolean(row && el.closest?.('[data-testid*="conversation-title"],span.truncate.inline-block'));
}

function duration(raw, compact) {
  const out = String(raw || '').trim();
  const r = compact
    ? out.replace(/(\d+)\s*(?:days?|d\b)/gi, '$1ng').replace(/(\d+)\s*(?:hours?|h\b)/gi, '$1g').replace(/(\d+)\s*(?:minutes?|m\b)/gi, '$1p').replace(/(\d+)\s*(?:seconds?|s\b)/gi, '$1s')
    : out.replace(/(\d+)\s*(?:days?|d\b)/gi, '$1 ngày').replace(/(\d+)\s*(?:hours?|h\b)/gi, '$1 giờ').replace(/(\d+)\s*(?:minutes?|m\b)/gi, '$1 phút').replace(/(\d+)\s*(?:seconds?|s\b)/gi, '$1 giây');
  return r.replace(/,\s*|\band\b/gi, ' ').replace(/\s+/g, ' ').trim();
}

function format(t, m) {
  if (typeof t === 'string') return t.replace(/\$(\d+)/g, (_, i) => m[i] || '');
  if ('group' in t) return m[t.group] || '';
  if (t.parts) {
    const out = t.parts.map((p) => format(p, m));
    return out.includes(null) ? null : out.join('');
  }
  if (t.replace) {
    const base = format(t.replace, m);
    return base == null ? null : base.replace(new RegExp('\\b' + t.word + '\\b'), t.with);
  }
  if (t.equals) return format(t.equals[0], m) === format(t.equals[1], m);
  if ('when' in t) return format(format(t.when, m) ? t.yes : t.no, m);
  if (t.duration) return duration(format(t.duration, m), t.compact);
  return null;
}

const HOME_GREETING = /^Welcome back,[ \t](.+?)\.\s*Where should we pick up\?$/i;

// createTranslator(dict) -> (text) -> translated string | null. Leading/trailing whitespace is preserved.
export function createTranslator(dict) {
  const cache = new Map();
  const own = (o, k) => Object.hasOwn(o, k);
  let compiled = null;

  function lookup(s) {
    if (own(dict.entries, s)) return dict.entries[s];
    if (dict.uiEntries && own(dict.uiEntries, s)) return dict.uiEntries[s];
    const g = dict.homeGreeting && s.match(HOME_GREETING);
    if (g) return dict.homeGreeting.replace('$1', () => g[1]);
    compiled ??= (dict.patterns ?? []).map(([p, t, f = 'i']) => [new RegExp(p, f), t]);
    for (const [re, t] of compiled) {
      const m = s.match(re);
      if (m) return format(t, m);
    }
    return null;
  }

  return (text) => {
    if (typeof text !== 'string') return null;
    const core = text.trim();
    if (!core) return null;
    let hit = cache.get(core);
    if (hit === undefined) {
      hit = lookup(core) || null;
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(core, hit);
    }
    if (hit == null) return null;
    const i = text.indexOf(core);
    return text.slice(0, i) + hit + text.slice(i + core.length);
  };
}

function scopeBlocked(el, core) {
  return (MENU_ONLY.has(core) && !el.closest?.(MENU_CONTEXT)) || (CONTROL_ONLY.has(core) && !el.closest?.(CONTROL_CONTEXT));
}

export const i18nViFeature = {
  id: 'i18n-vi',
  settingKey: 'vietnamese',
  requires: [],
  mount() {
    const translate = createTranslator(viDict);
    const texts = new WeakMap(); // text node -> {original, last}
    const attrs = new WeakMap(); // element -> {name: {original, last}}
    const touchedTexts = new Set();
    const touchedEls = new Set();
    const pendScan = new Set();
    const pendText = new Set();
    const pendAttr = new Set();
    let raf = 0;
    let disposed = false;

    function prune() {
      if (touchedTexts.size > 3000) for (const n of touchedTexts) if (!n.isConnected) touchedTexts.delete(n);
      if (touchedEls.size > 3000) for (const e of touchedEls) if (!e.isConnected) touchedEls.delete(e);
    }

    function restoreText(node) {
      const s = texts.get(node);
      if (s && node.nodeValue === s.last) node.nodeValue = s.original;
      texts.delete(node);
      touchedTexts.delete(node);
    }

    function doText(node) {
      const parent = node.parentElement;
      if (!parent) return;
      const s = texts.get(node);
      const cur = node.nodeValue;
      const original = s && cur === s.last ? s.original : cur;
      if (original.length > MAX_TEXT || isSidebarConversationTitle(parent) || parent.closest(EXCLUDE_SELECTOR)) {
        if (s) restoreText(node);
        return;
      }
      const core = original.trim();
      const hit = core && !scopeBlocked(parent, core) ? translate(original) : null;
      if (hit == null) {
        if (s) restoreText(node);
        return;
      }
      if (cur !== hit) node.nodeValue = hit;
      texts.set(node, { original, last: hit });
      touchedTexts.add(node);
    }

    function doAttrs(el) {
      const blocked = isSidebarConversationTitle(el) || el.closest?.(ATTR_EXCLUDE_SELECTOR);
      let rec = attrs.get(el);
      for (const name of ATTRS) {
        const cur = el.getAttribute(name);
        const s = rec?.[name];
        if (cur == null) { if (s) delete rec[name]; continue; }
        const original = s && cur === s.last ? s.original : cur;
        const core = original.trim();
        const hit = !blocked && original.length <= MAX_TEXT && core && !scopeBlocked(el, core) ? translate(original) : null;
        if (hit == null) {
          if (s && cur === s.last) el.setAttribute(name, s.original);
          if (s) delete rec[name];
          continue;
        }
        if (cur !== hit) el.setAttribute(name, hit);
        if (!rec) { rec = {}; attrs.set(el, rec); touchedEls.add(el); }
        rec[name] = { original, last: hit };
      }
    }

    function scan(root) {
      if (root.nodeType === 3) { doText(root); return; }
      if (root.nodeType === 1) {
        if (root.closest(ATTR_EXCLUDE_SELECTOR)) return;
        if (root.matches(ATTR_SELECTOR)) doAttrs(root);
      } else if (root.nodeType !== 9) return;
      const walker = document.createTreeWalker(root, 5 /* ELEMENT | TEXT */, {
        acceptNode(n) {
          if (n.nodeType === 3) return 1;
          if (n.matches(ATTR_EXCLUDE_SELECTOR)) return 2;
          if (n.matches('[contenteditable]')) {
            if (n.matches(ATTR_SELECTOR)) doAttrs(n);
            return 2;
          }
          if (n.matches(ATTR_SELECTOR)) doAttrs(n);
          return 3; // skip this element, visit its children
        },
      });
      let n;
      while ((n = walker.nextNode())) if (n.nodeType === 3) doText(n);
    }

    function flush() {
      raf = 0;
      if (disposed) return;
      for (const n of pendScan) if (n.isConnected) scan(n);
      for (const n of pendText) if (n.isConnected) doText(n);
      for (const n of pendAttr) if (n.isConnected) doAttrs(n);
      pendScan.clear(); pendText.clear(); pendAttr.clear();
      prune();
    }

    function schedule() {
      if (!raf && !disposed) raf = requestAnimationFrame(flush);
    }

    const observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'childList') for (const n of r.addedNodes) pendScan.add(n);
        else if (r.type === 'characterData') { if (texts.get(r.target)?.last !== r.target.nodeValue) pendText.add(r.target); }
        else if (r.type === 'attributes') {
          const s = attrs.get(r.target)?.[r.attributeName];
          if (s?.last !== r.target.getAttribute(r.attributeName)) pendAttr.add(r.target);
        }
      }
      schedule();
    });

    scan(document.body);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributeFilter: ATTRS });

    return () => {
      disposed = true;
      observer.disconnect();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      for (const n of touchedTexts) {
        const s = texts.get(n);
        if (s && n.nodeValue === s.last) n.nodeValue = s.original;
      }
      for (const el of touchedEls) {
        const rec = attrs.get(el);
        if (!rec) continue;
        for (const name of ATTRS) {
          const s = rec[name];
          if (s && el.getAttribute(name) === s.last) el.setAttribute(name, s.original);
        }
      }
      touchedTexts.clear(); touchedEls.clear();
      pendScan.clear(); pendText.clear(); pendAttr.clear();
    };
  },
};

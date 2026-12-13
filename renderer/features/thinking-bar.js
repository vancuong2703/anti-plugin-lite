// Native-styled Click-Sticky Thinking Effort Picker + Per-Model Memory
// - Replaces the old horizontal color bar with Antigravity's clean vertical "Thinking effort" list popup.
// - Remembers the last chosen Thinking effort per model (both native model families & external API models)
//   so switching models automatically restores your preferred effort instead of resetting to Medium.
// - Shows a clean adjacent Thinking effort slot right next to the composer model selector for every model
//   EXCEPT Orchestrator; click to open, stays open until selecting an option, clicking outside, or pressing Escape.
import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { brandIcon, resolveBrand } from '../core/brand-icons.js';
import { getThinkingMemory, setThinkingMemory } from '../core/thinking-memory.js';
import { flexAnchor } from './composer-bar.js';
import {
  inferThinkingProfile,
  inferContextWindow,
  formatContextWindow,
} from '../../lib/model-meta.mjs';

const TRIGGER_SEL = '.surface-composer-card [data-testid="model-selector-trigger"]';
const SLOT_ATTR = 'data-agy-lite-thinking-trigger';
const POPOVER_ATTR = 'data-agy-lite-thinking-popover';
const VIEW_USAGE_EXACT_RE = /^(?:View Usage|Xem mức sử dụng)$/i;
const VIEW_USAGE_CONTAINS_RE = /View Usage|Xem mức sử dụng/i;
const MODEL_ROW_RE = /Gemini\s+4|Claude\s+(?:Opus|Sonnet)/i;

const CHECK_D = 'M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z';
const CHEVRON_DOWN_D = 'M480-344 240-584l56-56 184 184 184-184 56 56-240 240Z';
const INFO_D = 'M440-280h80v-240h-80v240Zm40-320q17 0 28.5-11.5T520-640q0-17-11.5-28.5T480-680q-17 0-28.5 11.5T440-640q0 17 11.5 28.5T480-600Zm0 520q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q134 0 227-93t93-227q0-134-93-227t-227-93q-134 0-227 93t-93 227q0 134 93 227t227 93Zm0-320Z';

const CSS = `
[${SLOT_ATTR}] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  margin-left: 2px;
  border-radius: 9999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted-foreground, #71717a);
  font-family: var(--font-sans, var(--agy-lite-font-family, inherit));
  font-size: var(--text-sm, 12px);
  font-weight: var(--font-weight-medium, 500);
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  user-select: none;
  outline: none;
  position: relative;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
[${SLOT_ATTR}]::before {
  content: '';
  position: absolute;
  left: -2px;
  top: 6px;
  bottom: 6px;
  width: 1px;
  background: var(--border, rgba(128,128,128,0.28));
  pointer-events: none;
}
[${SLOT_ATTR}]:hover,
[${SLOT_ATTR}][aria-expanded="true"] {
  background: var(--secondary, rgba(128,128,128,0.14));
  color: var(--foreground, inherit);
}
[${SLOT_ATTR}][data-mode="external"] {
  color: var(--foreground, inherit);
}
[${SLOT_ATTR}] .agy-ts-model {
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}
[${SLOT_ATTR}] .agy-ts-sep {
  opacity: 0.55;
}
[${POPOVER_ATTR}] {
  position: fixed;
  z-index: 2147483647;
  min-width: 178px;
  max-width: 240px;
  font-family: var(--font-sans, var(--agy-lite-font-family, inherit));
  font-size: var(--text-compact, 13px);
}
`;

const POPOVER_CLS = 'agy-overlay surface-glass bg-card text-foreground rounded-xl border border-border shadow-md outline-none no-focus-ring flex flex-col animate-slideIn p-1 gap-px select-none';
const ITEM_CLS = 'agy-overlay-item w-full text-left transition-colors duration-150 select-none rounded-md flex items-center justify-between gap-4 px-2.5 py-1.5 text-compact outline-none no-focus-ring cursor-pointer border-none bg-transparent text-foreground hover:bg-secondary';

const NATIVE_TIER_ORDER = ['low', 'medium', 'high', 'xhigh'];
const NATIVE_TIER_RE = /\((low|medium|high|xhigh|extra\s*high)\)\s*$/i;

function svgIcon(d, size = 16, cls = 'shrink-0') {
  return svgEl('svg', {
    width: size,
    height: size,
    viewBox: '0 -960 960 960',
    fill: 'currentColor',
    class: cls,
    'aria-hidden': 'true',
  }, svgEl('path', { d }));
}

function normalizeNativeTier(raw) {
  const s = String(raw || '').toLowerCase().replace(/\s+/g, '');
  if (s === 'extrahigh' || s === 'xhigh') return 'xhigh';
  if (s === 'high') return 'high';
  if (s === 'medium') return 'medium';
  if (s === 'low') return 'low';
  return '';
}

export function tierDisplayLabel(id, lang = 'vi') {
  if (id === 'off') return tr(lang, 'Tắt', 'Off');
  if (id === 'low') return tr(lang, 'Thấp', 'Low');
  if (id === 'medium') return tr(lang, 'Trung bình', 'Medium');
  if (id === 'high') return tr(lang, 'Cao', 'High');
  if (id === 'xhigh') return tr(lang, 'Rất cao', 'Extra High');
  return id;
}

function isSeparatorNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.getAttribute?.('role') === 'separator') return true;
  const cls = String(node.className || '');
  return !String(node.textContent || '').trim() && /\b(?:h-px|border-t|border-b)\b/.test(cls);
}

/**
 * Finds the exact container & insertion reference inside a native Antigravity Model Menu
 * so injected sections land right AFTER the model rows and right BEFORE the separator above "View Usage".
 * Works for both flat `[role="menu"]` and Antigravity 2.39's nested single-wrapper `xPd` DOM.
 */
export function findViewUsageAnchor(menu) {
  if (!menu || menu.nodeType !== 1) return { parent: menu, before: null };

  let leaf = null;
  const stack = [menu];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || cur.nodeType !== 1) continue;
    const kids = Array.from(cur.children || cur.childNodes || []).filter((c) => c && c.nodeType === 1);
    const txt = String(cur.textContent || '').trim();
    if (VIEW_USAGE_EXACT_RE.test(txt)) {
      leaf = cur;
      let deeper = false;
      for (const k of kids) {
        if (VIEW_USAGE_CONTAINS_RE.test(String(k.textContent || ''))) {
          stack.push(k);
          deeper = true;
        }
      }
      if (!deeper) break;
      continue;
    }
    if (VIEW_USAGE_CONTAINS_RE.test(txt)) {
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
  }

  if (leaf) {
    let row = leaf;
    while (row && row.parentNode && row !== menu) {
      const parent = row.parentNode;
      const siblings = Array.from(parent.children || parent.childNodes || []).filter((c) => c && c.nodeType === 1 && c !== row);
      if (siblings.some((s) => MODEL_ROW_RE.test(String(s.textContent || '')))) {
        let before = row;
        let prev = row.previousSibling;
        while (prev && prev.nodeType !== 1) prev = prev.previousSibling;
        if (isSeparatorNode(prev)) before = prev;
        return { parent, before };
      }
      row = parent;
    }
  }

  // Fallback for menus without "View Usage" (e.g., Orchestrator / Executor menu):
  const q = [menu];
  while (q.length) {
    const cur = q.shift();
    if (!cur || cur.nodeType !== 1) continue;
    const kids = Array.from(cur.children || cur.childNodes || []).filter((c) => c && c.nodeType === 1);
    const modelKidCount = kids.filter((k) => MODEL_ROW_RE.test(String(k.textContent || ''))).length;
    if (modelKidCount >= 2) return { parent: cur, before: null };
    for (const k of kids) q.push(k);
  }

  return { parent: menu, before: null };
}

export function extractNativeThinkingModel(triggerEl) {
  if (!triggerEl) return null;
  try {
    const fk = Object.keys(triggerEl).find((k) => k.startsWith('__reactFiber$'));
    if (!fk) return null;
    for (let f = triggerEl[fk], d = 0; f && d < 35; f = f.return, d++) {
      const p = f.memoizedProps;
      if (p && typeof p.setSelectedModel === 'function' && Array.isArray(p.modelOptions) && p.selectedModel) {
        return {
          selectedModel: p.selectedModel,
          setSelectedModel: p.setSelectedModel,
          modelOptions: p.modelOptions,
        };
      }
    }
  } catch { /* ignore fiber errors */ }
  return null;
}

export function groupNativeVariants(modelOptions, selectedModel, lang = 'vi') {
  if (!Array.isArray(modelOptions) || !selectedModel?.label) return null;
  const selLabel = String(selectedModel.label).trim();
  const selMatch = selLabel.match(NATIVE_TIER_RE);
  if (!selMatch) return null;
  const baseName = selLabel.slice(0, selMatch.index).trim();
  const selTier = normalizeNativeTier(selMatch[1]);
  if (!baseName || !selTier) return null;

  const byTier = new Map();
  for (const opt of modelOptions) {
    if (!opt || opt.disabled || typeof opt.label !== 'string') continue;
    const m = opt.label.trim().match(NATIVE_TIER_RE);
    if (!m) continue;
    const optBase = opt.label.trim().slice(0, m.index).trim();
    if (optBase !== baseName) continue;
    const tier = normalizeNativeTier(m[1]);
    if (tier && !byTier.has(tier)) byTier.set(tier, opt);
  }

  const stops = NATIVE_TIER_ORDER
    .filter((t) => byTier.has(t))
    .map((t) => ({
      id: t,
      label: tierDisplayLabel(t, lang),
      option: byTier.get(t),
    }));

  if (stops.length < 2) return null;
  const activeIndex = Math.max(0, stops.findIndex((s) => s.id === selTier));
  return {
    mode: 'native',
    modelKey: baseName,
    modelName: baseName,
    stops,
    activeIndex,
    contextLabel: '',
  };
}

export function groupNativeVariantsByBaseName(modelOptions, baseName, preferredTier = '', lang = 'vi') {
  if (!Array.isArray(modelOptions) || !baseName) return null;
  const needle = String(baseName).trim().toLowerCase();
  const byTier = new Map();
  let canonicalBase = '';
  for (const opt of modelOptions) {
    if (!opt || opt.disabled || typeof opt.label !== 'string') continue;
    const m = opt.label.trim().match(NATIVE_TIER_RE);
    if (!m) continue;
    const optBase = opt.label.trim().slice(0, m.index).trim();
    if (optBase.toLowerCase() !== needle) continue;
    if (!canonicalBase) canonicalBase = optBase;
    const tier = normalizeNativeTier(m[1]);
    if (tier && !byTier.has(tier)) byTier.set(tier, opt);
  }
  const stops = NATIVE_TIER_ORDER
    .filter((t) => byTier.has(t))
    .map((t) => ({
      id: t,
      label: tierDisplayLabel(t, lang),
      option: byTier.get(t),
    }));
  if (stops.length < 2) return null;
  const targetTier = preferredTier || getThinkingMemory(canonicalBase || baseName) || 'medium';
  let activeIndex = stops.findIndex((s) => s.id === targetTier);
  if (activeIndex < 0) activeIndex = stops.findIndex((s) => s.id === 'medium');
  if (activeIndex < 0) activeIndex = 0;
  return {
    mode: 'native',
    modelKey: canonicalBase || baseName,
    modelName: canonicalBase || baseName,
    stops,
    activeIndex,
    contextLabel: '',
  };
}

export function resolveExternalThinkingState({ ref, settings = {}, providers = [], lang = 'vi' } = {}) {
  if (!ref || !ref.includes('::')) return null;
  const sep = ref.indexOf('::');
  const provId = ref.slice(0, sep);
  const modelId = ref.slice(sep + 2);
  const prov = providers.find((p) => p.id === provId) || null;
  if (prov?.enabled === false) return null;
  const meta = prov?.modelMeta?.[modelId] || null;
  const profile = inferThinkingProfile(modelId, prov?.protocol || 'openai', meta);
  if (!profile.stops.length) return null;

  const remembered = getThinkingMemory(ref);
  const curLvl = remembered || String(settings.externalThinkingLevel || '').trim().toLowerCase();
  const stops = profile.stops.map((id) => ({
    id,
    label: tierDisplayLabel(id, lang),
  }));
  let activeIndex = stops.findIndex((s) => s.id === curLvl);
  if (activeIndex < 0) {
    activeIndex = stops.findIndex((s) => s.id === 'medium');
    if (activeIndex < 0) activeIndex = 0;
  }
  const cw = meta?.contextWindow || prov?.contextWindow || inferContextWindow(modelId);
  const shortName = modelId.includes('/') ? modelId.slice(modelId.lastIndexOf('/') + 1) : modelId;
  const brand = resolveBrand(modelId, prov?.name || '', prov?.protocol || '', meta?.brand || prov?.brand || '');
  return {
    mode: 'external',
    ref,
    modelKey: ref,
    brand,
    externalMode: settings.externalMode || 'direct',
    modelName: shortName,
    stops,
    activeIndex,
    contextLabel: formatContextWindow(cw),
  };
}

export function resolveActiveThinkingState({ settings = {}, providers = [], nativeModel = null, lang = 'vi' } = {}) {
  const mode = settings.externalMode || 'native';
  const ref = settings.externalDefaultModel || '';
  // Show external model in composer thinking slot ONLY when Direct API mode is active.
  // In 'orchestrator' mode, the main composer model is still native (e.g. Orchestrator or Gemini 4),
  // so Orchestrator stays hidden and tiered native models show their own thinking effort!
  if (settings.externalModels !== false && mode === 'direct' && ref.includes('::')) {
    const ext = resolveExternalThinkingState({ ref, settings, providers, lang });
    if (ext) return ext;
  }

  if (nativeModel) {
    const grouped = groupNativeVariants(nativeModel.modelOptions, nativeModel.selectedModel, lang);
    if (grouped) {
      return { ...grouped, setSelectedModel: nativeModel.setSelectedModel };
    }
  }
  return null;
}

// Module-level active click-sticky Thinking effort popover (only one open at a time).
let activePopoverCtrl = null;

export function closeActiveThinkingPopover() {
  if (activePopoverCtrl) {
    const ctrl = activePopoverCtrl;
    activePopoverCtrl = null;
    ctrl.close();
  }
}

/**
 * Opens an Antigravity-native vertical "Thinking effort" list popup.
 * Click-sticky: stays open until the user clicks an option, clicks outside, or presses Escape.
 * NEVER closes on mouseleave!
 */
export function openThinkingEffortPopover({
  anchorEl,
  state,
  lang = 'vi',
  placement = 'above',
  onSelectStop,
  onClose,
} = {}) {
  if (!anchorEl || !state?.stops?.length || !document?.body) return null;
  injectStyle('thinking-bar', CSS);

  // Toggle closed if clicking the same anchor that is already open
  if (activePopoverCtrl && activePopoverCtrl.anchorEl === anchorEl) {
    closeActiveThinkingPopover();
    return null;
  }
  closeActiveThinkingPopover();

  let closed = false;
  const pop = el('div', {
    class: POPOVER_CLS,
    [POPOVER_ATTR]: state.modelKey || state.modelName || 'true',
    role: 'menu',
    'aria-label': tr(lang, 'Mức suy luận', 'Thinking effort'),
    onpointerdown: (ev) => { ev.stopPropagation?.(); },
    onclick: (ev) => { ev.stopPropagation?.(); },
  });

  const infoTip = tr(
    lang,
    'Mức suy luận được ghi nhớ riêng cho từng model thay vì tự đặt lại Trung bình.',
    'Thinking effort is remembered per model instead of resetting to Medium.',
  );
  const header = el('div', {
    class: 'px-2.5 py-1.5 flex items-center justify-between gap-3 text-xs font-medium text-muted-foreground',
  },
  el('span', {}, tr(lang, 'Mức suy luận', 'Thinking effort')),
  el('span', { class: 'inline-flex items-center text-muted-foreground', title: infoTip }, svgIcon(INFO_D, 14)));

  const items = state.stops.map((stop, idx) => {
    const active = idx === state.activeIndex;
    return el('button', {
      type: 'button',
      role: 'menuitemradio',
      'aria-checked': String(active),
      'data-agy-lite-think-stop': stop.id,
      class: ITEM_CLS,
      onpointerdown: (ev) => { ev.stopPropagation?.(); },
      onclick: (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        close();
        onSelectStop?.(idx, stop, state);
      },
    },
    el('span', { class: active ? 'font-medium text-foreground' : 'text-foreground' }, stop.label),
    active ? svgIcon(CHECK_D, 16, 'shrink-0 text-foreground') : el('span', { class: 'w-4 h-4 shrink-0', 'aria-hidden': 'true' }));
  });

  pop.append(header, ...items);

  function position() {
    const r = anchorEl.getBoundingClientRect?.() ?? { left: 20, right: 120, top: 400, bottom: 428 };
    const vw = globalThis.innerWidth || 1280;
    const vh = globalThis.innerHeight || 800;
    const estW = 196;
    if (placement === 'side') {
      const left = r.right + estW + 12 <= vw
        ? Math.round(r.right + 6)
        : Math.max(8, Math.round(r.left - estW - 6));
      const top = Math.max(8, Math.min(Math.round(r.top - 8), vh - 210));
      pop.setAttribute('style', `left:${left}px;top:${top}px;`);
    } else {
      const left = Math.max(8, Math.min(Math.round(r.left), vw - estW - 8));
      const bottom = Math.max(8, Math.round(vh - r.top + 6));
      pop.setAttribute('style', `left:${left}px;bottom:${bottom}px;`);
    }
  }

  function onDocPointerDown(ev) {
    const t = ev.target;
    if (pop.contains?.(t) || anchorEl.contains?.(t) || t === anchorEl || t === pop) return;
    close();
  }

  function onDocKeyDown(ev) {
    if (ev.key === 'Escape') {
      ev.stopPropagation?.();
      close();
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener?.('pointerdown', onDocPointerDown, true);
    document.removeEventListener?.('click', onDocPointerDown, true);
    document.removeEventListener?.('keydown', onDocKeyDown, true);
    pop.remove();
    if (activePopoverCtrl === ctrl) activePopoverCtrl = null;
    onClose?.();
  }

  const ctrl = { anchorEl, pop, close };
  activePopoverCtrl = ctrl;
  position();
  document.body.append(pop);
  document.addEventListener?.('pointerdown', onDocPointerDown, true);
  document.addEventListener?.('click', onDocPointerDown, true);
  document.addEventListener?.('keydown', onDocKeyDown, true);
  return ctrl;
}

export const thinkingBarFeature = {
  id: 'thinking-bar',
  settingKey: 'thinkingBar',
  liveSettingKeys: ['language', 'externalModels', 'externalMode', 'externalDefaultModel', 'externalThinkingLevel'],
  requires: [],
  mount(ctx) {
    const callRpc = (m, p) => (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc.call(m, p));
    const removeStyle = injectStyle('thinking-bar', CSS);
    let settings = ctx.settings ?? {};
    let providers = [];
    let disposed = false;
    let activeState = null;
    let lastSig = '';
    let lastSeenNativeBase = '';
    let lastSeenNativeTier = '';
    let lastAppliedKey = '';

    const slotBtn = el('button', {
      type: 'button',
      [SLOT_ATTR]: '',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onclick: (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        if (!activeState) return;
        const lang = getLang(settings);
        const opened = openThinkingEffortPopover({
          anchorEl: slotBtn,
          state: activeState,
          lang,
          placement: 'above',
          onSelectStop: (_idx, stop, st) => { void commitStop(stop, st); },
          onClose: () => { slotBtn.setAttribute('aria-expanded', 'false'); },
        });
        slotBtn.setAttribute('aria-expanded', opened ? 'true' : 'false');
      },
    });

    async function refreshProviders() {
      try {
        const res = await callRpc('providers.list', {});
        if (!disposed && Array.isArray(res?.providers)) {
          providers = res.providers;
          sync(true);
        }
      } catch { /* ignore */ }
    }

    async function commitStop(stop, st) {
      if (!stop || !st) return;
      if (st.mode === 'native' && typeof st.setSelectedModel === 'function' && stop.option) {
        setThinkingMemory(st.modelName, stop.id);
        lastSeenNativeBase = st.modelName;
        lastSeenNativeTier = stop.id;
        lastAppliedKey = `${st.modelName}|${stop.id}`;
        try { st.setSelectedModel(stop.option); } catch { /* ignore */ }
        activeState = { ...st, activeIndex: Math.max(0, st.stops.findIndex((s) => s.id === stop.id)) };
        renderSlot(activeState);
        return;
      }
      if (st.mode === 'external') {
        if (st.ref) setThinkingMemory(st.ref, stop.id);
        activeState = { ...st, activeIndex: Math.max(0, st.stops.findIndex((s) => s.id === stop.id)) };
        renderSlot(activeState);
        try {
          const Ev = globalThis.CustomEvent;
          if (typeof Ev === 'function') document.dispatchEvent?.(new Ev('agy-lite:thinking-updated'));
        } catch { /* ignore */ }
        try {
          const updated = await callRpc('settings.set', { patch: { externalThinkingLevel: stop.id } });
          if (disposed) return;
          if (updated && typeof updated === 'object') {
            settings = { ...settings, ...updated };
            ctx.applySettings?.(settings);
          }
        } catch { /* ignore */ }
      }
    }

    function reconcileNativeMemory(nativeModel, lang) {
      if (!nativeModel) return;
      const grouped = groupNativeVariants(nativeModel.modelOptions, nativeModel.selectedModel, lang);
      if (!grouped) {
        // Orchestrator or non-tiered model active -> reset tracker so switching back restores memory
        lastSeenNativeBase = '__orchestrator__';
        lastSeenNativeTier = '';
        lastAppliedKey = '';
        return;
      }
      const base = grouped.modelName;
      const curTier = grouped.stops[grouped.activeIndex]?.id || '';
      if (!curTier) return;

      if (!lastSeenNativeBase) {
        // Initial observation on mount: seed memory only if empty
        if (!getThinkingMemory(base)) setThinkingMemory(base, curTier);
        lastSeenNativeBase = base;
        lastSeenNativeTier = curTier;
        return;
      }

      if (base !== lastSeenNativeBase) {
        // User switched to a different native model family (e.g. Neon -> Carbon or Orchestrator -> Neon)
        const remembered = getThinkingMemory(base);
        const applyKey = `${base}|${remembered}`;
        if (remembered && remembered !== curTier && lastAppliedKey !== applyKey) {
          const match = grouped.stops.find((s) => s.id === remembered);
          if (match?.option && typeof nativeModel.setSelectedModel === 'function') {
            lastAppliedKey = applyKey;
            lastSeenNativeBase = base;
            lastSeenNativeTier = remembered;
            try { nativeModel.setSelectedModel(match.option); } catch { /* ignore */ }
            return;
          }
        }
        if (!remembered) setThinkingMemory(base, curTier);
        lastSeenNativeBase = base;
        lastSeenNativeTier = curTier;
        lastAppliedKey = '';
        return;
      }

      // Same base model, tier changed (e.g. user picked a tier from native hover submenu)
      if (curTier !== lastSeenNativeTier) {
        setThinkingMemory(base, curTier);
        lastSeenNativeTier = curTier;
        lastAppliedKey = '';
      }
    }

    function renderSlot(st) {
      const lang = getLang(settings);
      const cur = st.stops[st.activeIndex] || st.stops[0];
      slotBtn.setAttribute('data-mode', st.mode);
      slotBtn.setAttribute('data-tier', cur.id);
      slotBtn.setAttribute(
        'title',
        tr(lang, `Mức suy luận (${st.modelName}): ${cur.label} — bấm để đổi`, `Thinking effort (${st.modelName}): ${cur.label} — click to change`),
      );
      slotBtn.textContent = '';
      slotBtn.append(
        el('span', { 'data-agy-lite-thinking-label': '' }, cur.label),
        svgIcon(CHEVRON_DOWN_D, 14),
      );
    }

    function attachSlot(trigger) {
      const anchor = flexAnchor(trigger);
      const parent = anchor?.parentNode;
      if (!parent) return;
      if (slotBtn.parentNode !== parent || slotBtn.previousSibling !== anchor) {
        parent.insertBefore(slotBtn, anchor.nextSibling);
      }
    }

    function sync(force = false) {
      if (disposed) return;
      const trigger = document.querySelector?.(TRIGGER_SEL);
      if (!trigger) {
        if (slotBtn.parentNode) slotBtn.remove();
        if (activePopoverCtrl?.anchorEl === slotBtn) closeActiveThinkingPopover();
        activeState = null;
        lastSig = '';
        return;
      }
      const lang = getLang(settings);
      const nativeModel = extractNativeThinkingModel(trigger);
      reconcileNativeMemory(nativeModel, lang);
      // Re-read after reconcileNativeMemory in case setSelectedModel updated selectedModel synchronously
      const nextNative = extractNativeThinkingModel(trigger) || nativeModel;
      const next = resolveActiveThinkingState({ settings, providers, nativeModel: nextNative, lang });
      if (!next) {
        if (slotBtn.parentNode) slotBtn.remove();
        if (activePopoverCtrl?.anchorEl === slotBtn) closeActiveThinkingPopover();
        activeState = null;
        lastSig = '';
        return;
      }
      attachSlot(trigger);
      const sig = `${next.mode}|${next.modelKey}|${next.stops.map((s) => s.id).join(',')}|${next.activeIndex}|${lang}`;
      activeState = next;
      if (force || sig !== lastSig) {
        lastSig = sig;
        renderSlot(next);
      }
    }

    ctx.onSettings?.((next) => {
      if (disposed || !next) return;
      settings = next;
      sync(true);
    });

    const onProvidersChanged = () => { void refreshProviders(); };
    document.addEventListener?.('agy-lite:providers-updated', onProvidersChanged);

    const unsubTick = ctx.ticker?.subscribe?.(() => sync(false));
    void refreshProviders();
    sync(true);

    return () => {
      disposed = true;
      unsubTick?.();
      document.removeEventListener?.('agy-lite:providers-updated', onProvidersChanged);
      if (activePopoverCtrl?.anchorEl === slotBtn) closeActiveThinkingPopover();
      slotBtn.remove();
      removeStyle();
    };
  },
};

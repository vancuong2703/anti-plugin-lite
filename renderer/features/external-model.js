// External API model quick-switcher (Mode 1: Direct External Chat 0 Agy quota, Mode 2: Orchestrator/Subagent)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { currentConversationId } from '../core/conversation.js';
import { formatTokens } from '../core/format.js';
import { brandIcon, resolveBrand } from '../core/brand-icons.js';
import { inferContextWindow, formatContextWindow } from '../../lib/model-meta.mjs';
import { flexAnchor } from './composer-bar.js';
import { providerValues } from '../core/bindings.js';
import {
  extractNativeThinkingModel,
  findViewUsageAnchor,
  openThinkingEffortPopover,
  closeActiveThinkingPopover,
  resolveExternalThinkingState,
  tierDisplayLabel,
} from './thinking-bar.js';
import {
  getThinkingMemory,
  setThinkingMemory,
  getLastExternalMode,
  setLastExternalMode,
} from '../core/thinking-memory.js';

const TRIGGER_SEL = '.surface-composer-card [data-testid="model-selector-trigger"]';
const INPUT_BOX_SEL = '[data-testid="agent-input-box"]';
const EDIT_TARGET_ATTR = 'data-agy-editing-target';
const EDIT_SLOT_ATTR = 'data-agy-editor-slot';
const SEND_BTN_SEL = '[data-testid="send-button"],[data-testid="input-send-button"],button[aria-label="Send"],button[aria-label="Send message"],button[aria-label^="Send ("],button[data-agy-original-aria-label="Send"],button[data-agy-original-aria-label="Send message"],button[aria-label="Gửi"],button[aria-label="Gửi tin nhắn"],button[aria-label^="Gửi ("]';
const POPUP_SEL = '[role="listbox"],[role="menu"],[data-select-popup],[data-agy-lite-select-popup],[data-agy-lite-external-popover]';

const PILL_ATTR = 'data-agy-lite-external-pill';
const ACTIVE_TRIGGER_ATTR = 'data-agy-lite-ext-active';
const TRIGGER_FACE_ATTR = 'data-agy-lite-ext-face';
const POPOVER_ATTR = 'data-agy-lite-external-popover';
const THREAD_HOST_ATTR = 'data-agy-lite-direct-host';
const THREAD_ATTR = 'data-agy-lite-direct-thread';
const WELCOME_HIDDEN_ATTR = 'data-agy-lite-ext-welcome-hidden';
const POLL_MS = 600;

const KEY_ICON_D = 'M280-400q-33 0-56.5-23.5T200-480q0-33 23.5-56.5T280-560q33 0 56.5 23.5T360-480q0 33-23.5 56.5T280-400Zm0 160q-100 0-170-70T40-480q0-100 70-170t170-70q67 0 121.5 33t86.5 87h352l120 120-180 180-80-60-80 60-85-60h-47q-32 54-86.5 87T280-240Zm0-80q56 0 98.5-34t56.5-86h125l58 41 82-61 71 55 75-75-40-40H435q-14-52-56.5-86T280-640q-66 0-113 47t-47 113q0 66 47 113t113 47Z';
const CHECK_D = 'M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z';
const CHEVRON_R_D = 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z';
const CHEVRON_DOWN_D = 'M480-344 240-584l56-56 184 184 184-184 56 56-240 240Z';
const CHAT_D = 'M240-400h480v-80H240v80Zm0-120h480v-80H240v80Zm0-120h480v-80H240v80ZM80-80v-720q0-33 23.5-56.5T160-880h640q33 0 56.5 23.5T880-800v480q0 33-23.5 56.5T800-240H240L80-80Zm126-240h594v-480H160v525l46-45Zm-46 0v-480 480Z';
const GEAR_D = 'm370-80-16-128q-13-5-24.5-12T307-235l-119 50L78-375l103-78q-1-7-1-13.5v-27q0-6.5 1-13.5L78-585l110-190 119 50q11-8 23-15t24-12l16-128h220l16 128q13 5 24.5 12t22.5 15l119-50 110 190-103 78q1 7 1 13.5v27q0 6.5-2 13.5l103 78-110 190-118-50q-11 8-23 15t-24 12L590-80H370Zm112-260q58 0 99-41t41-99q0-58-41-99t-99-41q-59 0-99.5 41T342-480q0 58 40.5 99t99.5 41Z';

const CSS = `
[${PILL_ATTR}] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  margin-right: 2px;
  border-radius: 9999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted-foreground, #71717a);
  opacity: 0.65;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease, opacity 120ms ease;
}
[${PILL_ATTR}]:hover {
  background: var(--secondary, rgba(128,128,128,0.14));
  color: var(--foreground, inherit);
  opacity: 1;
}
[${PILL_ATTR}][data-enabled="true"] {
  opacity: 1;
  color: var(--foreground, inherit);
  background: var(--secondary, rgba(128,128,128,0.14));
  border-color: var(--border, rgba(128,128,128,0.28));
}
[${PILL_ATTR}][data-enabled="true"][data-mode="direct"] {
  border-color: rgba(34, 197, 94, 0.45);
  background: rgba(34, 197, 94, 0.14);
  color: #22c55e;
}
[${PILL_ATTR}][data-enabled="true"][data-mode="orchestrator"] {
  border-color: rgba(59, 130, 246, 0.45);
  background: rgba(59, 130, 246, 0.14);
  color: #3b82f6;
}
[${ACTIVE_TRIGGER_ATTR}] > :not([${TRIGGER_FACE_ATTR}]) {
  display: none !important;
}
[${TRIGGER_FACE_ATTR}] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  pointer-events: none;
}
[${WELCOME_HIDDEN_ATTR}="true"] {
  display: none !important;
}
[${POPOVER_ATTR}] {
  position: fixed;
  z-index: 2147483645;
  width: 248px;
  max-width: calc(100vw - 16px);
  font-family: var(--agy-lite-font-family, inherit);
  font-size: var(--text-compact, 13px);
}
[${POPOVER_ATTR}] .agy-ext-modes {
  width: 100%;
}
[${POPOVER_ATTR}] .agy-ext-mode-btn {
  color: var(--muted-foreground);
}
[${POPOVER_ATTR}] .agy-ext-mode-btn:hover {
  color: var(--foreground);
}
[${POPOVER_ATTR}] .agy-ext-mode-btn[data-active="true"] {
  color: var(--foreground);
  font-weight: 500;
}
[${THREAD_HOST_ATTR}] {
  width: 100%;
  height: 100%;
  overflow-y: auto;
  min-height: 0;
  padding: 16px 20px 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
}
[${THREAD_HOST_ATTR}="scroll-child"] {
  height: auto;
  overflow-y: visible;
  flex-shrink: 0;
  padding: 4px 0 8px;
}
[${THREAD_ATTR}] {
  width: 100%;
  max-width: 768px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-family: var(--agy-lite-font-family, inherit);
  font-size: var(--text-base, 14px);
  color: var(--foreground);
  padding: 8px 0 12px;
}
[${THREAD_ATTR}] .agy-it-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--card, transparent);
  font-size: var(--text-sm, 12px);
}
[${THREAD_ATTR}] .agy-it-user {
  align-self: flex-end;
  max-width: 80%;
  padding: 8px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--card, var(--secondary));
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
[${THREAD_ATTR}] .agy-it-assistant {
  align-self: stretch;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 2px;
  line-height: 1.55;
  word-break: break-word;
}
[${THREAD_ATTR}] .agy-dc-code {
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--text-sm, 12px);
  overflow-x: auto;
  white-space: pre;
}
[${THREAD_ATTR}] .agy-dc-steps {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
[${THREAD_ATTR}] .agy-dc-step {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 9999px;
  background: var(--secondary);
  color: var(--muted-foreground);
  border: 1px solid var(--border);
}
`;

const POPOVER_CLS = 'agy-overlay surface-glass border rounded-lg bg-card text-foreground shadow-md outline-none no-focus-ring animate-slideIn overflow-hidden p-1 flex flex-col gap-px';
const MENU_ITEM_CLS = 'agy-overlay-item w-full text-left transition-colors duration-150 select-none rounded-md flex items-center gap-2 px-2 py-1.5 text-compact outline-none no-focus-ring cursor-pointer border-none bg-transparent text-secondary-foreground hover:bg-secondary hover:text-foreground';
const BTN_CLS = 'agy-button agy-button-sm inline-flex items-center justify-center rounded-full px-2.5 h-6 text-xs leading-none font-medium whitespace-nowrap shrink-0 bg-secondary text-secondary-foreground hover:bg-secondary/80 hover:text-foreground transition-colors cursor-pointer border-none outline-none no-focus-ring';

function keyIcon(size = 14) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: KEY_ICON_D }));
}

function checkIcon(size = 16) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: CHECK_D }));
}

function chevronRightIcon(size = 15) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: CHEVRON_R_D }));
}

function chevronDownIcon(size = 14) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: CHEVRON_DOWN_D }));
}

function chatIcon(size = 15) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: CHAT_D }));
}

function gearIcon(size = 14) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: GEAR_D }));
}

export function shortModelName(ref) {
  if (!ref || typeof ref !== 'string') return '';
  const sep = ref.indexOf('::');
  const m = sep >= 0 ? ref.slice(sep + 2) : ref;
  const slash = m.lastIndexOf('/');
  const clean = slash >= 0 ? m.slice(slash + 1) : m;
  return clean.length > 22 ? `${clean.slice(0, 20)}…` : clean;
}

function renderSafeMarkdown(text) {
  const frag = el('div', { class: 'flex flex-col gap-1.5' });
  const parts = String(text ?? '').split(/```/);
  for (let i = 0; i < parts.length; i++) {
    const chunk = parts[i];
    if (!chunk) continue;
    if (i % 2 === 1) {
      const firstNl = chunk.indexOf('\n');
      const code = firstNl >= 0 ? chunk.slice(firstNl + 1) : chunk;
      frag.append(el('pre', { class: 'agy-dc-code' }, el('code', {}, code.replace(/\n$/, ''))));
    } else {
      for (const para of chunk.split(/\n{2,}/)) {
        const trimmed = para.trim();
        if (!trimmed) continue;
        frag.append(el('div', { class: 'whitespace-pre-wrap' }, trimmed));
      }
    }
  }
  return frag;
}

function uriToLocalPath(uri) {
  if (!uri || typeof uri !== 'string') return '';
  if (uri.startsWith('file:///')) {
    const dec = decodeURIComponent(uri.slice('file:///'.length));
    return /^[a-zA-Z]:/.test(dec) ? dec.replace(/\//g, '\\') : `/${dec}`;
  }
  return uri;
}

function elementChildren(node) {
  return Array.from(node?.children || node?.childNodes || []).filter((c) => c && c.nodeType === 1);
}

function nodeContains(root, target) {
  if (!root || !target) return false;
  if (typeof root.contains === 'function') return root.contains(target);
  for (let p = target; p; p = p.parentNode) {
    if (p === root) return true;
  }
  return false;
}

function activeWorkspaceFromStore(store) {
  try {
    const st = store?.getState?.();
    const cid = currentConversationId(globalThis.location?.pathname);
    if (cid && st) {
      const sum = st.trajectorySummaries?.summaries?.[cid];
      const uri = sum?.workspaces?.[0]?.workspaceFolderAbsoluteUri
        || sum?.workspaces?.[0]?.gitRootAbsoluteUri
        || sum?.trajectoryMetadata?.workspaces?.[0]?.workspaceFolderAbsoluteUri
        || '';
      if (uri) return uriToLocalPath(uri);
    }

    // Welcome / New Conversation screen (no cid in pathname yet):
    // resolve selected project from URL ?project=... or Redux newConvoResourceSelector -> sidebarProjects.
    let projId = '';
    try {
      const search = globalThis.location?.search || '';
      if (search) projId = new URLSearchParams(search).get('project') || '';
    } catch { /* ignore */ }
    if (!projId && st) {
      projId = st.newConvoResourceSelector?.lastSelectedProjectId
        || (st.newConvoResourceSelector?.lastLocalSelection?.kind === 'project'
          ? st.newConvoResourceSelector.lastLocalSelection.id
          : '')
        || '';
    }
    if (projId === 'outside-of-project') return '';
    if (projId && st) {
      const projects = st.sidebarProjects?.projects;
      if (Array.isArray(projects)) {
        const proj = projects.find((p) => p && p.id === projId);
        const folderUri = proj?.folderUris?.[0] || '';
        if (folderUri) return uriToLocalPath(folderUri);
      }
      const summaries = st.trajectorySummaries?.summaries;
      if (summaries && typeof summaries === 'object') {
        for (const s of Object.values(summaries)) {
          const wUri = s?.workspaces?.[0]?.workspaceFolderAbsoluteUri
            || s?.workspaces?.[0]?.gitRootAbsoluteUri
            || '';
          if (wUri && (s?.projectId === projId || s?.workspaceProjectId === projId)) {
            return uriToLocalPath(wUri);
          }
        }
      }
    }
    if (st?.vcsWorkspaceState?.byWorkspaceUri) {
      const uris = [...new Set(
        Object.values(st.vcsWorkspaceState.byWorkspaceUri)
          .map((v) => v?.workspaceUri)
          .filter(Boolean),
      )];
      if (uris.length === 1) return uriToLocalPath(uris[0]);
    }
    return '';
  } catch {
    return '';
  }
}

export const externalModelFeature = {
  id: 'external-model',
  settingKey: 'externalModels',
  extraSettingKeys: [],
  liveSettingKeys: ['language', 'externalInNativeMenu', 'externalMode', 'externalDefaultModel', 'externalThinkingLevel', 'externalSubagents', 'externalPermission'],
  requires: [],
  mount(ctx) {
    const callRpc = (m, p) => (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc.call(m, p));
    const removeStyle = injectStyle('external-model', CSS);
    let settings = ctx.settings ?? {};
    const L = () => getLang(settings);
    let providers = [];
    let providersLoaded = false;
    let popoverEl = null;
    let threadHostEl = null;
    let threadEl = null;
    let hiddenWelcomeEls = [];
    let pollTimer = null;
    let pollConvKey = '';
    let pollErrorCount = 0;
    let pollInFlight = false;
    let disposed = false;

    const enabledProviders = () => providers.filter((p) => p && p.enabled !== false);
    const isRefEnabled = (ref) => {
      if (!ref || !ref.includes('::')) return false;
      if (!providersLoaded) return true;
      const pid = ref.slice(0, ref.indexOf('::'));
      const prov = providers.find((p) => p.id === pid);
      return Boolean(prov && prov.enabled !== false);
    };

    const convKeyOf = () => currentConversationId(globalThis.location?.pathname) || '__landing__';
    const sessionsByConv = new Map(); // convKey -> { currentSessionId, sessionData, pendingQueue }
    const getConvState = () => {
      const k = convKeyOf();
      let st = sessionsByConv.get(k);
      if (!st) {
        st = { currentSessionId: '', sessionData: null, pendingQueue: [] };
        sessionsByConv.set(k, st);
      }
      return st;
    };

    let useAgentTools = true;
    let customCwd = '';
    let lastMenuContext = { kind: 'composer', at: 0 };
    let menuObserver = null;
    const boundNativeMenus = [];
    let composerExtTargetMode = (settings.externalMode === 'orchestrator' ? 'orchestrator' : 'direct');
    let nativeBaselineSig = '';
    let activeTriggerRef = null;

    function openProvidersPanel() {
      try {
        const Ev = globalThis.CustomEvent;
        if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:open-panel', { detail: { page: 'providers' } }));
      } catch { /* ignore */ }
    }

    function isExternalOn() {
      return settings.externalInNativeMenu !== false || (settings.externalMode || 'native') !== 'native';
    }

    const pillEl = el('button', {
      type: 'button',
      [PILL_ATTR]: '',
      'data-enabled': 'true',
      'data-mode': 'native',
      'aria-pressed': 'true',
      'aria-label': 'Bật/tắt API ngoài',
      title: 'Bật/tắt API ngoài (chuột phải để mở cài đặt nhanh)',
      onclick: async (ev) => {
        ev.stopPropagation?.();
        closePopover();
        if (!providersLoaded) await refreshProviders();
        const activeList = enabledProviders();
        if (!activeList.length) {
          openProvidersPanel();
          return;
        }
        const mode = settings.externalMode || 'native';
        if (isExternalOn()) {
          if (mode !== 'native') setLastExternalMode(mode);
          await patchSetting({ externalInNativeMenu: false, externalMode: 'native' });
        } else {
          const lastMode = getLastExternalMode();
          const patch = { externalInNativeMenu: true };
          if (lastMode === 'orchestrator' && isRefEnabled(settings.externalDefaultModel)) {
            patch.externalMode = 'orchestrator';
          }
          await patchSetting(patch);
        }
      },
      oncontextmenu: (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        if (popoverEl) closePopover();
        else openPopover();
      },
    }, keyIcon(16));

    function resolveModelInfo(ref) {
      if (!ref || !ref.includes('::')) return null;
      const sep = ref.indexOf('::');
      const pid = ref.slice(0, sep);
      const modelId = ref.slice(sep + 2);
      const prov = providers.find((p) => p.id === pid) || null;
      const meta = prov?.modelMeta?.[modelId] || null;
      const brand = resolveBrand(modelId, prov?.name || '', prov?.protocol || '', meta?.brand || prov?.brand || '');
      const contextWindow = meta?.contextWindow || prov?.contextWindow || inferContextWindow(modelId) || 0;
      return {
        ref,
        providerId: pid,
        providerName: prov?.name || '',
        protocol: prov?.protocol || 'openai',
        modelId,
        brand,
        contextWindow,
        contextLabel: formatContextWindow(contextWindow),
      };
    }

    const faceEl = el('span', {
      [TRIGGER_FACE_ATTR]: '',
      'aria-hidden': 'true',
    });

    function nativeSigOf(trigger) {
      if (!trigger) return '';
      const nm = extractNativeThinkingModel(trigger);
      if (nm?.selectedModel) {
        return `${nm.selectedModel.value ?? ''}|${nm.selectedModel.label ?? ''}`;
      }
      return String(trigger.getAttribute?.('data-model-label') || '').trim();
    }

    function clearPrimaryFace() {
      if (activeTriggerRef) {
        activeTriggerRef.removeAttribute?.(ACTIVE_TRIGGER_ATTR);
        activeTriggerRef = null;
      }
      if (faceEl.parentNode) faceEl.remove();
      nativeBaselineSig = '';
    }

    function syncPrimaryFace(trigger = document.querySelector?.(TRIGGER_SEL)) {
      const mode = settings.externalMode || 'native';
      const ref = settings.externalDefaultModel || '';
      if (mode !== 'direct' || !ref || !isRefEnabled(ref) || !trigger) {
        clearPrimaryFace();
        return;
      }
      // Watch native selectedModel: if user switched to another Gemini/Claude model in a submenu, auto-exit Direct mode!
      const curSig = nativeSigOf(trigger);
      if (!nativeBaselineSig) {
        nativeBaselineSig = curSig;
      } else if (curSig && curSig !== nativeBaselineSig) {
        nativeBaselineSig = '';
        clearPrimaryFace();
        void patchSetting({ externalMode: 'native' });
        return;
      }

      if (activeTriggerRef && activeTriggerRef !== trigger) {
        activeTriggerRef.removeAttribute?.(ACTIVE_TRIGGER_ATTR);
      }
      activeTriggerRef = trigger;

      const lang = L();
      const info = resolveModelInfo(ref);
      const short = shortModelName(ref) || ref;
      const tierId = getThinkingMemory(ref) || String(settings.externalThinkingLevel || '').trim().toLowerCase() || 'medium';
      const effortText = tierDisplayLabel(tierId, lang);

      trigger.setAttribute?.(ACTIVE_TRIGGER_ATTR, ref);
      faceEl.setAttribute(TRIGGER_FACE_ATTR, ref);
      faceEl.textContent = '';
      faceEl.append(
        brandIcon(info?.brand || 'custom', { size: 16 }),
        el('span', { class: 'min-w-0 overflow-hidden text-ellipsis whitespace-nowrap' },
          short,
          el('span', { class: 'opacity-70' }, ` ${effortText}`)),
        chevronDownIcon(14),
      );
      if (faceEl.parentNode !== trigger || faceEl.nextSibling !== null) {
        trigger.append(faceEl);
      }
    }

    function syncPill() {
      const lang = L();
      const on = isExternalOn();
      const mode = settings.externalMode || 'native';
      const ref = settings.externalDefaultModel || '';
      const short = shortModelName(ref);
      const info = resolveModelInfo(ref);
      pillEl.setAttribute('data-enabled', String(on));
      pillEl.setAttribute('data-mode', mode);
      pillEl.setAttribute('aria-pressed', String(on));
      pillEl.setAttribute('aria-label', tr(lang, 'Bật/tắt API ngoài', 'Toggle External API'));
      const activeDetail = !on
        ? tr(lang, 'Đang tắt — bấm để bật lại model API ngoài trong danh sách Model', 'Off — click to show external API models in the Model menu')
        : mode === 'direct'
          ? tr(lang, `Đang bật (Trực tiếp · ${short || 'API'}${info?.contextLabel ? ` · ${info.contextLabel}` : ''}) — bấm để tắt`, `On (Direct · ${short || 'API'}${info?.contextLabel ? ` · ${info.contextLabel}` : ''}) — click to turn off`)
          : mode === 'orchestrator'
            ? tr(lang, `Đang bật (Subagent · ${short || 'API'}) — bấm để tắt`, `On (Subagent · ${short || 'API'}) — click to turn off`)
            : tr(lang, 'Đang bật — chọn model API ngoài trong danh sách Model (chuột phải để cài đặt)', 'On — pick external API models in the Model menu (right-click for options)');
      pillEl.setAttribute('title', activeDetail);
      syncPrimaryFace();
    }

    function attachPill() {
      const trigger = document.querySelector(TRIGGER_SEL);
      if (!trigger) {
        clearPrimaryFace();
        return;
      }
      const anchor = flexAnchor(trigger);
      const parent = anchor?.parentNode;
      if (!parent) return;
      if (pillEl.parentNode !== parent || pillEl.nextSibling !== anchor) {
        parent.insertBefore(pillEl, anchor);
      }
      syncPill();
      syncPrimaryFace(trigger);
      // Keep inline thread attached cleanly if conversation view re-renders
      const st = getConvState();
      if (st.sessionData || st.pendingQueue.length) {
        ensureInlineThread();
        renderThread();
      } else if (threadEl) {
        unmountInlineThread();
      }
    }

    async function patchSetting(patch) {
      try {
        settings = await callRpc('settings.set', { patch });
        ctx.applySettings?.(settings);
        syncPill();
        if (popoverEl) renderPopover();
        if (threadEl) renderThread();
      } catch { /* ignore */ }
    }

    async function refreshProviders() {
      try {
        const res = await callRpc('providers.list', {});
        if (!disposed && Array.isArray(res?.providers)) {
          providers = res.providers;
          providersLoaded = true;
          const curRef = settings.externalDefaultModel || '';
          const enabledModels = allExternalModels();
          if (curRef && !isRefEnabled(curRef)) {
            const nextRef = enabledModels[0]?.ref || '';
            const patch = { externalDefaultModel: nextRef };
            if (!nextRef && (settings.externalMode || 'native') !== 'native') {
              patch.externalMode = 'native';
            }
            await patchSetting(patch);
          } else {
            syncPill();
            if (popoverEl) renderPopover();
            if (threadEl) renderThread();
          }
        }
      } catch { /* ignore */ }
    }

    function closePopover() {
      if (popoverEl) { popoverEl.remove(); popoverEl = null; }
    }

    function renderPopover() {
      if (!popoverEl) return;
      popoverEl.textContent = '';

      const lang = L();
      const mode = settings.externalMode || 'native';

      const modesBar = el('div', {
        class: 'agy-ext-modes inline-flex items-center rounded-lg border border-border bg-secondary/20 p-0.5 gap-0.5 select-none h-7 w-full',
        'data-slot': 'toggle-group',
      },
        [
          ['native', tr(lang, 'Mặc định', 'Default')],
          ['direct', tr(lang, 'Trực tiếp', 'Direct')],
          ['orchestrator', 'Subagent'],
        ].map(([m, label]) => el('button', {
          type: 'button',
          class: `agy-ext-mode-btn flex-1 inline-flex items-center justify-center transition-colors outline-none cursor-pointer border-none select-none h-full text-sm px-2 rounded-md whitespace-nowrap ${mode === m ? 'bg-background text-foreground' : 'bg-transparent text-muted-foreground hover:text-foreground'}`,
          'data-agy-lite-ext-mode': m,
          'data-active': String(mode === m),
          'data-pressed': mode === m ? '' : null,
          onclick: () => {
            if (m !== 'native') setLastExternalMode(m);
            void patchSetting({ externalMode: m, ...(m !== 'native' ? { externalInNativeMenu: true } : {}) });
          },
        }, label)));

      const modeHint = mode === 'direct'
        ? tr(lang, 'Gửi thẳng từ khung chat chính (0 quota Agy).', 'Send directly from main composer (0 Agy quota).')
        : mode === 'orchestrator'
          ? tr(lang, 'Antigravity giao việc cho subagent ngoài.', 'Antigravity delegates to external subagents.')
          : tr(lang, 'Chọn model API ngoài trực tiếp trong danh sách Model.', 'Pick external API models directly inside the Model menu.');

      const header = el('div', { class: 'px-1.5 pt-1 pb-1 flex flex-col gap-1.5' },
        el('div', { class: 'text-sm font-medium text-muted-foreground px-0.5' }, tr(lang, 'API ngoài', 'External API')),
        modesBar,
        el('div', { class: 'text-sm text-muted-foreground px-0.5 leading-snug' }, modeHint));

      const sep = () => el('div', { role: 'separator', class: 'h-px bg-border mx-1 my-1' });
      const actions = [
        el('button', {
          type: 'button',
          class: MENU_ITEM_CLS,
          'data-agy-lite-open-direct-chat': true,
          onclick: () => {
            closePopover();
            const firstEnabled = allExternalModels()[0]?.ref || '';
            const curRef = isRefEnabled(settings.externalDefaultModel) ? settings.externalDefaultModel : firstEnabled;
            if (!curRef) {
              openProvidersPanel();
              return;
            }
            if ((settings.externalMode || 'native') !== 'direct' || curRef !== settings.externalDefaultModel) {
              setLastExternalMode('direct');
              void patchSetting({ externalMode: 'direct', externalInNativeMenu: true, externalDefaultModel: curRef });
            }
            focusMainComposer();
          },
        }, chatIcon(15), el('span', { class: 'truncate' }, tr(lang, 'Mở Chat trực tiếp', 'Open Direct Chat'))),
        el('button', {
          type: 'button',
          class: MENU_ITEM_CLS,
          'data-agy-lite-manage-providers': true,
          onclick: () => { closePopover(); openProvidersPanel(); },
        }, keyIcon(15), el('span', { class: 'truncate' }, tr(lang, 'Quản lý API Key…', 'Manage API Keys…'))),
      ];

      popoverEl.append(header, sep(), ...actions);
    }

    function openPopover() {
      closePopover();
      const lang = L();
      const pop = el('div', { class: POPOVER_CLS, [POPOVER_ATTR]: '', role: 'dialog', 'aria-label': tr(lang, 'Cài đặt API ngoài', 'External API Options') });
      const rect = pillEl.getBoundingClientRect?.() ?? { left: 20, top: 400, bottom: 426 };
      const vw = globalThis.innerWidth || 1280;
      const vh = globalThis.innerHeight || 800;
      const left = Math.max(8, Math.min(Math.round(rect.left), vw - 260));
      const pos = rect.top > 240
        ? `left:${left}px;bottom:${Math.max(8, Math.round(vh - rect.top + 6))}px;`
        : `left:${left}px;top:${Math.max(8, Math.round(rect.bottom + 6))}px;`;
      pop.setAttribute('style', pos);
      document.body.append(pop);
      popoverEl = pop;
      renderPopover();
      refreshProviders();
    }

    function focusMainComposer() {
      try {
        const ce = document.querySelector?.(`${INPUT_BOX_SEL} [contenteditable="true"]`);
        ce?.focus?.();
      } catch { /* ignore */ }
    }

    function clearHiddenWelcome() {
      for (const elNode of hiddenWelcomeEls.splice(0)) {
        elNode?.removeAttribute?.(WELCOME_HIDDEN_ATTR);
      }
    }

    function hideWelcomeChildren(container) {
      const keep = new Set();
      for (const child of elementChildren(container)) {
        if (child === threadHostEl || child.hasAttribute?.(THREAD_HOST_ATTR) || child === threadEl) continue;
        child.setAttribute?.(WELCOME_HIDDEN_ATTR, 'true');
        keep.add(child);
      }
      // Restore elements from any previously hidden container that are no longer in the current keep set
      for (const prev of hiddenWelcomeEls) {
        if (!keep.has(prev)) prev?.removeAttribute?.(WELCOME_HIDDEN_ATTR);
      }
      hiddenWelcomeEls = [...keep];
    }

    function unmountInlineThread() {
      clearHiddenWelcome();
      if (threadEl) { threadEl.remove(); threadEl = null; }
      if (threadHostEl) { threadHostEl.remove(); threadHostEl = null; }
    }

    function ensureInlineThread() {
      if (!document?.body) return null;
      if (!threadEl) {
        threadEl = el('div', { [THREAD_ATTR]: '', role: 'region', 'aria-label': tr(L(), 'Hội thoại API ngoài', 'External API Conversation') });
      }

      // 1. Active Antigravity conversation with message scroll stack -> append at bottom of native chat scroll stack
      const autoScroll = document.querySelector?.('[data-testid="autoscroll-viewport"]');
      if (autoScroll) {
        clearHiddenWelcome();
        if (threadHostEl) { threadHostEl.remove(); threadHostEl = null; }
        const stack = autoScroll.querySelector?.('.flex.flex-col.gap-0\\.5')
          || autoScroll.firstElementChild?.firstElementChild
          || autoScroll.firstElementChild
          || autoScroll;
        if (threadEl.parentNode !== stack || threadEl.nextSibling !== null) {
          stack.append(threadEl);
        }
        return threadEl;
      }

      const composerBox = document.querySelector?.(INPUT_BOX_SEL)
        || document.querySelector?.('.surface-composer')
        || document.querySelector?.('.surface-composer-card');

      // 2. Empty / initial conversation inside [data-testid="conversation-view"] -> inline pane above composer
      const convView = document.querySelector?.('[data-testid="conversation-view"]');
      if (convView) {
        const viewportPane = elementChildren(convView).find((c) => {
          if (nodeContains(c, composerBox)) return false;
          const cls = String(c.className || '');
          return cls.includes('flex-grow') || cls.includes('min-h-0');
        });
        if (viewportPane) {
          hideWelcomeChildren(viewportPane);
          if (!threadHostEl || threadHostEl.parentNode !== viewportPane || threadHostEl.getAttribute?.(THREAD_HOST_ATTR) !== 'self-scroll') {
            threadHostEl?.remove();
            threadHostEl = el('div', { [THREAD_HOST_ATTR]: 'self-scroll', 'data-native-scrollbar': '' }, threadEl);
            viewportPane.append(threadHostEl);
          } else if (threadEl.parentNode !== threadHostEl) {
            threadHostEl.append(threadEl);
          }
          return threadEl;
        }
      }

      // 3. Antigravity Welcome / New Conversation screen (.agy-home) -> scrollable upper pane above bottom composer wrapper
      const home = document.querySelector?.('.agy-home');
      if (home) {
        const homeKids = elementChildren(home);
        const mainCol = homeKids.find((c) => elementChildren(c).length >= 2) || homeKids[0];
        if (mainCol) {
          const colKids = elementChildren(mainCol);
          const scrollPane = colKids.find((c) => {
            if (nodeContains(c, composerBox)) return false;
            const cls = String(c.className || '');
            return cls.includes('overflow-y-auto') || cls.includes('flex-1') || cls.includes('min-h-0');
          }) || colKids.find((c) => !nodeContains(c, composerBox));
          if (scrollPane) {
            hideWelcomeChildren(scrollPane);
            if (!threadHostEl || threadHostEl.parentNode !== scrollPane || threadHostEl.getAttribute?.(THREAD_HOST_ATTR) !== 'scroll-child') {
              threadHostEl?.remove();
              threadHostEl = el('div', { [THREAD_HOST_ATTR]: 'scroll-child' }, threadEl);
              scrollPane.append(threadHostEl);
            } else if (threadEl.parentNode !== threadHostEl) {
              threadHostEl.append(threadEl);
            }
            return threadEl;
          }
        }
      }

      // 4. Generic fallback for minimal / test DOM: insert cleanly BEFORE the outermost composer container
      //    (never inside .surface-composer or [data-testid="agent-input-box"]).
      clearHiddenWelcome();
      if (threadHostEl) { threadHostEl.remove(); threadHostEl = null; }
      const composerOuter = composerBox?.closest?.(INPUT_BOX_SEL)
        || composerBox?.closest?.('.surface-composer')
        || composerBox;
      const outerParent = composerOuter?.parentNode;
      if (outerParent && (threadEl.parentNode !== outerParent || threadEl.nextSibling !== composerOuter)) {
        outerParent.insertBefore(threadEl, composerOuter);
      } else if (!outerParent && threadEl.parentNode !== document.body) {
        document.body.append(threadEl);
      }
      return threadEl;
    }

    function stopPolling() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      pollConvKey = '';
      pollErrorCount = 0;
      pollInFlight = false;
    }

    function startPolling(targetConvKey = convKeyOf()) {
      const st = sessionsByConv.get(targetConvKey) || getConvState();
      if (!st.currentSessionId || disposed) return;
      if (pollTimer && pollConvKey === targetConvKey) return;
      if (pollTimer) stopPolling();
      pollConvKey = targetConvKey;
      pollErrorCount = 0;
      pollInFlight = false;
      pollTimer = setInterval(async () => {
        if (pollInFlight) return;
        const curSt = sessionsByConv.get(pollConvKey);
        if (disposed || !curSt || !curSt.currentSessionId) { stopPolling(); return; }
        pollInFlight = true;
        try {
          const res = await callRpc('external.poll', { sessionId: curSt.currentSessionId });
          if (res?.ok) {
            pollErrorCount = 0;
            curSt.sessionData = res;
            if (res.status !== 'running') {
              const finishedKey = pollConvKey;
              stopPolling();
              if (curSt.pendingQueue.length > 0) {
                const nextItem = curSt.pendingQueue.shift();
                void executePrompt(nextItem.text, nextItem.inputBox, curSt, finishedKey);
              }
            }
            if (convKeyOf() === targetConvKey && threadEl) renderThread();
          } else {
            pollErrorCount += 1;
            const code = res?.code || '';
            if (code === 'session-not-found' || pollErrorCount >= 15) {
              stopPolling();
              if (res?.error && curSt.sessionData) {
                curSt.sessionData = { ...curSt.sessionData, status: 'error', error: res.error };
              }
              if (convKeyOf() === targetConvKey && threadEl) renderThread();
            }
          }
        } catch (err) {
          pollErrorCount += 1;
          if (pollErrorCount >= 15) {
            stopPolling();
            if (curSt.sessionData) {
              curSt.sessionData = { ...curSt.sessionData, status: 'error', error: String(err?.message ?? err) };
            }
            if (convKeyOf() === targetConvKey && threadEl) renderThread();
          }
        } finally {
          pollInFlight = false;
        }
      }, POLL_MS);
    }

    async function executePrompt(text, inputBox = null, convState = getConvState(), convKey = convKeyOf()) {
      const ref = settings.externalDefaultModel || '';
      if (!ref || !isRefEnabled(ref)) {
        convState.sessionData = {
          status: 'error',
          error: !ref
            ? tr(L(), 'Chưa chọn Model API mặc định. Hãy thêm API key trong "Quản lý API Key…".', 'No default API model selected. Configure one in "Manage API Keys…".')
            : tr(L(), 'Nhà cung cấp của model này đang tắt. Hãy bật lại hoặc chọn model khác.', 'The provider for this model is disabled. Re-enable it or pick another model.'),
          messages: convState.sessionData?.messages || [],
        };
        ensureInlineThread();
        renderThread();
        return;
      }
      // Show optimistic user message right away inside the main chat viewport
      const prevMsgs = Array.isArray(convState.sessionData?.messages) ? convState.sessionData.messages : [];
      convState.sessionData = {
        ...(convState.sessionData || {}),
        status: 'running',
        error: '',
        messages: [...prevMsgs, { role: 'user', content: text }],
      };
      if (inputBox) clearNativeComposer(inputBox);
      ensureInlineThread();
      renderThread();

      const cwd = customCwd.trim() || activeWorkspaceFromStore(ctx.caps?.store);
      const cid = currentConversationId(globalThis.location?.pathname);
      const memLvl = getThinkingMemory(ref) || String(settings.externalThinkingLevel || '').trim().toLowerCase();
      const effThinking = ['off', 'low', 'medium', 'high'].includes(memLvl) ? memLvl : '';
      try {
        const res = await callRpc('external.run', {
          sessionId: convState.currentSessionId || undefined,
          target: ref,
          prompt: text,
          cwd,
          conversationId: cid || undefined,
          permission: settings.externalPermission || 'ask',
          mode: useAgentTools ? 'agent' : 'chat',
          thinkingLevel: effThinking,
          waitMs: 0,
        });
        if (res?.ok) {
          convState.currentSessionId = res.sessionId;
          convState.sessionData = res;
          if (convKeyOf() === convKey) {
            ensureInlineThread();
            renderThread();
          }
          if (res.status === 'running') {
            startPolling(convKey);
          } else if (convState.pendingQueue.length > 0) {
            const nextItem = convState.pendingQueue.shift();
            void executePrompt(nextItem.text, nextItem.inputBox, convState, convKey);
          }
        } else if (res?.code === 'session-busy') {
          // Sidecar session still finishing: queue cleanly & keep polling instead of throwing an error modal
          convState.pendingQueue.push({ text, inputBox: null });
          startPolling(convKey);
        } else {
          convState.sessionData = { ...(convState.sessionData || { messages: [] }), status: 'error', error: res?.error || 'Không gửi được yêu cầu.' };
          if (convKeyOf() === convKey) {
            ensureInlineThread();
            renderThread();
          }
        }
      } catch (e) {
        convState.sessionData = { ...(convState.sessionData || { messages: [] }), status: 'error', error: String(e?.message ?? e) };
        if (convKeyOf() === convKey) {
          ensureInlineThread();
          renderThread();
        }
      }
    }

    async function sendDirectPrompt(promptText, inputBox = null) {
      const text = String(promptText || '').trim();
      if (!text) return;
      const convKey = convKeyOf();
      const st = getConvState();
      if (st.sessionData?.status === 'running') {
        st.pendingQueue.push({ text, inputBox: null });
        if (inputBox) clearNativeComposer(inputBox);
        ensureInlineThread();
        renderThread();
        startPolling(convKey);
        return;
      }
      await executePrompt(text, inputBox, st, convKey);
    }

    function renderThread() {
      if (!threadEl) return;
      const st = getConvState();
      const sData = st.sessionData;
      const queued = st.pendingQueue;
      if (!sData && !queued.length) {
        unmountInlineThread();
        return;
      }

      threadEl.textContent = '';
      const lang = L();
      const running = sData?.status === 'running';
      const ref = settings.externalDefaultModel || '';
      const info = resolveModelInfo(ref);
      const modelLabel = shortModelName(ref) || tr(lang, 'Model ngoài', 'External Model');
      const effCwd = customCwd || activeWorkspaceFromStore(ctx.caps?.store);

      const headerBar = el('div', { class: 'agy-it-bar' },
        el('div', { class: 'flex items-center gap-2 min-w-0' },
          info ? brandIcon(info.brand, { size: 15 }) : keyIcon(14),
          el('span', { class: 'font-medium truncate' }, modelLabel),
          info?.contextLabel ? el('span', { class: 'text-[11px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground tabular-nums shrink-0' }, info.contextLabel) : null,
          el('span', { class: 'text-[11px] px-1.5 py-0.5 rounded-full bg-secondary text-secondary-foreground shrink-0' }, '0 quota Agy')),
        el('div', { class: 'flex items-center gap-1.5 shrink-0' },
          el('button', {
            type: 'button',
            class: BTN_CLS,
            'data-agy-lite-dc-tools-toggle': true,
            title: effCwd || '',
            onclick: () => { useAgentTools = !useAgentTools; renderThread(); },
          }, useAgentTools
            ? `${tr(lang, 'Công cụ: Bật', 'Tools: On')} (${settings.externalPermission || 'ask'})`
            : tr(lang, 'Chat thuần', 'Chat only')),
          running
            ? el('button', {
                type: 'button',
                class: BTN_CLS,
                'data-agy-lite-dc-stop': true,
                onclick: async () => {
                  st.pendingQueue = [];
                  await callRpc('external.cancel', { sessionId: st.currentSessionId });
                  stopPolling();
                  if (st.sessionData) st.sessionData.status = 'cancelled';
                  renderThread();
                },
              }, tr(lang, 'Dừng', 'Stop'))
            : null,
          el('button', {
            type: 'button',
            class: BTN_CLS,
            'data-agy-lite-dc-new': true,
            onclick: () => {
              stopPolling();
              st.currentSessionId = '';
              st.sessionData = null;
              st.pendingQueue = [];
              unmountInlineThread();
            },
          }, tr(lang, 'Xóa luồng', 'Clear'))));

      threadEl.append(headerBar);

      const msgs = (sData?.messages || []).filter((m) => m.role === 'user' || (m.role === 'assistant' && (m.content || m.reasoning)));
      for (const m of msgs) {
        if (m.role === 'user') {
          threadEl.append(el('div', { class: 'agy-it-user' }, String(m.content || '')));
        } else {
          const block = el('div', { class: 'agy-it-assistant' });
          if (m.reasoning) {
            block.append(el('details', { class: 'text-sm text-muted-foreground mb-0.5' },
              el('summary', { class: 'cursor-pointer select-none' }, tr(lang, 'Suy luận', 'Reasoning')),
              el('div', { class: 'pt-1 whitespace-pre-wrap' }, m.reasoning)));
          }
          block.append(renderSafeMarkdown(m.content));
          threadEl.append(block);
        }
      }

      // Optimistic pending user prompts waiting in queue
      for (const q of queued) {
        threadEl.append(el('div', { class: 'agy-it-user' }, q.text));
      }

      // Live streaming partial reply/reasoning while running
      if (running && (sData?.text || sData?.reasoning)) {
        const streamBlock = el('div', { class: 'agy-it-assistant', 'data-agy-lite-dc-streaming': 'true' });
        if (sData.reasoning) {
          streamBlock.append(el('details', { class: 'text-sm text-muted-foreground mb-0.5', open: true },
            el('summary', { class: 'cursor-pointer select-none' }, tr(lang, 'Đang suy luận…', 'Thinking…')),
            el('div', { class: 'pt-1 whitespace-pre-wrap' }, sData.reasoning)));
        }
        if (sData.text) {
          streamBlock.append(renderSafeMarkdown(sData.text));
        }
        threadEl.append(streamBlock);
      }

      if (sData?.steps?.length || sData?.touchedFiles?.length || running || sData?.error || sData?.usage?.total) {
        const metaBlock = el('div', { class: 'agy-it-assistant' });
        if (sData?.steps?.length) {
          metaBlock.append(el('div', { class: 'agy-dc-steps' },
            sData.steps.slice(-12).map((step) => el('span', { class: 'agy-dc-step' }, `${step.ok ? '✓' : '✗'} ${step.tool}${step.summary ? `: ${step.summary}` : ''}`))));
        }
        if (sData?.touchedFiles?.length) {
          metaBlock.append(el('div', { class: 'text-sm text-muted-foreground' }, `${tr(lang, 'File đã sửa', 'Touched files')}: ${sData.touchedFiles.join(', ')}`));
        }
        if (running) {
          const liveTps = Number.isFinite(sData?.latestTps) && sData.latestTps > 0 ? ` · ${sData.latestTps} tok/s` : '';
          metaBlock.append(el('div', { class: 'text-sm text-muted-foreground', 'data-agy-lite-dc-running': true },
            `${tr(lang, `Đang xử lý bằng ${modelLabel}…`, `Running ${modelLabel}…`)}${liveTps}`));
        }
        if (sData?.error) {
          metaBlock.append(el('div', { class: 'text-sm', style: 'color: var(--destructive, #e5534b)' }, `${tr(lang, 'Lỗi', 'Error')}: ${sData.error}`));
        }
        if (sData?.usage?.total) {
          const cw = sData.contextWindow || info?.contextWindow || 0;
          const lastIn = sData.lastInputTokens || sData.usage.input || 0;
          const cached = Number(sData.usage.cacheRead) || 0;
          const cachePct = cached > 0 && sData.usage.input > 0 ? Math.min(100, Math.round((cached / sData.usage.input) * 100)) : 0;
          const cacheText = cached > 0
            ? (cachePct > 0 ? ` (cache ${formatTokens(cached)} · ${cachePct}%)` : ` (cache ${formatTokens(cached)})`)
            : '';
          const pctText = cw > 0 && lastIn > 0 ? ` · Context ${formatTokens(lastIn)}/${formatContextWindow(cw)} (${Math.min(100, Math.round((lastIn / cw) * 100))}%)` : (cw > 0 ? ` · Context ${formatContextWindow(cw)}` : '');
          const tps = Number.isFinite(sData.avgTps) && sData.avgTps > 0
            ? sData.avgTps
            : (Number.isFinite(sData.latestTps) && sData.latestTps > 0 ? sData.latestTps : null);
          const tpsText = tps != null ? ` · ${tps} tok/s` : '';
          metaBlock.append(el('div', { class: 'text-xs text-muted-foreground tabular-nums' },
            `Token: in ${formatTokens(sData.usage.input)}${cacheText} · out ${formatTokens(sData.usage.output)} · ${tr(lang, 'tổng', 'total')} ${formatTokens(sData.usage.total)}${pctText}${tpsText}`));
        }
        threadEl.append(metaBlock);
      }

      // Scroll thread cleanly to bottom
      try {
        const scroller = threadHostEl?.getAttribute?.(THREAD_HOST_ATTR) === 'scroll-child'
          ? threadHostEl.parentNode
          : (threadHostEl || document.querySelector?.('[data-testid="autoscroll-viewport"]'));
        if (scroller && 'scrollTop' in scroller && 'scrollHeight' in scroller) {
          scroller.scrollTop = scroller.scrollHeight;
        }
      } catch { /* ignore */ }
    }

    function extractComposerText(inputBox) {
      const ce = inputBox?.querySelector?.('[contenteditable="true"]');
      return String(ce?.innerText ?? ce?.textContent ?? '').trim();
    }

    function clearNativeComposer(inputBox) {
      try {
        const vals = providerValues(inputBox);
        const ibCtx = vals.find((v) => v && v.inputBoxRef && typeof v.getLexicalEditor === 'function');
        const box = ibCtx?.inputBoxRef?.current;
        const editor = box?.lexicalRef?.current ?? ibCtx?.getLexicalEditor?.();
        const lex = ctx.caps?.lexical;
        if (editor && typeof editor.setEditorState === 'function' && lex?.IJ && lex?.LN) {
          editor.setEditorState(lex.IJ(editor, lex.LN([{ chunk: { case: 'text', value: '' } }])));
          box?.setMediaAttachments?.([]);
          return;
        }
      } catch { /* fall through to DOM */ }
      try {
        const ce = inputBox?.querySelector?.('[contenteditable="true"]');
        if (ce) ce.textContent = '';
      } catch { /* ignore */ }
    }

    function shouldInterceptComposer() {
      return settings.externalMode === 'direct' && Boolean(settings.externalDefaultModel);
    }

    function isMainComposer(inputBox) {
      if (!inputBox) return false;
      if (document.querySelector?.(`[${EDIT_TARGET_ATTR}]`)) return false;
      if (inputBox.closest?.(`[${EDIT_SLOT_ATTR}], [role="dialog"]`)) return false;
      const card = inputBox.querySelector?.('.surface-composer-card') ?? inputBox.closest?.('.surface-composer-card');
      return Boolean(card?.querySelector?.('[data-testid="model-selector-trigger"]'));
    }

    function hasOpenPopup() {
      const nodes = document.querySelectorAll?.(POPUP_SEL);
      if (!nodes?.length) return false;
      for (const p of nodes) {
        if (!p || p.nodeType !== 1) continue;
        if (p.getAttribute?.('aria-hidden') === 'true') continue;
        const hasContent = (p.childNodes?.length ?? 0) > 0 || String(p.textContent || '').trim().length > 0;
        if (!hasContent) continue;
        if (typeof p.getBoundingClientRect === 'function') {
          const r = p.getBoundingClientRect();
          if (r && r.width === 0 && r.height === 0) continue;
        }
        return true;
      }
      return false;
    }

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && popoverEl) {
        closePopover();
        return;
      }
      if (!shouldInterceptComposer()) return;
      if (ev.key !== 'Enter' || ev.shiftKey || ev.altKey || ev.isComposing || ev.keyCode === 229) return;
      if (hasOpenPopup()) return;
      const inEditor = ev.target?.closest?.(`${INPUT_BOX_SEL} [contenteditable="true"]`)
        || (ev.target?.getAttribute?.('contenteditable') === 'true' && ev.target?.closest?.(INPUT_BOX_SEL));
      if (!inEditor) return;
      const inputBox = ev.target.closest(INPUT_BOX_SEL);
      if (!isMainComposer(inputBox)) return;
      const text = extractComposerText(inputBox);
      if (!text) return;
      ev.preventDefault?.();
      ev.stopImmediatePropagation?.();
      ev.stopPropagation?.();
      sendDirectPrompt(text, inputBox);
    };

    const onClick = (ev) => {
      const t = ev.target;
      if (popoverEl && !t?.closest?.(`[${POPOVER_ATTR}], [${PILL_ATTR}]`)) {
        closePopover();
      }
      // If user clicked a leaf menuitem inside ANY native [role="menu"] (including tier submenus like Low/Medium/High/Extra High),
      // switch back from 'direct' to 'native' even if they chose the same underlying model+tier!
      if ((settings.externalMode || 'native') === 'direct') {
        const mi = t?.closest?.('[role="menuitem"],[role="menuitemradio"],[role="option"]');
        if (mi
          && !mi.closest?.(`[data-agy-lite-native-ext-section],[data-agy-lite-thinking-popover],[data-agy-lite-thinking-trigger],[${POPOVER_ATTR}]`)
          && !mi.hasAttribute?.('data-agy-lite-native-ext-item')
          && mi.getAttribute?.('aria-haspopup') !== 'menu') {
          const nt = String(mi.textContent || '');
          if (!/View Usage|Xem mức sử dụng|Upgrade|Nâng cấp/i.test(nt)) {
            closeActiveThinkingPopover();
            nativeBaselineSig = '';
            clearPrimaryFace();
            void patchSetting({ externalMode: 'native' });
          }
        }
      }
      if (!shouldInterceptComposer()) return;
      const sendBtn = t?.closest?.(SEND_BTN_SEL);
      if (!sendBtn || sendBtn.disabled) return;
      const inputBox = sendBtn.closest?.(INPUT_BOX_SEL) ?? document.querySelector?.(INPUT_BOX_SEL);
      if (!isMainComposer(inputBox)) return;
      const text = extractComposerText(inputBox);
      if (!text) return;
      ev.preventDefault?.();
      ev.stopImmediatePropagation?.();
      ev.stopPropagation?.();
      sendDirectPrompt(text, inputBox);
    };

    function allExternalModels() {
      const out = [];
      for (const p of enabledProviders()) {
        for (const m of (p.models || [])) {
          const mMeta = p.modelMeta?.[m] || null;
          const brand = resolveBrand(m, p.name, p.protocol, mMeta?.brand || p.brand || '');
          const cw = mMeta?.contextWindow || p.contextWindow || inferContextWindow(m) || 0;
          out.push({
            ref: `${p.id}::${m}`,
            providerName: p.name,
            modelId: m,
            brand,
            contextWindow: cw,
            contextLabel: formatContextWindow(cw),
          });
        }
      }
      return out;
    }

    function isNativeModelMenu(menu) {
      if (!menu || menu.nodeType !== 1) return false;
      if (menu.hasAttribute?.(POPOVER_ATTR) || menu.hasAttribute?.('data-agy-lite-select-popup')) return false;
      if (menu.querySelector?.('[data-agy-lite-native-ext-section]')) return false;
      const txt = String(menu.textContent || '');
      let hits = 0;
      if (/Gemini\s+4/i.test(txt)) hits++;
      if (/Claude\s+(?:Opus|Sonnet)/i.test(txt)) hits++;
      if (/Orchestrator/i.test(txt)) hits++;
      if (/View Usage|Xem mức sử dụng/i.test(txt)) hits++;
      return hits >= 2;
    }

    function dismissNativeMenu(menu) {
      try {
        const Ev = globalThis.KeyboardEvent;
        if (typeof Ev === 'function') {
          menu.dispatchEvent?.(new Ev('keydown', { key: 'Escape', bubbles: true }));
          document.dispatchEvent?.(new Ev('keydown', { key: 'Escape', bubbles: true }));
        }
      } catch { /* ignore */ }
    }

    function injectIntoNativeModelMenu(menu) {
      if (disposed || settings.externalInNativeMenu === false) return;
      if (!isNativeModelMenu(menu)) return;
      const items = allExternalModels();
      if (!items.length) return;

      const txt = String(menu.textContent || '');
      const hasViewUsage = /View Usage|Xem mức sử dụng/i.test(txt);
      const isOrchestratorMenu = !hasViewUsage && (
        (lastMenuContext.kind === 'orchestrator' && Date.now() - lastMenuContext.at < 4000)
        || Boolean(menu.closest?.('[role="dialog"]'))
      );
      if (isOrchestratorMenu && settings.externalSubagents === false) return;

      const lang = L();
      let effTargetMode = isOrchestratorMenu ? 'orchestrator' : composerExtTargetMode;

      if (!menu.hasAttribute?.('data-agy-lite-native-bound')) {
        menu.setAttribute?.('data-agy-lite-native-bound', 'true');
        const onMenuClick = (ev) => {
          if (disposed) return;
          if (ev.target?.closest?.('[data-agy-lite-native-ext-section],[data-agy-lite-thinking-popover],[data-agy-lite-thinking-trigger]')) return;
          const nativeItem = ev.target?.closest?.('[role="menuitem"],[role="option"],button');
          if (!nativeItem) return;
          const nt = String(nativeItem.textContent || '');
          if (/View Usage|Xem mức sử dụng|Upgrade|Nâng cấp/i.test(nt)) return;
          if (nativeItem.getAttribute?.('aria-haspopup') === 'menu') return;
          closeActiveThinkingPopover();
          if ((settings.externalMode || 'native') === 'direct') {
            nativeBaselineSig = '';
            clearPrimaryFace();
            void patchSetting({ externalMode: 'native' });
          }
        };
        menu.addEventListener?.('click', onMenuClick, true);
        boundNativeMenus.push([menu, onMenuClick]);
      }

      const sectionWrap = el('div', {
        'data-agy-lite-native-ext-section': effTargetMode,
        class: 'flex flex-col gap-px',
      });

      function renderSectionContent() {
        sectionWrap.textContent = '';
        sectionWrap.setAttribute('data-agy-lite-native-ext-section', effTargetMode);
        const curActiveMode = settings.externalMode || 'native';
        const curRef = settings.externalDefaultModel || '';

        const headerRight = !isOrchestratorMenu
          ? el('div', { class: 'inline-flex items-center gap-1 shrink-0' },
              el('div', { class: 'inline-flex items-center rounded-md border border-border bg-secondary/30 p-0.5 gap-0.5' },
                [
                  ['direct', tr(lang, 'Trực tiếp', 'Direct')],
                  ['orchestrator', 'Subagent'],
                ].map(([mVal, mLbl]) => el('button', {
                  type: 'button',
                  'data-agy-lite-native-ext-target': mVal,
                  'data-active': String(effTargetMode === mVal),
                  class: `px-1.5 py-0.5 rounded text-[11px] leading-none border-none cursor-pointer transition-colors ${effTargetMode === mVal ? 'bg-background text-foreground font-medium' : 'bg-transparent text-muted-foreground hover:text-foreground'}`,
                  onpointerdown: (ev) => { ev.stopPropagation?.(); },
                  onclick: (ev) => {
                    ev.preventDefault?.();
                    ev.stopPropagation?.();
                    effTargetMode = mVal;
                    composerExtTargetMode = mVal;
                    renderSectionContent();
                  },
                }, mLbl))),
              el('button', {
                type: 'button',
                'data-agy-lite-open-direct-chat': true,
                title: tr(lang, 'Mở Chat trực tiếp', 'Open Direct Chat'),
                class: 'inline-flex items-center justify-center w-5 h-5 rounded text-muted-foreground hover:text-foreground hover:bg-secondary border-none bg-transparent cursor-pointer',
                onpointerdown: (ev) => { ev.stopPropagation?.(); },
                onclick: (ev) => {
                  ev.preventDefault?.();
                  ev.stopPropagation?.();
                  closeActiveThinkingPopover();
                  dismissNativeMenu(menu);
                  if ((settings.externalMode || 'native') !== 'direct' && settings.externalDefaultModel) {
                    setLastExternalMode('direct');
                    void patchSetting({ externalMode: 'direct', externalInNativeMenu: true });
                  }
                  focusMainComposer();
                },
              }, chatIcon(13)),
              el('button', {
                type: 'button',
                'data-agy-lite-manage-providers': true,
                title: tr(lang, 'Quản lý API Key…', 'Manage API Keys…'),
                class: 'inline-flex items-center justify-center w-5 h-5 rounded text-muted-foreground hover:text-foreground hover:bg-secondary border-none bg-transparent cursor-pointer',
                onpointerdown: (ev) => { ev.stopPropagation?.(); },
                onclick: (ev) => {
                  ev.preventDefault?.();
                  ev.stopPropagation?.();
                  closeActiveThinkingPopover();
                  dismissNativeMenu(menu);
                  openProvidersPanel();
                },
              }, gearIcon(13)))
          : null;

        const secHeader = el('div', { class: 'px-2 py-1 flex items-center justify-between gap-2 select-none' },
          el('span', { class: 'text-xs font-medium text-muted-foreground' },
            isOrchestratorMenu
              ? tr(lang, 'API ngoài (Subagent)', 'External API (Subagent)')
              : tr(lang, 'API ngoài', 'External API')),
          headerRight);

        const rowNodes = items.map((it) => {
          const selected = curActiveMode === effTargetMode && curRef === it.ref;
          const thinkState = resolveExternalThinkingState({
            ref: it.ref,
            settings: { ...settings, externalMode: effTargetMode },
            providers,
            lang,
          });
          const curTierId = thinkState?.stops?.[thinkState.activeIndex]?.id || '';
          const effortSpan = curTierId
            ? el('span', {
                class: 'text-muted-foreground font-normal shrink-0',
                'data-agy-lite-ext-effort-label': curTierId,
              }, tierDisplayLabel(curTierId, lang))
            : null;

          const mainBtn = el('button', {
            type: 'button',
            role: 'menuitem',
            'data-agy-lite-native-ext-item': it.ref,
            'data-agy-lite-native-ext-mode': effTargetMode,
            class: 'flex items-center justify-between gap-2 flex-1 min-w-0 text-left px-2 py-1.5 text-compact outline-none no-focus-ring cursor-pointer border-none bg-transparent text-foreground',
            onclick: async (ev) => {
              ev.preventDefault?.();
              ev.stopPropagation?.();
              const remembered = getThinkingMemory(it.ref);
              setLastExternalMode(effTargetMode);
              nativeBaselineSig = nativeSigOf(document.querySelector?.(TRIGGER_SEL));
              await patchSetting({
                externalMode: effTargetMode,
                externalDefaultModel: it.ref,
                ...(remembered ? { externalThinkingLevel: remembered } : {}),
              });
              closeActiveThinkingPopover();
              dismissNativeMenu(menu);
            },
          },
          el('span', { class: 'flex items-center gap-2 min-w-0 flex-1' },
            brandIcon(it.brand, { size: 16 }),
            el('span', { class: 'truncate text-foreground' }, it.modelId),
            effortSpan,
            it.contextLabel ? el('span', { class: 'text-[11px] font-medium px-1.5 py-0.5 rounded-full bg-secondary text-muted-foreground shrink-0 tabular-nums' }, it.contextLabel) : null),
          selected ? checkIcon(16) : null);

          const chevronBtn = thinkState
            ? el('button', {
                type: 'button',
                'data-agy-lite-ext-think-chevron': it.ref,
                'aria-label': tr(lang, `Chọn mức suy luận cho ${it.modelId}`, `Choose thinking effort for ${it.modelId}`),
                title: tr(lang, 'Chọn mức suy luận (bấm để mở)', 'Choose thinking effort (click to open)'),
                class: 'inline-flex items-center justify-center w-6 h-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary/80 border-none bg-transparent cursor-pointer shrink-0',
                onpointerdown: (ev) => { ev.preventDefault?.(); ev.stopPropagation?.(); },
                onclick: (ev) => {
                  ev.preventDefault?.();
                  ev.stopPropagation?.();
                  const freshState = resolveExternalThinkingState({
                    ref: it.ref,
                    settings: { ...settings, externalMode: effTargetMode },
                    providers,
                    lang,
                  });
                  if (!freshState) return;
                  openThinkingEffortPopover({
                    anchorEl: chevronBtn,
                    state: freshState,
                    lang,
                    placement: 'side',
                    onSelectStop: (_idx, stop) => {
                      setThinkingMemory(it.ref, stop.id);
                      if (effortSpan) {
                        effortSpan.textContent = stop.label;
                        effortSpan.setAttribute('data-agy-lite-ext-effort-label', stop.id);
                      }
                      if (curRef === it.ref || !curRef) {
                        void patchSetting({ externalThinkingLevel: stop.id });
                      }
                      syncPrimaryFace();
                    },
                  });
                },
              }, chevronRightIcon(15))
            : null;

          return el('div', {
            class: `agy-overlay-item w-full transition-colors duration-150 select-none rounded-md flex items-center pr-1 ${selected ? 'bg-secondary text-foreground' : 'bg-transparent hover:bg-secondary'}`,
          }, mainBtn, chevronBtn);
        });

        sectionWrap.append(
          el('div', { role: 'separator', class: 'h-px bg-border mx-1 my-1' }),
          secHeader,
          ...rowNodes,
        );
      }

      renderSectionContent();

      const { parent, before } = findViewUsageAnchor(menu);
      if (before && before.parentNode === parent) parent.insertBefore(sectionWrap, before);
      else (parent || menu).append(sectionWrap);
    }

    function scanMenus(node) {
      if (!node || node.nodeType !== 1) return;
      if (node.matches?.('[role="menu"],[role="listbox"]')) {
        injectIntoNativeModelMenu(node);
        return;
      }
      for (const m of node.querySelectorAll?.('[role="menu"],[role="listbox"]') ?? []) {
        injectIntoNativeModelMenu(m);
      }
    }

    const onPointerDown = (ev) => {
      const t = ev.target;
      if (t?.closest?.(TRIGGER_SEL)) {
        lastMenuContext = { kind: 'composer', at: Date.now() };
        return;
      }
      const btn = t?.closest?.('button,[role="menuitem"]');
      if (btn) {
        const containerText = String(btn.parentElement?.parentElement?.textContent || btn.textContent || '');
        if (/Orchestrator Model|Executor Model|Mô hình điều phối|Mô hình thực thi|Orchestrator/i.test(containerText)) {
          lastMenuContext = { kind: 'orchestrator', at: Date.now() };
        }
      }
    };

    const onProvidersUpdated = () => { void refreshProviders(); };
    const onThinkingUpdated = () => { syncPrimaryFace(); };

    ctx.onSettings?.((next) => {
      if (disposed || !next) return;
      settings = next;
      syncPill();
      if (popoverEl) renderPopover();
      if (threadEl) renderThread();
    });

    if (typeof MutationObserver === 'function' && document.body) {
      menuObserver = new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes ?? []) scanMenus(n);
      });
      menuObserver.observe(document.body, { childList: true, subtree: true });
    }

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener?.('agy-lite:providers-updated', onProvidersUpdated);
    document.addEventListener?.('agy-lite:thinking-updated', onThinkingUpdated);
    const unsubTick = ctx.ticker?.subscribe?.(attachPill);
    void refreshProviders();
    attachPill();

    return () => {
      disposed = true;
      unsubTick?.();
      menuObserver?.disconnect?.();
      menuObserver = null;
      for (const [m, fn] of boundNativeMenus.splice(0)) {
        m.removeEventListener?.('click', fn, true);
        m.removeAttribute?.('data-agy-lite-native-bound');
      }
      closeActiveThinkingPopover();
      clearPrimaryFace();
      stopPolling();
      unmountInlineThread();
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener?.('agy-lite:providers-updated', onProvidersUpdated);
      document.removeEventListener?.('agy-lite:thinking-updated', onThinkingUpdated);
      closePopover();
      pillEl.remove();
      removeStyle();
    };
  },
};

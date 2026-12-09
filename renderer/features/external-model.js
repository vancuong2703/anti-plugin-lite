// External API model quick-switcher (Mode 1: Direct External Chat 0 Agy quota, Mode 2: Orchestrator/Subagent)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { currentConversationId } from '../core/conversation.js';
import { flexAnchor } from './composer-bar.js';
import { providerValues } from '../core/bindings.js';

const TRIGGER_SEL = '.surface-composer-card [data-testid="model-selector-trigger"]';
const INPUT_BOX_SEL = '[data-testid="agent-input-box"]';
const EDIT_TARGET_ATTR = 'data-agy-editing-target';
const EDIT_SLOT_ATTR = 'data-agy-editor-slot';
const SEND_BTN_SEL = '[data-testid="send-button"],button[aria-label="Send message"],button[data-agy-original-aria-label="Send message"],button[aria-label="Gửi tin nhắn"]';
const POPUP_SEL = '[role="listbox"],[role="menu"],[data-select-popup],[data-agy-lite-select-popup],[data-agy-lite-external-popover]';

const PILL_ATTR = 'data-agy-lite-external-pill';
const POPOVER_ATTR = 'data-agy-lite-external-popover';
const DRAWER_ATTR = 'data-agy-lite-direct-chat';
const POLL_MS = 600;

const KEY_ICON_D = 'M280-400q-33 0-56.5-23.5T200-480q0-33 23.5-56.5T280-560q33 0 56.5 23.5T360-480q0 33-23.5 56.5T280-400Zm0 160q-100 0-170-70T40-480q0-100 70-170t170-70q67 0 121.5 33t86.5 87h352l120 120-180 180-80-60-80 60-85-60h-47q-32 54-86.5 87T280-240Zm0-80q56 0 98.5-34t56.5-86h125l58 41 82-61 71 55 75-75-40-40H435q-14-52-56.5-86T280-640q-66 0-113 47t-47 113q0 66 47 113t113 47Z';
const CHECK_D = 'M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z';
const SEARCH_D = 'M781.69-136.92L530.46-388.16q-30,24.77-69,38.77t-80.69,14q-102.46,0-173.54-71.08T136.16-580t71.08-173.54t173.54-71.08t173.54,71.08T625.38-580q0,42.85-14.38,81.85t-38.38,67.85L823.84-179.08l-42.15,42.15ZM380.77-395.38q77.31,0 130.96-53.65T565.39-580T511.73-710.96T380.77-764.62T249.81-710.96T196.15-580t53.65,130.96t130.96,53.65Z';
const CHAT_D = 'M240-400h480v-80H240v80Zm0-120h480v-80H240v80Zm0-120h480v-80H240v80ZM80-80v-720q0-33 23.5-56.5T160-880h640q33 0 56.5 23.5T880-800v480q0 33-23.5 56.5T800-240H240L80-80Zm126-240h594v-480H160v525l46-45Zm-46 0v-480 480Z';

const CSS = `
[${PILL_ATTR}] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  margin-right: 2px;
  border-radius: 9999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--secondary-foreground, var(--foreground, #27272a));
  font-family: var(--font-sans, var(--agy-lite-font-family, inherit));
  font-size: var(--text-sm, 12px);
  font-weight: var(--font-weight-medium, 500);
  cursor: pointer;
  white-space: nowrap;
  max-width: 190px;
  flex-shrink: 0;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
[${PILL_ATTR}]:hover {
  background: var(--secondary, rgba(128,128,128,0.14));
  color: var(--foreground, inherit);
}
[${PILL_ATTR}][data-mode="direct"] {
  border-color: rgba(34, 197, 94, 0.45);
  background: rgba(34, 197, 94, 0.12);
  color: #22c55e;
  font-weight: 500;
}
[${PILL_ATTR}][data-mode="orchestrator"] {
  border-color: rgba(59, 130, 246, 0.45);
  background: rgba(59, 130, 246, 0.12);
  color: #3b82f6;
  font-weight: 500;
}
[${PILL_ATTR}] .agy-ext-pill-label {
  overflow: hidden;
  text-overflow: ellipsis;
}
[${POPOVER_ATTR}] {
  position: fixed;
  z-index: 2147483645;
  width: 280px;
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
[${POPOVER_ATTR}] .agy-ext-models {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
[${DRAWER_ATTR}] {
  position: fixed;
  right: 16px;
  bottom: 16px;
  width: min(560px, calc(100vw - 32px));
  height: min(640px, calc(100vh - 64px));
  z-index: 2147483640;
  display: flex;
  flex-direction: column;
  border-radius: var(--nux-radius-2xl, 20px);
  border: 1px solid var(--border);
  background: var(--background);
  color: var(--foreground);
  box-shadow: 0 18px 48px rgba(0,0,0,0.22);
  overflow: hidden;
  font-family: var(--agy-lite-font-family, inherit);
  font-size: var(--text-base, 14px);
}
[${DRAWER_ATTR}] .agy-dc-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
[${DRAWER_ATTR}] .agy-dc-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  font-size: var(--text-sm, 12px);
  flex-wrap: wrap;
}
[${DRAWER_ATTR}] .agy-dc-msgs {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
[${DRAWER_ATTR}] .agy-dc-msg {
  padding: 10px 12px;
  border-radius: var(--nux-radius-md, 12px);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
[${DRAWER_ATTR}] .agy-dc-msg[data-role="user"] {
  align-self: flex-end;
  max-width: 86%;
  background: var(--secondary);
}
[${DRAWER_ATTR}] .agy-dc-msg[data-role="assistant"] {
  align-self: stretch;
  background: transparent;
  border: 1px solid var(--border);
}
[${DRAWER_ATTR}] .agy-dc-code {
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--text-sm, 12px);
  overflow-x: auto;
  white-space: pre;
}
[${DRAWER_ATTR}] .agy-dc-steps {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 6px;
}
[${DRAWER_ATTR}] .agy-dc-step {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 9999px;
  background: var(--secondary);
  color: var(--muted-foreground);
  border: 1px solid var(--border);
}
[${DRAWER_ATTR}] .agy-dc-foot {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
}
[${DRAWER_ATTR}] textarea {
  flex: 1;
  min-height: 38px;
  max-height: 120px;
  resize: vertical;
  padding: 8px 12px;
  border-radius: var(--nux-radius-md, 12px);
  border: 1px solid var(--border);
  background: var(--muted);
  color: var(--foreground);
  font: inherit;
  font-size: var(--text-sm, 12px);
  outline: none;
}
`;

const POPOVER_CLS = 'agy-overlay surface-glass border rounded-lg bg-card text-foreground shadow-md outline-none no-focus-ring animate-slideIn overflow-hidden p-1 flex flex-col gap-px';
const MENU_ITEM_CLS = 'agy-overlay-item w-full text-left transition-colors duration-150 select-none rounded-md flex items-center gap-2 px-2 py-1.5 text-compact outline-none no-focus-ring cursor-pointer border-none bg-transparent text-secondary-foreground hover:bg-secondary hover:text-foreground';
const BTN_CLS = 'agy-button agy-button-sm inline-flex items-center justify-center rounded-full px-3 h-7 text-sm leading-none font-medium whitespace-nowrap shrink-0 bg-secondary text-secondary-foreground hover:bg-secondary/80 hover:text-foreground transition-colors cursor-pointer border-none outline-none no-focus-ring';
const BTN_PRIMARY_CLS = 'agy-button agy-button-sm inline-flex items-center justify-center rounded-full px-3 h-7 text-sm leading-none font-medium whitespace-nowrap shrink-0 bg-primary text-primary-foreground hover:opacity-90 transition-colors cursor-pointer border-none outline-none no-focus-ring';

function keyIcon(size = 14) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: KEY_ICON_D }));
}

function checkIcon(size = 18) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: CHECK_D }));
}

function searchIcon(size = 14) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'absolute left-2 text-muted-foreground pointer-events-none shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: SEARCH_D }));
}

function chatIcon(size = 15) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'shrink-0', 'aria-hidden': 'true' },
    svgEl('path', { d: CHAT_D }));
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
        frag.append(el('div', {}, trimmed));
      }
    }
  }
  return frag;
}

function activeWorkspaceFromStore(store) {
  try {
    const cid = currentConversationId(globalThis.location?.pathname);
    if (!cid) return '';
    const sum = store?.getState?.()?.trajectorySummaries?.summaries?.[cid];
    const uri = sum?.workspaces?.[0]?.workspaceFolderAbsoluteUri
      || sum?.workspaces?.[0]?.gitRootAbsoluteUri
      || sum?.trajectoryMetadata?.workspaces?.[0]?.workspaceFolderAbsoluteUri
      || '';
    if (!uri) return '';
    if (uri.startsWith('file:///')) {
      const dec = decodeURIComponent(uri.slice('file:///'.length));
      return /^[a-zA-Z]:/.test(dec) ? dec.replace(/\//g, '\\') : `/${dec}`;
    }
    return uri;
  } catch {
    return '';
  }
}

export const externalModelFeature = {
  id: 'external-model',
  settingKey: 'externalModels',
  // Mode/model/language/permission changes are applied in place via ctx.onSettings (no remount),
  // so the popover, drawer and current session survive a mode switch.
  extraSettingKeys: [],
  liveSettingKeys: ['language', 'externalMode', 'externalDefaultModel', 'externalSubagents', 'externalPermission'],
  requires: [],
  mount(ctx) {
    const callRpc = (m, p) => (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc.call(m, p));
    const removeStyle = injectStyle('external-model', CSS);
    let settings = ctx.settings ?? {};
    const L = () => getLang(settings);
    let providers = [];
    let popoverEl = null;
    let drawerEl = null;
    let pollTimer = null;
    let disposed = false;

    let currentSessionId = '';
    let sessionData = null;
    let useAgentTools = true;
    let customCwd = '';
    let drawerDraft = '';
    let searchQuery = '';

    const labelSpan = el('span', { class: 'agy-ext-pill-label' }, 'API');
    const pillEl = el('button', {
      type: 'button',
      [PILL_ATTR]: '',
      'data-mode': 'native',
      title: 'Chọn model API key ngoài (Trực tiếp 0 quota Agy / Subagent)',
      onclick: (ev) => {
        ev.stopPropagation?.();
        if (popoverEl) closePopover();
        else openPopover();
      },
    }, keyIcon(), labelSpan);

    function syncPill() {
      const lang = L();
      const mode = settings.externalMode || 'native';
      const ref = settings.externalDefaultModel || '';
      const short = shortModelName(ref);
      pillEl.setAttribute('data-mode', mode);
      pillEl.setAttribute('title', tr(lang, 'Chọn model API key ngoài (Trực tiếp 0 quota Agy / Subagent)', 'Select external API key model (Direct 0 Agy quota / Subagent)'));
      if (mode === 'direct') {
        labelSpan.textContent = short ? `${tr(lang, 'API trực tiếp', 'Direct API')} · ${short}` : tr(lang, 'API trực tiếp', 'Direct API');
      } else if (mode === 'orchestrator') {
        labelSpan.textContent = short ? `Subagent · ${short}` : tr(lang, 'Subagent ngoài', 'External Subagent');
      } else {
        labelSpan.textContent = 'API';
      }
    }

    function attachPill() {
      const trigger = document.querySelector(TRIGGER_SEL);
      if (!trigger) return;
      const anchor = flexAnchor(trigger);
      const parent = anchor?.parentNode;
      if (!parent) return;
      if (pillEl.parentNode !== parent || pillEl.nextSibling !== anchor) {
        parent.insertBefore(pillEl, anchor);
      }
      syncPill();
    }

    async function patchSetting(patch) {
      try {
        settings = await callRpc('settings.set', { patch });
        ctx.applySettings?.(settings);
        syncPill();
        if (popoverEl) renderPopover();
        if (drawerEl) renderDrawer();
      } catch { /* ignore */ }
    }

    async function refreshProviders() {
      try {
        const res = await callRpc('providers.list', {});
        if (!disposed && Array.isArray(res?.providers)) {
          providers = res.providers;
          if (popoverEl) renderPopover();
          if (drawerEl) renderDrawer();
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
      const currentRef = settings.externalDefaultModel || '';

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
          onclick: () => patchSetting({ externalMode: m }),
        }, label)));

      const modeHint = mode === 'direct'
        ? tr(lang, 'Gửi thẳng API ngoài (0 quota Agy).', 'Send directly via API key (0 Agy quota).')
        : mode === 'orchestrator'
          ? tr(lang, 'Antigravity giao việc cho subagent ngoài.', 'Antigravity delegates to external subagents.')
          : tr(lang, 'Dùng model & quota Antigravity.', 'Using native Antigravity models.');

      const header = el('div', { class: 'px-1.5 pt-1 pb-1 flex flex-col gap-1.5' },
        el('div', { class: 'text-sm font-medium text-muted-foreground px-0.5' }, tr(lang, 'Model API Key ngoài', 'External API Models')),
        modesBar,
        el('div', { class: 'text-sm text-muted-foreground px-0.5 leading-snug' }, modeHint));

      const totalModels = providers.reduce((n, p) => n + (Array.isArray(p.models) ? p.models.length : 0), 0);
      const searchWrap = totalModels > 4
        ? el('div', { class: 'px-1 pb-1' },
            el('div', { class: 'agy-field focus-within-ring relative flex items-center h-7 rounded-full bg-muted border border-border' },
              searchIcon(14),
              el('input', {
                type: 'text',
                value: searchQuery,
                placeholder: tr(lang, 'Tìm model…', 'Search models…'),
                class: 'w-full h-full !pl-7 pr-2.5 bg-transparent outline-none no-focus-ring text-sm text-foreground placeholder:text-muted-foreground',
                oninput: (ev) => { searchQuery = ev.target.value ?? ''; renderPopover(); },
              })))
        : null;

      const listBox = el('div', { class: 'agy-ext-models', 'data-native-scrollbar': '' });
      const q = searchQuery.trim().toLowerCase();
      let count = 0;
      for (const p of providers) {
        const ms = (p.models || []).filter((m) => !q || m.toLowerCase().includes(q) || p.name.toLowerCase().includes(q));
        if (!ms.length) continue;
        listBox.append(el('div', { class: 'text-sm font-medium text-muted-foreground px-2 pt-1 pb-0.5' }, p.name));
        for (const m of ms) {
          count++;
          const ref = `${p.id}::${m}`;
          const selected = ref === currentRef;
          listBox.append(el('button', {
            type: 'button',
            class: `agy-overlay-item w-full text-left transition-colors duration-150 select-none rounded-md flex items-center justify-between gap-2 px-2 py-1 text-compact outline-none no-focus-ring cursor-pointer border-none ${selected ? 'bg-secondary text-foreground' : 'bg-transparent text-secondary-foreground hover:bg-secondary hover:text-foreground'}`,
            'data-agy-lite-ext-model': ref,
            'data-selected': selected ? '' : null,
            onclick: async () => {
              const nextPatch = { externalDefaultModel: ref };
              if (mode === 'native') nextPatch.externalMode = 'direct';
              await patchSetting(nextPatch);
              closePopover();
            },
          },
          el('span', { class: 'truncate' }, m),
          selected ? checkIcon(18) : null));
        }
      }
      if (!count) {
        listBox.append(el('div', { class: 'text-sm text-muted-foreground px-2 py-1.5' },
          providers.length
            ? tr(lang, 'Không có model phù hợp.', 'No matching models.')
            : tr(lang, 'Chưa gắn API key nào.', 'No API keys configured yet.')));
      }

      const sep = () => el('div', { role: 'separator', class: 'h-px bg-border mx-1 my-1' });
      const actions = [
        el('button', {
          type: 'button',
          class: MENU_ITEM_CLS,
          'data-agy-lite-open-direct-chat': true,
          onclick: () => { closePopover(); openDrawer(); },
        }, chatIcon(15), el('span', { class: 'truncate' }, tr(lang, 'Mở Chat trực tiếp', 'Open Direct Chat'))),
        el('button', {
          type: 'button',
          class: MENU_ITEM_CLS,
          'data-agy-lite-manage-providers': true,
          onclick: () => {
            closePopover();
            try {
              const Ev = globalThis.CustomEvent;
              if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:open-panel', { detail: { page: 'providers' } }));
            } catch { /* ignore */ }
          },
        }, keyIcon(15), el('span', { class: 'truncate' }, tr(lang, 'Quản lý API Key…', 'Manage API Keys…'))),
      ];

      popoverEl.append(
        header,
        sep(),
        ...(searchWrap ? [searchWrap] : []),
        listBox,
        sep(),
        ...actions,
      );
    }

    function openPopover() {
      closePopover();
      const lang = L();
      const pop = el('div', { class: POPOVER_CLS, [POPOVER_ATTR]: '', role: 'dialog', 'aria-label': tr(lang, 'Chọn model API ngoài', 'Select external API model') });
      const rect = pillEl.getBoundingClientRect?.() ?? { left: 20, top: 400, bottom: 426 };
      const vw = globalThis.innerWidth || 1280;
      const vh = globalThis.innerHeight || 800;
      const left = Math.max(8, Math.min(Math.round(rect.left), vw - 288));
      const pos = rect.top > 240
        ? `left:${left}px;bottom:${Math.max(8, Math.round(vh - rect.top + 6))}px;`
        : `left:${left}px;top:${Math.max(8, Math.round(rect.bottom + 6))}px;`;
      pop.setAttribute('style', pos);
      document.body.append(pop);
      popoverEl = pop;
      renderPopover();
      refreshProviders();
    }

    function stopPolling() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    function startPolling() {
      if (pollTimer || !currentSessionId || disposed) return;
      pollTimer = setInterval(async () => {
        if (disposed || !currentSessionId) { stopPolling(); return; }
        try {
          const res = await callRpc('external.poll', { sessionId: currentSessionId });
          if (res?.ok) {
            sessionData = res;
            if (drawerEl) renderDrawer();
            if (res.status !== 'running') stopPolling();
          } else {
            stopPolling();
          }
        } catch {
          stopPolling();
        }
      }, POLL_MS);
    }

    async function sendDirectPrompt(promptText, inputBox = null) {
      const text = String(promptText || '').trim();
      if (!text) return;
      const ref = settings.externalDefaultModel || '';
      if (!ref) {
        openDrawer();
        sessionData = { status: 'error', error: 'Chưa chọn Model API mặc định. Hãy thêm API key trong "Quản lý API Key…".', messages: [] };
        renderDrawer();
        return;
      }
      openDrawer();
      const cwd = customCwd.trim() || activeWorkspaceFromStore(ctx.caps?.store);
      const cid = currentConversationId(globalThis.location?.pathname);
      try {
        const res = await callRpc('external.run', {
          sessionId: currentSessionId || undefined,
          target: ref,
          prompt: text,
          cwd,
          conversationId: cid || undefined,
          permission: settings.externalPermission || 'ask',
          mode: useAgentTools ? 'agent' : 'chat',
          waitMs: 0,
        });
        if (res?.ok) {
          currentSessionId = res.sessionId;
          sessionData = res;
          drawerDraft = '';
          if (inputBox) clearNativeComposer(inputBox);
          renderDrawer();
          if (res.status === 'running') startPolling();
        } else {
          sessionData = { ...(sessionData || { messages: [] }), status: 'error', error: res?.error || 'Không gửi được yêu cầu.' };
          renderDrawer();
        }
      } catch (e) {
        sessionData = { ...(sessionData || { messages: [] }), status: 'error', error: String(e?.message ?? e) };
        renderDrawer();
      }
    }

    function closeDrawer() {
      stopPolling();
      if (drawerEl) { drawerEl.remove(); drawerEl = null; }
    }

    function renderDrawer() {
      if (!drawerEl) return;
      drawerEl.textContent = '';
      const lang = L();
      const running = sessionData?.status === 'running';
      const ref = settings.externalDefaultModel || '';
      const modelLabel = shortModelName(ref) || tr(lang, 'Chưa chọn model', 'No model selected');
      const effCwd = customCwd || activeWorkspaceFromStore(ctx.caps?.store);

      const header = el('div', { class: 'agy-dc-hdr' },
        el('div', { class: 'flex items-center gap-2 min-w-0' },
          keyIcon(15),
          el('span', { class: 'font-medium truncate' }, `${tr(lang, 'Chat API trực tiếp', 'Direct API Chat')} · ${modelLabel}`),
          el('span', { class: 'text-[10px] font-semibold leading-none px-1.5 py-0.5 rounded-full bg-secondary text-secondary-foreground border border-border shrink-0' }, '0 quota Agy')),
        el('div', { class: 'flex items-center gap-1.5 shrink-0' },
          el('button', {
            type: 'button', class: BTN_CLS, 'data-agy-lite-dc-new': true,
            onclick: () => { stopPolling(); currentSessionId = ''; sessionData = null; renderDrawer(); },
          }, tr(lang, 'Phiên mới', 'New chat')),
          el('button', { type: 'button', class: BTN_CLS, 'data-agy-lite-dc-close': true, onclick: closeDrawer }, tr(lang, 'Đóng', 'Close'))));

      const cwdInput = el('input', {
        type: 'text',
        value: effCwd,
        placeholder: tr(lang, 'Thư mục workspace (cwd)…', 'Workspace directory (cwd)…'),
        class: 'agy-field flex-1 min-w-[140px] h-7 px-3 rounded-full bg-muted border border-border text-sm text-foreground placeholder:text-muted-foreground outline-none',
        oninput: (ev) => { customCwd = ev.target.value ?? ''; },
      });
      const subBar = el('div', { class: 'agy-dc-bar' },
        el('button', {
          type: 'button',
          class: BTN_CLS,
          'data-agy-lite-dc-tools-toggle': true,
          onclick: () => { useAgentTools = !useAgentTools; renderDrawer(); },
        }, useAgentTools
          ? `${tr(lang, 'Công cụ: Bật', 'Tools: On')} (${settings.externalPermission || 'ask'})`
          : tr(lang, 'Chế độ: Chat thuần', 'Mode: Chat only')),
        cwdInput);

      const msgsBox = el('div', { class: 'agy-dc-msgs', 'data-native-scrollbar': '' });
      const msgs = (sessionData?.messages || []).filter((m) => m.role === 'user' || (m.role === 'assistant' && (m.content || m.reasoning)));
      if (!msgs.length && !running) {
        msgsBox.append(el('div', { class: 'text-sm text-muted-foreground' }, tr(
          lang,
          'Nhập tin nhắn bên dưới hoặc gửi trực tiếp từ khung chat Antigravity khi đang chọn chế độ "Trực tiếp".',
          'Type below or send directly from the Antigravity composer while in "Direct" mode.',
        )));
      }
      for (const m of msgs) {
        const bubble = el('div', { class: 'agy-dc-msg', 'data-role': m.role });
        if (m.role === 'assistant' && m.reasoning) {
          bubble.append(el('details', { class: 'text-sm text-muted-foreground mb-1' },
            el('summary', { class: 'cursor-pointer' }, tr(lang, 'Suy luận', 'Reasoning')),
            el('div', { class: 'pt-1' }, m.reasoning)));
        }
        bubble.append(m.role === 'assistant' ? renderSafeMarkdown(m.content) : document.createTextNode(String(m.content || '')));
        msgsBox.append(bubble);
      }
      if (sessionData?.steps?.length) {
        msgsBox.append(el('div', { class: 'agy-dc-steps' },
          sessionData.steps.slice(-12).map((st) => el('span', { class: 'agy-dc-step' }, `${st.ok ? '✓' : '✗'} ${st.tool}${st.summary ? `: ${st.summary}` : ''}`))));
      }
      if (sessionData?.touchedFiles?.length) {
        msgsBox.append(el('div', { class: 'text-sm text-muted-foreground' }, `${tr(lang, 'File đã sửa', 'Touched files')}: ${sessionData.touchedFiles.join(', ')}`));
      }
      if (running) {
        msgsBox.append(el('div', { class: 'text-sm text-muted-foreground', 'data-agy-lite-dc-running': true }, tr(lang, 'Đang chạy model API ngoài…', 'Running external API model…')));
      }
      if (sessionData?.error) {
        msgsBox.append(el('div', { class: 'text-sm', style: 'color: var(--destructive, #e5534b)' }, `${tr(lang, 'Lỗi', 'Error')}: ${sessionData.error}`));
      }
      if (sessionData?.usage?.total) {
        msgsBox.append(el('div', { class: 'text-sm text-muted-foreground' },
          `Token: in ${sessionData.usage.input} · out ${sessionData.usage.output} · ${tr(lang, 'tổng', 'total')} ${sessionData.usage.total}`));
      }

      const ta = el('textarea', {
        placeholder: tr(lang, 'Hỏi hoặc giao việc cho model API ngoài… (Enter để gửi, Shift+Enter xuống dòng)', 'Ask or delegate to your external API model… (Enter to send, Shift+Enter for newline)'),
        'data-agy-lite-dc-input': true,
        oninput: (ev) => { drawerDraft = ev.target.value ?? ''; },
        onkeydown: (ev) => {
          if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
            ev.preventDefault?.();
            if (!running) sendDirectPrompt(drawerDraft);
          }
        },
      }, drawerDraft);
      ta.value = drawerDraft;

      const actionBtn = running
        ? el('button', {
            type: 'button', class: BTN_CLS, 'data-agy-lite-dc-stop': true,
            onclick: async () => {
              await callRpc('external.cancel', { sessionId: currentSessionId });
              stopPolling();
              if (sessionData) sessionData.status = 'cancelled';
              renderDrawer();
            },
          }, tr(lang, 'Dừng', 'Stop'))
        : el('button', {
            type: 'button', class: BTN_PRIMARY_CLS, 'data-agy-lite-dc-send': true,
            onclick: () => sendDirectPrompt(drawerDraft),
          }, tr(lang, 'Gửi', 'Send'));

      const footer = el('div', { class: 'agy-dc-foot' }, ta, actionBtn);
      drawerEl.append(header, subBar, msgsBox, footer);
    }

    function openDrawer() {
      if (!drawerEl) {
        drawerEl = el('aside', { [DRAWER_ATTR]: '', role: 'region', 'aria-label': tr(L(), 'Chat API trực tiếp', 'Direct API Chat') });
        document.body.append(drawerEl);
      }
      renderDrawer();
    }

    function extractComposerText(inputBox) {
      const ce = inputBox?.querySelector?.('[contenteditable="true"]');
      return String(ce?.innerText ?? ce?.textContent ?? '').trim();
    }

    // Best effort: empty the native composer after a successful direct send (Lexical editor via fiber,
    // else the contenteditable DOM).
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

    // Direct mode sends the main conversation composer's text only (attachments and @mentions are not
    // forwarded). Never intercept an inline message edit (F10), a dialog composer or any secondary composer.
    function isMainComposer(inputBox) {
      if (!inputBox) return false;
      if (document.querySelector?.(`[${EDIT_TARGET_ATTR}]`)) return false;
      if (inputBox.closest?.(`[${EDIT_SLOT_ATTR}], [role="dialog"]`)) return false;
      // Structural: the main composer is tied to the card that holds the model selector trigger.
      // Live 2.38 nests the card inside agent-input-box; accept the card as an ancestor too.
      const card = inputBox.querySelector?.('.surface-composer-card') ?? inputBox.closest?.('.surface-composer-card');
      return Boolean(card?.querySelector?.('[data-testid="model-selector-trigger"]'));
    }

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && popoverEl) {
        closePopover();
        return;
      }
      if (!shouldInterceptComposer()) return;
      if (ev.key !== 'Enter' || ev.shiftKey || ev.altKey || ev.isComposing || ev.keyCode === 229) return;
      if (document.querySelector?.(POPUP_SEL)) return;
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
      if (popoverEl && !ev.target?.closest?.(`[${POPOVER_ATTR}], [${PILL_ATTR}]`)) {
        closePopover();
      }
      if (!shouldInterceptComposer()) return;
      const sendBtn = ev.target?.closest?.(SEND_BTN_SEL);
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

    ctx.onSettings?.((next) => {
      if (disposed || !next) return;
      settings = next;
      syncPill();
      if (popoverEl) renderPopover();
      if (drawerEl) renderDrawer();
    });

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onClick, true);
    const unsubTick = ctx.ticker?.subscribe?.(attachPill);
    attachPill();

    return () => {
      disposed = true;
      unsubTick?.();
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick, true);
      closePopover();
      closeDrawer();
      pillEl.remove();
      removeStyle();
    };
  },
};

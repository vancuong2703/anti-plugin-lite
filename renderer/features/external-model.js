// External API model quick-switcher (Mode 1: Direct External Chat 0 Agy quota, Mode 2: Orchestrator/Subagent)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { currentConversationId } from '../core/conversation.js';
import { flexAnchor } from './composer-bar.js';

const TRIGGER_SEL = '.surface-composer-card [data-testid="model-selector-trigger"]';
const INPUT_BOX_SEL = '[data-testid="agent-input-box"]';
const SEND_BTN_SEL = '[data-testid="send-button"],button[aria-label="Send message"],button[data-agy-original-aria-label="Send message"],button[aria-label="Gửi tin nhắn"]';
const POPUP_SEL = '[role="listbox"],[role="menu"],[data-select-popup],[data-agy-lite-select-popup],[data-agy-lite-external-popover]';

const PILL_ATTR = 'data-agy-lite-external-pill';
const POPOVER_ATTR = 'data-agy-lite-external-popover';
const DRAWER_ATTR = 'data-agy-lite-direct-chat';
const POLL_MS = 600;

const KEY_ICON_D = 'M280-400q-33 0-56.5-23.5T200-480q0-33 23.5-56.5T280-560q33 0 56.5 23.5T360-480q0 33-23.5 56.5T280-400Zm0 160q-100 0-170-70T40-480q0-100 70-170t170-70q67 0 121.5 33t86.5 87h352l120 120-180 180-80-60-80 60-85-60h-47q-32 54-86.5 87T280-240Zm0-80q56 0 98.5-34t56.5-86h125l58 41 82-61 71 55 75-75-40-40H435q-14-52-56.5-86T280-640q-66 0-113 47t-47 113q0 66 47 113t113 47Z';
const CHECK_D = 'M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z';

const CSS = `
[${PILL_ATTR}] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  margin-right: 4px;
  border-radius: 9999px;
  border: 1px solid var(--border, rgba(128,128,128,0.28));
  background: transparent;
  color: var(--muted-foreground, #8a8f98);
  font-size: 11.5px;
  font-weight: 500;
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
  border-color: rgba(34, 197, 94, 0.55);
  background: rgba(34, 197, 94, 0.12);
  color: #22c55e;
}
[${PILL_ATTR}][data-mode="orchestrator"] {
  border-color: rgba(59, 130, 246, 0.55);
  background: rgba(59, 130, 246, 0.12);
  color: #3b82f6;
}
[${PILL_ATTR}] .agy-ext-pill-label {
  overflow: hidden;
  text-overflow: ellipsis;
}
[${POPOVER_ATTR}] {
  position: fixed;
  z-index: 2147483645;
  width: 310px;
  max-width: calc(100vw - 16px);
  font-size: 12.5px;
}
[${POPOVER_ATTR}] .agy-ext-modes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
}
[${POPOVER_ATTR}] .agy-ext-mode-btn {
  padding: 5px 6px;
  border-radius: 7px;
  border: 1px solid var(--border, rgba(128,128,128,0.25));
  background: transparent;
  color: var(--muted-foreground, #8a8f98);
  font-size: 11px;
  cursor: pointer;
  text-align: center;
}
[${POPOVER_ATTR}] .agy-ext-mode-btn[data-active="true"] {
  background: var(--secondary, rgba(128,128,128,0.2));
  color: var(--foreground, inherit);
  border-color: var(--foreground, currentColor);
  font-weight: 600;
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
  border-radius: 14px;
  border: 1px solid var(--border, rgba(128,128,128,0.3));
  background: var(--background, #141416);
  color: var(--foreground, #f4f4f5);
  box-shadow: 0 18px 48px rgba(0,0,0,0.36);
  overflow: hidden;
  font-size: 13px;
}
[${DRAWER_ATTR}] .agy-dc-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border, rgba(128,128,128,0.2));
}
[${DRAWER_ATTR}] .agy-dc-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border, rgba(128,128,128,0.16));
  font-size: 11.5px;
  flex-wrap: wrap;
}
[${DRAWER_ATTR}] .agy-dc-msgs {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
[${DRAWER_ATTR}] .agy-dc-msg {
  padding: 9px 11px;
  border-radius: 10px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
[${DRAWER_ATTR}] .agy-dc-msg[data-role="user"] {
  align-self: flex-end;
  max-width: 86%;
  background: var(--secondary, rgba(128,128,128,0.2));
}
[${DRAWER_ATTR}] .agy-dc-msg[data-role="assistant"] {
  align-self: stretch;
  background: transparent;
  border: 1px solid var(--border, rgba(128,128,128,0.2));
}
[${DRAWER_ATTR}] .agy-dc-code {
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--sidebar-muted, rgba(128,128,128,0.14));
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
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
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--secondary, rgba(128,128,128,0.16));
  color: var(--muted-foreground, #8a8f98);
}
[${DRAWER_ATTR}] .agy-dc-foot {
  display: flex;
  gap: 6px;
  padding: 10px 12px;
  border-top: 1px solid var(--border, rgba(128,128,128,0.2));
}
[${DRAWER_ATTR}] textarea {
  flex: 1;
  min-height: 38px;
  max-height: 120px;
  resize: vertical;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(128,128,128,0.3));
  background: var(--sidebar-muted, rgba(128,128,128,0.12));
  color: inherit;
  font: inherit;
  outline: none;
}
`;

const POPOVER_CLS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring p-2 flex flex-col gap-2';
const BTN_CLS = 'agy-button agy-button-sm inline-flex items-center justify-center rounded-md px-2.5 h-7 text-xs font-medium bg-secondary text-secondary-foreground hover:text-foreground cursor-pointer border-none';

function keyIcon(size = 13) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true' },
    svgEl('path', { d: KEY_ICON_D }));
}

function checkIcon(size = 13) {
  return svgEl('svg', { width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true' },
    svgEl('path', { d: CHECK_D }));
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
    const cid = currentConversationId();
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
  extraSettingKeys: ['language', 'externalMode', 'externalDefaultModel', 'externalSubagents', 'externalPermission'],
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

      const modesBar = el('div', { class: 'agy-ext-modes' },
        [
          ['native', tr(lang, 'Mặc định', 'Default')],
          ['direct', tr(lang, 'Trực tiếp', 'Direct')],
          ['orchestrator', 'Subagent'],
        ].map(([m, label]) => el('button', {
          type: 'button',
          class: 'agy-ext-mode-btn',
          'data-agy-lite-ext-mode': m,
          'data-active': String(mode === m),
          onclick: () => patchSetting({ externalMode: m }),
        }, label)));

      const modeHint = mode === 'direct'
        ? tr(lang, 'Kiểu 1: Gửi thẳng tới API key ngoài (0 tốn quota Antigravity).', 'Mode 1: Send directly via external API key (0 Antigravity quota).')
        : mode === 'orchestrator'
          ? tr(lang, 'Kiểu 2: Antigravity làm Orchestrator và giao việc cho model API ngoài.', 'Mode 2: Antigravity orchestrates and delegates work to your external API model.')
          : tr(lang, 'Đang dùng model & quota Antigravity gốc.', 'Using native Antigravity models & quota.');

      const searchInput = el('input', {
        type: 'text',
        value: searchQuery,
        placeholder: 'Tìm model API ngoài…',
        class: 'w-full h-7 px-2 rounded-md bg-sidebar-muted border border-border text-xs text-foreground outline-none',
        oninput: (ev) => { searchQuery = ev.target.value ?? ''; renderPopover(); },
      });

      const listBox = el('div', { class: 'agy-ext-models' });
      const q = searchQuery.trim().toLowerCase();
      let count = 0;
      for (const p of providers) {
        const ms = (p.models || []).filter((m) => !q || m.toLowerCase().includes(q) || p.name.toLowerCase().includes(q));
        if (!ms.length) continue;
        listBox.append(el('div', { class: 'text-[11px] font-medium text-muted-foreground px-1.5 pt-1' }, `${p.name} (${p.protocol})`));
        for (const m of ms) {
          count++;
          const ref = `${p.id}::${m}`;
          const selected = ref === currentRef;
          listBox.append(el('button', {
            type: 'button',
            class: 'w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md text-left text-xs cursor-pointer hover:bg-secondary border-none bg-transparent text-foreground',
            'data-agy-lite-ext-model': ref,
            onclick: async () => {
              const nextPatch = { externalDefaultModel: ref };
              if (mode === 'native') nextPatch.externalMode = 'direct';
              await patchSetting(nextPatch);
              closePopover();
            },
          },
          el('span', { class: 'truncate' }, m),
          selected ? checkIcon() : null));
        }
      }
      if (!count) {
        listBox.append(el('div', { class: 'text-xs text-muted-foreground px-1.5 py-2' },
          providers.length ? 'Không có model phù hợp.' : 'Chưa gắn API key nào. Bấm "Quản lý API Key…" bên dưới.'));
      }

      const footer = el('div', { class: 'flex items-center justify-between gap-1.5 pt-1 border-t border-border' },
        el('button', {
          type: 'button',
          class: BTN_CLS,
          'data-agy-lite-open-direct-chat': true,
          onclick: () => { closePopover(); openDrawer(); },
        }, 'Mở Chat trực tiếp'),
        el('button', {
          type: 'button',
          class: BTN_CLS,
          'data-agy-lite-manage-providers': true,
          onclick: () => {
            closePopover();
            try {
              const Ev = globalThis.CustomEvent;
              if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:open-panel', { detail: { page: 'providers' } }));
            } catch { /* ignore */ }
          },
        }, 'Quản lý API Key…'));

      popoverEl.append(
        el('div', { class: 'text-xs font-medium px-0.5' }, 'Model API Key ngoài'),
        modesBar,
        el('div', { class: 'text-[11px] text-muted-foreground px-0.5' }, modeHint),
        searchInput,
        listBox,
        footer,
      );
    }

    function openPopover() {
      closePopover();
      const pop = el('div', { class: POPOVER_CLS, [POPOVER_ATTR]: '', role: 'dialog', 'aria-label': 'Chọn model API ngoài' });
      const rect = pillEl.getBoundingClientRect?.() ?? { left: 20, top: 400, bottom: 426 };
      const vw = globalThis.innerWidth || 1280;
      const vh = globalThis.innerHeight || 800;
      const left = Math.max(8, Math.min(rect.left, vw - 318));
      const top = rect.top > 360 ? Math.max(8, rect.top - 340) : Math.min(vh - 350, rect.bottom + 6);
      pop.setAttribute('style', `left:${left}px;top:${top}px;`);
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

    async function sendDirectPrompt(promptText) {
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
      const cid = currentConversationId();
      try {
        const res = await callRpc('external.run', {
          sessionId: currentSessionId || undefined,
          target: ref,
          prompt: text,
          cwd,
          conversationId: cid || undefined,
          permission: settings.externalPermission || 'workspace-write',
          mode: useAgentTools ? 'agent' : 'chat',
          waitMs: 0,
        });
        if (res?.ok) {
          currentSessionId = res.sessionId;
          sessionData = res;
          drawerDraft = '';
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
      const running = sessionData?.status === 'running';
      const ref = settings.externalDefaultModel || '';
      const modelLabel = shortModelName(ref) || 'Chưa chọn model';
      const effCwd = customCwd || activeWorkspaceFromStore(ctx.caps?.store);

      const header = el('div', { class: 'agy-dc-hdr' },
        el('div', { class: 'flex items-center gap-2 min-w-0' },
          keyIcon(15),
          el('span', { class: 'font-medium truncate' }, `Chat API trực tiếp · ${modelLabel}`),
          el('span', { class: 'text-[11px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground shrink-0' }, '0 quota Agy')),
        el('div', { class: 'flex items-center gap-1.5 shrink-0' },
          el('button', {
            type: 'button', class: BTN_CLS, 'data-agy-lite-dc-new': true,
            onclick: () => { stopPolling(); currentSessionId = ''; sessionData = null; renderDrawer(); },
          }, 'Phiên mới'),
          el('button', { type: 'button', class: BTN_CLS, 'data-agy-lite-dc-close': true, onclick: closeDrawer }, 'Đóng')));

      const cwdInput = el('input', {
        type: 'text',
        value: effCwd,
        placeholder: 'Thư mục workspace (cwd)…',
        class: 'flex-1 min-w-[140px] h-6 px-2 rounded bg-sidebar-muted border border-border text-[11px] text-foreground outline-none',
        oninput: (ev) => { customCwd = ev.target.value ?? ''; },
      });
      const subBar = el('div', { class: 'agy-dc-bar' },
        el('button', {
          type: 'button',
          class: BTN_CLS,
          'data-agy-lite-dc-tools-toggle': true,
          onclick: () => { useAgentTools = !useAgentTools; renderDrawer(); },
        }, useAgentTools ? `Công cụ: Bật (${settings.externalPermission || 'workspace-write'})` : 'Chế độ: Chat thuần'),
        cwdInput);

      const msgsBox = el('div', { class: 'agy-dc-msgs' });
      const msgs = (sessionData?.messages || []).filter((m) => m.role === 'user' || (m.role === 'assistant' && (m.content || m.reasoning)));
      if (!msgs.length && !running) {
        msgsBox.append(el('div', { class: 'text-xs text-muted-foreground' },
          'Nhập tin nhắn bên dưới hoặc gửi trực tiếp từ khung chat Antigravity khi đang chọn chế độ "Trực tiếp".'));
      }
      for (const m of msgs) {
        const bubble = el('div', { class: 'agy-dc-msg', 'data-role': m.role });
        if (m.role === 'assistant' && m.reasoning) {
          bubble.append(el('details', { class: 'text-xs text-muted-foreground mb-1' },
            el('summary', { class: 'cursor-pointer' }, 'Suy luận'),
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
        msgsBox.append(el('div', { class: 'text-xs text-muted-foreground' }, `File đã sửa: ${sessionData.touchedFiles.join(', ')}`));
      }
      if (running) {
        msgsBox.append(el('div', { class: 'text-xs text-muted-foreground', 'data-agy-lite-dc-running': true }, 'Đang chạy model API ngoài…'));
      }
      if (sessionData?.error) {
        msgsBox.append(el('div', { class: 'text-xs', style: 'color: var(--destructive, #e5534b)' }, `Lỗi: ${sessionData.error}`));
      }
      if (sessionData?.usage?.total) {
        msgsBox.append(el('div', { class: 'text-[11px] text-muted-foreground' },
          `Token: in ${sessionData.usage.input} · out ${sessionData.usage.output} · tổng ${sessionData.usage.total}`));
      }

      const ta = el('textarea', {
        placeholder: 'Hỏi hoặc giao việc cho model API ngoài… (Enter để gửi, Shift+Enter xuống dòng)',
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
          }, 'Dừng')
        : el('button', {
            type: 'button', class: BTN_CLS, 'data-agy-lite-dc-send': true,
            onclick: () => sendDirectPrompt(drawerDraft),
          }, 'Gửi');

      const footer = el('div', { class: 'agy-dc-foot' }, ta, actionBtn);
      drawerEl.append(header, subBar, msgsBox, footer);
    }

    function openDrawer() {
      if (!drawerEl) {
        drawerEl = el('aside', { [DRAWER_ATTR]: '', role: 'region', 'aria-label': 'Chat API trực tiếp' });
        document.body.append(drawerEl);
      }
      renderDrawer();
    }

    function extractComposerText(inputBox) {
      const ce = inputBox?.querySelector?.('[contenteditable="true"]');
      return String(ce?.innerText ?? ce?.textContent ?? '').trim();
    }

    function shouldInterceptComposer() {
      return settings.externalMode === 'direct' && Boolean(settings.externalDefaultModel);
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
      const text = extractComposerText(inputBox);
      if (!text) return;
      ev.preventDefault?.();
      ev.stopImmediatePropagation?.();
      ev.stopPropagation?.();
      sendDirectPrompt(text);
    };

    const onClick = (ev) => {
      if (popoverEl && !ev.target?.closest?.(`[${POPOVER_ATTR}], [${PILL_ATTR}]`)) {
        closePopover();
      }
      if (!shouldInterceptComposer()) return;
      const sendBtn = ev.target?.closest?.(SEND_BTN_SEL);
      if (!sendBtn || sendBtn.disabled) return;
      const inputBox = sendBtn.closest?.(INPUT_BOX_SEL) ?? document.querySelector?.(INPUT_BOX_SEL);
      if (!inputBox) return;
      const text = extractComposerText(inputBox);
      if (!text) return;
      ev.preventDefault?.();
      ev.stopImmediatePropagation?.();
      ev.stopPropagation?.();
      sendDirectPrompt(text);
    };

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

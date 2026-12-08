import { el, svgEl, injectStyle } from '../core/dom.js';
import { SETTINGS_UI } from '../settings-ui.js';

const SIDEBAR = '[role="navigation"][aria-label="Sidebar"]';
const SETTINGS_BTN = '[data-testid="settings-button"]';
const ENTRY = '[data-agy-lite-entry]';
const TABS = [['stats', 'Thống kê'], ['import', 'Nhập hội thoại'], ['settings', 'Cài đặt']];

export const AGY_LITE_ICON_PATHS = ['M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z', 'M16 8 2 22', 'M17.5 15H9'];

function icon(size) {
  return svgEl('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  }, AGY_LITE_ICON_PATHS.map((d) => svgEl('path', { d })));
}

const classOf = (n) => (n && (n.className || n.getAttribute?.('class'))) || '';

const CSS = `
[data-agy-lite-entry][data-agy-lite-fallback]{display:flex;align-items:center;gap:8px;padding:6px 12px;margin:2px 4px;border-radius:6px;cursor:pointer;font-size:13px;color:var(--foreground,inherit);background:transparent;border:0;width:calc(100% - 8px);text-align:left}
[data-agy-lite-entry][data-agy-lite-fallback]:hover{background:var(--accent,rgba(128,128,128,.18))}
[data-agy-lite-entry][data-active="true"]{background:var(--sidebar-muted,rgba(128,128,128,.18))}
[data-agy-lite-panel]{position:fixed;top:0;bottom:0;right:0;left:0;z-index:50;display:flex;flex-direction:column;background:var(--background,#1e1e1e);color:var(--foreground,#ddd);font-size:13px}
.agy-lite-head{display:flex;align-items:center;gap:8px;padding:12px 20px;border-bottom:1px solid var(--border,rgba(128,128,128,.35));font-size:15px;font-weight:600}
.agy-lite-head .agy-lite-title{flex:1}
.agy-lite-close{width:28px;height:28px;border-radius:6px;cursor:pointer;color:inherit;background:transparent;border:0;font-size:18px;line-height:1}
.agy-lite-close:hover{background:var(--muted,rgba(128,128,128,.2))}
.agy-lite-pagebody{flex:1;min-height:0;display:flex}
.agy-lite-tabs{width:200px;flex:none;display:flex;flex-direction:column;gap:2px;padding:12px 8px;border-right:1px solid var(--border,rgba(128,128,128,.35))}
.agy-lite-tab{padding:6px 12px;cursor:pointer;border-radius:6px;opacity:.7}
.agy-lite-tab:hover{opacity:1}
.agy-lite-tab[aria-selected="true"]{opacity:1;background:var(--muted,rgba(128,128,128,.2))}
.agy-lite-scroll{flex:1;min-width:0;overflow:auto;padding:12px 24px}
.agy-lite-body{max-width:760px}
.agy-lite-group{font-weight:600;margin:12px 0 4px;opacity:.9}
.agy-lite-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0}
.agy-lite-row[data-disabled="true"]{opacity:.45}
.agy-lite-desc{font-size:12px;opacity:.65}
.agy-lite-btn{padding:5px 12px;border-radius:6px;cursor:pointer;color:inherit;background:var(--accent,rgba(128,128,128,.2));border:1px solid var(--border,rgba(128,128,128,.35))}
.agy-lite-err{color:var(--destructive,#e5534b);margin-top:8px}
`;

export function createPanelFeature() {
  return {
    id: 'panel',
    settingKey: null,
    requires: [],
    alwaysOn: true,
    mount(ctx) {
      const { rpc, ticker, registry, applySettings } = ctx;
      let settings = ctx.settings;
      let overlay = null;
      let pageBody = null;
      let tab = 'settings';
      let error = '';
      let onKey = null;
      let onResize = null;
      let onNav = null;
      let navRoot = null;
      let openPath = null;
      const removeStyle = injectStyle('panel', CSS);

      const syncEntry = () => {
        const e = document.querySelector(ENTRY);
        if (!e) return;
        e.setAttribute('aria-pressed', String(!!overlay));
        e.setAttribute('data-active', String(!!overlay));
      };

      const buildEntry = (settingsBtn) => {
        let wrapCls = 'shrink-0 flex items-center';
        let innerCls = 'flex shrink-0';
        let cls = 'agy-lite-entry-fallback';
        if (settingsBtn) {
          cls = classOf(settingsBtn) || cls;
          const w = settingsBtn.children?.[0];
          if (w && classOf(w)) wrapCls = classOf(w);
          const i = w?.children?.[0];
          if (i && classOf(i)) innerCls = classOf(i);
        }
        return el('button', { type: 'button', 'data-agy-lite-entry': true, 'data-agy-lite-fallback': !settingsBtn, class: cls, onclick: toggle },
          el('span', { class: wrapCls }, el('span', { class: innerCls }, icon(16))),
          el('span', {}, 'Agy Lite'));
      };

      const pathname = () => globalThis.location?.pathname ?? null;
      const inEntry = (t) => { for (let n = t; n; n = n.parentNode) if (n.getAttribute?.('data-agy-lite-entry') != null) return true; return false; };

      const attachEntry = () => {
        if (overlay && pathname() !== openPath) close();
        const existing = document.querySelector(ENTRY);
        const settingsBtn = document.querySelector(SETTINGS_BTN);
        if (settingsBtn?.parentNode) {
          if (existing && existing.nextSibling === settingsBtn) return;
          existing?.remove();
          settingsBtn.parentNode.insertBefore(buildEntry(settingsBtn), settingsBtn);
        } else {
          if (existing) return;
          const side = document.querySelector(SIDEBAR);
          if (!side) return;
          side.append(buildEntry(null));
        }
        syncEntry();
      };

      async function change(patch) {
        error = '';
        try {
          settings = await rpc.call('settings.set', { patch });
          applySettings?.(settings);
        } catch (e) {
          error = `Lỗi: ${e?.message ?? e}`;
        }
        render();
      }

      function settingsTab() {
        const known = new Set(registry?.registeredKeys?.() ?? []);
        const on = !!settings.enabled;
        const rows = [];
        let group = null;
        for (const s of SETTINGS_UI) {
          if (s.group !== group) { group = s.group; rows.push(el('div', { class: 'agy-lite-group' }, group)); }
          const missing = !known.has(s.key);
          const dep = s.dependsOn && !settings[s.dependsOn];
          const off = !on || missing || dep;
          const ctl = s.kind === 'select'
            ? el('select', { 'data-agy-lite-setting': s.key, disabled: off, onchange: (ev) => change({ [s.key]: Number(ev.target.value) }) },
                s.options.map(([v, t]) => el('option', { value: v, selected: settings[s.key] === v }, t)))
            : el('input', { type: 'checkbox', 'data-agy-lite-setting': s.key, checked: !!settings[s.key], disabled: off, onchange: (ev) => change({ [s.key]: ev.target.checked }) });
          rows.push(el('label', { class: 'agy-lite-row', 'data-disabled': off },
            el('span', {}, el('div', {}, s.label + (missing ? ' (chưa có)' : '')), s.description && el('div', { class: 'agy-lite-desc' }, s.description)),
            ctl));
        }
        const un = registry?.unavailable?.() ?? [];
        return [
          el('div', { class: 'agy-lite-row' },
            el('span', {}, on ? 'Agy Lite đang bật' : 'Agy Lite đang tắt'),
            el('button', { class: 'agy-lite-btn', 'data-agy-lite-toggle': true, onclick: () => change({ enabled: !on }) }, on ? 'Tắt Agy Lite' : 'Bật Agy Lite')),
          ...rows,
          el('div', { class: 'agy-lite-group' }, 'Không khả dụng'),
          ...(un.length
            ? un.map((u) => el('div', { class: 'agy-lite-desc' }, `${u.id}: thiếu ${u.missing.join(', ')}`))
            : [el('div', { class: 'agy-lite-desc' }, 'Không có.')]),
          error && el('div', { class: 'agy-lite-err' }, error),
        ];
      }

      function render() {
        if (!overlay) return;
        pageBody.replaceChildren(
          el('div', { class: 'agy-lite-tabs', role: 'tablist' },
            TABS.map(([id, label]) => el('div', { class: 'agy-lite-tab', role: 'tab', 'aria-selected': String(id === tab), onclick: () => { tab = id; render(); } }, label))),
          el('div', { class: 'agy-lite-scroll' },
            el('div', { class: 'agy-lite-body' }, tab === 'settings' ? settingsTab() : 'Sẽ có ở bản tiếp theo.')));
      }

      const sidebarRight = () => document.querySelector(SIDEBAR)?.getBoundingClientRect?.().right ?? 0;

      function close() {
        if (onKey) document.removeEventListener('keydown', onKey, true);
        if (onResize) window.removeEventListener?.('resize', onResize);
        if (onNav) navRoot.removeEventListener('click', onNav, true);
        onKey = null;
        onResize = null;
        onNav = null;
        navRoot = null;
        overlay?.remove();
        overlay = null;
        pageBody = null;
        syncEntry();
      }

      function open() {
        if (overlay) return;
        pageBody = el('div', { class: 'agy-lite-pagebody' });
        overlay = el('div', { 'data-agy-lite-panel': true },
          el('div', { class: 'agy-lite-head' },
            icon(18),
            el('span', { class: 'agy-lite-title' }, 'Agy Lite'),
            el('button', { type: 'button', class: 'agy-lite-close', 'aria-label': 'Đóng', onclick: close }, '×')),
          pageBody);
        const place = () => { if (overlay) overlay.style.left = `${sidebarRight()}px`; };
        place();
        onResize = place;
        window.addEventListener?.('resize', onResize);
        openPath = pathname();
        navRoot = document.querySelector(SIDEBAR) ?? document;
        onNav = (ev) => { if (!inEntry(ev.target)) close(); };
        navRoot.addEventListener('click', onNav, true);
        onKey = (ev) => { if (ev.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey, true);
        document.body.append(overlay);
        render();
        syncEntry();
      }

      function toggle() { if (overlay) close(); else open(); }

      attachEntry();
      const unsub = ticker.subscribe(attachEntry);
      return () => {
        unsub();
        close();
        document.querySelector(ENTRY)?.remove();
        removeStyle();
      };
    },
  };
}

import { el, injectStyle } from '../core/dom.js';
import { SETTINGS_UI } from '../settings-ui.js';

const SIDEBAR = '[role="navigation"][aria-label="Sidebar"]';
const TABS = [['stats', 'Thống kê'], ['import', 'Nhập hội thoại'], ['settings', 'Cài đặt']];

const CSS = `
[data-agy-lite-entry]{display:flex;align-items:center;gap:8px;padding:6px 12px;margin:2px 4px;border-radius:6px;cursor:pointer;font-size:13px;color:var(--foreground,inherit);opacity:.85}
[data-agy-lite-entry]:hover{opacity:1;background:var(--accent,rgba(128,128,128,.18))}
[data-agy-lite-panel]{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)}
.agy-lite-box{width:min(640px,92vw);max-height:84vh;display:flex;flex-direction:column;border-radius:10px;overflow:hidden;background:var(--background,#1e1e1e);color:var(--foreground,#ddd);border:1px solid var(--border,rgba(128,128,128,.35));box-shadow:0 12px 40px rgba(0,0,0,.45);font-size:13px}
.agy-lite-tabs{display:flex;gap:4px;padding:8px 8px 0;border-bottom:1px solid var(--border,rgba(128,128,128,.35))}
.agy-lite-tab{padding:6px 12px;cursor:pointer;border-bottom:2px solid transparent;opacity:.7}
.agy-lite-tab[aria-selected="true"]{opacity:1;border-bottom-color:var(--primary,#4d8ef0)}
.agy-lite-body{padding:12px 16px;overflow:auto}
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
      let tab = 'settings';
      let error = '';
      let onKey = null;
      const removeStyle = injectStyle('panel', CSS);

      const attachEntry = () => {
        if (document.querySelector('[data-agy-lite-entry]')) return;
        const side = document.querySelector(SIDEBAR);
        if (!side) return;
        side.append(el('div', { 'data-agy-lite-entry': true, role: 'button', tabindex: '0', onclick: open }, 'Agy Lite'));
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
          un.length
            ? un.map((u) => el('div', { class: 'agy-lite-desc' }, `${u.id}: thiếu ${u.missing.join(', ')}`))
            : el('div', { class: 'agy-lite-desc' }, 'Không có.'),
          error && el('div', { class: 'agy-lite-err' }, error),
        ];
      }

      function render() {
        if (!overlay) return;
        const box = overlay.firstChild;
        box.replaceChildren(
          el('div', { class: 'agy-lite-tabs', role: 'tablist' },
            TABS.map(([id, label]) => el('div', { class: 'agy-lite-tab', role: 'tab', 'aria-selected': id === tab, onclick: () => { tab = id; render(); } }, label))),
          el('div', { class: 'agy-lite-body' }, tab === 'settings' ? settingsTab() : 'Sẽ có ở bản tiếp theo.'));
      }

      function close() {
        if (onKey) document.removeEventListener('keydown', onKey, true);
        onKey = null;
        overlay?.remove();
        overlay = null;
      }

      function open() {
        if (overlay) return;
        overlay = el('div', { 'data-agy-lite-panel': true, onclick: (ev) => { if (ev.target === overlay) close(); } },
          el('div', { class: 'agy-lite-box' }));
        onKey = (ev) => { if (ev.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey, true);
        document.body.append(overlay);
        render();
      }

      attachEntry();
      const unsub = ticker.subscribe(attachEntry);
      return () => {
        unsub();
        close();
        document.querySelector('[data-agy-lite-entry]')?.remove();
        removeStyle();
      };
    },
  };
}

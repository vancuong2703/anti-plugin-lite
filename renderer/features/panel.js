import { el, svgEl, injectStyle } from '../core/dom.js';
import { SETTINGS_UI } from '../settings-ui.js';

const SIDEBAR = '[role="navigation"][aria-label="Sidebar"]';
const SETTINGS_BTN = '[data-testid="settings-button"]';
const ENTRY = '[data-agy-lite-entry]';

function searchIcon() {
  return svgEl('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'aria-hidden': 'true' },
    svgEl('circle', { cx: 11, cy: 11, r: 7 }), svgEl('path', { d: 'M20 20l-3.5-3.5' }));
}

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
[data-agy-lite-panel]{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.28);color:var(--foreground,#ddd);font-size:14px}
.agy-lite-dialog{position:relative;width:min(1020px,94vw);height:min(825px,92vh);border-radius:16px;display:flex;flex-direction:row;overflow:hidden;background:var(--background,#1e1e1e);box-shadow:0 20px 60px rgba(0,0,0,.35)}
.agy-lite-nav{width:200px;flex:none;display:flex;flex-direction:column;gap:2px;padding:16px 12px;overflow:auto;background:var(--muted,rgba(128,128,128,.12));background:color-mix(in srgb,var(--muted,rgba(128,128,128,.2)) 60%,var(--background,#1e1e1e))}
.agy-lite-searchwrap{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;margin-bottom:8px;padding:6px 12px;border-radius:999px;border:1px solid var(--border,rgba(128,128,128,.35));background:var(--background,#1e1e1e);color:var(--muted-foreground,inherit)}
.agy-lite-searchwrap svg{flex:none;color:var(--muted-foreground,inherit)}
.agy-lite-search{flex:1;min-width:0;padding:0;border:none;background:transparent;color:var(--foreground,inherit);font-size:13px;outline:none}
.agy-lite-navgroup{font-size:12px;color:var(--muted-foreground,rgba(128,128,128,.9));padding:12px 10px 4px}
.agy-lite-navitem{padding:8px 10px;border-radius:8px;cursor:pointer;font-size:14px}
.agy-lite-navitem:hover{background:var(--muted,rgba(128,128,128,.15))}
.agy-lite-navitem[aria-current="page"]{background:var(--muted,rgba(128,128,128,.2))}
.agy-lite-content{flex:1;min-width:0;overflow:auto;padding:32px 40px}
.agy-lite-inner{max-width:640px;margin:0 auto}
.agy-lite-pagetitle{font-size:20px;font-weight:600}
.agy-lite-sub{font-size:13px;color:var(--muted-foreground,rgba(128,128,128,.9));margin-top:4px}
.agy-lite-section{font-size:14px;font-weight:600;margin-top:24px;margin-bottom:8px}
.agy-lite-card{border:1px solid var(--border,rgba(128,128,128,.35));border-radius:12px}
.agy-lite-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 16px;border-top:1px solid var(--border,rgba(128,128,128,.35))}
.agy-lite-row:first-child{border-top:0}
.agy-lite-row[data-disabled="true"]{opacity:.5}
.agy-lite-label{font-size:14px}
.agy-lite-desc{font-size:12px;color:var(--muted-foreground,rgba(128,128,128,.9));margin-top:2px}
.agy-lite-close{position:absolute;top:16px;right:16px;width:32px;height:32px;border-radius:50%;border:1px solid var(--border,rgba(128,128,128,.35));background:transparent;color:inherit;cursor:pointer;font-size:18px;line-height:1;display:flex;align-items:center;justify-content:center}
.agy-lite-close:hover{background:var(--muted,rgba(128,128,128,.2))}
.agy-lite-btn{padding:6px 14px;border-radius:999px;border:0;cursor:pointer;color:inherit;background:var(--muted,rgba(128,128,128,.2));font-size:14px}
.agy-lite-err{color:var(--destructive,#e5534b);margin-top:12px}
select[data-agy-lite-setting]{border-radius:999px;background:var(--muted,rgba(128,128,128,.2));color:inherit;border:0;padding:6px 12px;font-size:14px}
select[data-agy-lite-setting]:disabled,input[type=checkbox][data-agy-lite-setting]:disabled{opacity:.5;cursor:not-allowed}
input[type=checkbox][data-agy-lite-setting]{appearance:none;-webkit-appearance:none;position:relative;flex:none;width:36px;height:20px;margin:0;border-radius:999px;background:var(--muted,rgba(128,128,128,.3));cursor:pointer;transition:background .15s}
input[type=checkbox][data-agy-lite-setting]::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s}
input[type=checkbox][data-agy-lite-setting]:checked{background:var(--primary,#3b82f6)}
input[type=checkbox][data-agy-lite-setting]:checked::after{transform:translateX(16px)}
`;

const NAV_GROUPS = [
  ['Agy Lite', [['general', 'Chung'], ['ui', 'Giao diện'], ['data', 'Dữ liệu'], ['agent', 'Agent'], ['conversation', 'Hội thoại']]],
  ['Công cụ', [['stats', 'Thống kê'], ['import', 'Nhập hội thoại']]],
];
const PAGES = {
  general: ['Chung', 'Bật hoặc tắt Agy Lite và xem trạng thái các tính năng.'],
  ui: ['Giao diện', 'Thanh chỉ báo, mục lục, ngôn ngữ, thời lượng lượt và bố cục.', 'Giao diện'],
  data: ['Dữ liệu', 'Thống kê, tìm kiếm và xuất dữ liệu hội thoại.', 'Dữ liệu'],
  agent: ['Agent', 'Cách agent làm việc và giới hạn context.', 'Agent'],
  conversation: ['Hội thoại', 'Phân nhánh, sửa tin nhắn, menu file và nhập hội thoại.', 'Hội thoại'],
  stats: ['Thống kê', 'Thống kê token theo hội thoại và toàn bộ.'],
  import: ['Nhập hội thoại', 'Nhập hội thoại từ Claude Code và ChatGPT.'],
};

const fold = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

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
      let contentEl = null;
      let navEl = null;
      let searchEl = null;
      let page = 'general';
      let query = '';
      let error = '';
      let onKey = null;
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

      function settingRow(s) {
        const known = new Set(registry?.registeredKeys?.() ?? []);
        const on = !!settings.enabled;
        const missing = !known.has(s.key);
        const dep = s.dependsOn && !settings[s.dependsOn];
        const off = !on || missing || dep;
        const ctl = s.kind === 'select'
          ? el('select', { 'data-agy-lite-setting': s.key, disabled: off, onchange: (ev) => change({ [s.key]: Number(ev.target.value) }) },
              s.options.map(([v, t]) => el('option', { value: v, selected: settings[s.key] === v }, t)))
          : el('input', { type: 'checkbox', 'data-agy-lite-setting': s.key, checked: !!settings[s.key], disabled: off, onchange: (ev) => change({ [s.key]: ev.target.checked }) });
        return el('label', { class: 'agy-lite-row', 'data-disabled': off },
          el('span', {}, el('div', { class: 'agy-lite-label' }, s.label + (missing ? ' (chưa có)' : '')), s.description && el('div', { class: 'agy-lite-desc' }, s.description)),
          ctl);
      }

      const section = (title, rows) => [el('div', { class: 'agy-lite-section' }, title), el('div', { class: 'agy-lite-card' }, rows)];
      const textRow = (t) => el('div', { class: 'agy-lite-row' }, el('span', { class: 'agy-lite-desc' }, t));

      function pageBody() {
        const def = PAGES[page];
        if (page === 'general') {
          const on = !!settings.enabled;
          const version = ctx.version ?? globalThis.__agyLite?.version;
          const un = registry?.unavailable?.() ?? [];
          return [
            ...section('Agy Lite', [el('div', { class: 'agy-lite-row' },
              el('span', {}, el('div', { class: 'agy-lite-label' }, on ? 'Agy Lite đang bật' : 'Agy Lite đang tắt'),
                version != null && el('div', { class: 'agy-lite-desc' }, `Phiên bản ${version}`)),
              el('button', { type: 'button', class: 'agy-lite-btn', 'data-agy-lite-toggle': true, onclick: () => change({ enabled: !on }) }, on ? 'Tắt Agy Lite' : 'Bật Agy Lite'))]),
            ...section('Không khả dụng', un.length
              ? un.map((u) => textRow(`${u.id}: thiếu ${u.missing.join(', ')}`))
              : [textRow('Không có.')]),
          ];
        }
        if (def[2]) return section(def[2], SETTINGS_UI.filter((s) => s.group === def[2]).map(settingRow));
        return [el('div', { class: 'agy-lite-sub' }, 'Sẽ có ở bản tiếp theo.')];
      }

      function searchBody() {
        const q = fold(query.trim());
        const hits = SETTINGS_UI.filter((s) => fold(s.label).includes(q) || fold(s.description).includes(q));
        const out = [];
        let group = null;
        let rows = [];
        const flush = () => { if (rows.length) out.push(...section(group, rows)); rows = []; };
        for (const s of hits) { if (s.group !== group) { flush(); group = s.group; } rows.push(settingRow(s)); }
        flush();
        return out.length ? out : [el('div', { class: 'agy-lite-sub' }, 'Không tìm thấy cài đặt nào.')];
      }

      function renderNav() {
        if (!navEl) return;
        for (const n of navItems) {
          if (n.getAttribute('data-agy-lite-nav') === page) n.setAttribute('aria-current', 'page');
          else n.removeAttribute('aria-current');
        }
      }

      function render() {
        if (!overlay) return;
        renderNav();
        const searching = query.trim() !== '';
        const [title, sub] = searching ? ['Kết quả tìm kiếm', ''] : PAGES[page];
        contentEl.replaceChildren(el('div', { class: 'agy-lite-inner' },
          el('div', { class: 'agy-lite-pagetitle' }, title),
          sub && el('div', { class: 'agy-lite-sub' }, sub),
          searching ? searchBody() : pageBody(),
          error && el('div', { class: 'agy-lite-err' }, error)));
      }

      let navItems = [];

      function close() {
        if (onKey) document.removeEventListener('keydown', onKey, true);
        onKey = null;
        overlay?.remove();
        overlay = null;
        contentEl = null;
        navEl = null;
        searchEl = null;
        navItems = [];
        syncEntry();
      }

      function open() {
        if (overlay) return;
        query = '';
        page = 'general';
        searchEl = el('input', { type: 'text', class: 'agy-lite-search', placeholder: 'Tìm cài đặt', 'data-agy-lite-search': true,
          oninput: (ev) => { query = ev.target.value ?? ''; render(); } });
        const searchWrap = el('div', { class: 'agy-lite-searchwrap' }, searchIcon(), searchEl);
        navItems = [];
        navEl = el('div', { class: 'agy-lite-nav' }, searchWrap,
          NAV_GROUPS.flatMap(([g, items]) => [
            el('div', { class: 'agy-lite-navgroup' }, g),
            ...items.map(([id, label]) => {
              const n = el('div', { class: 'agy-lite-navitem', 'data-agy-lite-nav': id,
                onclick: () => { page = id; query = ''; searchEl.value = ''; render(); } }, label);
              navItems.push(n);
              return n;
            }),
          ]));
        contentEl = el('div', { class: 'agy-lite-content' });
        const dialog = el('div', { class: 'agy-lite-dialog' }, navEl, contentEl,
          el('button', { type: 'button', class: 'agy-lite-close', 'aria-label': 'Đóng', onclick: close }, '×'));
        overlay = el('div', { 'data-agy-lite-panel': true, onclick: (ev) => { if (ev.target === overlay) close(); } }, dialog);
        openPath = pathname();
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

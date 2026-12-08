import { el, svgEl, injectStyle } from '../core/dom.js';
import { SETTINGS_UI } from '../settings-ui.js';
import { formatTokens } from '../core/format.js';
import { navigateToConversation } from '../core/navigate.js';

const SIDEBAR = '[role="navigation"][aria-label="Sidebar"]';
const SETTINGS_BTN = '[data-testid="settings-button"]';
const ENTRY = '[data-agy-lite-entry]';

const SEARCH_D = 'M781.69-136.92L530.46-388.16q-30,24.77-69,38.77t-80.69,14q-102.46,0-173.54-71.08T136.16-580t71.08-173.54t173.54-71.08t173.54,71.08T625.38-580q0,42.85-14.38,81.85t-38.38,67.85L823.84-179.08l-42.15,42.15ZM380.77-395.38q77.31,0 130.96-53.65T565.39-580T511.73-710.96T380.77-764.62T249.81-710.96T196.15-580t53.65,130.96t130.96,53.65Z';
const CLOSE_D = 'M480-437.85L277.08-234.92q-8.31,8.31-20.88,8.5t-21.27-8.5T226.23-256t8.69-21.08L437.85-480L234.92-682.92q-8.31-8.31-8.5-20.88t8.5-21.27T256-733.77t21.08,8.69L480-522.15L682.92-725.08q8.31-8.31 20.88-8.5t21.27,8.5T733.77-704t-8.69,21.08L522.15-480L725.08-277.08q8.31,8.31 8.5,20.88t-8.5,21.27T704-226.23t-21.08-8.69L480-437.85Z';

function searchIcon() {
  return svgEl('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 16, height: 16, class: 'absolute left-2 text-muted-foreground pointer-events-none', viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true' },
    svgEl('path', { d: SEARCH_D }));
}

function closeIcon() {
  return svgEl('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 20, height: 20, viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true' },
    svgEl('path', { d: CLOSE_D }));
}

const C = {
  backdrop: 'fixed inset-0 z-[5000] flex items-center justify-center settings-modal-backdrop p-8',
  dialog: 'agy-dialog bg-background w-full h-full overflow-hidden flex flex-col relative settings-modal-container outline-none animate-modalScaleIn max-w-5xl max-h-[80vh] rounded-2xl shadow-2xl border',
  close: 'agy-button agy-button-icon-lg inline-flex items-center font-medium transition-colors select-none outline-none cursor-pointer justify-center disabled:opacity-50 bg-transparent text-muted-foreground hover:text-foreground hover:bg-secondary focus-visible:text-foreground focus-visible:bg-secondary h-7 w-7 shrink-0 flex items-center justify-center rounded-lg absolute z-30 no-focus-ring top-4 right-4',
  searchWrap: 'agy-field focus-within-ring relative flex items-center h-8 rounded-lg bg-sidebar-muted border border-border',
  search: 'w-full h-full !pl-7 pr-7 bg-transparent outline-none no-focus-ring text-sm text-foreground placeholder:text-muted-foreground',
  navGroup: 'm-0 text-sm font-medium text-muted-foreground select-none',
  navSel: 'flex items-center gap-1.5 w-full px-2 py-1 rounded-lg cursor-pointer border-none text-left transition-all outline-none bg-sidebar-secondary',
  navSelSpan: 'transition-colors select-none truncate flex-1 text-foreground',
  navUns: 'flex items-center gap-1.5 w-full px-2 py-1 rounded-lg cursor-pointer border-none text-left transition-all outline-none hover:bg-sidebar-muted',
  navUnsSpan: 'transition-colors select-none truncate flex-1 text-secondary-foreground group-hover/nav-item:text-foreground',
  title: 'text-2xl m-0 font-medium truncate flex-1 text-foreground',
  row: 'py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center',
  sw: 'relative inline-flex items-center rounded-full transition-colors duration-200 ease-in-out shrink-0 h-6 w-11',
  knob: 'inline-block rounded-full bg-white transition-transform duration-200 ease-in-out shadow-sm h-4 w-4',
  select: 'agy-select-trigger appearance-none px-2 py-1 bg-secondary text-secondary-foreground hover:text-foreground rounded-md border-none cursor-pointer min-w-[140px]',
  btn: 'agy-button agy-button-sm inline-flex items-center font-medium transition-colors select-none outline-none cursor-pointer justify-center disabled:opacity-50 bg-secondary text-secondary-foreground hover:text-foreground border-none h-7 text-base rounded-md gap-1.5 px-2.5',
};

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

const RANGES = [['today', 'Hôm nay'], ['7d', '7 ngày'], ['all', 'Tất cả']];
const COLOR_PRESETS = [['#22c55e', 'Xanh lá'], ['#3b82f6', 'Xanh dương'], ['#a855f7', 'Tím'], ['#eab308', 'Vàng'], ['#ef4444', 'Đỏ'], ['#71717a', 'Xám']];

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
      let statsRange = '7d';
      let stats = { status: 'idle', data: null, err: '' };
      let statsSeq = 0;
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

      function switchCtl(s, off, labelId, descId) {
        const on = !!settings[s.key];
        return el('button', {
          type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'data-agy-lite-setting': s.key,
          'aria-labelledby': labelId, 'aria-describedby': descId, disabled: off,
          class: `${C.sw} ${on ? 'bg-primary' : 'bg-secondary'} ${off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`,
          onclick: () => { if (!off) change({ [s.key]: !settings[s.key] }); },
        }, el('span', { class: C.knob, style: `transform: translateX(${on ? 24 : 4}px)` }));
      }

      function rowEl(label, desc, ctl, { off = false, id = 'x' } = {}) {
        const labelId = `agy-lite-l-${id}`;
        const descId = `agy-lite-d-${id}`;
        return el('div', { class: off ? `${C.row} opacity-50` : C.row, 'data-disabled': off },
          el('div', { class: 'min-w-0 flex-1 flex flex-col gap-0.5' },
            el('div', { class: 'flex min-w-0 items-center gap-1.5' }, el('span', { class: 'min-w-0', id: labelId }, label)),
            desc ? el('span', { class: 'text-sm text-muted-foreground whitespace-pre-wrap', id: descId }, desc) : null),
          ctl ? el('div', { class: 'shrink-0' }, typeof ctl === 'function' ? ctl(labelId, desc ? descId : undefined) : ctl) : null);
      }

      function colorCtl(s, off, labelId, descId) {
        const raw = settings[s.key];
        const cur = typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw) ? raw.toLowerCase() : '#22c55e';
        return el('div', { class: 'flex items-center gap-1.5' },
          ...COLOR_PRESETS.map(([hex, name]) => el('button', {
            type: 'button',
            'data-agy-lite-color-preset': hex,
            title: name,
            'aria-label': name,
            disabled: off,
            class: `h-4 w-4 rounded-full border transition-transform ${cur === hex ? 'border-foreground scale-110' : 'border-border'} ${off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`,
            style: `background:${hex}`,
            onclick: () => { if (!off) change({ [s.key]: hex }); },
          })),
          el('input', {
            type: 'color',
            value: cur,
            'data-agy-lite-setting': s.key,
            'aria-labelledby': labelId,
            'aria-describedby': descId,
            disabled: off,
            class: `h-7 w-9 rounded-md border border-border bg-secondary p-0.5 ${off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`,
            onchange: (ev) => { if (!off) change({ [s.key]: String(ev.target.value || '').toLowerCase() }); },
          }));
      }

      function settingRow(s) {
        const known = new Set(registry?.registeredKeys?.() ?? []);
        const on = !!settings.enabled;
        const missing = !known.has(s.key);
        const dep = s.dependsOn && !settings[s.dependsOn];
        const off = !on || missing || dep;
        const ctl = (labelId, descId) => (s.kind === 'select'
          ? el('span', { class: 'relative inline-flex items-center' },
              el('select', { class: `${C.select} pr-6`, 'data-agy-lite-setting': s.key, 'aria-labelledby': labelId, 'aria-describedby': descId, disabled: off, onchange: (ev) => change({ [s.key]: Number(ev.target.value) }) },
                s.options.map(([v, t]) => el('option', { value: v, selected: settings[s.key] === v }, t))),
              svgEl('svg', { xmlns: 'http://www.w3.org/2000/svg', width: '16', height: '16', viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true', class: 'absolute right-2 w-3 h-3 shrink-0 opacity-70 pointer-events-none text-secondary-foreground' },
                svgEl('path', { d: 'M480-345 240-585l56-56 184 184 184-184 56 56-240 240Z' })))
          : s.kind === 'color'
            ? colorCtl(s, off, labelId, descId)
            : switchCtl(s, off, labelId, descId));
        return rowEl(s.label + (missing ? ' (chưa có)' : ''), s.description, ctl, { off, id: s.key });
      }

      const section = (title, rows) => el('div', { class: 'space-y-2' },
        el('div', { class: 'flex flex-col gap-1' }, el('div', { class: 'flex items-center justify-between' },
          el('div', { class: 'flex items-center gap-1.5' }, el('h3', { class: 'm-0 font-medium' }, title)))),
        el('div', {}, el('div', { class: 'agy-card bg-transparent rounded-xl border border-border overflow-hidden divide-y divide-border' }, rows)));
      const textRow = (t, i) => rowEl(t, '', null, { id: `t${i}` });
      const muted = (t) => el('div', { class: 'text-muted-foreground' }, t);

      function loadStats() {
        const seq = ++statsSeq;
        if (!settings.tokenStats) { stats = { status: 'idle', data: null, err: '' }; return; }
        stats = { status: 'loading', data: null, err: '' };
        const range = statsRange;
        let req;
        try { req = Promise.resolve(rpc.call('stats.usage', { range })); } catch (e) { req = Promise.reject(e); }
        req.then((data) => {
          if (seq !== statsSeq) return;
          stats = { status: 'done', data, err: '' };
          render();
        }, (e) => {
          if (seq !== statsSeq) return;
          stats = { status: 'error', data: null, err: String(e?.message ?? e) };
          render();
        });
      }

      function convTitle(id) {
        let s;
        try { s = ctx.caps?.store?.getState?.()?.trajectorySummaries?.summaries?.[id]; } catch { /* no store */ }
        return s?.summary || s?.annotations?.title || id.slice(0, 8);
      }

      function statsBody() {
        if (!settings.tokenStats) return [muted('Thống kê token đang tắt.')];
        const picker = el('div', { class: 'flex items-center gap-1', 'data-agy-lite-ranges': true },
          RANGES.map(([v, t]) => el('button', { type: 'button', 'data-agy-lite-range': v, 'aria-pressed': v === statsRange ? 'true' : 'false',
            class: `px-2.5 py-1 rounded-md text-sm cursor-pointer border-none ${v === statsRange ? 'bg-secondary text-foreground' : 'bg-transparent text-muted-foreground hover:text-foreground'}`,
            onclick: () => { if (v === statsRange) return; statsRange = v; loadStats(); render(); } }, t)));
        const out = [picker];
        if (stats.status === 'loading' || stats.status === 'idle') { out.push(muted('Đang quét…')); return out; }
        if (stats.status === 'error') { out.push(muted(`Lỗi: ${stats.err}`)); return out; }
        const d = stats.data ?? {};
        const t = d.totals ?? {};
        out.push(section('Tổng', [
          ['Đầu vào', formatTokens(t.input)], ['Đầu ra', formatTokens(t.output)], ['Cache', formatTokens(t.cacheRead)],
          ['Tổng', formatTokens(t.total)], ['Số request', String(t.requests ?? 0)],
        ].map(([l, v], i) => rowEl(l, '', el('span', { class: 'text-secondary-foreground' }, v), { id: `st${i}` }))));
        const convs = (d.conversations ?? []).slice(0, 20);
        out.push(section('Tốn nhiều token nhất', convs.length
          ? convs.map((c, i) => el('div', { 'data-agy-lite-conv': c.id, class: 'cursor-pointer hover:bg-secondary', onclick: () => { close(); navigateToConversation(ctx.caps?.router ?? null, c.id); } },
              rowEl(convTitle(c.id), '', el('span', { class: 'text-secondary-foreground' }, formatTokens(c.total)), { id: `sc${i}` })))
          : [textRow('Không có.', 0)]));
        out.push(el('div', { class: 'text-sm text-muted-foreground' }, `Đã quét ${d.scanned ?? 0} hội thoại${d.partial ? ' (một phần)' : ''}`));
        return out;
      }

      function pageBody() {
        const def = PAGES[page];
        if (page === 'stats') return statsBody();
        if (page === 'general') {
          const on = !!settings.enabled;
          const version = ctx.version ?? globalThis.__agyLite?.version;
          const un = registry?.unavailable?.() ?? [];
          return [
            section('Agy Lite', [rowEl(on ? 'Agy Lite đang bật' : 'Agy Lite đang tắt', version != null ? `Phiên bản ${version}` : '',
              el('button', { type: 'button', class: C.btn, 'data-agy-lite-toggle': true, onclick: () => change({ enabled: !on }) }, on ? 'Tắt Agy Lite' : 'Bật Agy Lite'), { id: 'master' })]),
            section('Không khả dụng', un.length
              ? un.map((u, i) => textRow(`${u.id}: thiếu ${u.missing.join(', ')}`, i))
              : [textRow('Không có.', 0)]),
          ];
        }
        if (def[2]) return [section(def[2], SETTINGS_UI.filter((s) => s.group === def[2]).map(settingRow))];
        return [muted('Sẽ có ở bản tiếp theo.')];
      }

      function searchBody() {
        const q = fold(query.trim());
        const hits = SETTINGS_UI.filter((s) => fold(s.label).includes(q) || fold(s.description).includes(q));
        const out = [];
        let group = null;
        let rows = [];
        const flush = () => { if (rows.length) out.push(section(group, rows)); rows = []; };
        for (const s of hits) { if (s.group !== group) { flush(); group = s.group; } rows.push(settingRow(s)); }
        flush();
        return out.length ? out : [muted('Không tìm thấy cài đặt nào.')];
      }

      function navItem(id, label) {
        const sel = id === page;
        const n = el('div', { class: 'relative group/nav-item mx-2' },
          el('button', { type: 'button', 'data-agy-lite-nav': id, 'aria-current': sel ? 'page' : null, class: sel ? C.navSel : C.navUns,
            onclick: () => { page = id; query = ''; searchEl.value = ''; if (id === 'stats') loadStats(); render(); } },
          el('span', { class: sel ? C.navSelSpan : C.navUnsSpan }, label)));
        return n;
      }

      function renderNav() {
        if (!navEl) return;
        navEl.replaceChildren(...navNodes());
      }

      function navNodes() {
        return NAV_GROUPS.flatMap(([g, items], gi) => [
          el('div', { class: gi ? 'px-4 mt-2' : 'px-4' }, el(gi ? 'h2' : 'h1', { class: C.navGroup }, g)),
          el('div', { class: 'flex flex-col gap-0.5' }, items.map(([id, label]) => navItem(id, label))),
        ]);
      }

      function render() {
        if (!overlay) return;
        renderNav();
        const searching = query.trim() !== '';
        const [title, sub] = searching ? ['Kết quả tìm kiếm', ''] : PAGES[page];
        contentEl.replaceChildren(...[
          el('div', { class: 'flex flex-col gap-2 w-full mb-2 bg-transparent' },
            el('div', { class: 'flex justify-between items-start gap-4 w-full bg-transparent pr-8 lg:pr-0' },
              el('div', { class: 'flex-1 flex flex-col gap-1 min-w-0 bg-transparent' },
                el('h2', { class: C.title }, title),
                sub ? el('div', { class: 'text-muted-foreground bg-transparent' }, sub) : null))),
          el('div', { class: 'flex flex-col gap-8 w-full' }, searching ? searchBody() : pageBody()),
          error ? el('div', { class: 'text-sm', style: 'color: var(--destructive, #e5534b)' }, error) : null].filter(Boolean));
      }

      function close() {
        if (onKey) document.removeEventListener('keydown', onKey, true);
        onKey = null;
        statsSeq++;
        overlay?.remove();
        overlay = null;
        contentEl = null;
        navEl = null;
        searchEl = null;
        syncEntry();
      }

      function open() {
        if (overlay) return;
        query = '';
        page = 'general';
        searchEl = el('input', { type: 'text', class: C.search, placeholder: 'Tìm cài đặt', 'aria-label': 'Tìm cài đặt', 'data-agy-lite-search': true,
          oninput: (ev) => { query = ev.target.value ?? ''; render(); } });
        const version = ctx.version ?? globalThis.__agyLite?.version;
        navEl = el('div', { class: 'flex-1 flex flex-col gap-1 pb-3 overflow-y-auto' });
        const navCol = el('div', { class: 'h-full w-full flex flex-col bg-sidebar' },
          el('div', { class: 'flex-1 flex flex-col gap-1 pb-3 overflow-y-auto' },
            el('div', { class: 'flex flex-col gap-1' },
              el('div', { class: 'sticky top-0 bg-sidebar px-2 pt-3 pb-1' }, el('div', { class: C.searchWrap }, searchIcon(), searchEl)),
              navEl)),
          el('div', { class: 'flex flex-col border-t border-solid border-sidebar-border py-2' },
            el('div', { class: 'mx-4 py-1 text-sm text-muted-foreground select-none' }, `Agy Lite${version != null ? ` ${version}` : ''}`)));
        navEl.className = 'flex flex-col gap-1';
        contentEl = el('div', { class: 'p-6 flex flex-col gap-4 w-full max-w-2xl mx-auto' });
        const body = el('div', { class: 'flex-1 overflow-hidden min-h-0' },
          el('div', { class: 'h-full w-full bg-background text-foreground overflow-hidden' },
            el('div', { class: 'relative w-full h-full flex flex-col overflow-hidden' },
              el('div', { class: 'flex-1 min-h-0 w-full relative' },
                el('div', { class: 'relative flex w-full h-full outline-none' },
                  el('div', { class: 'flex', style: 'position: relative; width: 200px; flex-shrink: 0; overflow: hidden;' }, navCol),
                  el('div', { style: 'position: relative; flex-grow: 1; flex-basis: 0px; min-width: 0px;' },
                    el('div', { class: 'relative w-full h-full min-h-0 flex-grow flex flex-col' },
                      el('div', { class: 'flex w-full h-full overflow-auto min-h-0', style: 'mask-image: linear-gradient(black calc(100% - 8px), transparent);' },
                        el('div', { class: 'grow w-full' },
                          el('div', { class: 'w-full bg-transparent h-full overflow-y-auto' }, contentEl))))))))));
        const dialog = el('div', { class: C.dialog, role: 'dialog', 'aria-label': 'Agy Lite', 'aria-modal': 'true' },
          el('button', { type: 'button', class: C.close, 'aria-label': 'Đóng', onclick: close }, closeIcon()),
          body);
        overlay = el('div', { class: C.backdrop, style: 'app-region: no-drag;', 'data-agy-lite-panel': true, onclick: (ev) => { if (ev.target === overlay) close(); } }, dialog);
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

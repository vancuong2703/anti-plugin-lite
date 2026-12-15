import { DEFAULT_DOT_GIT_REPO, isValidDotGitAllowedRepos, parseDotGitAllowedRepos } from '../../lib/dot-git-repos.mjs';
import { el, svgEl, injectStyle } from '../core/dom.js';
import { createSelectController } from '../core/select.js';
import { getLang, tr, fmtDateTime } from '../core/i18n.js';
import { SETTINGS_UI, localizeGroup, localizeSetting } from '../settings-ui.js';
import { formatTokens } from '../core/format.js';
import { navigateToConversation } from '../core/navigate.js';
import { calcCacheHitRate, fmtCountdown, fmtReset, quotaRingColor } from './quota.js';
import { createImportWizard } from './import-wizard.js';
import { createQuotaMeterUi } from './quota-meter-ui.js';
import { brandIcon, BRAND_OPTIONS, resolveBrand } from '../core/brand-icons.js';
import { inferContextWindow, formatContextWindow, parseContextWindowInput, SERVICE_TIERS, formatCustomHeaders } from '../../lib/model-meta.mjs';
import { recommendAccountSwitch } from '../../lib/account-recommend.mjs';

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
  backdrop: 'fixed inset-0 z-[5000] flex items-center justify-center settings-modal-backdrop bg-black/30 p-8',
  dialog: 'agy-dialog bg-background w-full h-full overflow-hidden flex flex-col relative settings-modal-container outline-none animate-modalScaleIn max-w-5xl max-h-[80vh] rounded-2xl shadow-2xl border border-border',
  close: 'agy-button agy-button-icon-lg inline-flex items-center font-medium transition-colors select-none outline-none cursor-pointer justify-center disabled:opacity-50 bg-transparent text-muted-foreground hover:text-foreground hover:bg-secondary focus-visible:text-foreground focus-visible:bg-secondary h-7 w-7 shrink-0 flex items-center justify-center rounded-lg absolute z-30 no-focus-ring top-4 right-4',
  searchWrap: 'agy-field focus-within-ring relative flex items-center h-8 rounded-full bg-sidebar-muted border border-border',
  search: 'w-full h-full !pl-7 pr-7 bg-transparent outline-none no-focus-ring text-sm text-foreground placeholder:text-muted-foreground',
  navGroup: 'm-0 text-sm font-medium text-muted-foreground select-none',
  navSel: 'flex items-center gap-1.5 w-full px-2.5 py-1.5 rounded-lg cursor-pointer border-none text-left transition-colors outline-none no-focus-ring bg-sidebar-secondary',
  navSelSpan: 'transition-colors select-none truncate flex-1 text-foreground',
  navUns: 'flex items-center gap-1.5 w-full px-2.5 py-1.5 rounded-lg cursor-pointer border-none text-left transition-colors outline-none no-focus-ring bg-transparent hover:bg-sidebar-muted',
  navUnsSpan: 'transition-colors select-none truncate flex-1 text-secondary-foreground group-hover/nav-item:text-foreground',
  title: 'text-2xl m-0 font-medium truncate flex-1 text-foreground',
  row: 'py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center',
  sw: 'relative inline-flex items-center rounded-full transition-colors duration-200 ease-in-out shrink-0 h-6 w-11',
  knob: 'inline-block rounded-full bg-white transition-transform duration-200 ease-in-out shadow-sm h-4 w-4',
  btn: 'agy-button agy-button-sm inline-flex items-center font-medium transition-colors select-none outline-none no-focus-ring cursor-pointer justify-center disabled:opacity-50 bg-secondary text-secondary-foreground hover:bg-secondary/80 hover:text-foreground border-none h-7 text-sm leading-none whitespace-nowrap shrink-0 rounded-full gap-1.5 px-3',
  btnPrimary: 'agy-button agy-button-sm inline-flex items-center font-medium transition-colors select-none outline-none no-focus-ring cursor-pointer justify-center disabled:opacity-50 bg-primary text-primary-foreground hover:opacity-90 border-none h-7 text-sm leading-none whitespace-nowrap shrink-0 rounded-full gap-1.5 px-3',
  btnGhost: 'agy-button agy-button-sm inline-flex items-center font-medium transition-colors select-none outline-none no-focus-ring cursor-pointer justify-center disabled:opacity-50 bg-transparent text-muted-foreground hover:bg-secondary hover:text-foreground border-none h-7 text-sm leading-none whitespace-nowrap shrink-0 rounded-full gap-1.5 px-2.5',
  badge: 'text-[10px] font-semibold leading-none bg-secondary text-secondary-foreground px-1.5 py-0.5 rounded-full select-none border border-border whitespace-nowrap shrink-0',
  segWrap: 'inline-flex w-fit items-center rounded-lg border border-border bg-secondary/20 p-0.5 gap-0.5 select-none h-7',
  segActive: 'inline-flex items-center justify-center transition-colors outline-none cursor-pointer border-none shrink-0 select-none h-full text-sm px-2.5 rounded-md whitespace-nowrap bg-background text-foreground',
  segIdle: 'inline-flex items-center justify-center transition-colors outline-none cursor-pointer border-none shrink-0 select-none h-full text-sm px-2.5 rounded-md whitespace-nowrap bg-transparent text-muted-foreground hover:text-foreground',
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
[data-agy-lite-entry][data-agy-lite-fallback]{display:flex;align-items:center;gap:8px;padding:6px 12px;margin:2px 4px;border-radius:6px;cursor:pointer;font-family:var(--agy-lite-font-family,inherit);font-size:13px;color:var(--foreground,inherit);background:transparent;border:0;width:calc(100% - 8px);text-align:left}
[data-agy-lite-entry][data-agy-lite-fallback]:hover{background:var(--accent,rgba(128,128,128,.18))}
[data-agy-lite-entry][data-active="true"]{background:var(--sidebar-muted,rgba(128,128,128,.18))}
.agy-acc-pills{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding-top:6px}
.agy-acc-pill{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;border-radius:9999px;border:1px solid var(--border);background:var(--muted);min-width:0;transition:background-color 140ms ease}
.agy-acc-pill:hover{background:var(--secondary)}
.agy-acc-pill-name{font-size:var(--text-sm,12px);font-weight:500;color:var(--foreground);white-space:nowrap;flex-shrink:0}
.agy-acc-rings{display:flex;align-items:center;gap:10px;min-width:0}
.agy-acc-ring-item{display:inline-flex;align-items:center;gap:6px;min-width:0}
.agy-acc-ring-svg{width:26px;height:26px;transform:rotate(-90deg);flex-shrink:0}
.agy-acc-ring-meta{display:flex;flex-direction:column;line-height:1.2;min-width:0}
.agy-acc-ring-pct{font-size:var(--text-sm,12px);font-weight:500;color:var(--foreground);font-variant-numeric:tabular-nums}
.agy-acc-ring-sub{font-size:11px;color:var(--muted-foreground);white-space:nowrap}
:root,[data-agy-lite-panel]{--agy-hm-0:#f1f3f5;--agy-hm-1:#86b6ef;--agy-hm-2:#4a93e8;--agy-hm-3:#0b6ee0;--agy-hm-4:#003e85}
html.dark,html.dark [data-agy-lite-panel],.dark,.dark [data-agy-lite-panel],[data-theme="dark"],[data-theme="dark"] [data-agy-lite-panel]{--agy-hm-0:#27272a;--agy-hm-1:#1f4a8a;--agy-hm-2:#1e65cc;--agy-hm-3:#4b93f5;--agy-hm-4:#93c5fd}
.agy-stats-hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.agy-stats-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
@media (max-width:720px){.agy-stats-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
.agy-stats-kpi{display:flex;flex-direction:column;gap:3px;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--card,var(--muted))}
.agy-stats-kpi-lbl{font-size:12px;font-weight:500;color:var(--muted-foreground)}
.agy-stats-kpi-val{font-size:20px;font-weight:600;line-height:1.2;color:var(--foreground);font-variant-numeric:tabular-nums}
.agy-stats-kpi-sub{font-size:12px;color:var(--muted-foreground);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agy-hm-card{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;border:1px solid var(--border);background:var(--card,var(--muted))}
.agy-hm-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.agy-hm-scroll{overflow-x:auto;padding-bottom:2px}
.agy-hm-inner{display:inline-flex;flex-direction:column;gap:5px;min-width:max-content}
.agy-hm-grid{display:grid;grid-template-rows:repeat(7,14px);grid-auto-flow:column;grid-auto-columns:14px;gap:3px}
.agy-hm-cell{width:14px;height:14px;border-radius:4px;border:0;padding:0;background:var(--agy-hm-0);cursor:default;transition:transform 100ms ease,outline-color 100ms ease}
.agy-hm-cell[data-level="0"]{background:var(--agy-hm-0)}
.agy-hm-cell[data-level="1"]{background:var(--agy-hm-1)}
.agy-hm-cell[data-level="2"]{background:var(--agy-hm-2)}
.agy-hm-cell[data-level="3"]{background:var(--agy-hm-3)}
.agy-hm-cell[data-level="4"]{background:var(--agy-hm-4)}
.agy-hm-cell:hover{transform:scale(1.14);outline:1.5px solid var(--foreground);outline-offset:1px}
.agy-hm-months{display:grid;grid-template-rows:auto;grid-auto-columns:14px;gap:3px;font-size:12px;color:var(--muted-foreground);line-height:1.2}
.agy-hm-month{white-space:nowrap}
.agy-hm-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--muted-foreground);font-variant-numeric:tabular-nums}
.agy-hm-legend{display:inline-flex;align-items:center;gap:4px}
.agy-hm-legend-box{width:12px;height:12px;border-radius:3px;display:inline-block}
`;

const RING_COLOR_KEYS = new Set(['quota5hColor', 'quotaWeekColor', 'contextColor']);
const CHEVRON_RIGHT_D = 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z';
const RING_R = 13;
const RING_C = 2 * Math.PI * RING_R;

function chevronIcon(expanded) {
  return svgEl('svg', {
    width: 14, height: 14, viewBox: '0 -960 960 960', fill: 'currentColor',
    class: `shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`,
    'aria-hidden': 'true',
  }, svgEl('path', { d: CHEVRON_RIGHT_D }));
}

const DAY_MS = 86400000;
const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseDayUtc(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return ms;
}

function formatDayUtc(ms) {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildHeatmapModel(daily, lang) {
  const list = Array.isArray(daily) ? daily : [];
  const byDate = new Map();
  let minMs = null;
  let maxMs = null;
  let maxTotal = 0;
  for (const item of list) {
    const ms = parseDayUtc(item?.date);
    if (ms == null) continue;
    byDate.set(item.date, item);
    if (minMs == null || ms < minMs) minMs = ms;
    if (maxMs == null || ms > maxMs) maxMs = ms;
    const tot = Number(item?.total) || 0;
    if (tot > maxTotal) maxTotal = tot;
  }
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const endMs = maxMs != null ? Math.max(todayUtc, maxMs) : todayUtc;
  const endDow = (new Date(endMs).getUTCDay() + 6) % 7;
  const endWeekSunMs = endMs + (6 - endDow) * DAY_MS;

  let numWeeks = 13;
  if (minMs != null) {
    const minDow = (new Date(minMs).getUTCDay() + 6) % 7;
    const minWeekMonMs = minMs - minDow * DAY_MS;
    const spanWeeks = Math.floor((endWeekSunMs - minWeekMonMs) / (7 * DAY_MS)) + 1;
    numWeeks = Math.min(53, Math.max(13, spanWeeks));
  }
  const startMonMs = endWeekSunMs - (numWeeks * 7 - 1) * DAY_MS;

  const cells = [];
  for (let col = 0; col < numWeeks; col++) {
    for (let row = 0; row < 7; row++) {
      const ms = startMonMs + (col * 7 + row) * DAY_MS;
      const date = formatDayUtc(ms);
      const entry = byDate.get(date) ?? null;
      const total = Number(entry?.total) || 0;
      const level = total > 0 && maxTotal > 0 ? Math.min(4, Math.max(1, Math.ceil((total / maxTotal) * 4))) : 0;
      cells.push({ date, level, total, entry });
    }
  }

  const monthName = (m) => (lang === 'en' ? MONTH_EN[m - 1] : `Tháng ${m}`);
  const monthLabels = [];
  let prevMonth = -1;
  let lastLabeledCol = -3;
  for (let col = 0; col < numWeeks; col++) {
    let m = new Date(startMonMs + col * 7 * DAY_MS).getUTCMonth() + 1;
    for (let row = 0; row < 7; row++) {
      const dt = new Date(startMonMs + (col * 7 + row) * DAY_MS);
      if (dt.getUTCDate() === 1) { m = dt.getUTCMonth() + 1; break; }
    }
    if (m !== prevMonth) {
      if (col - lastLabeledCol >= 2) {
        monthLabels.push({ col, label: monthName(m) });
        lastLabeledCol = col;
      } else if (monthLabels.length === 1 && monthLabels[0].col === 0) {
        monthLabels[0] = { col, label: monthName(m) };
        lastLabeledCol = col;
      }
      prevMonth = m;
    }
  }

  return { cells, monthLabels };
}

function shortGroupName(name) {
  const s = String(name || '');
  if (/gemini/i.test(s)) return 'Gemini';
  if (/claude|gpt|3p/i.test(s)) return 'Claude';
  return s || 'Quota';
}

function compactCountdown(iso, nowMs, lang) {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diff = ms - nowMs;
  if (diff <= 0) return '';
  const minsTotal = Math.max(1, Math.ceil(diff / 60000));
  const days = Math.floor(minsTotal / 1440);
  const hours = Math.floor((minsTotal % 1440) / 60);
  const mins = minsTotal % 60;
  if (lang === 'en') {
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    return `${mins}m`;
  }
  if (days > 0) return hours > 0 ? `${days}ng ${hours}g` : `${days}ng`;
  if (hours > 0) return mins > 0 ? `${hours}g ${mins}p` : `${hours}g`;
  return `${mins}p`;
}

function makeQuotaRing(percent, color) {
  const frac = Math.min(1, Math.max(0, (Number(percent) || 0) / 100));
  const offset = RING_C * (1 - frac);
  return svgEl('svg', { class: 'agy-acc-ring-svg', viewBox: '0 0 32 32', 'shape-rendering': 'geometricPrecision', 'aria-hidden': 'true' },
    svgEl('circle', { cx: '16', cy: '16', r: String(RING_R), fill: 'transparent', stroke: 'currentColor', 'stroke-opacity': '0.35', class: 'text-muted-foreground', 'stroke-width': '3' }),
    svgEl('circle', {
      cx: '16', cy: '16', r: String(RING_R), fill: 'transparent', stroke: color, 'stroke-width': '4',
      'stroke-dasharray': String(RING_C), 'stroke-dashoffset': String(offset), 'stroke-linecap': 'butt',
    }));
}

const NAV_GROUPS = [
  ['Agy Lite', 'Agy Lite', [['general', 'Chung', 'General'], ['ui', 'Giao diện', 'Interface'], ['data', 'Dữ liệu', 'Data'], ['agent', 'Agent', 'Agent'], ['conversation', 'Hội thoại', 'Conversations']]],
  ['Công cụ', 'Tools', [['accounts', 'Tài khoản', 'Accounts'], ['providers', 'Nhà cung cấp API', 'API Providers'], ['stats', 'Thống kê', 'Statistics'], ['quotaMeter', 'Đo giá trị quota', 'Quota Value'], ['import', 'Nhập dữ liệu', 'Import']]],
];
const PAGES = {
  general: ['Chung', 'General', 'Bật hoặc tắt Agy Lite và xem trạng thái các tính năng.', 'Enable or disable Agy Lite and inspect feature status.'],
  ui: ['Giao diện', 'Interface', 'Ngôn ngữ, thanh chỉ báo, mục lục, thời lượng lượt và bố cục.', 'Language, composer bar, outline, turn timing, and layout.', 'Giao diện'],
  data: ['Dữ liệu', 'Data', 'Thống kê, lịch sử tài khoản, tìm kiếm và xuất dữ liệu hội thoại.', 'Token stats, account history, search, and conversation export.', 'Dữ liệu'],
  agent: ['Agent', 'Agent', 'Cách agent làm việc, giới hạn context và model API ngoài.', 'Agent behavior, context limit, and external API models.', 'Agent'],
  conversation: ['Hội thoại', 'Conversations', 'Phân nhánh, sửa tin nhắn, menu file và nhập hội thoại.', 'Branching, inline edit, file menu, and import.', 'Hội thoại'],
  accounts: ['Tài khoản', 'Accounts', 'Tài khoản đang đăng nhập, quota hiện tại và dự đoán hồi 100% quota của các tài khoản đã đăng xuất.', 'Current signed-in account, live quota, and 100% recovery prediction for signed-out accounts.'],
  providers: ['Nhà cung cấp API', 'API Providers', 'Gắn API key ngoài cho OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Groq, Ollama…', 'Attach external API keys for OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Groq, Ollama…'],
  stats: ['Thống kê', 'Statistics', 'Thống kê token theo hội thoại và toàn bộ.', 'Token usage per conversation and overall.'],
  quotaMeter: ['Đo giá trị quota', 'Quota Value', 'Đo số $ token theo giá công khai trên 1 thanh quota (5 giờ / Tuần) cho từng tài khoản riêng biệt.', 'Measure public-API token USD value per 5-hour / weekly quota bar separately for each account.'],
  import: ['Nhập dữ liệu', 'Import data', 'Tự động quét và nhập dự án, hội thoại gốc từ Claude Code, ứng dụng ChatGPT / Codex, DeepSeek Harness và ChatGPT Web Export.', 'Automatically scan and import projects and native conversations from Claude Code, ChatGPT / Codex App, DeepSeek Harness, and ChatGPT Web Export.'],
};

const PROTOCOL_OPTIONS = [
  ['openai', 'OpenAI Chat', 'Chuẩn /chat/completions (OpenAI, OpenRouter, DeepSeek, Groq, Ollama, LM Studio…).'],
  ['openai-responses', 'OpenAI Responses', 'Chuẩn /responses mới của OpenAI.'],
  ['anthropic', 'Anthropic (Claude)', 'Chuẩn /messages với header x-api-key.'],
  ['gemini', 'Google Gemini', 'Chuẩn Google Generative Language API (x-goog-api-key).'],
];
const PROTOCOL_LABELS = Object.fromEntries(PROTOCOL_OPTIONS.map(([k, l]) => [k, l]));
const INPUT_CLS = 'agy-field w-full h-8 px-3 rounded-full bg-muted border border-border text-sm text-foreground placeholder:text-muted-foreground outline-none focus-within-ring transition-colors';
const TEXTAREA_CLS = 'agy-textarea w-full min-h-[72px] p-2.5 rounded-lg bg-muted border border-border text-sm text-foreground placeholder:text-muted-foreground outline-none transition-colors resize-y';

const RANGES = [['today', 'Hôm nay'], ['7d', '7 ngày'], ['all', 'Tất cả']];
const COLOR_PRESETS = [['#22c55e', 'Xanh lá'], ['#3b82f6', 'Xanh dương'], ['#a855f7', 'Tím'], ['#eab308', 'Vàng'], ['#ef4444', 'Đỏ'], ['#71717a', 'Xám']];

const fold = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

export function createPanelFeature() {
  return {
    id: 'panel',
    settingKey: null,
    liveSettingKeys: ['dotGitEnabled', 'dotGitAllowImplement', 'dotGitAllowedRepos'],
    requires: [],
    alwaysOn: true,
    mount(ctx) {
      const { rpc, ticker, registry, applySettings } = ctx;
      let settings = ctx.settings;
      let overlay = null;
      let contentEl = null;
      let navEl = null;
      let importWizard = null;
      let quotaMeterUi = null;
      let searchEl = null;
      let page = 'general';
      let query = '';
      let error = '';
      let onKey = null;
      let openPath = null;
      let statsRange = '7d';
      let statsTab = 'model';
      let stats = { status: 'idle', data: null, err: '' };
      let statsSeq = 0;
      let provState = { status: 'idle', providers: [], presets: [], err: '', notice: '' };
      let provSeq = 0;
      let dotCheckSeq = 0;
      let dotCheck = 'idle';
      let dotSaving = false;
      let dotReposDraft = settings.dotGitAllowedRepos ?? DEFAULT_DOT_GIT_REPO;
      let dotReposDirty = false;
      let dotReposMsg = '';
      let provForm = null; // { id, name, protocol, baseUrl, apiKey, showKey, modelsText, fetchedModels, busy, msg, msgTone }
      let accState = { status: 'idle', active: null, history: [], readyCount: 0, globalResets: [], err: '' };
      let accSeq = 0;
      let accTimer = null;
      let approvalsState = { status: 'idle', grants: [], err: '' };
      let appSeq = 0;
      let colorExpanded = false;
      const L = () => getLang(settings);
      const selectCtl = createSelectController();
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
        const changesDot = ['dotGitEnabled', 'dotGitAllowImplement', 'dotGitAllowedRepos', 'enabled'].some((key) => key in patch);
        let succeeded = false;
        if (changesDot) {
          if (dotSaving) return;
          dotSaving = true;
          resetDotCheck();
          render();
        }
        const finalPatch = ('language' in patch && !('vietnamese' in patch))
          ? { ...patch, vietnamese: patch.language === 'vi' }
          : patch;
        try {
          settings = await rpc.call('settings.set', { patch: finalPatch });
          applySettings?.(settings);
          succeeded = true;
        } catch (e) {
          error = `${tr(L(), 'Lỗi', 'Error')}: ${e?.message ?? e}`;
        }
        if (changesDot) dotSaving = false;
        render();
        return succeeded;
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
        return el('div', { class: C.row, 'data-disabled': off ? 'true' : null },
          el('div', { class: 'min-w-0 flex-1 flex flex-col gap-0.5' },
            el('div', { class: 'flex min-w-0 items-center gap-1.5' }, el('span', { class: off ? 'min-w-0 text-muted-foreground' : 'min-w-0', id: labelId }, label)),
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

      function settingRow(raw) {
        const lang = L();
        const s = localizeSetting(raw, lang);
        const known = new Set(registry?.registeredKeys?.() ?? []);
        const on = !!settings.enabled;
        const missing = !['language', 'dotGitEnabled', 'dotGitAllowImplement', 'dotGitAllowedRepos'].includes(s.key) && !known.has(s.key);
        const dep = s.dependsOn && !settings[s.dependsOn];
        const off = !on || missing || dep || (s.key.startsWith('dotGit') && dotSaving);
        const ctl = (labelId, descId) => (s.kind === 'select'
          ? selectCtl.renderTrigger({
              key: s.key,
              value: settings[s.key],
              options: s.options,
              disabled: off,
              labelId,
              descId,
              onSelect: (val) => change({ [s.key]: val }),
            })
          : s.kind === 'color'
            ? colorCtl(s, off, labelId, descId)
            : s.kind === 'repo-list'
              ? el('div', { class: 'flex items-center gap-2' },
                  el('span', { class: 'text-sm truncate max-w-[180px]', 'data-agy-lite-setting': s.key },
                    (() => {
                      const repos = parseDotGitAllowedRepos(settings[s.key] ?? DEFAULT_DOT_GIT_REPO);
                      return repos.length === 1 ? repos[0] : `${repos.length} ${tr(lang, 'repo', 'repositories')}`;
                    })()),
                  el('button', { type: 'button', class: C.btn, disabled: off, onclick: () => { page = 'providers'; query = ''; searchEl.value = ''; loadProviders(); loadApprovals(); render(); } }, tr(lang, 'Cấu hình…', 'Configure…')))
            : s.kind === 'model-ref'
              ? el('div', { class: 'flex items-center gap-2' },
                  el('span', { class: 'text-sm text-secondary-foreground truncate max-w-[180px]', 'data-agy-lite-setting': s.key }, formatModelRefLabel(settings[s.key])),
                  el('button', { type: 'button', class: C.btn, disabled: off, onclick: () => { page = 'providers'; query = ''; searchEl.value = ''; loadProviders(); loadApprovals(); render(); } }, tr(lang, 'Chọn…', 'Choose…')))
              : switchCtl(s, off, labelId, descId));
        return rowEl(s.label + (missing ? tr(lang, ' (chưa có)', ' (unavailable)') : ''), s.description, ctl, { off, id: s.key });
      }

      function formatModelRefLabel(ref) {
        if (!ref || typeof ref !== 'string' || !ref.includes('::')) return tr(L(), 'Chưa chọn', 'Not selected');
        const sep = ref.indexOf('::');
        const pid = ref.slice(0, sep);
        const m = ref.slice(sep + 2);
        const p = provState.providers.find((x) => x.id === pid);
        return p ? `${p.name} / ${m}` : m;
      }

      function loadApprovals() {
        const seq = ++appSeq;
        approvalsState = { ...approvalsState, status: 'loading', err: '' };
        let req;
        try { req = Promise.resolve(rpc.call('approvals.list', {})); } catch (e) { req = Promise.reject(e); }
        req.then((data) => {
          if (seq !== appSeq) return;
          approvalsState = {
            status: 'done',
            grants: Array.isArray(data?.grants) ? data.grants : [],
            err: '',
          };
          render();
        }, (e) => {
          if (seq !== appSeq) return;
          approvalsState = { ...approvalsState, status: 'error', err: String(e?.message ?? e) };
          render();
        });
      }

      function approvalsSection(lang) {
        const title = tr(lang, 'Luôn cho workspace này', 'Always for this workspace');
        if (approvalsState.err) {
          return section(title, [textRow(`${tr(lang, 'Lỗi', 'Error')}: ${approvalsState.err}`, 0)]);
        }
        const grants = approvalsState.grants;
        const rows = grants.length
          ? grants.map((g, i) => {
              const actionLabel = g.action === 'exec'
                ? tr(lang, 'Chạy lệnh', 'Run commands')
                : tr(lang, 'Ghi/sửa file', 'Write files');
              const labelNode = el('div', { class: 'flex items-center gap-2 min-w-0' },
                el('span', { class: 'truncate', title: g.workspaceRoot }, g.workspaceRoot),
                el('span', { class: C.badge }, actionLabel));
              const desc = g.grantedAt
                ? `${tr(lang, 'Đã cấp lúc', 'Granted')} ${fmtDateTime(g.grantedAt)}`
                : '';
              return rowEl(labelNode, desc, el('button', {
                type: 'button',
                class: C.btn,
                'data-agy-lite-approval-revoke': `${g.workspaceRoot}::${g.action}`,
                onclick: async () => {
                  try {
                    const res = await rpc.call('approvals.revoke', { workspaceRoot: g.workspaceRoot, action: g.action });
                    if (Array.isArray(res?.grants)) {
                      approvalsState = { status: 'done', grants: res.grants, err: '' };
                      render();
                    } else {
                      loadApprovals();
                    }
                  } catch (e) {
                    approvalsState = { ...approvalsState, err: String(e?.message ?? e) };
                    render();
                  }
                },
              }, tr(lang, 'Thu hồi', 'Revoke')), { id: `appr-${i}` });
            })
          : [textRow(tr(lang, 'Chưa có workspace nào được cấp quyền tự động.', 'No workspaces have permanent approval grants yet.'), 0)];
        return section(title, rows);
      }

      function loadProviders() {
        const seq = ++provSeq;
        provState = { ...provState, status: 'loading', err: '' };
        let req;
        try { req = Promise.resolve(rpc.call('providers.list', {})); } catch (e) { req = Promise.reject(e); }
        req.then((data) => {
          if (seq !== provSeq) return;
          provState = {
            status: 'done',
            providers: Array.isArray(data?.providers) ? data.providers : [],
            presets: Array.isArray(data?.presets) ? data.presets : [],
            err: '',
            notice: provState.notice,
          };
          render();
        }, (e) => {
          if (seq !== provSeq) return;
          provState = { ...provState, status: 'error', err: String(e?.message ?? e) };
          render();
        });
      }

      function openProviderForm(existing = null) {
        provForm = existing
          ? {
              id: existing.id,
              name: existing.name,
              protocol: existing.protocol,
              baseUrl: existing.baseUrl,
              brand: existing.brand || 'auto',
              contextWindow: existing.contextWindow || 0,
              contextWindowText: existing.contextWindow ? formatContextWindow(existing.contextWindow) : '',
              modelMeta: existing.modelMeta ? JSON.parse(JSON.stringify(existing.modelMeta)) : {},
              serviceTier: existing.serviceTier || '',
              customHeadersText: formatCustomHeaders(existing.customHeaders),
              apiKey: '',
              hasSavedKey: existing.hasApiKey,
              apiKeyPreview: existing.apiKeyPreview || '',
              showKey: false,
              modelsText: (existing.models || []).join('\n'),
              fetchedModels: [],
              busy: false,
              msg: '',
              msgTone: 'info',
            }
          : {
              id: '',
              name: '',
              protocol: 'openai',
              baseUrl: 'https://api.openai.com/v1',
              brand: 'auto',
              contextWindow: 0,
              contextWindowText: '',
              modelMeta: {},
              serviceTier: '',
              customHeadersText: '',
              apiKey: '',
              hasSavedKey: false,
              apiKeyPreview: '',
              showKey: false,
              modelsText: '',
              fetchedModels: [],
              busy: false,
              msg: '',
              msgTone: 'info',
            };
        render();
      }

      function hostOf(url) {
        try { return new URL(url).host; } catch { return url || ''; }
      }

      const dotEnabled = () => settings.enabled === true && settings.dotGitEnabled === true;
      function resetDotCheck() {
        ++dotCheckSeq;
        dotCheck = 'idle';
      }

      async function checkDotConnection() {
        if (!overlay || page !== 'providers' || query.trim() || !dotEnabled() || dotSaving || dotCheck === 'checking') return;
        const seq = ++dotCheckSeq;
        dotCheck = 'checking';
        render();
        let status = 'unavailable';
        try {
          const result = await rpc.call('dotGit.status', {});
          if (result?.status === 'disabled') status = 'disabled';
          if (result?.status === 'ready' && result.enabled === true) status = 'ready';
        } catch { /* Never display raw GitHub CLI errors, credentials or URLs. */ }
        if (seq !== dotCheckSeq || !overlay || !dotEnabled() || openPath !== pathname()) return;
        dotCheck = status;
        render();
      }

      function dotConnectionRow(lang) {
        const status = !dotEnabled() ? 'disabled' : dotCheck;
        const messages = {
          disabled: tr(lang, 'Bật Agy Lite và Dot Git để kiểm tra.', 'Enable Agy Lite and Dot Git to check the connection.'),
          idle: tr(lang, 'Chưa kiểm tra kết nối.', 'Connection not checked yet.'),
          checking: tr(lang, 'Đang kiểm tra GitHub CLI và hộp thư…', 'Checking GitHub CLI and the mailbox…'),
          ready: tr(lang, 'Đã kết nối với hộp thư GitHub (PR #1).', 'Connected to the GitHub mailbox (PR #1).'),
          unavailable: tr(lang, 'Chưa kết nối được. Kiểm tra đăng nhập GitHub CLI và quyền truy cập PR #1.',
            'Could not connect. Check GitHub CLI sign-in and access to mailbox PR #1.'),
        };
        return el('div', { class: 'flex flex-wrap items-center justify-between gap-2 px-2 py-1' },
          el('span', { class: 'text-sm text-muted-foreground', role: 'status', 'aria-live': 'polite',
            'data-agy-lite-dot-git-status': status }, messages[status]),
          el('button', { type: 'button', class: C.btn, 'data-agy-lite-dot-git-check': true,
            disabled: !dotEnabled() || dotSaving || status === 'checking', onclick: checkDotConnection },
          tr(lang, 'Kiểm tra kết nối', 'Test connection')));
      }

      function dotReposEditor(lang) {
        const entry = localizeSetting(SETTINGS_UI.find((s) => s.key === 'dotGitAllowedRepos'), lang);
        const off = !dotEnabled() || dotSaving;
        const reposInput = el('textarea', {
          id: 'agy-lite-dot-repos', class: TEXTAREA_CLS, 'data-agy-lite-dot-git-repos': true,
          'aria-describedby': 'agy-lite-dot-repos-desc', rows: 2, placeholder: DEFAULT_DOT_GIT_REPO,
          disabled: off,
          oninput: (ev) => {
            if (!dotEnabled() || dotSaving) return;
            dotReposDraft = ev.target.value;
            dotReposDirty = dotReposDraft !== (settings.dotGitAllowedRepos ?? DEFAULT_DOT_GIT_REPO);
            dotReposMsg = '';
            const msg = document.querySelector('[data-agy-lite-dot-git-repos-msg]');
            if (msg) msg.textContent = '';
          },
        });
        reposInput.value = dotReposDraft;
        return el('div', { class: 'px-2 flex flex-col gap-2' },
          el('label', { for: 'agy-lite-dot-repos', class: 'text-sm' }, entry.label),
          el('p', { id: 'agy-lite-dot-repos-desc', class: 'text-xs text-muted-foreground' }, entry.description),
          reposInput,
          el('button', { type: 'button', class: C.btn, 'data-agy-lite-dot-git-repos-save': true, disabled: off,
            onclick: async () => {
              if (!dotEnabled() || dotSaving) return;
              if (!isValidDotGitAllowedRepos(dotReposDraft)) {
                dotReposMsg = 'invalid';
                render();
                return;
              }
              dotReposMsg = '';
              if (await change({ dotGitAllowedRepos: dotReposDraft.trim() || DEFAULT_DOT_GIT_REPO })) {
                dotReposDraft = settings.dotGitAllowedRepos ?? DEFAULT_DOT_GIT_REPO;
                dotReposDirty = false;
                dotReposMsg = 'saved';
                render();
              }
            },
          }, tr(lang, 'Lưu', 'Save')),
          el('span', { class: 'text-xs text-muted-foreground', role: 'status', 'aria-live': 'polite', 'data-agy-lite-dot-git-repos-msg': true },
            dotReposMsg === 'invalid'
              ? tr(lang, 'Repo không hợp lệ: tối đa 20 repo vancuong2703/repo, không gồm dot-gpt-mailbox (tối đa 1500 ký tự).',
                'Invalid repositories: up to 20 vancuong2703/repo names, excluding dot-gpt-mailbox (1500 characters max).')
              : dotReposMsg === 'saved' ? tr(lang, 'Đã lưu.', 'Saved.') : ''));
      }

      function providersBody() {
        const lang = L();
        const out = [];
        const dotSetting = SETTINGS_UI.find((entry) => entry.key === 'dotGitEnabled');
        out.push(el('div', {
          class: 'agy-card bg-transparent rounded-xl border border-border p-3 flex flex-col gap-1',
          'data-agy-lite-dot-git-source': true,
        },
          settingRow(dotSetting),
          settingRow(SETTINGS_UI.find((entry) => entry.key === 'dotGitAllowImplement')),
          dotReposEditor(lang),
          el('p', { class: 'px-2 text-xs text-muted-foreground' },
            tr(lang,
              'Tác vụ có phạm vi giới hạn trong repo được phép. Triển khai chỉ tạo nhánh mới và Draft PR, không push lên main.',
              'Bounded tasks in allowlisted repositories. Implementation only creates a new branch and Draft PR, never pushes to main.')),
          dotConnectionRow(lang),
          el('p', { class: 'px-2 text-xs text-muted-foreground' },
            tr(lang,
              'Dùng như subagent, không phải chat trực tiếp. Không gửi bí mật hoặc khóa API; chỉ gửi yêu cầu tác vụ và tham chiếu repo/PR cần thiết.',
              'Use as a subagent, not direct chat. No secrets or API keys; send only the task request and required repo/PR references.'))));
        const addBtn = el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-provider-add': true,
          onclick: () => openProviderForm(null),
        }, tr(lang, '+ Thêm nhà cung cấp', '+ Add provider'));
        out.push(el('div', { class: 'flex items-center justify-between gap-3' },
          el('span', { class: 'text-sm text-muted-foreground min-w-0 flex-1' }, tr(lang, 'API key được lưu cục bộ (chế độ 0600) và không bao giờ gửi ra ngoài giao diện.', 'API keys are stored locally (mode 0600) and never exposed to the UI.')),
          addBtn));

        if (provState.notice) {
          out.push(el('div', { class: 'text-sm text-secondary-foreground', 'data-agy-lite-provider-notice': true }, provState.notice));
        }
        if (provState.err) {
          out.push(el('div', { class: 'text-sm', style: 'color: var(--destructive, #e5534b)' }, `${tr(lang, 'Lỗi', 'Error')}: ${provState.err}`));
        }

        if (provForm) {
          const f = provForm;
          const presetBar = provState.presets.length
            ? el('div', { class: 'flex flex-wrap gap-1.5' },
                provState.presets.map((pr) => el('button', {
                  type: 'button',
                  class: 'agy-button agy-button-xs px-2.5 h-6 rounded-full text-sm border border-border bg-secondary text-secondary-foreground hover:text-foreground transition-colors cursor-pointer whitespace-nowrap',
                  'data-agy-lite-preset': pr.id,
                  onclick: () => {
                    f.protocol = pr.protocol;
                    f.baseUrl = pr.baseUrl;
                    if (!f.id) f.name = pr.id === 'custom' ? '' : pr.label;
                    if (!f.modelsText && pr.placeholderModel && pr.id !== 'custom') f.modelsText = pr.placeholderModel;
                    f.msg = '';
                    render();
                  },
                }, pr.id === 'custom' ? tr(lang, 'Tùy chỉnh', 'Custom') : pr.label)))
            : null;

          const nameInput = el('input', {
            type: 'text', class: INPUT_CLS, value: f.name, placeholder: tr(lang, 'Ví dụ: OpenRouter, DeepSeek, Ollama…', 'e.g. OpenRouter, DeepSeek, Ollama…'),
            'data-agy-lite-prov-name': true,
            oninput: (ev) => { f.name = ev.target.value ?? ''; },
          });
          const urlInput = el('input', {
            type: 'text', class: INPUT_CLS, value: f.baseUrl, placeholder: 'https://api.openai.com/v1',
            'data-agy-lite-prov-url': true,
            oninput: (ev) => { f.baseUrl = ev.target.value ?? ''; },
          });
          const keyInput = el('input', {
            type: f.showKey ? 'text' : 'password',
            class: INPUT_CLS,
            value: f.apiKey,
            placeholder: f.hasSavedKey
              ? tr(lang, `Đã lưu (${f.apiKeyPreview}) — để trống để giữ nguyên`, `Saved (${f.apiKeyPreview}) — leave blank to keep`)
              : tr(lang, 'sk-… (để trống nếu dùng Ollama/LM Studio local)', 'sk-… (leave blank for local Ollama/LM Studio)'),
            'data-agy-lite-prov-key': true,
            oninput: (ev) => { f.apiKey = ev.target.value ?? ''; },
          });
          const modelsInput = el('textarea', {
            class: TEXTAREA_CLS,
            placeholder: tr(lang, 'Mỗi dòng hoặc phân cách dấu phẩy 1 model ID…', 'One model ID per line or comma-separated…'),
            'data-agy-lite-prov-models': true,
            oninput: (ev) => {
              f.modelsText = ev.target.value ?? '';
              const ids = new Set(f.modelsText.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean));
              const nextMeta = renderModelMeta(ids);
              metaWrap.replaceChildren(...(nextMeta ? [nextMeta] : []));
              for (const [id, chip] of modelChips) chip.className = modelChipClass(ids.has(id));
            },
          }, f.modelsText);
          const serviceTierSel = el('select', {
            'data-agy-lite-prov-service-tier': true,
            disabled: f.busy,
            class: 'h-7 px-2 rounded-lg bg-muted border border-border text-xs text-foreground outline-none',
            onchange: (ev) => { f.serviceTier = ev?.target?.value || ''; },
          }, SERVICE_TIERS.map((tier) => {
            const lbl = tier || tr(lang, 'Mặc định (không gửi)', 'Default (omit)');
            const opt = el('option', { value: tier }, lbl);
            if ((f.serviceTier || '') === tier) opt.setAttribute('selected', '');
            return opt;
          }));
          serviceTierSel.value = f.serviceTier || '';
          const headersInput = el('textarea', {
            class: TEXTAREA_CLS,
            placeholder: tr(lang, 'Mỗi dòng 1 header (VD: x-custom-header: value hoặc key = "value")…', 'One header per line (e.g. x-custom-header: value or key = "value")…'),
            'data-agy-lite-prov-headers': true,
            oninput: (ev) => { f.customHeadersText = ev.target.value ?? ''; },
          }, f.customHeadersText);

          const toggleModelChip = (m) => {
            const cur = f.modelsText.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
            const idx = cur.indexOf(m);
            if (idx >= 0) cur.splice(idx, 1);
            else cur.push(m);
            f.modelsText = cur.join('\n');
            render();
          };
          const modelChipClass = (selected) => `px-2 py-0.5 rounded-full text-sm border transition-colors cursor-pointer ${selected ? 'bg-primary text-primary-foreground border-primary' : 'bg-secondary text-secondary-foreground border-border hover:text-foreground'}`;
          const selectedModels = new Set(f.modelsText.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean));

          function renderModelMeta(selectedModels) {
            return selectedModels.size > 0
                ? el('div', { class: 'flex flex-col gap-1.5 pt-2 border-t border-border mt-1 max-h-72 overflow-y-auto', 'data-agy-lite-prov-model-meta': true, 'data-native-scrollbar': '' },
                    el('div', { class: 'flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground px-0.5' },
                      el('span', { class: 'flex-1' }, tr(lang, 'Tùy chỉnh từng model', 'Per-model overrides')),
                      el('div', { class: 'flex items-center gap-1.5 shrink-0' },
                        el('span', { class: 'w-20 text-right' }, 'Context'),
                        el('span', { class: 'w-[76px] text-center' }, 'Thinking'),
                        el('span', { class: 'w-[90px] text-center' }, tr(lang, 'Kiểu gửi', 'Protocol')))),
                    ...[...selectedModels].map((m) => {
                      const meta = f.modelMeta?.[m] || {};
                      const bId = resolveBrand(m, f.name, f.protocol, meta.brand || f.brand || '');
                      const autoCtx = formatContextWindow(f.contextWindow || inferContextWindow(m)) || '128K';
                      const curCtxVal = meta.contextWindow ? formatContextWindow(meta.contextWindow) : '';
                      const setMeta = (patch) => {
                        f.modelMeta = { ...(f.modelMeta || {}), [m]: { ...(f.modelMeta?.[m] || {}), ...patch } };
                      };
                      const ctxInp = el('input', {
                        type: 'text',
                        value: curCtxVal,
                        placeholder: autoCtx,
                        title: tr(lang, 'Context window (VD: 128K, 256K, 1M)', 'Context window (e.g. 128K, 256K, 1M)'),
                        'data-agy-lite-prov-ctx': m,
                        class: 'h-7 w-20 px-2 rounded-lg bg-muted border border-border text-xs text-foreground text-right tabular-nums outline-none',
                        oninput: (ev) => {
                          const raw = String(ev?.target?.value ?? '');
                          const parsed = parseContextWindowInput(raw);
                          setMeta({ contextWindow: parsed || undefined });
                        },
                      });
                      const presetSel = el('select', {
                        'data-agy-lite-prov-think-preset': m,
                        class: 'h-7 px-1.5 rounded-lg bg-muted border border-border text-xs text-foreground outline-none',
                        onchange: (ev) => { setMeta({ thinkingPreset: ev?.target?.value || 'auto' }); },
                      }, [
                        ['auto', tr(lang, 'Tự động', 'Auto')],
                        ['5-step', tr(lang, '5 mốc (có xhigh)', '5 stops (incl. xhigh)')],
                        ['4-step', tr(lang, '4 mốc', '4 stops')],
                        ['2-step', tr(lang, 'Bật/Tắt', '2 stops')],
                        ['none', tr(lang, 'Không thinking', 'No thinking')],
                      ].map(([v, l]) => {
                        const o = el('option', { value: v }, l);
                        if ((meta.thinkingPreset || 'auto') === v) o.setAttribute('selected', '');
                        return o;
                      }));
                      presetSel.value = meta.thinkingPreset || 'auto';
                      const styleSel = el('select', {
                        'data-agy-lite-prov-think-style': m,
                        class: 'h-7 px-1.5 rounded-lg bg-muted border border-border text-xs text-foreground outline-none',
                        onchange: (ev) => { setMeta({ thinkingStyle: ev?.target?.value || 'auto' }); },
                      }, [
                        ['auto', tr(lang, 'Tự động', 'Auto')],
                        ['qwen', 'Qwen / vLLM'],
                        ['openai', 'OpenAI'],
                        ['anthropic', 'Anthropic'],
                        ['gemini', 'Gemini'],
                      ].map(([v, l]) => {
                        const o = el('option', { value: v }, l);
                        if ((meta.thinkingStyle || 'auto') === v) o.setAttribute('selected', '');
                        return o;
                      }));
                      styleSel.value = meta.thinkingStyle || 'auto';
                      return el('div', { class: 'flex items-center justify-between gap-2 text-xs' },
                        el('span', { class: 'flex items-center gap-1.5 min-w-0 flex-1' },
                          brandIcon(bId, { size: 15 }),
                          el('span', { class: 'truncate text-foreground font-medium' }, m)),
                        el('div', { class: 'flex items-center gap-1.5 shrink-0' }, ctxInp, presetSel, styleSel));
                    }))
                : null;
          }
          const metaWrap = el('div', { class: 'contents' }, renderModelMeta(selectedModels));
          const modelChips = f.fetchedModels.slice(0, 40).map((m) => [m, el('button', {
            type: 'button',
            class: modelChipClass(selectedModels.has(m)),
            onclick: () => toggleModelChip(m),
          }, m)]);

          const formCard = el('div', {
            class: 'agy-card bg-transparent rounded-xl border border-border p-4 flex flex-col gap-3',
            'data-agy-lite-provider-form': true,
          },
            el('div', { class: 'font-medium text-foreground' }, f.id ? tr(lang, 'Sửa nhà cung cấp', 'Edit provider') : tr(lang, 'Thêm nhà cung cấp mới', 'Add new provider')),
            presetBar ? el('div', { class: 'flex flex-col gap-1.5' }, el('span', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Chọn nhanh preset', 'Quick presets')), presetBar) : null,
            el('div', { class: 'flex flex-col gap-1' }, el('label', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Tên hiển thị', 'Display name')), nameInput),
            el('div', { class: 'flex items-center justify-between gap-2' },
              el('span', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Giao thức', 'Protocol')),
              selectCtl.renderTrigger({
                key: 'provProtocol',
                value: f.protocol,
                options: PROTOCOL_OPTIONS,
                disabled: f.busy,
                onSelect: (val) => { f.protocol = val; render(); },
              })),
            el('div', { class: 'flex items-center justify-between gap-2' },
              el('span', { class: 'text-sm text-muted-foreground flex items-center gap-1.5' },
                brandIcon(resolveBrand('', f.name, f.protocol, f.brand), { size: 16 }),
                tr(lang, 'Nhãn hiệu / Logo (tùy chọn)', 'Brand logo (optional)')),
              selectCtl.renderTrigger({
                key: 'provBrand',
                value: f.brand || 'auto',
                options: BRAND_OPTIONS.map(([id, lVi, lEn]) => [id, tr(lang, lVi, lEn), '']),
                disabled: f.busy,
                onSelect: (val) => { f.brand = val; render(); },
              })),
            el('div', { class: 'flex flex-col gap-1.5' },
              el('div', { class: 'flex items-center justify-between gap-2' },
                el('label', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Context Window mặc định (tùy chọn)', 'Default Context Window (optional)')),
                el('input', {
                  type: 'text',
                  value: f.contextWindowText || '',
                  placeholder: tr(lang, 'Tự động (VD: 512K)', 'Auto (e.g. 512K)'),
                  'data-agy-lite-prov-default-ctx': true,
                  class: 'h-7 w-32 px-2.5 rounded-lg bg-muted border border-border text-xs text-foreground text-right tabular-nums outline-none',
                  oninput: (ev) => {
                    const raw = String(ev?.target?.value ?? '');
                    f.contextWindowText = raw;
                    f.contextWindow = parseContextWindowInput(raw);
                  },
                })),
              el('div', { class: 'flex flex-wrap gap-1' },
                [
                  [0, tr(lang, 'Tự động', 'Auto')],
                  [32768, '32K'],
                  [65536, '64K'],
                  [131072, '128K'],
                  [262144, '256K'],
                  [524288, '512K'],
                  [1048576, '1M'],
                ].map(([val, lbl]) => {
                  const active = (f.contextWindow || 0) === val;
                  return el('button', {
                    type: 'button',
                    'data-agy-lite-prov-ctx-chip': String(val),
                    class: `px-2 py-0.5 rounded-full text-xs border transition-colors cursor-pointer tabular-nums ${active ? 'bg-primary text-primary-foreground border-primary' : 'bg-secondary text-secondary-foreground border-border hover:text-foreground'}`,
                    onclick: () => {
                      f.contextWindow = val;
                      f.contextWindowText = val > 0 ? lbl : '';
                      render();
                    },
                  }, lbl);
                }))),
            el('div', { class: 'flex flex-col gap-1' }, el('label', { class: 'text-sm text-muted-foreground' }, 'Base URL'), urlInput),
            el('div', { class: 'flex flex-col gap-1' },
              el('label', { class: 'text-sm text-muted-foreground' }, 'API Key'),
              el('div', { class: 'flex items-center gap-1.5' },
                keyInput,
                el('button', {
                  type: 'button', class: C.btnGhost,
                  onclick: () => { f.showKey = !f.showKey; render(); },
                }, f.showKey ? tr(lang, 'Ẩn', 'Hide') : tr(lang, 'Hiện', 'Show')))),
            el('div', { class: 'flex items-center justify-between gap-2' },
              el('span', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Service Tier (Responses API, tùy chọn)', 'Service Tier (Responses API, optional)')),
              serviceTierSel),
            el('div', { class: 'flex flex-col gap-1' },
              el('label', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Custom HTTP Headers (tùy chọn)', 'Custom HTTP Headers (optional)')),
              headersInput,
              el('span', { class: 'text-[11px] text-muted-foreground' }, tr(lang, 'Hỗ trợ dạng Key: Value, key = "value" hoặc { ... }. Không dùng cho Authorization/API Key.', 'Supports Key: Value, key = "value", or { ... }. Do not put Authorization/API keys here.'))),
            el('div', { class: 'flex flex-col gap-1' },
              el('div', { class: 'flex items-center justify-between gap-2' },
                el('label', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Danh sách Model', 'Models')),
                el('button', {
                  type: 'button', class: C.btn, disabled: f.busy, 'data-agy-lite-prov-fetch-models': true,
                  onclick: async () => {
                    f.busy = true; f.msg = tr(lang, 'Đang tải danh sách model…', 'Fetching models…'); f.msgTone = 'info'; render();
                    try {
                      const r = await rpc.call('providers.models', {
                        id: f.id || undefined,
                        protocol: f.protocol,
                        baseUrl: f.baseUrl,
                        apiKey: f.apiKey,
                        customHeaders: f.customHeadersText,
                        serviceTier: f.serviceTier,
                      });
                      if (r?.ok) {
                        f.fetchedModels = r.models || [];
                        if (r.modelMeta && typeof r.modelMeta === 'object') {
                          f.modelMeta = { ...(f.modelMeta || {}) };
                          for (const [mk, mv] of Object.entries(r.modelMeta)) {
                            if (mv?.contextWindow && !f.modelMeta[mk]?.contextWindow) {
                              f.modelMeta[mk] = { ...(f.modelMeta[mk] || {}), contextWindow: mv.contextWindow };
                            }
                          }
                        }
                        if (!f.modelsText.trim() && f.fetchedModels.length) f.modelsText = f.fetchedModels.slice(0, 10).join('\n');
                        f.msg = tr(lang, `Đã tải ${f.fetchedModels.length} model.`, `Fetched ${f.fetchedModels.length} models.`); f.msgTone = 'ok';
                      } else {
                        f.msg = r?.error || tr(lang, 'Không tải được danh sách model.', 'Failed to fetch models.'); f.msgTone = 'error';
                      }
                    } catch (e) {
                      f.msg = String(e?.message ?? e); f.msgTone = 'error';
                    } finally { f.busy = false; render(); }
                  },
                }, tr(lang, 'Tải model', 'Fetch models'))),
              modelsInput,
              modelChips.length
                ? el('div', { class: 'flex flex-wrap gap-1 max-h-28 overflow-y-auto pt-1', 'data-native-scrollbar': '' },
                    modelChips.map(([, chip]) => chip))
                : null,
              metaWrap),
            f.msg ? el('div', {
              class: 'text-sm',
              'data-agy-lite-prov-msg': true,
              style: f.msgTone === 'error' ? 'color: var(--destructive, #e5534b)' : (f.msgTone === 'ok' ? 'color: #22c55e' : ''),
            }, f.msg) : null,
            el('div', { class: 'flex items-center justify-end gap-2 pt-1' },
              el('button', {
                type: 'button', class: C.btn, disabled: f.busy, 'data-agy-lite-prov-test': true,
                onclick: async () => {
                  f.busy = true; f.msg = tr(lang, 'Đang kiểm tra kết nối…', 'Testing connection…'); f.msgTone = 'info'; render();
                  try {
                    const firstModel = f.modelsText.split(/[\r\n,]+/).map((s) => s.trim()).find(Boolean) || '';
                    const r = await rpc.call('providers.test', {
                      id: f.id || undefined,
                      protocol: f.protocol,
                      baseUrl: f.baseUrl,
                      apiKey: f.apiKey,
                      model: firstModel,
                      customHeaders: f.customHeadersText,
                      serviceTier: f.serviceTier,
                    });
                    if (r?.ok) {
                      f.msg = tr(lang, `Kết nối thành công (${r.latencyMs ?? 0}ms · ${r.modelsCount ?? 0} model).`, `Connected (${r.latencyMs ?? 0}ms · ${r.modelsCount ?? 0} models).`); f.msgTone = 'ok';
                    } else {
                      f.msg = r?.error || tr(lang, 'Kiểm tra kết nối thất bại.', 'Connection test failed.'); f.msgTone = 'error';
                    }
                  } catch (e) {
                    f.msg = String(e?.message ?? e); f.msgTone = 'error';
                  } finally { f.busy = false; render(); }
                },
              }, tr(lang, 'Kiểm tra kết nối', 'Test connection')),
              el('button', { type: 'button', class: C.btnGhost, disabled: f.busy, onclick: () => { provForm = null; render(); } }, tr(lang, 'Hủy', 'Cancel')),
              el('button', {
                type: 'button', class: C.btnPrimary, disabled: f.busy, 'data-agy-lite-prov-save': true,
                onclick: async () => {
                  f.busy = true; f.msg = ''; render();
                  try {
                    const r = await rpc.call('providers.upsert', {
                      id: f.id || undefined,
                      name: f.name,
                      protocol: f.protocol,
                      baseUrl: f.baseUrl,
                      apiKey: f.apiKey,
                      models: f.modelsText,
                      brand: f.brand && f.brand !== 'auto' ? f.brand : '',
                      contextWindow: f.contextWindow || 0,
                      modelMeta: f.modelMeta || {},
                      serviceTier: f.serviceTier || '',
                      customHeaders: f.customHeadersText,
                    });
                    if (!r?.ok) {
                      f.msg = r?.error || tr(lang, 'Không lưu được nhà cung cấp.', 'Failed to save provider.'); f.msgTone = 'error'; f.busy = false; render();
                      return;
                    }
                    provForm = null;
                    provState.notice = tr(lang, `Đã lưu nhà cung cấp "${r.provider.name}".`, `Saved provider "${r.provider.name}".`);
                    try {
                      const Ev = globalThis.CustomEvent;
                      if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:providers-updated'));
                    } catch { /* ignore */ }
                    if (r.provider?.enabled !== false && !settings.externalDefaultModel && r.provider?.models?.length) {
                      await change({ externalDefaultModel: `${r.provider.id}::${r.provider.models[0]}` });
                    }
                    loadProviders();
                  } catch (e) {
                    f.msg = String(e?.message ?? e); f.msgTone = 'error'; f.busy = false; render();
                  }
                },
              }, tr(lang, 'Lưu', 'Save'))));
          out.push(formCard);
        }

        if (provState.status === 'loading' && !provState.providers.length) {
          out.push(muted(tr(lang, 'Đang tải danh sách nhà cung cấp…', 'Loading providers…')));
        } else {
          const rows = provState.providers.length
            ? provState.providers.map((p) => {
                const provOn = p.enabled !== false;
                const ctxTag = p.contextWindow ? ` · ${formatContextWindow(p.contextWindow)}` : '';
                const tierTag = p.serviceTier ? ` · ${p.serviceTier}` : '';
                const hdrCount = p.customHeaders ? Object.keys(p.customHeaders).length : 0;
                const hdrTag = hdrCount ? ` · ${hdrCount} header` : '';
                const sub = `${PROTOCOL_LABELS[p.protocol] || p.protocol} · ${hostOf(p.baseUrl)} · ${(p.models || []).length} model${ctxTag}${tierTag}${hdrTag} · ${p.hasApiKey ? `Key ${p.apiKeyPreview}` : tr(lang, 'Không cần key', 'No key required')}`;
                const bId = resolveBrand(p.models?.[0] || '', p.name, p.protocol, p.brand || '');
                const labelWithIcon = el('span', { class: 'inline-flex items-center gap-1.5 min-w-0' },
                  brandIcon(bId, { size: 16 }),
                  el('span', { class: 'truncate' }, p.name),
                  !provOn ? el('span', { class: C.badge, 'data-agy-lite-prov-disabled-badge': p.id }, tr(lang, 'Đang tắt', 'Disabled')) : null);
                const provToggle = el('button', {
                  type: 'button',
                  role: 'switch',
                  'aria-checked': provOn ? 'true' : 'false',
                  'aria-label': provOn ? tr(lang, `Tắt ${p.name}`, `Disable ${p.name}`) : tr(lang, `Bật ${p.name}`, `Enable ${p.name}`),
                  title: provOn ? tr(lang, 'Đang bật — bấm để tắt provider này', 'Enabled — click to disable this provider') : tr(lang, 'Đang tắt — bấm để bật lại provider này', 'Disabled — click to enable this provider'),
                  'data-agy-lite-prov-toggle': p.id,
                  class: `${C.sw} ${provOn ? 'bg-primary' : 'bg-secondary'} cursor-pointer mr-1`,
                  onclick: async () => {
                    const nextEnabled = !provOn;
                    try {
                      const r = await rpc.call('providers.upsert', {
                        id: p.id,
                        name: p.name,
                        protocol: p.protocol,
                        baseUrl: p.baseUrl,
                        enabled: nextEnabled,
                      });
                      if (!r?.ok) {
                        provState.notice = r?.error || tr(lang, 'Không đổi được trạng thái nhà cung cấp.', 'Failed to update provider state.');
                        render();
                        return;
                      }
                      provState.notice = nextEnabled
                        ? tr(lang, `Đã bật nhà cung cấp "${p.name}".`, `Enabled provider "${p.name}".`)
                        : tr(lang, `Đã tắt nhà cung cấp "${p.name}".`, `Disabled provider "${p.name}".`);
                      try {
                        const Ev = globalThis.CustomEvent;
                        if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:providers-updated'));
                      } catch { /* ignore */ }
                      if (!nextEnabled && (settings.externalDefaultModel || '').startsWith(`${p.id}::`)) {
                        const fallbackProv = provState.providers.find((x) => x.id !== p.id && x.enabled !== false && x.models?.length);
                        await change({ externalDefaultModel: fallbackProv ? `${fallbackProv.id}::${fallbackProv.models[0]}` : '' });
                      } else if (nextEnabled && !settings.externalDefaultModel && p.models?.length) {
                        await change({ externalDefaultModel: `${p.id}::${p.models[0]}` });
                      }
                      loadProviders();
                    } catch (e) {
                      provState.notice = String(e?.message ?? e);
                      render();
                    }
                  },
                }, el('span', { class: C.knob, style: `transform: translateX(${provOn ? 24 : 4}px)` }));
                return rowEl(labelWithIcon, sub, el('div', { class: 'flex items-center gap-1' },
                  provToggle,
                  el('button', {
                    type: 'button', class: C.btnGhost, 'data-agy-lite-prov-test-row': p.id,
                    onclick: async () => {
                      provState.notice = tr(lang, `Đang kiểm tra ${p.name}…`, `Testing ${p.name}…`); render();
                      try {
                        const r = await rpc.call('providers.test', { id: p.id, model: p.models?.[0] || '' });
                        provState.notice = r?.ok
                          ? tr(lang, `${p.name}: Kết nối thành công (${r.latencyMs ?? 0}ms · ${r.modelsCount ?? 0} model).`, `${p.name}: Connected (${r.latencyMs ?? 0}ms · ${r.modelsCount ?? 0} models).`)
                          : `${p.name}: ${r?.error || tr(lang, 'Thất bại', 'Failed')}`;
                      } catch (e) { provState.notice = `${p.name}: ${e?.message ?? e}`; }
                      render();
                    },
                  }, tr(lang, 'Kiểm tra', 'Test')),
                  el('button', {
                    type: 'button', class: C.btnGhost, 'data-agy-lite-prov-edit': p.id,
                    onclick: () => openProviderForm(p),
                  }, tr(lang, 'Sửa', 'Edit')),
                  el('button', {
                    type: 'button', class: C.btnGhost, 'data-agy-lite-prov-del': p.id,
                    onclick: async () => {
                      await rpc.call('providers.delete', { id: p.id });
                      if ((settings.externalDefaultModel || '').startsWith(`${p.id}::`)) {
                        settings = { ...settings, externalDefaultModel: '' };
                        applySettings?.(settings);
                      }
                      try {
                        const Ev = globalThis.CustomEvent;
                        if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:providers-updated'));
                      } catch { /* ignore */ }
                      provState.notice = tr(lang, `Đã xóa nhà cung cấp "${p.name}".`, `Removed provider "${p.name}".`);
                      loadProviders();
                    },
                  }, tr(lang, 'Xóa', 'Delete'))), { id: `prov-${p.id}`, off: !provOn });
              })
            : [textRow(tr(lang, 'Chưa có nhà cung cấp nào. Bấm "+ Thêm nhà cung cấp" để gắn API key.', 'No providers yet. Click "+ Add provider" above to configure an API key.'), 0)];
          out.push(section(tr(lang, 'Danh sách nhà cung cấp', 'Configured providers'), rows));
        }

        const modelOptions = [['', tr(lang, 'Chưa chọn', 'Not set'), tr(lang, 'Không chỉ định model API ngoài mặc định.', 'No default external API model selected.')]];
        for (const p of provState.providers) {
          if (p.enabled === false) continue;
          for (const m of (p.models || [])) {
            modelOptions.push([`${p.id}::${m}`, `${p.name} / ${m}`, `${PROTOCOL_LABELS[p.protocol] || p.protocol} · ${hostOf(p.baseUrl)}`]);
          }
        }
        const modeDef = SETTINGS_UI.find((x) => x.key === 'externalMode');
        const nativeMenuDef = SETTINGS_UI.find((x) => x.key === 'externalInNativeMenu');
        const thinkDef = SETTINGS_UI.find((x) => x.key === 'externalThinkingLevel');
        const permDef = SETTINGS_UI.find((x) => x.key === 'externalPermission');
        out.push(section(tr(lang, 'Sử dụng model API ngoài', 'External model usage'), [
          rowEl(
            tr(lang, 'Model API mặc định', 'Default API model'),
            tr(lang, 'Áp dụng cho chế độ Trực tiếp (0 quota Agy) và Subagent / Orchestrator.', 'Used for Direct API mode (0 Agy quota) and Subagent / Orchestrator.'),
            (lid, did) => selectCtl.renderTrigger({
              key: 'externalDefaultModel',
              value: settings.externalDefaultModel || '',
              options: modelOptions,
              disabled: !settings.enabled || !settings.externalModels,
              labelId: lid,
              descId: did,
              onSelect: (val) => change({ externalDefaultModel: val }),
            }), { id: 'ext-default-model' }),
          nativeMenuDef ? settingRow(nativeMenuDef) : null,
          thinkDef ? settingRow(thinkDef) : null,
          modeDef ? settingRow(modeDef) : null,
          permDef ? settingRow(permDef) : null,
        ].filter(Boolean)));
        out.push(approvalsSection(lang));

        return out;
      }

      const section = (title, rows) => el('div', { class: 'space-y-2' },
        el('div', { class: 'flex flex-col gap-1' }, el('div', { class: 'flex items-center justify-between' },
          el('div', { class: 'flex items-center gap-1.5' }, el('h3', { class: 'm-0 font-medium' }, title)))),
        el('div', {}, el('div', { class: 'agy-card bg-transparent rounded-xl border border-border overflow-hidden divide-y divide-border' }, rows)));
      const textRow = (t, i) => rowEl(t, '', null, { id: `t${i}` });
      const muted = (t) => el('div', { class: 'text-muted-foreground' }, t);

      importWizard = createImportWizard({
        rpc,
        getLang: () => L(),
        getSettings: () => settings,
        onEnableImporter: () => change({ importer: true }),
        getLocalProjects: () => {
          try {
            const list = ctx.caps?.projects?.list?.() ?? [];
            return Array.isArray(list) ? list.filter((p) => p?.id && p?.name).map((p) => ({ id: p.id, name: p.name })) : [];
          } catch { return []; }
        },
        C,
        INPUT_CLS,
        section,
        rowEl,
        searchIcon,
        closeIcon,
        chevronIcon,
      });

      quotaMeterUi = createQuotaMeterUi({
        rpc,
        getLang: () => L(),
        getSettings: () => settings,
        onEnableQuotaMeter: () => change({ quotaMeter: true }),
        C,
        INPUT_CLS,
        section,
        rowEl,
        closeIcon,
        chevronIcon,
      });

      function loadStats() {
        const seq = ++statsSeq;
        if (!settings.tokenStats) { stats = { status: 'idle', data: null, err: '' }; return; }
        stats = { status: 'loading', data: null, err: '' };
        const range = statsRange;
        let req;
        try { req = Promise.resolve(rpc.call('stats.usage', { range }, { timeoutMs: 130000 })); } catch (e) { req = Promise.reject(e); }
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
        const own = s?.summary || s?.annotations?.title;
        if (own) return own;
        let summaries = {};
        try { summaries = ctx.caps?.store?.getState?.()?.trajectorySummaries?.summaries ?? {}; } catch { /* no store */ }
        const e = summaries[id];
        const meta = e?.trajectoryMetadata || {};
        const parent = String(meta.parentConversationId || e?.parentConversationId || meta.parentCascadeId || e?.parentCascadeId || '').trim();
        if (parent) {
          const p = summaries[parent];
          return `Subagent · ${p?.summary || p?.annotations?.title || parent.slice(0, 8)}`;
        }
        return `Hội thoại ${String(id).slice(0, 8)}`;
      }

      function loadAccounts() {
        const seq = ++accSeq;
        accState = { ...accState, status: 'loading', err: '' };
        let req;
        try { req = Promise.resolve(rpc.call('accounts.list', {})); } catch (e) { req = Promise.reject(e); }
        req.then((data) => {
          if (seq !== accSeq) return;
          accState = {
            status: 'done',
            active: data?.active ?? null,
            history: Array.isArray(data?.history) ? data.history : [],
            readyCount: Number(data?.readyCount) || 0,
            globalResets: Array.isArray(data?.globalResets) ? data.globalResets : [],
            recommendation: data?.recommendation ?? null,
            err: '',
          };
          render();
        }, (e) => {
          if (seq !== accSeq) return;
          accState = { ...accState, status: 'error', err: String(e?.message ?? e) };
          render();
        });
      }

      function stopAccountsTimer() {
        if (accTimer) { clearInterval(accTimer); accTimer = null; }
      }

      function syncAccountsTimer() {
        if (overlay && page === 'accounts') {
          if (!accTimer) {
            accTimer = setInterval(() => {
              if (overlay && page === 'accounts') loadAccounts();
              else stopAccountsTimer();
            }, 30000);
          }
        } else {
          stopAccountsTimer();
        }
      }

      function renderQuotaGroups(groups, { signedOut = false, lang = 'vi' } = {}) {
        const now = Date.now();
        if (!Array.isArray(groups) || !groups.length) {
          return [el('div', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Chưa có dữ liệu quota.', 'No quota data yet.'))];
        }
        const pills = groups.map((g) => {
          const shortName = shortGroupName(g.name);
          const rings = (g.buckets || []).map((b) => {
            const winShort = b.window === 'weekly' ? tr(lang, 'Tuần', 'Wk') : '5h';
            const winFull = b.window === 'weekly' ? tr(lang, 'Tuần', 'Weekly') : tr(lang, '5 giờ', '5h');
            const pct = signedOut ? (b.projectedPercent ?? b.lastPercent ?? 0) : (b.lastPercent ?? Math.round((b.remaining ?? 0) * 100));
            const cdShort = b.resetAtIso ? compactCountdown(b.resetAtIso, now, lang) : '';
            const cdFull = b.resetAtIso ? fmtCountdown(b.resetAtIso, now, lang) : '';
            const clk = b.resetAtIso ? fmtReset(b.resetAtIso) : '';
            let sub = winShort;
            let tip = `${g.name} · ${winFull}: ${pct}%`;
            if (signedOut) {
              if (b.recoveredByReset) {
                sub = `${winShort} · ${tr(lang, 'Reset', 'Reset')}`;
                const atTxt = b.globalResetAt ? fmtDateTime(b.globalResetAt) : '';
                tip += ` · ${tr(lang,
                  `Đã hồi 100% nhờ reset chung${atTxt ? ` lúc ${atTxt}` : ''} (trước đó ${b.lastPercent}%)`,
                  `Recovered 100% via global reset${atTxt ? ` at ${atTxt}` : ''} (was ${b.lastPercent}%)`)}`;
              } else if (b.recovered && (b.lastPercent ?? 100) < 100) {
                sub = `${winShort} · ${tr(lang, 'Đầy', 'Full')}`;
                tip += ` · ${tr(lang, `Đã hồi đầy (từ ${b.lastPercent}%)`, `Recovered (from ${b.lastPercent}%)`)}`;
              } else if (b.recovered) {
                sub = `${winShort} · ${tr(lang, 'Đầy', 'Full')}`;
              } else if (cdShort) {
                sub = `${winShort} · ${cdShort}`;
                tip += ` · ${tr(lang, `còn ${cdFull} → 100% lúc ${clk}`, `${cdFull} left → 100% at ${clk}`)}`;
              }
            } else {
              if (cdShort) {
                sub = `${winShort} · ${cdShort}`;
                tip += ` · ${tr(lang, `còn ${cdFull} · ${clk}`, `${cdFull} left · ${clk}`)}`;
              } else if (pct >= 100) {
                sub = `${winShort} · ${tr(lang, 'Đầy', 'Full')}`;
              }
            }
            const ringColor = (signedOut && b.recovered)
              ? '#22c55e'
              : quotaRingColor(pct, b.window === 'weekly' ? (settings.quotaWeekColor || '#22c55e') : (settings.quota5hColor || '#22c55e'));
            return el('div', { class: 'agy-acc-ring-item', 'data-agy-lite-quota-ring': `${shortName}-${b.window}`, title: tip },
              makeQuotaRing(pct, ringColor),
              el('div', { class: 'agy-acc-ring-meta' },
                el('span', { class: 'agy-acc-ring-pct' }, `${pct}%`),
                el('span', { class: 'agy-acc-ring-sub' }, sub)));
          });
          return el('div', { class: 'agy-acc-pill', 'data-agy-lite-quota-pill': shortName, title: g.name },
            el('span', { class: 'agy-acc-pill-name' }, shortName),
            el('div', { class: 'agy-acc-rings' }, rings));
        });
        return [el('div', { class: 'agy-acc-pills', 'data-agy-lite-quota-pills': true }, pills)];
      }

      function accountsBody() {
        const lang = L();
        const now = Date.now();
        const out = [
          el('div', { class: 'flex items-center justify-between gap-3' },
            el('span', { class: 'text-sm text-muted-foreground min-w-0 flex-1' }, tr(
              lang,
              'Tự động lưu tài khoản đang dùng, dự đoán hồi 100% quota khi đăng xuất và tự đồng bộ khi phát hiện reset sớm.',
              'Automatically tracks signed-in accounts, predicts 100% recovery while signed out, and propagates early quota resets.',
            )),
            el('button', {
              type: 'button',
              class: C.btn,
              'data-agy-lite-accounts-refresh': true,
              onclick: () => {
                try {
                  const Ev = globalThis.CustomEvent;
                  if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:accounts-refresh'));
                } catch { /* ignore */ }
                loadAccounts();
              },
            }, tr(lang, 'Cập nhật ngay', 'Refresh'))),
        ];

        if (accState.err) {
          out.push(muted(`${tr(lang, 'Lỗi', 'Error')}: ${accState.err}`));
          return out;
        }
        if (accState.status === 'loading' && !accState.active && !accState.history.length) {
          out.push(muted(tr(lang, 'Đang tải…', 'Loading…')));
          return out;
        }

        // Quota-based account switch recommendation
        const copyEmailBtn = (email, viLbl = 'Sao chép email', enLbl = 'Copy email') => {
          const defaultTxt = tr(lang, viLbl, enLbl);
          const btn = el('button', {
            type: 'button',
            class: C.btn,
            'data-agy-lite-copy-email': email,
            onclick: () => {
              try { void globalThis.navigator?.clipboard?.writeText?.(email); } catch { /* ignore */ }
              btn.textContent = tr(lang, 'Đã chép!', 'Copied!');
              setTimeout(() => { btn.textContent = defaultTxt; }, 1500);
            },
          }, defaultTxt);
          return btn;
        };

        const rec = settings.accountSwitchRecommend !== false
          ? (accState.recommendation ?? recommendAccountSwitch({ active: accState.active, history: accState.history }))
          : null;
        const topRecommendedEmail = rec ? (rec.recommended?.email || rec.bestAlternative?.email || '') : '';

        if (rec) {
          if (rec.shouldSwitch && rec.recommended) {
            const c = rec.recommended;
            const isHigh = rec.urgency === 'high';
            const badgeStyle = isHigh
              ? 'background:rgba(245,158,11,0.18);color:#f59e0b;border-color:rgba(245,158,11,0.35);'
              : 'background:rgba(34,197,94,0.16);color:#22c55e;border-color:rgba(34,197,94,0.3);';
            const badgeTxt = isHigh
              ? tr(lang, 'Nên đổi ngay', 'Switch now')
              : rec.urgency === 'sign_in'
                ? tr(lang, 'Đề xuất đăng nhập', 'Suggested sign-in')
                : tr(lang, 'Gợi ý đổi', 'Suggested');
            const grpTag = rec.activeGroupName ? ` (${shortGroupName(rec.activeGroupName)})` : '';
            const winDetail = (c.target5h != null && c.targetWeekly != null)
              ? ` [5h: ${c.target5h}% · ${tr(lang, 'Tuần', 'Wk')}: ${c.targetWeekly}%]`
              : '';
            const detailLine = rec.activeUsable != null
              ? tr(
                  lang,
                  `Tài khoản hiện tại còn ${rec.activeUsable}%${grpTag} · ${c.email} đang có ${c.targetUsable}% (+${rec.gainPercent}%)${winDetail}.`,
                  `Current account is at ${rec.activeUsable}%${grpTag} · ${c.email} has ${c.targetUsable}% (+${rec.gainPercent}%)${winDetail}.`,
                )
              : tr(
                  lang,
                  `${c.email} đang có ${c.targetUsable}% quota khả dụng${winDetail} — sẵn sàng đăng nhập.`,
                  `${c.email} has ${c.targetUsable}% usable quota${winDetail} — ready to sign in.`,
                );
            out.push(section(tr(lang, 'Đề xuất tài khoản tiếp theo', 'Recommended account'), [
              el('div', {
                class: 'p-3 flex items-start justify-between gap-3',
                'data-agy-lite-account-recommend': c.email,
                'data-urgency': rec.urgency,
              },
              el('div', { class: 'flex flex-col gap-1 min-w-0' },
                el('div', { class: 'flex items-center flex-wrap gap-1.5 min-w-0' },
                  el('span', { class: 'font-medium truncate' }, c.email),
                  c.planName ? el('span', { class: C.badge }, c.planName) : null,
                  el('span', { class: C.badge, style: badgeStyle }, badgeTxt)),
                el('span', { class: 'text-sm text-muted-foreground' }, detailLine)),
              el('div', { class: 'flex items-center gap-1.5 shrink-0' },
                copyEmailBtn(c.email))),
            ]));
          } else if (rec.reasonCode === 'all_low_wait_reset' && rec.soonestRecovery) {
            const sr = rec.soonestRecovery;
            const cd = sr.fullReadyAtIso ? fmtCountdown(sr.fullReadyAtIso, now, lang) : '';
            const clk = sr.fullReadyAtIso ? fmtReset(sr.fullReadyAtIso) : '';
            out.push(section(tr(lang, 'Đề xuất tài khoản tiếp theo', 'Recommended account'), [
              el('div', {
                class: 'p-3 flex items-center justify-between gap-3',
                'data-agy-lite-account-recommend': sr.email,
                'data-urgency': 'wait',
              },
              el('span', { class: 'text-sm text-muted-foreground min-w-0 flex-1' }, tr(
                lang,
                `Tất cả tài khoản đã lưu đều đang thấp quota · ${sr.email} sẽ hồi 100% sớm nhất${cd ? ` sau ${cd}` : ''}${clk ? ` (lúc ${clk})` : ''}.`,
                `All saved accounts are low on quota · ${sr.email} recovers to 100% soonest${cd ? ` in ${cd}` : ''}${clk ? ` (at ${clk})` : ''}.`,
              )),
              copyEmailBtn(sr.email)),
            ]));
          } else if (!rec.shouldSwitch && rec.bestAlternative) {
            const b = rec.bestAlternative;
            out.push(section(tr(lang, 'Đề xuất tài khoản tiếp theo', 'Recommended account'), [
              el('div', {
                class: 'py-2 px-3 flex items-center justify-between gap-3',
                'data-agy-lite-account-recommend': b.email,
                'data-urgency': 'backup',
              },
              el('div', { class: 'flex items-center flex-wrap gap-1.5 min-w-0 text-sm' },
                el('span', { class: 'text-muted-foreground' }, tr(lang, 'Dự phòng tốt nhất:', 'Best backup:')),
                el('span', { class: 'font-medium text-foreground truncate' }, b.email),
                el('span', { class: C.badge }, `${b.targetUsable}%`)),
              copyEmailBtn(b.email)),
            ]));
          }
        }

        // Current signed-in account
        const act = accState.active;
        const activeCard = act
          ? [el('div', { class: 'p-3 flex flex-col gap-2', 'data-agy-lite-account-active': act.email },
              el('div', { class: 'flex items-center justify-between gap-2' },
                el('div', { class: 'flex flex-col min-w-0' },
                  el('div', { class: 'flex items-center gap-2 min-w-0' },
                    el('span', { class: 'font-medium truncate' }, act.email),
                    act.planName ? el('span', { class: C.badge }, act.planName) : null,
                    el('span', {
                      class: C.badge,
                      style: 'background:rgba(34,197,94,0.16);color:#22c55e;border-color:rgba(34,197,94,0.3);',
                    }, tr(lang, 'Đang dùng', 'Active'))),
                  act.name ? el('span', { class: 'text-sm text-muted-foreground truncate' }, act.name) : null),
                el('div', { class: 'flex items-center gap-2 shrink-0' },
                  act.quotaUpdatedAt ? el('span', { class: 'text-sm text-muted-foreground shrink-0' }, `${tr(lang, 'Cập nhật', 'Updated')} ${fmtDateTime(act.quotaUpdatedAt)}`) : null,
                  el('button', {
                    type: 'button',
                    class: C.btn,
                    'data-agy-lite-account-meter': act.email,
                    onclick: () => quotaMeterUi?.openModal(act.email, 'overview'),
                  }, tr(lang, 'Đo $', 'Value $')))),
              ...renderQuotaGroups(act.groups, { signedOut: false, lang }))]
          : [textRow(tr(lang, 'Chưa đăng nhập tài khoản nào.', 'No account currently signed in.'), 0)];
        out.push(section(tr(lang, 'Tài khoản hiện tại', 'Current account'), activeCard));

        // Global quota reset sync (auto-detected early resets + manual trigger + undo)
        const resetGroupLabel = (r) => {
          if (r.groupKey === '*') return tr(lang, 'Tất cả nhóm', 'All groups');
          if (r.groupKey === 'gemini') return 'Gemini';
          if (r.groupKey === 'claude') return 'Claude / GPT';
          return r.groupName || r.groupKey;
        };
        const resetRows = [
          el('div', { class: 'py-2 px-3 flex flex-wrap items-center justify-between gap-2' },
            el('span', { class: 'text-sm text-muted-foreground min-w-0 flex-1' }, tr(
              lang,
              'Nếu tài khoản hiện tại hồi quota sớm hơn dự kiến (≥ 15 phút), các tài khoản đã đăng xuất cùng nhóm sẽ tự động hồi 100%.',
              'When the active account recovers ≥ 15 min earlier than expected, signed-out accounts in the same group automatically recover to 100%.',
            )),
            el('div', { class: 'flex items-center gap-1.5 shrink-0' },
              el('button', {
                type: 'button',
                class: C.btn,
                'data-agy-lite-accounts-reset': 'gemini',
                onclick: async () => {
                  await rpc.call('accounts.resetQuota', { groupKey: 'gemini', scope: 'all' });
                  loadAccounts();
                },
              }, tr(lang, 'Reset Gemini 100%', 'Reset Gemini 100%')),
              el('button', {
                type: 'button',
                class: C.btn,
                'data-agy-lite-accounts-reset': '*',
                onclick: async () => {
                  await rpc.call('accounts.resetQuota', { groupKey: '*', scope: 'all' });
                  loadAccounts();
                },
              }, tr(lang, 'Reset tất cả 100%', 'Reset all 100%')))),
        ];
        for (const r of (accState.globalResets || []).slice(0, 3)) {
          const srcLabel = r.source === 'manual'
            ? tr(lang, 'Thủ công', 'Manual')
            : tr(lang, 'Tự động phát hiện', 'Auto-detected');
          const scopeTag = r.scope === '5h' ? ' (5h)' : '';
          resetRows.push(el('div', {
            class: 'py-2 px-3 flex items-center justify-between gap-2 text-sm',
            'data-agy-lite-global-reset-row': r.id,
          },
          el('div', { class: 'flex items-center flex-wrap gap-1.5 min-w-0' },
            el('span', { class: C.badge }, srcLabel),
            el('span', { class: 'font-medium text-foreground' }, `${resetGroupLabel(r)}${scopeTag}`),
            el('span', { class: 'text-muted-foreground' }, fmtDateTime(r.at))),
          el('button', {
            type: 'button',
            class: C.btn,
            'data-agy-lite-accounts-undo-reset': r.id,
            onclick: async () => {
              await rpc.call('accounts.undoReset', { id: r.id });
              loadAccounts();
            },
          }, tr(lang, 'Hoàn tác', 'Undo'))));
        }
        out.push(section(tr(lang, 'Đồng bộ reset quota chung', 'Global quota reset'), resetRows));

        // Signed-out account history with recovery prediction
        const histTitle = accState.readyCount > 0
          ? tr(lang, `Lịch sử đã đăng xuất (${accState.readyCount} sẵn sàng)`, `Signed-out history (${accState.readyCount} ready)`)
          : tr(lang, 'Lịch sử tài khoản đã đăng xuất', 'Signed-out account history');

        const histRows = accState.history.length
          ? accState.history.map((a) => {
              const isReady = a.recoveryState === 'ready';
              const isRecovering = a.recoveryState === 'recovering';
              const fullCd = a.fullReadyAtIso ? fmtCountdown(a.fullReadyAtIso, now, lang) : '';
              const fullClk = a.fullReadyAtIso ? fmtReset(a.fullReadyAtIso) : '';
              const summaryLine = isReady
                ? (a.recoveredByReset
                  ? (a.globalResetSource === 'manual'
                    ? tr(lang, 'Đã hồi 100% quota (đánh dấu reset chung) — sẵn sàng sử dụng lại.', '100% quota recovered (manual global reset) — ready to use.')
                    : tr(lang, 'Đã hồi 100% quota (phát hiện reset sớm) — sẵn sàng sử dụng lại.', '100% quota recovered (early global reset) — ready to use.'))
                  : tr(lang, 'Đã hồi 100% quota — sẵn sàng sử dụng lại.', '100% quota recovered — ready to use.'))
                : isRecovering
                  ? tr(lang, `Dự đoán hồi 100% sau ${fullCd} (lúc ${fullClk}) nếu không dùng.`, `Estimated 100% recovery in ${fullCd} (at ${fullClk}) while unused.`)
                  : tr(lang, 'Chưa có mốc reset quota.', 'No quota reset timestamp recorded.');

              return el('div', {
                class: 'p-3 flex flex-col gap-2',
                'data-agy-lite-account-row': a.email,
                'data-agy-lite-account-status': a.recoveryState,
              },
              el('div', { class: 'flex items-start justify-between gap-2' },
                el('div', { class: 'flex flex-col gap-0.5 min-w-0' },
                  el('div', { class: 'flex items-center flex-wrap gap-1.5 min-w-0' },
                    el('span', { class: 'font-medium truncate' }, a.email),
                    a.planName ? el('span', { class: C.badge }, a.planName) : null,
                    el('span', { class: C.badge }, tr(lang, 'Đã đăng xuất', 'Signed out')),
                    isReady
                      ? el('span', { class: C.badge, style: 'background:rgba(34,197,94,0.16);color:#22c55e;border-color:rgba(34,197,94,0.3);' }, tr(lang, 'Sẵn sàng', 'Ready'))
                      : isRecovering
                        ? el('span', { class: C.badge, style: 'background:rgba(245,158,11,0.18);color:#f59e0b;border-color:rgba(245,158,11,0.32);' }, tr(lang, 'Đang hồi', 'Recovering'))
                        : null,
                    (topRecommendedEmail && a.email === topRecommendedEmail)
                      ? el('span', {
                          class: C.badge,
                          'data-agy-lite-recommended-badge': a.email,
                          style: 'background:rgba(59,130,246,0.16);color:#3b82f6;border-color:rgba(59,130,246,0.32);',
                        }, tr(lang, '★ Đề xuất', '★ Recommended'))
                      : null),
                  el('span', { class: 'text-sm text-muted-foreground' }, summaryLine),
                  a.signedOutAt ? el('span', { class: 'text-sm text-muted-foreground' }, `${tr(lang, 'Đăng xuất lúc', 'Signed out at')} ${fmtDateTime(a.signedOutAt)}`) : null),
                el('div', { class: 'flex items-center gap-1.5 shrink-0' },
                  copyEmailBtn(a.email, 'Chép email', 'Copy'),
                  el('button', {
                    type: 'button',
                    class: C.btn,
                    'data-agy-lite-account-meter': a.email,
                    onclick: () => quotaMeterUi?.openModal(a.email, 'overview'),
                  }, tr(lang, 'Đo $', 'Value $')),
                  el('button', {
                    type: 'button',
                    class: C.btn,
                    'data-agy-lite-account-del': a.email,
                    onclick: async () => {
                      await rpc.call('accounts.remove', { email: a.email });
                      loadAccounts();
                    },
                  }, tr(lang, 'Xóa', 'Remove')))),
              ...renderQuotaGroups(a.groups, { signedOut: true, lang }));
            })
          : [textRow(tr(lang, 'Chưa có tài khoản đã đăng xuất nào được lưu.', 'No signed-out accounts recorded yet.'), 0)];

        out.push(section(histTitle, histRows));
        return out;
      }

      function statsBody() {
        const lang = L();
        if (!settings.tokenStats) return [muted(tr(lang, 'Thống kê token đang tắt.', 'Token statistics are disabled.'))];
        const ranges = lang === 'en' ? [['today', 'Today'], ['7d', '7 days'], ['all', 'All time']] : RANGES;
        const picker = el('div', { class: C.segWrap, 'data-slot': 'toggle-group', style: 'width:fit-content;align-self:flex-start', 'data-agy-lite-ranges': true },
          ranges.map(([v, t]) => el('button', { type: 'button', 'data-agy-lite-range': v, 'data-pressed': v === statsRange ? '' : null, 'aria-pressed': v === statsRange ? 'true' : 'false',
            class: v === statsRange ? C.segActive : C.segIdle,
            onclick: () => { if (v === statsRange) return; statsRange = v; loadStats(); render(); } }, t)));
        const d = stats.data ?? {};
        const headerRow = el('div', { class: 'agy-stats-hdr' },
          picker,
          d.machineCumulative
            ? el('span', { class: C.badge, style: 'font-size:12px', 'data-agy-lite-cumulative': true }, tr(lang, 'Cộng dồn trên máy', 'Machine cumulative'))
            : null);
        const out = [headerRow];
        if (stats.status === 'loading' || stats.status === 'idle') { out.push(muted(tr(lang, 'Đang quét…', 'Scanning…'))); return out; }
        if (stats.status === 'error') { out.push(muted(`${tr(lang, 'Lỗi', 'Error')}: ${stats.err}`)); return out; }

        const t = d.totals ?? {};
        const hitRate = typeof d.cacheHitRate === 'number' && Number.isFinite(d.cacheHitRate)
          ? d.cacheHitRate
          : calcCacheHitRate(t.input, t.cacheRead);
        const hitText = hitRate !== null ? `${hitRate}%` : '0%';
        const dailyList = Array.isArray(d.daily) ? d.daily : [];
        const activeDays = typeof d.activeDays === 'number' && Number.isFinite(d.activeDays)
          ? d.activeDays
          : dailyList.filter((x) => (Number(x?.total) || 0) > 0).length;
        const srcTotal = (v) => (typeof v === 'number' ? v : (Number(v?.total) || 0));
        const extTokens = srcTotal(d.bySource?.external);
        const natTokens = srcTotal(d.bySource?.native);
        const daysSub = extTokens > 0
          ? tr(lang, `Native ${formatTokens(natTokens)} · API ngoài ${formatTokens(extTokens)}`, `Native ${formatTokens(natTokens)} · External ${formatTokens(extTokens)}`)
          : (d.sourcesTracked > 0 ? tr(lang, `${d.sourcesTracked} nguồn cộng dồn`, `${d.sourcesTracked} cumulative sources`) : tr(lang, 'Ngày có phát sinh token', 'Days with token usage'));

        const kpiCard = (lbl, val, sub, attr) => el('div', { class: 'agy-stats-kpi', 'data-agy-lite-kpi': attr },
          el('span', { class: 'agy-stats-kpi-lbl' }, lbl),
          el('span', { class: 'agy-stats-kpi-val' }, val),
          el('span', { class: 'agy-stats-kpi-sub' }, sub));

        out.push(el('div', { class: 'agy-stats-kpis', 'data-agy-lite-kpis': true },
          kpiCard(tr(lang, 'Tổng', 'Total'), formatTokens(t.total), `${tr(lang, 'Số request', 'Requests')}: ${t.requests ?? 0}`, 'total'),
          kpiCard('Cache Hit', hitText, `Cache: ${formatTokens(t.cacheRead)}`, 'cache'),
          kpiCard(tr(lang, 'Đầu vào / Đầu ra', 'Input / Output'), `${formatTokens(t.input)} / ${formatTokens(t.output)}`,
            t.requests > 0 ? `${formatTokens(Math.round((Number(t.total) || 0) / t.requests))}/req` : tr(lang, 'Token xử lý', 'Processed tokens'), 'io'),
          kpiCard(tr(lang, 'Ngày hoạt động', 'Active days'), String(activeDays), daysSub, 'days')));

        const hm = buildHeatmapModel(dailyList, lang);
        const defaultReadout = activeDays > 0
          ? tr(lang, `${activeDays} ngày hoạt động · Di chuột vào ô để xem chi tiết`, `${activeDays} active days · Hover a cell for daily details`)
          : tr(lang, 'Di chuột vào ô để xem chi tiết ngày', 'Hover a cell for daily details');
        const readoutEl = el('span', { 'data-agy-lite-hm-readout': true }, defaultReadout);
        const cellDetail = (c) => {
          if (!c.entry || c.total <= 0) return `${c.date} · 0 token`;
          const e = c.entry;
          const eHit = typeof e.cacheHitRate === 'number' && Number.isFinite(e.cacheHitRate)
            ? e.cacheHitRate
            : calcCacheHitRate(e.input, e.cacheRead);
          const hitPart = eHit !== null ? ` · ${eHit}% cache hit` : '';
          const reqPart = e.requests != null ? ` · ${e.requests} ${tr(lang, 'lượt', 'req')}` : '';
          return `${c.date} · ${formatTokens(c.total)} (${formatTokens(e.input)} in / ${formatTokens(e.output)} out${hitPart})${reqPart}`;
        };

        const hmGrid = el('div', { class: 'agy-hm-grid', onmouseleave: () => { readoutEl.textContent = defaultReadout; } },
          hm.cells.map((c) => {
            const tip = cellDetail(c);
            return el('button', {
              type: 'button',
              class: 'agy-hm-cell',
              'data-agy-lite-hm-cell': c.date,
              'data-level': String(c.level),
              title: tip,
              'aria-label': tip,
              onmouseenter: () => { readoutEl.textContent = tip; },
              onfocus: () => { readoutEl.textContent = tip; },
            });
          }));
        const hmMonths = el('div', { class: 'agy-hm-months', 'data-agy-lite-hm-months': true },
          hm.monthLabels.map((m) => el('span', { class: 'agy-hm-month', style: `grid-row:1;grid-column:${m.col + 1}` }, m.label)));
        const legend = el('div', { class: 'agy-hm-legend' },
          el('span', {}, tr(lang, 'Ít', 'Less')),
          ...[0, 1, 2, 3, 4].map((lvl) => el('span', { class: 'agy-hm-legend-box', style: `background:var(--agy-hm-${lvl})`, 'data-level': String(lvl) })),
          el('span', {}, tr(lang, 'Nhiều', 'More')));

        out.push(el('div', { class: 'agy-hm-card', 'data-agy-lite-heatmap': true },
          el('div', { class: 'agy-hm-top' },
            el('span', { class: 'text-sm font-medium text-foreground' }, tr(lang, 'Biểu đồ hoạt động theo ngày', 'Daily token activity')),
            legend),
          el('div', { class: 'agy-hm-scroll' },
            el('div', { class: 'agy-hm-inner' }, hmGrid, hmMonths)),
          el('div', { class: 'agy-hm-foot' }, readoutEl)));

        const groups = {
          model: ['Model', d.byModel], account: [tr(lang, 'Tài khoản', 'Account'), d.byAccount],
          provider: ['API', d.byProvider], project: [tr(lang, 'Dự án', 'Project'), d.byProject],
        };
        const tabs = el('div', { class: C.segWrap, 'data-slot': 'toggle-group', 'data-agy-lite-stats-tabs': true, style: 'width:fit-content;max-width:100%;flex-wrap:wrap' },
          Object.entries(groups).map(([key, [label, items]]) => el('button', {
            type: 'button', class: statsTab === key ? C.segActive : C.segIdle,
            'data-agy-lite-stats-tab': key, 'aria-pressed': String(statsTab === key),
            'data-pressed': statsTab === key ? '' : null,
            onclick: () => { statsTab = key; render(); },
          }, label, el('span', { class: C.badge, style: 'font-size:12px' }, String(Array.isArray(items) ? items.length : 0)))));
        const items = Array.isArray(groups[statsTab][1]) ? groups[statsTab][1] : [];
        const labelFor = (item) => {
          if (!item.key || item.key === '__unknown__') return tr(lang, 'Chưa rõ', 'Unknown');
          if (item.key === '__other__') return tr(lang, 'Khác', 'Other');
          if (statsTab === 'account' && item.key === '__external__') return tr(lang, 'API ngoài (0 quota Agy)', 'External API (0 Agy quota)');
          if (statsTab === 'project' && item.key === '__none__') return tr(lang, 'Ngoài dự án', 'Outside project');
          if (statsTab === 'provider' && item.key === 'native') return tr(lang, 'Antigravity (Gốc)', 'Antigravity (Native)');
          return item.label || item.key;
        };
        const rows = items.map((item) => {
          const share = Math.max(0, Math.min(100, Number.isFinite(item.share) ? item.share : (t.total > 0 ? (Number(item.total) || 0) / t.total * 100 : 0)));
          const cache = Number.isFinite(item.cacheHitRate) ? item.cacheHitRate : (calcCacheHitRate(item.input, item.cacheRead) ?? 0);
          const source = item.source || item.kind;
          return el('div', { class: 'flex flex-col gap-2 py-3', 'data-agy-lite-stats-row': item.key ?? '' },
            el('div', { class: 'flex items-center justify-between gap-3', style: 'font-size:13px' },
              el('div', { class: 'flex items-center gap-1.5 min-w-0' },
                el('span', { class: 'truncate', title: statsTab === 'project' ? item.workspace : labelFor(item) }, labelFor(item)),
                source === 'external' || source === 'native' ? el('span', { class: C.badge, style: 'font-size:12px' },source === 'external' ? 'API' : tr(lang, 'Gốc', 'Native')) : null),
              el('span', { class: 'font-bold tabular-nums shrink-0' }, `${formatTokens(item.total)} · ${Number(share.toFixed(1))}%`)),
            el('div', { class: 'bg-secondary', style: 'height:4px;border-radius:999px;overflow:hidden' },
              el('div', { class: 'bg-primary', style: `height:4px;border-radius:999px;width:${share}%` })),
            el('div', { class: 'text-muted-foreground tabular-nums', style: 'font-size:12px' },
              `in ${formatTokens(item.input)} · out ${formatTokens(item.output)} · cache ${cache}% · ${item.requests ?? 0} ${tr(lang, 'lượt', 'req')}`));
        });
        out.push(el('div', { class: 'flex flex-col gap-3' }, tabs,
          el('div', { class: 'divide-y divide-border', 'data-agy-lite-stats-breakdown': statsTab }, rows.length ? rows : muted(tr(lang, 'Chưa có dữ liệu.', 'No data yet.'))),
          statsTab === 'account' ? el('div', { class: 'text-muted-foreground', style: 'font-size:12px' }, tr(lang,
            'Theo dõi theo tài khoản từ khi bật tracking; lịch sử cũ nằm trong Chưa rõ.',
            'Per-account tracking starts when tracking is enabled; older history appears under Unknown.')) : null));

        const sourcesSuffix = d.sourcesTracked > 0
          ? tr(lang, ` · ${d.sourcesTracked} nguồn cộng dồn`, ` · ${d.sourcesTracked} cumulative sources`)
          : '';
        out.push(el('div', { class: 'text-sm text-muted-foreground' }, tr(
          lang,
          `Đã quét ${d.scanned ?? 0} hội thoại${d.partial ? ' (một phần)' : ''}${sourcesSuffix}`,
          `Scanned ${d.scanned ?? 0} conversations${d.partial ? ' (partial)' : ''}${sourcesSuffix}`,
        )));
        return out;
      }

      function pageBody() {
        const lang = L();
        const def = PAGES[page];
        if (page === 'stats') return statsBody();
        if (page === 'providers') return providersBody();
        if (page === 'accounts') return accountsBody();
        if (page === 'quotaMeter') return [quotaMeterUi.render()];
        if (page === 'import') return [importWizard.render()];
        if (page === 'general') {
          const on = !!settings.enabled;
          const version = ctx.version ?? globalThis.__agyLite?.version;
          const un = registry?.unavailable?.() ?? [];
          const langDef = SETTINGS_UI.find((x) => x.key === 'language');
          return [
            section('Agy Lite', [
              rowEl(
                on ? tr(lang, 'Agy Lite đang bật', 'Agy Lite is enabled') : tr(lang, 'Agy Lite đang tắt', 'Agy Lite is disabled'),
                version != null ? `${tr(lang, 'Phiên bản', 'Version')} ${version}` : '',
                el('button', { type: 'button', class: C.btn, 'data-agy-lite-toggle': true, onclick: () => change({ enabled: !on }) }, on ? tr(lang, 'Tắt Agy Lite', 'Disable Agy Lite') : tr(lang, 'Bật Agy Lite', 'Enable Agy Lite')),
                { id: 'master' },
              ),
              langDef ? settingRow(langDef) : null,
            ].filter(Boolean)),
            section(tr(lang, 'Không khả dụng', 'Unavailable'), un.length
              ? un.map((u, i) => textRow(`${u.id}: ${tr(lang, 'thiếu', 'missing')} ${u.missing.join(', ')}`, i))
              : [textRow(tr(lang, 'Không có.', 'None.'), 0)]),
          ];
        }
        if (def[4] === 'Giao diện') {
          const items = SETTINGS_UI.filter((s) => s.group === 'Giao diện');
          const colorItems = items.filter((s) => RING_COLOR_KEYS.has(s.key));
          const rows = [];
          let colorsInserted = false;
          for (const s of items) {
            if (RING_COLOR_KEYS.has(s.key)) {
              if (!colorsInserted) {
                colorsInserted = true;
                const colorsOff = !settings.enabled || (!settings.sidebarQuota && !settings.composerBar);
                const dots = ['quota5hColor', 'quotaWeekColor', 'contextColor'].map((k) => {
                  const hex = typeof settings[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(settings[k]) ? settings[k] : '#22c55e';
                  return el('span', { class: 'inline-block h-3 w-3 rounded-full border border-border shrink-0', style: `background:${hex}` });
                });
                rows.push(el('div', { 'data-agy-lite-color-group': true },
                  el('button', {
                    type: 'button',
                    'data-agy-lite-color-expand': true,
                    'aria-expanded': String(colorExpanded),
                    class: `py-2 px-3 flex items-center gap-1 w-full text-sm text-muted-foreground hover:text-foreground transition-colors cursor-pointer outline-none bg-transparent border-none text-left ${colorsOff ? 'opacity-50' : ''}`,
                    onclick: () => { colorExpanded = !colorExpanded; render(); },
                  },
                  el('span', {}, tr(lang, 'Màu vòng chỉ báo', 'Indicator ring colors')),
                  chevronIcon(colorExpanded),
                  el('div', { class: 'ml-auto flex items-center gap-1' }, dots))));
                if (colorExpanded) {
                  rows.push(el('div', { 'data-agy-lite-color-drawer': true, class: 'divide-y divide-border' },
                    colorItems.map(settingRow)));
                }
              }
              continue;
            }
            rows.push(settingRow(s));
          }
          return [section(localizeGroup(def[4], lang), rows)];
        }
        if (def[4] === 'Agent') {
          return [
            section(localizeGroup(def[4], lang), SETTINGS_UI.filter((s) => s.group === def[4]).map(settingRow)),
            approvalsSection(lang),
          ];
        }
        if (def[4]) return [section(localizeGroup(def[4], lang), SETTINGS_UI.filter((s) => s.group === def[4]).map(settingRow))];
        return [muted(tr(lang, 'Sẽ có ở bản tiếp theo.', 'Coming in a future update.'))];
      }

      function searchBody() {
        const lang = L();
        const q = fold(query.trim());
        const hits = SETTINGS_UI.filter((s) => {
          const loc = localizeSetting(s, lang);
          return fold(loc.label).includes(q) || fold(loc.description).includes(q) || fold(s.label).includes(q);
        });
        const out = [];
        let group = null;
        let rows = [];
        const flush = () => { if (rows.length) out.push(section(localizeGroup(group, lang), rows)); rows = []; };
        for (const s of hits) { if (s.group !== group) { flush(); group = s.group; } rows.push(settingRow(s)); }
        flush();
        return out.length ? out : [muted(tr(lang, 'Không tìm thấy cài đặt nào.', 'No matching settings found.'))];
      }

      function navItem(id, label) {
        const sel = id === page;
        const n = el('div', { class: 'relative group/nav-item mx-2' },
          el('button', { type: 'button', 'data-agy-lite-nav': id, 'aria-current': sel ? 'page' : null, class: sel ? C.navSel : C.navUns,
            onclick: () => {
              page = id;
              query = '';
              searchEl.value = '';
              if (id === 'stats') loadStats();
              if (id === 'providers') { loadProviders(); loadApprovals(); }
              if (id === 'agent') loadApprovals();
              if (id === 'accounts') loadAccounts();
              if (id === 'quotaMeter') quotaMeterUi?.load();
              syncAccountsTimer();
              render();
            } },
          el('span', { class: sel ? C.navSelSpan : C.navUnsSpan }, label)));
        return n;
      }

      function renderNav() {
        if (!navEl) return;
        navEl.replaceChildren(...navNodes());
      }

      function navNodes() {
        const lang = L();
        return NAV_GROUPS.flatMap(([gVi, gEn, items], gi) => [
          el('div', { class: gi ? 'px-4 mt-2' : 'px-4' }, el(gi ? 'h2' : 'h1', { class: C.navGroup }, tr(lang, gVi, gEn))),
          el('div', { class: 'flex flex-col gap-0.5' }, items.map(([id, lVi, lEn]) => navItem(id, tr(lang, lVi, lEn)))),
        ]);
      }

      function render() {
        if (!overlay) return;
        const lang = L();
        selectCtl.close();
        renderNav();
        if (searchEl) {
          const ph = tr(lang, 'Tìm cài đặt', 'Search settings');
          searchEl.setAttribute('placeholder', ph);
          searchEl.setAttribute('aria-label', ph);
        }
        const searching = query.trim() !== '';
        if (dotCheck !== 'idle' && (page !== 'providers' || searching || !dotEnabled())) resetDotCheck();
        const def = PAGES[page];
        const title = searching ? tr(lang, 'Kết quả tìm kiếm', 'Search results') : tr(lang, def[0], def[1]);
        const sub = searching ? '' : tr(lang, def[2], def[3]);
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
        resetDotCheck();
        stopAccountsTimer();
        colorExpanded = false;
        selectCtl.close();
        importWizard?.closeModal();
        quotaMeterUi?.closeModal();
        if (onKey) document.removeEventListener('keydown', onKey, true);
        onKey = null;
        statsSeq++;
        accSeq++;
        appSeq++;
        overlay?.remove();
        overlay = null;
        contentEl = null;
        navEl = null;
        searchEl = null;
        syncEntry();
      }

      function open(initialPage = 'general') {
        if (overlay) {
          if (initialPage && PAGES[initialPage] && page !== initialPage) {
            page = initialPage;
            query = '';
            if (searchEl) searchEl.value = '';
            if (page === 'stats') loadStats();
            if (page === 'providers') { loadProviders(); loadApprovals(); }
            if (page === 'agent') loadApprovals();
            if (page === 'accounts') loadAccounts();
            if (page === 'quotaMeter') quotaMeterUi?.load();
            syncAccountsTimer();
            render();
          }
          return;
        }
        query = '';
        colorExpanded = false;
        page = PAGES[initialPage] ? initialPage : 'general';
        const lang = L();
        searchEl = el('input', { type: 'text', class: C.search, placeholder: tr(lang, 'Tìm cài đặt', 'Search settings'), 'aria-label': tr(lang, 'Tìm cài đặt', 'Search settings'), 'data-agy-lite-search': true,
          oninput: (ev) => { query = ev.target.value ?? ''; render(); } });
        const version = ctx.version ?? globalThis.__agyLite?.version;
        navEl = el('div', { class: 'flex flex-col gap-1' });
        const navCol = el('div', { class: 'h-full w-full flex flex-col bg-sidebar border-r border-border' },
          el('div', { class: 'flex-1 flex flex-col gap-1 pb-3 overflow-y-auto', 'data-native-scrollbar': '' },
            el('div', { class: 'flex flex-col gap-1' },
              el('div', { class: 'sticky top-0 bg-sidebar px-2 pt-3 pb-1' }, el('div', { class: C.searchWrap }, searchIcon(), searchEl)),
              navEl)),
          el('div', { class: 'flex flex-col border-t border-solid border-border py-2' },
            el('div', { class: 'mx-4 py-1 text-sm text-muted-foreground select-none' }, `Agy Lite${version != null ? ` ${version}` : ''}`)));
        contentEl = el('div', { class: 'p-6 flex flex-col gap-4 w-full max-w-2xl mx-auto' });
        const body = el('div', { class: 'flex-1 overflow-hidden min-h-0' },
          el('div', { class: 'h-full w-full bg-background text-foreground overflow-hidden' },
            el('div', { class: 'relative w-full h-full flex flex-col overflow-hidden' },
              el('div', { class: 'flex-1 min-h-0 w-full relative' },
                el('div', { class: 'relative flex w-full h-full outline-none' },
                  el('div', { class: 'flex', style: 'position: relative; width: 200px; flex-shrink: 0; overflow: hidden;' }, navCol),
                  el('div', { style: 'position: relative; flex-grow: 1; flex-basis: 0px; min-width: 0px;' },
                    el('div', { class: 'w-full h-full overflow-y-auto bg-transparent', 'data-native-scrollbar': '' }, contentEl)))))));
        const dialog = el('div', { class: C.dialog, role: 'dialog', 'aria-label': 'Agy Lite', 'aria-modal': 'true' },
          el('button', { type: 'button', class: C.close, 'aria-label': tr(lang, 'Đóng', 'Close'), onclick: close }, closeIcon()),
          body);
        overlay = el('div', { class: C.backdrop, style: 'app-region: no-drag;', 'data-agy-lite-panel': true, onclick: (ev) => { if (ev.target === overlay) close(); } }, dialog);
        openPath = pathname();
        onKey = (ev) => {
          if (ev.key !== 'Escape') return;
          if (importWizard?.closeModal()) { ev.stopPropagation?.(); return; }
          if (quotaMeterUi?.closeModal()) { ev.stopPropagation?.(); return; }
          if (selectCtl.close()) { ev.stopPropagation?.(); return; }
          close();
        };
        document.addEventListener('keydown', onKey, true);
        document.body.append(overlay);
        if (page === 'stats') loadStats();
        if (page === 'providers') { loadProviders(); loadApprovals(); }
        if (page === 'agent') loadApprovals();
        if (page === 'accounts') loadAccounts();
        if (page === 'quotaMeter') quotaMeterUi?.load();
        syncAccountsTimer();
        render();
        syncEntry();
      }

      function toggle() { if (overlay) close(); else open('general'); }

      const onOpenEvent = (ev) => { open(ev?.detail?.page || 'general'); };
      const onAccountsSynced = () => { if (overlay && page === 'accounts') loadAccounts(); };
      const onQuotaMeterUpdated = () => { if (overlay && (page === 'quotaMeter' || quotaMeterUi?.isModalOpen())) quotaMeterUi?.load({ silent: true }); };
      document.addEventListener?.('agy-lite:open-panel', onOpenEvent);
      document.addEventListener?.('agy-lite:accounts-synced', onAccountsSynced);
      document.addEventListener?.('agy-lite:quota-meter-updated', onQuotaMeterUpdated);

      ctx.onSettings?.((next) => {
        const changed = next.enabled !== settings.enabled || next.dotGitEnabled !== settings.dotGitEnabled;
        const reposChanged = next.dotGitAllowedRepos !== settings.dotGitAllowedRepos;
        const implementChanged = next.dotGitAllowImplement !== settings.dotGitAllowImplement;
        if (reposChanged && !dotReposDirty) {
          dotReposDraft = next.dotGitAllowedRepos ?? DEFAULT_DOT_GIT_REPO;
          dotReposMsg = '';
        }
        settings = next;
        if (changed) resetDotCheck();
        if (changed || reposChanged || implementChanged) render();
      });
      attachEntry();
      const unsub = ticker.subscribe(attachEntry);
      return () => {
        document.removeEventListener?.('agy-lite:open-panel', onOpenEvent);
        document.removeEventListener?.('agy-lite:accounts-synced', onAccountsSynced);
        document.removeEventListener?.('agy-lite:quota-meter-updated', onQuotaMeterUpdated);
        unsub();
        close();
        importWizard?.unmount();
        quotaMeterUi?.unmount();
        document.querySelector(ENTRY)?.remove();
        removeStyle();
      };
    },
  };
}

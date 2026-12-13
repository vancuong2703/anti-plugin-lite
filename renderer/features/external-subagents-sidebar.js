// Right-sidebar section & live inspector drawer for External API Subagents (Agy Lite)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { fmtDateTime, getLang, tr } from '../core/i18n.js';
import { formatTokens } from '../core/format.js';
import { currentConversationId } from '../core/conversation.js';
import { applyOverviewTheme, findOverviewLayout, mountOverviewSection } from '../core/overview-theme.js';

const SIDEBAR_ATTR = 'data-agy-lite-ext-sidebar';
const FLOAT_ATTR = 'data-agy-lite-ext-float';
const DRAWER_ATTR = 'data-agy-lite-ext-drawer';
const DOT_ATTR = 'data-agy-lite-dot-history';
const DOT_LIST_ID = 'agy-lite-dot-git-jobs';
const EXT_LIST_UID = 'agy-lite-external-workers';

const IDLE_POLL_MS = 8000;
const ACTIVE_POLL_MS = 2000;

const CSS = `
[${SIDEBAR_ATTR}], [${DOT_ATTR}] {
  display: flex;
  flex-direction: column;
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
  padding: 4px;
  color: var(--foreground, inherit);
  border-top: 1px solid var(--border, rgba(10, 10, 12, 0.11));
  font-family: var(--agy-ov-row-font, var(--agy-lite-font-family, var(--font-sans, inherit)));
}
[${SIDEBAR_ATTR}][hidden], [${DOT_ATTR}][hidden] { display: none; }
.agy-es-hdr {
  display: flex; align-items: center; gap: 6px; width: 100%; box-sizing: border-box;
  min-height: 26px; padding: var(--agy-ov-header-pad, 4px 6px 4px 8px); border: 0; border-radius: 8px;
  background: transparent; text-align: left; cursor: pointer;
  color: var(--agy-ov-header-color, var(--foreground, inherit));
  font-family: var(--agy-ov-header-font, inherit);
  font-size: var(--agy-ov-header-size, 13.7143px); font-weight: var(--agy-ov-header-weight, 500);
  line-height: var(--agy-ov-header-line, 18.2857px); letter-spacing: var(--agy-ov-header-tracking, normal);
}
.agy-es-hdr > span {
  opacity: var(--agy-ov-header-opacity, 0.5);
  transition: opacity 150ms ease;
  user-select: none;
}
.agy-es-hdr:hover > span, .agy-es-hdr:focus-visible > span { opacity: 1; }
.agy-es-badge {
  min-width: 18px; box-sizing: border-box; padding: 2px 6px;
  font-size: 10px; line-height: 10px; font-weight: 500; text-align: center;
  font-variant-numeric: tabular-nums; border-radius: 9999px;
  background: var(--border, rgba(10, 10, 12, 0.11));
}
.agy-es-hdr > .agy-es-chevron {
  margin-left: 0;
  color: var(--muted-foreground, #65666d);
  transition: color 150ms ease, opacity 150ms ease, transform 150ms ease;
}
@media (hover: hover) {
  .agy-es-hdr > .agy-es-chevron { opacity: 0; }
  .agy-es-hdr:hover > .agy-es-chevron, .agy-es-hdr:focus-visible > .agy-es-chevron { opacity: 1; }
}
.agy-es-hdr[aria-expanded="false"] > .agy-es-chevron { transform: rotate(-90deg); }
.agy-es-list { display: flex; flex-direction: column; }
.agy-es-list[hidden] { display: none; }
.agy-es-more { width:100%; padding:5px 8px; border:0; text-align:left; background:transparent;
  font:inherit; font-size:12px; color:var(--muted-foreground, #65666d); cursor:pointer; }
.agy-es-more:hover { color:var(--foreground, inherit); }
.agy-es-row {
  display: flex; align-items: center; width: 100%; min-width: 0; box-sizing: border-box;
  padding-inline: 4px; gap: 1px; border-radius: 6px;
}
.agy-es-item {
  display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; min-height: 36px;
  box-sizing: border-box; padding: 5px 4px; border: 0; border-radius: inherit;
  background: transparent; text-align: left; cursor: pointer; font: inherit;
  color: var(--agy-ov-row-color, var(--foreground, inherit));
}
div.agy-es-item { cursor: default; }
.agy-es-row:has(button):hover, .agy-es-row[data-selected="true"] {
  background: var(--sidebar-muted, color-mix(in srgb, currentColor 7%, transparent));
}
.agy-es-hdr:focus-visible, .agy-es-item:focus-visible, .agy-es-stop:focus-visible, .agy-es-close:focus-visible {
  outline: 2px solid var(--ring, currentColor); outline-offset: -2px;
}
.agy-es-chevron { margin-left: auto; flex-shrink: 0; }
.agy-es-dot {
  display: inline-grid; place-items: center; width: 14px; height: 14px; flex: 0 0 14px;
  color: var(--muted-foreground, #65666d);
}
.agy-es-spinner { display: grid; grid-template-columns: repeat(2, 4px); gap: 2px; }
.agy-es-spinner > i {
  display: block; width: 4px; height: 4px; border-radius: 50%;
  background: currentColor; animation: agy-es-busy 1.2s ease-in-out infinite both;
}
.agy-es-spinner > i:nth-child(2) { animation-delay: 120ms; }
.agy-es-spinner > i:nth-child(3) { animation-delay: 360ms; }
.agy-es-spinner > i:nth-child(4) { animation-delay: 240ms; }
.agy-es-body { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.agy-es-title {
  font-family: var(--agy-ov-row-font, inherit);
  font-size: var(--agy-ov-row-size, 14px); font-weight: var(--agy-ov-row-weight, 400);
  line-height: var(--agy-ov-row-line, 20px); letter-spacing: var(--agy-ov-row-tracking, normal);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.agy-es-sub {
  font-size: 12px; font-weight: 400; line-height: 16px;
  color: var(--muted-foreground, #65666d); font-variant-numeric: tabular-nums;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.agy-es-stop {
  display: inline-grid; place-items: center; flex-shrink: 0;
  min-width: 28px; min-height: 28px; padding: 0 6px; border: 0; border-radius: 6px;
  background: transparent; font: inherit; cursor: pointer; color: var(--muted-foreground, #65666d);
}
.agy-es-stop:hover { color: var(--foreground, inherit); background: var(--secondary, rgba(128,128,128,0.10)); }
[${FLOAT_ATTR}] {
  position: fixed;
  right: 12px;
  bottom: 76px;
  z-index: 4200;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 9999px;
  border: 1px solid var(--border, rgba(128,128,128,0.25));
  background: var(--card, var(--background, #1e1e22));
  color: var(--foreground, inherit);
  font-size: 12px;
  font-weight: 500;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  cursor: pointer;
}
[${FLOAT_ATTR}][hidden] { display: none; }
[${DRAWER_ATTR}] {
  position: fixed;
  top: 56px;
  right: 16px;
  width: 420px;
  box-sizing: border-box;
  font-family: var(--agy-ov-row-font, var(--agy-lite-font-family, var(--font-sans, inherit)));
  font-size: var(--agy-ov-row-size, 14px);
  max-width: calc(100vw - 32px);
  max-height: min(76vh, 640px);
  z-index: 4600;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-xl, 12px);
  border: 1px solid var(--border);
  background: var(--card, var(--background, #ffffff));
  color: var(--foreground, inherit);
  box-shadow: 0 4px 16px rgba(0,0,0,0.13);
  overflow: hidden;
}
[${DRAWER_ATTR}] .agy-es-dhdr {
  display: flex;
  align-items: center;
  gap: 8px;
}
[${DRAWER_ATTR}] .agy-es-dscroll {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
[${DRAWER_ATTR}] .agy-es-dtitle {
  font-size: inherit; font-weight: 500; line-height: var(--agy-ov-row-line, 20px);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
[${DRAWER_ATTR}] .agy-es-dhdr { align-items: flex-start; }
[${DRAWER_ATTR}] .agy-es-dhdr > .agy-es-dot { margin-top: 3px; }
[${DRAWER_ATTR}] .agy-es-stop { height: 28px; padding: 0 10px; border-radius: 8px; font-size: 12px; }
[${DRAWER_ATTR}] .agy-es-close {
  display: inline-grid; place-items: center; flex-shrink: 0; width: 28px; height: 28px; padding: 0;
  border: 1px solid transparent; border-radius: 8px; background: transparent;
  color: var(--muted-foreground, #8a8f98); cursor: pointer;
}
[${DRAWER_ATTR}] .agy-es-close:hover { color: var(--foreground, inherit); background: var(--secondary, rgba(128,128,128,0.12)); }
[${DRAWER_ATTR}] .agy-es-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
[${DRAWER_ATTR}] .agy-es-pill { padding: 2px 6px; border-radius: 6px; background: var(--secondary, rgba(128,128,128,0.08)); overflow-wrap: anywhere; }
[${DRAWER_ATTR}] .agy-es-status[data-status="running"],
[${DRAWER_ATTR}] .agy-es-status[data-status="completed"] { color: #15803d; background: rgba(34,197,94,0.12); }
[${DRAWER_ATTR}] .agy-es-status[data-status="error"] { color: var(--destructive, #ef4444); background: rgba(239,68,68,0.1); }
[${DRAWER_ATTR}] .agy-es-status[data-status="cancelled"] { color: var(--muted-foreground); }
[${DRAWER_ATTR}] .agy-es-session { font-family: ui-monospace, monospace; color: var(--muted-foreground); overflow-wrap: anywhere; }
[${DRAWER_ATTR}] .agy-es-dmetrics {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(86px, 1fr)); gap: 6px 10px;
  padding-block: 8px; border-block: 1px solid var(--border, rgba(128,128,128,0.16));
}
[${DRAWER_ATTR}] .agy-es-kpi { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
[${DRAWER_ATTR}] .agy-es-kpi-label { color: var(--muted-foreground, #65666d); font-size: 11px; }
[${DRAWER_ATTR}] .agy-es-kpi-value { font-size: inherit; font-weight: 500; font-variant-numeric: tabular-nums; }
[${DRAWER_ATTR}] .agy-es-kpi-sub { font-size: 11px; color: var(--muted-foreground, #65666d); }
[${DRAWER_ATTR}] .agy-es-workspace { font-size: 12px; display: flex; flex-direction: column; gap: 6px; color: var(--muted-foreground); }
[${DRAWER_ATTR}] .agy-es-cwd { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
[${DRAWER_ATTR}] .agy-es-files { display: flex; flex-wrap: wrap; gap: 4px; }
[${DRAWER_ATTR}] .agy-es-dstep { display: flex; gap: 5px; font-size: 12px; line-height: 1.5; }
[${DRAWER_ATTR}] .agy-es-step-summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; color: var(--muted-foreground); }
[${DRAWER_ATTR}] .agy-es-step-ok { color: #15803d; }
[${DRAWER_ATTR}] .agy-es-step-error { color: var(--destructive, #ef4444); }
[${DRAWER_ATTR}] .agy-es-section-title { font-size: 12px; font-weight: 500; margin-bottom: 6px; }
[${DRAWER_ATTR}] [data-agy-lite-ext-steps-toggle] { display: flex; align-items: center; gap: 6px; width: 100%; border: 0; padding: 6px 0; background: transparent; color: var(--muted-foreground); cursor: pointer; text-align: left; font-size: 12px; }
[${DRAWER_ATTR}] [data-agy-lite-ext-steps-toggle]:hover { color: var(--foreground); }
[${DRAWER_ATTR}] [aria-expanded="false"] .agy-es-chevron { transform: rotate(-90deg); }
[${DRAWER_ATTR}] .agy-es-dtext {
  font-size: inherit; line-height: 1.5; overflow-wrap: anywhere;
  max-height: 240px; overflow-y: auto;
}
[${DRAWER_ATTR}] .agy-es-dtext p, [${DRAWER_ATTR}] .agy-es-dtext ul, [${DRAWER_ATTR}] .agy-es-dtext pre { margin: 0 0 6px; }
[${DRAWER_ATTR}] .agy-es-dtext ul { padding-inline-start: 20px; list-style: disc; }
[${DRAWER_ATTR}] .agy-es-dtext code { font-family: var(--font-mono, monospace); font-size: .88em; }
[${DRAWER_ATTR}] .agy-es-dtext pre { white-space: pre-wrap; border-inline-start: 2px solid var(--border); padding-inline-start: 8px; }
[${DRAWER_ATTR}] .agy-es-error { font-size: 13px; padding: 10px 12px; border-radius: 10px; color: var(--destructive, #ef4444); background: rgba(239,68,68,0.08); border: 1px solid color-mix(in srgb, var(--destructive, #ef4444) 25%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; }

[${DOT_ATTR}] .agy-dot-jobs { max-height: min(30vh, 280px); overflow-y: auto; }
[${DOT_ATTR}] .agy-dot-note { padding: 0 12px 4px; }
@keyframes agy-es-busy { 0%, 100% { opacity: .28; } 40% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .agy-es-spinner > i { animation: none; opacity: .65; }
}
`;

function statusIcon(status, label) {
  const active = ['running', 'pending', 'submitting', 'submitted'].includes(status);
  const complete = ['done', 'completed'].includes(status);
  const bad = ['error', 'blocked'].includes(status);
  const shape = active
    ? el('span', { class:'agy-es-spinner', 'aria-hidden':'true' }, ...Array.from({length:4}, () => el('i')))
    : svgEl('svg', { width:14, height:14, viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', 'stroke-width':1.55, 'stroke-linecap':'round', 'stroke-linejoin':'round', 'aria-hidden':'true' },
      svgEl('circle', { cx:12, cy:12, r:9 }),
      complete ? svgEl('path', { d:'m8 12 2.5 2.5 5-5' })
        : bad ? svgEl('path', { d:'M12 8v4m0 4h.01' })
        : svgEl('path', { d:'M12 8v4l3 2' }));
  return el('span', { class:'agy-es-dot', 'data-status':status, title:label, 'aria-hidden':'true' }, shape);
}

// Render a small safe subset of worker prose from text nodes. No HTML or links
// are interpreted, and unsupported Markdown is shown literally.
function workerOutput(text, lang) {
  const inline = line => line.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/).filter(Boolean).map(part =>
    part.charCodeAt(0) === 96 && part.charCodeAt(part.length - 1) === 96 && part.length > 2 ? el('code', null, part.slice(1, -1))
      : part.startsWith('**') && part.endsWith('**') && part.length > 4 ? el('strong', null, part.slice(2, -2)) : part);
  const blocks = [];
  let code = null, items = [];
  const flushItems = () => { if (items.length) blocks.push(el('ul', null, items)); items = []; };
  const flushCode = () => { if (code) blocks.push(el('pre', null, el('code', null, code.join('\n')))); code = null; };
  const all = String(text);
  const lines = all.slice(0, 30000).split(/\r?\n/);
  for (const raw of lines.slice(0, 300)) {
    if (/^\s*\x60{3}\s*$/.test(raw) && code) { flushCode(); continue; }
    if (code) { code.push(raw); continue; }
    if (/^\s*\x60{3}\w*\s*$/.test(raw)) { flushItems(); code = []; continue; }
    const line = raw.trim();
    const bullet = /^[-*] (.+)$/.exec(line);
    if (bullet) { items.push(el('li', null, inline(bullet[1]))); continue; }
    flushItems();
    if (line) blocks.push(el('p', null, inline(line)));
  }
  flushItems();
  flushCode();
  if (all.length > 30000 || lines.length > 300) blocks.push(el('p', { class:'agy-es-sub' },
    tr(lang, 'Bản xem trước đã được rút gọn.', 'Preview truncated.')));
  return el('div', { class:'agy-es-dtext' }, blocks);
}

function chevronIcon() {
  return svgEl('svg', { class: 'agy-es-chevron', width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'aria-hidden': 'true' },
    svgEl('path', { d: 'm6 9 6 6 6-6' }));
}

export function formatWorkerSubline(s, lang = 'vi') {
  const parts = [];
  const steps = Array.isArray(s?.steps) ? s.steps.length : (Number(s?.stepsCount) || 0);
  if (steps > 0) parts.push(`${steps} ${tr(lang, 'bước', 'steps')}`);
  const inp = Number(s?.usage?.input) || 0;
  const cached = Number(s?.usage?.cacheRead) || 0;
  if (cached > 0 && inp > 0) parts.push(`cache ${Math.min(100, Math.round((cached / inp) * 100))}%`);
  const tps = Number.isFinite(s?.avgTps) && s.avgTps > 0
    ? s.avgTps
    : (Number.isFinite(s?.latestTps) && s.latestTps > 0 ? s.latestTps : null);
  if (tps != null) parts.push(`${tps} tok/s`);
  if (!parts.length) {
    parts.push(s?.status === 'running' ? tr(lang, 'đang chạy…', 'running…') : (s?.model || 'API'));
  }
  return parts.join(' · ');
}

export function findRightSidebarContainer(doc = document) {
  return findOverviewLayout(doc).host;
}

export function selectVisibleExternalWorkers(sessions, convId = '', limit = 6) {
  const list = Array.isArray(sessions) ? sessions : [];
  const running = list.filter((s) => s?.status === 'running');
  const rest = list.filter((s) => s?.status !== 'running');
  const sameConv = convId ? rest.filter((s) => s?.conversationId === convId) : [];
  const others = convId ? rest.filter((s) => s?.conversationId !== convId) : rest;
  return [...running, ...sameConv, ...others].slice(0, limit);
}

// Dot Git stores no conversation or workspace ID. Keep its machine-wide history
// separate from chat-scoped workers, their counters, and their action handlers.
function createDotGitHistory(callRpc) {
  let generation = 0;
  let timer = null;
  let section = null;
  let signature = '';
  let enabled = false;
  let lang = 'vi';
  let jobs = [];
  let failed = false;
  let collapsed = false;

  function render() {
    const layout = enabled ? findOverviewLayout() : {};
    const host = layout.host;
    if (!host || (!jobs.length && !failed)) {
      section?.remove();
      section = null;
      return;
    }
    const labels = {
      submitting: tr(lang, 'Đang gửi', 'Submitting'),
      submitted: tr(lang, 'Đã gửi', 'Submitted'),
      submit_unknown: tr(lang, 'Chưa xác nhận gửi', 'Submission unconfirmed'),
      pending: tr(lang, 'Đang chờ', 'Pending'),
      done: tr(lang, 'Hoàn tất', 'Done'),
      blocked: tr(lang, 'Bị chặn', 'Blocked'),
      stale: tr(lang, 'Đã lỗi thời', 'Stale'),
      disabled: tr(lang, 'Đã tắt', 'Disabled'),
    };
    // Never render actions, command payloads, or links from job results.
    const modes = {
      summary: 'Ping', ui: 'UI', tests: tr(lang, 'Kiểm thử', 'Tests'),
      'code-review': tr(lang, 'Rà code', 'Code review'), security: tr(lang, 'Bảo mật', 'Security'),
      ask: tr(lang, 'Hỏi đáp', 'Ask'), implement: tr(lang, 'Triển khai', 'Implement'),
    };
    const rows = jobs.map(({ jobId, status, mode, sourceRepo, sourcePr, sourceRef, summary, taskPreview, updatedAt, resultPr, findings }) => [
      jobId, status, mode,
      typeof sourceRepo === 'string' && sourceRepo !== 'vancuong2703/anti-plugin-lite' ? sourceRepo.split('/')[1] : '',
      Number.isSafeInteger(sourcePr) ? 'PR #' + sourcePr : typeof sourceRef === 'string' ? sourceRef : '',
      typeof summary === 'string' && summary.trim() ? summary : typeof taskPreview === 'string' ? taskPreview : '',
      fmtDateTime(updatedAt),
      resultPr?.number && typeof resultPr.branch === 'string' && resultPr.branch
        ? `Draft PR #${resultPr.number} · ${resultPr.branch}` : '',
      Array.isArray(findings) && findings.length > 0 ? `${findings.length} ${tr(lang, 'phát hiện', 'findings')}` : '',
    ]);
    const sig = JSON.stringify([lang, failed, collapsed, rows]);
    if (section?.parentNode === host && signature === sig) { applyOverviewTheme(section, layout); return; }
    const hadFocus = section?.contains?.(document.activeElement);
    const scroll = section?.querySelector('.agy-dot-jobs')?.scrollTop || 0;
    const list = el('div', { id: DOT_LIST_ID, class: 'agy-es-list agy-dot-jobs', hidden: collapsed },
      failed ? el('div', { class: 'agy-es-sub agy-dot-note' }, tr(lang, 'Không đọc được lịch sử.', 'Could not load history.')) : null,
      jobs.length ? el('div', { class: 'agy-es-sub agy-dot-note' }, tr(lang, 'Lịch sử trên máy · mọi hội thoại', 'Local history · all conversations')) : null,
      rows.map(([id, status, mode, repo, ref, summary, time, draft, findings]) => {
        const label = labels[status];
        const title = [modes[mode] || 'Ping', repo, ref, label].filter(Boolean).join(' · ');
        const details = [time, id.slice(0, 8), draft, findings, summary].filter(Boolean).join(' · ');
        return el('div', { class: 'agy-es-row', 'data-agy-lite-dot-job': id, 'data-status': status },
          el('div', { class:'agy-es-item' }, statusIcon(status, label),
            el('div', { class:'agy-es-body' }, el('div', { class:'agy-es-title', title }, title),
              el('div', { class:'agy-es-sub', title:[id, draft, findings, summary].filter(Boolean).join(' · '), dir:'auto' }, details))));
      }));
    const next = el('section', { [DOT_ATTR]: true, 'aria-label': 'Dot Git' },
      el('button', { type:'button', class:'agy-es-hdr', 'aria-controls':DOT_LIST_ID, 'aria-expanded':String(!collapsed),
        onclick: () => { collapsed = !collapsed; render(); section?.querySelector?.('.agy-es-hdr')?.focus?.(); } },
        el('span', null, 'Dot Git'), jobs.length ? el('span', {class:'agy-es-badge'}, String(jobs.length)) : null, chevronIcon()),
      list);
    if (section?.parentNode === host) host.replaceChild(next, section);
    else { section?.remove(); mountOverviewSection(next, layout, {afterMate:true}); }
    applyOverviewTheme(next, layout);
    section = next;
    signature = sig;
    list.scrollTop = scroll;
    if (hadFocus) section?.querySelector?.('.agy-es-hdr')?.focus?.();
  }

  // Only read the local cache here. GitHub polling belongs to the MCP job.
  async function refresh(seq) {
    if (!enabled || generation !== seq) return;
    if (findRightSidebarContainer()) {
      let result;
      try { result = await callRpc('dotGit.jobs', {}); } catch { /* Show a local, sanitized message. */ }
      if (!enabled || generation !== seq) return;
      failed = !Array.isArray(result?.jobs);
      jobs = failed ? [] : result.jobs.filter((j) => typeof j?.jobId === 'string' && j.jobId).slice(0, 50);
    }
    render();
    timer = setTimeout(() => void refresh(seq), IDLE_POLL_MS);
    timer?.unref?.();
  }

  function update(settings) {
    const active = settings.enabled === true && settings.dotGitEnabled === true && settings.externalSubagentsSidebar !== false;
    lang = getLang(settings);
    if (active === enabled) { if (active) render(); return; }
    enabled = active;
    generation++;
    if (timer) clearTimeout(timer);
    timer = null;
    jobs = [];
    failed = false;
    if (active) void refresh(generation);
    else render();
  }

  return { update, render, dispose: () => update({}) };
}

export const externalSubagentsSidebarFeature = {
  id: 'external-subagents-sidebar',
  settingKey: 'externalSubagentsSidebar',
  requires: [],
  liveSettingKeys: ['language', 'externalModels', 'externalSubagents', 'dotGitEnabled'],
  mount(ctx) {
    const removeStyle = injectStyle('external-subagents-sidebar', CSS);
    const callRpc = (m, p) => (
      typeof ctx.callRpc === 'function'
        ? ctx.callRpc(m, p)
        : (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc?.call?.(m, p))
    );
    let settings = { ...(ctx.settings || {}) };
    const dotHistory = createDotGitHistory(callRpc);
    let sessions = [];
    let collapsed = false;
    let showAll = false;
    let selectedId = '';
    let sidebarEl = null;
    let floatEl = null;
    let drawerEl = null;
    let pollTimer = null;
    let obsTimer = null;
    let destroyed = false;
    let focusDrawerOnOpen = false;
    let inFlight = false;
    let rendering = false;
    let lastRenderSig = '';
    let lastDrawerSig = '';
    const stepsExpanded = new Map();

    const L = () => getLang(settings);

    function focusWorker(id, cancel = false) {
      const attr = cancel ? 'data-agy-lite-ext-cancel' : 'data-agy-lite-ext-row';
      const target = [...(sidebarEl?.querySelectorAll?.(`[${attr}]`) || [])].find(el => el.getAttribute(attr) === id);
      (target || floatEl)?.focus?.();
    }

    const closeDrawer = (restoreFocus = false) => {
      const previous = selectedId;
      selectedId = '';
      stepsExpanded.clear();
      lastDrawerSig = '';
      drawerEl?.remove?.();
      drawerEl = null;
      if (restoreFocus) focusWorker(previous);
    };

    const onKeyDown = (ev) => {
      if (ev?.key === 'Escape' && drawerEl) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        closeDrawer(true);
        lastRenderSig = '';
        render();
      }
    };

    const onOutsideClick = (ev) => {
      if (!drawerEl) return;
      const t = ev?.target;
      if (drawerEl.contains?.(t) || sidebarEl?.contains?.(t) || floatEl?.contains?.(t)) return;
      closeDrawer();
      render();
    };

    async function handleCancel(sid, ev) {
      ev?.stopPropagation?.();
      if (!sid) return;
      try {
        await callRpc('external.cancel', { sessionId: sid });
      } catch { /* ignore */ }
      void refresh();
    }

    async function handleDelete(sid, ev) {
      ev?.stopPropagation?.();
      if (!sid) return;
      try {
        await callRpc('external.deleteSession', { sessionId: sid });
      } catch { /* ignore */ }
      if (selectedId === sid) closeDrawer();
      void refresh();
    }

    function positionDrawer() {
      if (!drawerEl) return;
      const rect = sidebarEl?.getBoundingClientRect?.();
      const viewport = globalThis.innerWidth;
      let right = 16;
      let maxWidth = viewport > 0 ? Math.min(420, Math.max(0, viewport - 32)) : 420;
      if (rect?.left > 0 && viewport > 0) {
        const available = Math.floor(rect.left - 24);
        if (available >= 260) {
          right = Math.round(viewport - rect.left + 12);
          maxWidth = Math.min(420, available);
        } else {
          maxWidth = Math.max(0, viewport - 32);
        }
      }
      const value = `${right}px`;
      if (drawerEl.style.right !== value) drawerEl.style.right = value;
      const widthValue = `${maxWidth}px`;
      if (drawerEl.style.maxWidth !== widthValue) drawerEl.style.maxWidth = widthValue;
    }

    function renderDrawer() {
      if (!selectedId) {
        drawerEl?.remove?.();
        drawerEl = null;
        return;
      }
      const s = sessions.find((x) => x?.sessionId === selectedId);
      if (!s) {
        closeDrawer();
        return;
      }
      const lang = L();
      const drawerSig = [
        s.sessionId, s.status, Array.isArray(s.steps) ? s.steps.length : 0,
        Array.isArray(s.touchedFiles) ? s.touchedFiles.length : 0,
        String(s.text || '').length, s.error || '',
        s.usage?.input || 0, s.usage?.cacheRead || 0, s.usage?.output || 0,
        s.avgTps ?? '', s.latestTps ?? '', s.durationMs ?? '', s.stepsCount ?? '', s.role, s.model, s.providerName, s.cwd,
        JSON.stringify(s.steps), JSON.stringify(s.touchedFiles), s.text, stepsExpanded.get(s.sessionId) ?? '', lang,
      ].join('|');
      if (drawerEl?.isConnected && drawerSig === lastDrawerSig) { positionDrawer(); return; }
      const active = document.activeElement;
      const oldFocus = drawerEl?.contains?.(active) ? active : null;
      const sameWorker = drawerEl?.getAttribute?.(DRAWER_ATTR) === s.sessionId;
      const prevScrollTop = sameWorker ? (drawerEl?.querySelector?.('.agy-es-dscroll')?.scrollTop || 0) : 0;
      const prevTextScrollTop = sameWorker ? (drawerEl?.querySelector?.('.agy-es-dtext')?.scrollTop || 0) : 0;
      lastDrawerSig = drawerSig;
      const inp = Number(s.usage?.input) || 0;
      const out = Number(s.usage?.output) || 0;
      const cached = Number(s.usage?.cacheRead) || 0;
      const cachePct = cached > 0 && inp > 0 ? Math.min(100, Math.round((cached / inp) * 100)) : 0;
      const elapsedSec = s.durationMs > 0 ? `${(s.durationMs / 1000).toFixed(1)}s` : '';

      const actions = [];
      if (s.status === 'running') {
        actions.push(el('button', {
          type: 'button',
          class: 'agy-es-stop',
          'data-agy-lite-ext-cancel': s.sessionId,
          onclick: (ev) => void handleCancel(s.sessionId, ev),
        }, tr(lang, 'Dừng', 'Stop')));
      } else {
        actions.push(el('button', {
          type: 'button',
          class: 'agy-es-stop',
          'data-agy-lite-ext-delete': s.sessionId,
          onclick: (ev) => void handleDelete(s.sessionId, ev),
        }, tr(lang, 'Xóa', 'Delete')));
      }
      actions.push(el('button', {
        type: 'button',
        class: 'agy-es-close',
        'aria-label': tr(lang, 'Đóng', 'Close'),
        'data-agy-lite-ext-close': 'true',
        onclick: () => { closeDrawer(true); render(); },
      }, svgEl('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'aria-hidden': 'true' },
        svgEl('path', { d: 'M6 6l12 12M18 6 6 18' }))));

      const steps = Array.isArray(s.steps) ? s.steps : [];
      const stepCount = Array.isArray(s.steps) ? steps.length : (Number(s.stepsCount) || 0);
      const speed = Number.isFinite(s.avgTps) && s.avgTps > 0 ? s.avgTps
        : (Number.isFinite(s.latestTps) && s.latestTps > 0 ? s.latestTps : null);
      const kpi = (label, value, sub = '') => el('div', { class: 'agy-es-kpi' },
        el('div', { class: 'agy-es-kpi-label' }, label),
        el('div', { class: 'agy-es-kpi-value' }, value),
        sub ? el('div', { class: 'agy-es-kpi-sub' }, sub) : null);
      const scrollKids = [el('div', { class: 'agy-es-dmetrics' },
        kpi(tr(lang, 'Token vào', 'Input'), formatTokens(inp), cached > 0 ? `cache ${formatTokens(cached)} (${cachePct}%)` : ''),
        kpi(tr(lang, 'Token ra', 'Output'), formatTokens(out)),
        kpi(tr(lang, 'Tốc độ', 'Speed'), speed == null ? '—' : `${speed} tok/s`),
        kpi(tr(lang, 'Thời gian', 'Duration'), elapsedSec || '—', `${stepCount} ${tr(lang, 'bước', 'steps')}`))];

      if (s.error) scrollKids.push(el('div', { class: 'agy-es-error', role: 'alert' }, s.error));
      if (s.text) {
        scrollKids.push(el('section', { class: 'agy-es-output' },
          el('div', { class: 'agy-es-section-title' }, tr(lang, 'Kết quả', 'Output')),
          workerOutput(s.text, lang)));
      }
      const files = Array.isArray(s.touchedFiles) ? s.touchedFiles : [];
      if (s.cwd || files.length) {
        scrollKids.push(el('div', { class: 'agy-es-workspace' },
          s.cwd ? el('div', { class: 'agy-es-cwd', title: s.cwd }, s.cwd) : null,
          files.length ? el('div', { class: 'agy-es-files' },
            ...files.slice(0, 8).map((file) => el('span', { class: 'agy-es-pill', title: file }, file)),
            files.length > 8 ? el('span', { class: 'agy-es-pill' }, `+${files.length - 8}`) : null) : null));
      }
      if (steps.length) {
        const expanded = stepsExpanded.get(s.sessionId) ?? (s.status === 'running' || !s.text);
        scrollKids.push(el('section', { class: 'agy-es-steps' },
          el('button', {
            type: 'button', 'data-agy-lite-ext-steps-toggle': s.sessionId, 'aria-expanded': String(expanded),
            onclick: () => { stepsExpanded.set(s.sessionId, !expanded); renderDrawer(); },
          }, `${tr(lang, 'Các bước thực thi', 'Tool Steps')} (${steps.length})`, chevronIcon()),
          el('div', { hidden: !expanded }, ...steps.map((st) => el('div', { class: 'agy-es-dstep' },
            el('span', { class: st.ok ? 'agy-es-step-ok' : 'agy-es-step-error' }, st.ok ? '✓' : '✗'),
            el('span', { class: 'agy-es-step-summary', title: `${st.tool}${st.summary ? `: ${st.summary}` : ''}` },
              el('strong', null, st.tool), st.summary ? `: ${st.summary}` : ''))))));
      }
      const statusLabels = {
        running: tr(lang, 'Đang chạy', 'Running'), completed: tr(lang, 'Hoàn tất', 'Completed'),
        error: tr(lang, 'Lỗi', 'Error'), cancelled: tr(lang, 'Đã hủy', 'Cancelled'),
      };
      const title = s.role || s.model || s.sessionId;
      const nextDrawer = el('div', { [DRAWER_ATTR]: s.sessionId, role: 'dialog', 'aria-label': title },
        el('div', { class: 'agy-es-dhdr' },
          statusIcon(s.status || 'completed', statusLabels[s.status]),
          el('div', { class: 'agy-es-body' }, el('div', { class: 'agy-es-dtitle', title }, title)),
          ...actions),
        el('div', { class: 'agy-es-meta' },
          s.model || s.providerName ? el('span', { class: 'agy-es-pill' }, [s.providerName, s.model].filter(Boolean).join(' · ')) : null,
          el('span', { class: 'agy-es-pill agy-es-status', 'data-status': s.status || 'completed' }, statusLabels[s.status] || statusLabels.completed),
          el('span', { class: 'agy-es-session' }, s.sessionId)),
        el('div', { class: 'agy-es-dscroll' }, ...scrollKids));

      if (drawerEl?.parentNode) {
        drawerEl.parentNode.replaceChild(nextDrawer, drawerEl);
      } else {
        document.body?.append?.(nextDrawer);
      }
      drawerEl = nextDrawer;
      applyOverviewTheme(drawerEl, findOverviewLayout());
      positionDrawer();
      if (focusDrawerOnOpen || Boolean(oldFocus)) {
        const attr = ['data-agy-lite-ext-close', 'data-agy-lite-ext-steps-toggle', 'data-agy-lite-ext-cancel', 'data-agy-lite-ext-delete']
          .find(name => oldFocus?.hasAttribute?.(name));
        (drawerEl.querySelector?.(attr ? `[${attr}]` : '[data-agy-lite-ext-close]')
          || drawerEl.querySelector?.('[data-agy-lite-ext-close]'))?.focus?.();
        focusDrawerOnOpen = false;
      }
      const nextScroll = drawerEl?.querySelector?.('.agy-es-dscroll');
      if (nextScroll) nextScroll.scrollTop = prevScrollTop;
      const nextText = drawerEl?.querySelector?.('.agy-es-dtext');
      if (nextText) nextText.scrollTop = prevTextScrollTop;
    }

    function render() {
      if (destroyed || rendering) return;
      rendering = true;
      try {
        const enabled = settings.externalModels !== false
          && settings.externalSubagents !== false
          && settings.externalSubagentsSidebar !== false;
        const convId = currentConversationId(globalThis.location?.pathname);
        const ordered = enabled ? selectVisibleExternalWorkers(sessions, convId, Infinity) : [];
        const visible = showAll ? ordered : ordered.slice(0, 6);
        const runningCount = ordered.filter((s) => s.status === 'running').length;
        const layout = enabled ? findOverviewLayout() : {};
        const anchor = layout.host;
        const lang = L();
        // The native-style rows only show status and title. A streaming text or
        // token update must not remount the section or restart its animation.
        const sig = JSON.stringify([enabled, anchor ? 'sb' : 'fl', collapsed, selectedId, lang, showAll, ordered.length, runningCount,
          visible.map((s) => [s.sessionId, s.status, s.role, s.model]),
          !anchor && visible[0] ? formatWorkerSubline(visible[0], lang) : '',
        ]);
        const alreadyMounted = anchor ? sidebarEl?.parentNode === anchor : (runningCount > 0 ? Boolean(floatEl?.isConnected) : !floatEl);
        if (sig === lastRenderSig && alreadyMounted) {
          applyOverviewTheme(sidebarEl, layout);
          renderDrawer();
          return;
        }
        lastRenderSig = sig;

        if (!enabled || !visible.length) {
          sidebarEl?.remove?.();
          sidebarEl = null;
          floatEl?.remove?.();
          floatEl = null;
          closeDrawer();
          return;
        }

        if (anchor) {
          floatEl?.remove?.();
          floatEl = null;

          const badgeText = String(ordered.length);

          const hdr = el('button', {
            type: 'button',
            class: 'agy-es-hdr',
            'data-agy-lite-ext-toggle': 'true',
            'aria-expanded': String(!collapsed),
            'aria-controls': EXT_LIST_UID,
            onclick: () => { collapsed = !collapsed; lastRenderSig = ''; render(); sidebarEl?.querySelector?.('.agy-es-hdr')?.focus?.(); },
          },
            el('span', null, tr(lang, 'Subagent ngoài', 'External Subagents')),
            el('span', { class: 'agy-es-badge', 'data-running': String(runningCount > 0) }, badgeText),
            chevronIcon());

          const list = el('div', { id: EXT_LIST_UID, class: 'agy-es-list', hidden: collapsed }, visible.map((s) => {
            const title = s.role || s.model || s.sessionId.slice(0, 12);
            const states = {running:tr(lang, 'Đang chạy', 'Running'), completed:tr(lang, 'Hoàn tất', 'Completed'),
              error:tr(lang, 'Lỗi', 'Error'), cancelled:tr(lang, 'Đã hủy', 'Cancelled')};
            const label = states[s.status] || states.completed;
            const selected = selectedId === s.sessionId;
            const toggleRow = () => {
              stepsExpanded.clear();
              selectedId = selected ? '' : s.sessionId;
              lastRenderSig = '';
              lastDrawerSig = '';
              focusDrawerOnOpen = !selected;
              render();
              if (selected) focusWorker(s.sessionId);
            };
            const item = el('button', { type:'button', class:'agy-es-item', title,
              'aria-label': `${title} · ${label}`, 'aria-haspopup':'dialog', 'aria-expanded':String(selected),
              'data-agy-lite-ext-row':s.sessionId, 'data-selected':String(selected), onclick:toggleRow },
              statusIcon(s.status || 'completed', label),
              el('div', { class:'agy-es-body' }, el('div', { class:'agy-es-title' }, title)));
            const stop = s.status === 'running' ? el('button', { type:'button', class:'agy-es-stop',
              'aria-label':tr(lang, 'Dừng subagent này', 'Stop this subagent'),
              'data-agy-lite-ext-cancel':s.sessionId, onclick: (event) => void handleCancel(s.sessionId, event)
            }, svgEl('svg', {width:13,height:13,viewBox:'0 0 24 24',fill:'currentColor','aria-hidden':'true'},
              svgEl('rect', {x:6,y:6,width:12,height:12,rx:2}))) : null;
            return el('div', { class:'agy-es-row', 'data-selected':String(selected) }, item, stop);
          }));
          if (ordered.length > 6) list.append(el('button', { type:'button', class:'agy-es-more',
            'data-agy-lite-ext-more':true,
            onclick: () => {
              showAll = !showAll; render();
              sidebarEl?.querySelector?.('.agy-es-more')?.focus?.();
            },
          }, showAll ? tr(lang, 'Thu gọn', 'Show fewer') : tr(lang, 'Xem tất cả', 'See all')));
          const active = document.activeElement;
          const oldFocus = sidebarEl?.contains?.(active) ? active : null;
          const nextSidebar = el('section', { [SIDEBAR_ATTR]: '', 'data-collapsed': String(collapsed) }, hdr, list);
          if (sidebarEl?.parentNode === anchor) anchor.replaceChild(nextSidebar, sidebarEl);
          else {
            sidebarEl?.remove?.();
            mountOverviewSection(nextSidebar, layout, {mate:anchor.querySelector?.(`[${DOT_ATTR}]`)});
          }
          applyOverviewTheme(nextSidebar, layout);
          sidebarEl = nextSidebar;
          if (oldFocus) {
            const worker = oldFocus.getAttribute?.('data-agy-lite-ext-row');
            const cancel = oldFocus.getAttribute?.('data-agy-lite-ext-cancel');
            if (worker || cancel) focusWorker(worker || cancel, Boolean(cancel));
            else hdr.focus?.();
          }
        } else {
          sidebarEl?.remove?.();
          sidebarEl = null;
          if (runningCount > 0) {
            const active = visible.find((s) => s.status === 'running');
            const nextFloat = el('button', {
              type: 'button',
              [FLOAT_ATTR]: '',
              onclick: () => {
                selectedId = selectedId ? '' : (active?.sessionId || '');
                focusDrawerOnOpen = Boolean(selectedId);
                lastRenderSig = '';
                lastDrawerSig = '';
                render();
              },
            },
              statusIcon('running', tr(lang, 'Đang chạy', 'Running')),
              el('span', null, `${runningCount} ${tr(lang, 'Subagent ngoài', 'External')}`),
              active ? el('span', { class: 'agy-es-sub' }, formatWorkerSubline(active, lang)) : null);
            if (floatEl?.parentNode) floatEl.parentNode.replaceChild(nextFloat, floatEl);
            else document.body?.append?.(nextFloat);
            floatEl = nextFloat;
          } else {
            floatEl?.remove?.();
            floatEl = null;
          }
        }

        renderDrawer();
      } finally {
        rendering = false;
      }
    }

    function schedulePoll() {
      if (destroyed || settings.externalModels === false) return;
      if (pollTimer) clearTimeout(pollTimer);
      const hasRunning = sessions.some((s) => s?.status === 'running');
      pollTimer = setTimeout(() => { void refresh(); }, hasRunning ? ACTIVE_POLL_MS : IDLE_POLL_MS);
      pollTimer?.unref?.();
    }

    async function refresh() {
      if (destroyed || inFlight || settings.externalModels === false) return;
      inFlight = true;
      try {
        const res = await callRpc('external.sessions', {});
        if (!destroyed && Array.isArray(res?.sessions)) {
          sessions = res.sessions;
          render();
        }
      } catch { /* ignore transient RPC errors */ }
      finally {
        inFlight = false;
        schedulePoll();
      }
    }

    const obs = typeof MutationObserver === 'function' && document.body
      ? new MutationObserver(() => {
          if (destroyed || rendering) return;
          dotHistory.render();
          if (!sessions.length || settings.externalModels === false) return;
          const nextHost = findRightSidebarContainer(document);
          const hostChanged = sidebarEl ? sidebarEl.parentNode !== nextHost : Boolean(nextHost);
          if (hostChanged) {
            if (obsTimer) return;
            obsTimer = setTimeout(() => {
              obsTimer = null;
              if (!destroyed && !rendering && settings.externalModels !== false) {
                const curHost = findRightSidebarContainer(document);
                if (sidebarEl ? sidebarEl.parentNode !== curHost : Boolean(curHost)) render();
              }
            }, 120);
            obsTimer?.unref?.();
          }
        })
      : null;
    if (obs && document.body) {
      try { obs.observe(document.body, { childList: true, subtree: true }); } catch { /* ignore */ }
    }

    globalThis.addEventListener?.('resize', positionDrawer);
    document.addEventListener?.('keydown', onKeyDown, true);
    document.addEventListener?.('click', onOutsideClick, true);

    const onSettings = (next) => {
      settings = { ...settings, ...(next || {}) };
      dotHistory.update(settings);
      render();
      if (settings.externalModels === false) {
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
      } else if (!pollTimer && !inFlight && !destroyed) {
        void refresh();
      }
    };
    if (typeof ctx.onSettings === 'function') ctx.onSettings(onSettings);
    const unsubSettings = ctx.onSettingsChange?.(onSettings);

    dotHistory.update(settings);
    if (settings.externalModels !== false) void refresh();
    else render();

    return () => {
      destroyed = true;
      dotHistory.dispose();
      if (pollTimer) clearTimeout(pollTimer);
      if (obsTimer) clearTimeout(obsTimer);
      obs?.disconnect?.();
      unsubSettings?.();
      globalThis.removeEventListener?.('resize', positionDrawer);
      document.removeEventListener?.('keydown', onKeyDown, true);
      document.removeEventListener?.('click', onOutsideClick, true);
      sidebarEl?.remove?.();
      floatEl?.remove?.();
      drawerEl?.remove?.();
      removeStyle();
    };
  },
};

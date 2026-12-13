// Right-sidebar section & live inspector drawer for External API Subagents (Agy Lite)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { fmtDateTime, getLang, tr } from '../core/i18n.js';
import { formatTokens } from '../core/format.js';
import { currentConversationId } from '../core/conversation.js';

const SIDEBAR_ATTR = 'data-agy-lite-ext-sidebar';
const FLOAT_ATTR = 'data-agy-lite-ext-float';
const DRAWER_ATTR = 'data-agy-lite-ext-drawer';
const OVERVIEW_HOST_SEL = '[data-testid="overview-panel-host"]';
const OVERVIEW_ROW_SEL = '[data-testid="overview-panel-row-terminal"], [data-testid^="overview-panel-row-"]';

const IDLE_POLL_MS = 8000;
const ACTIVE_POLL_MS = 2000;

const CSS = `
[${SIDEBAR_ATTR}] {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 6px 6px;
  margin-top: 6px;
  border-top: 1px solid var(--border, rgba(128,128,128,0.16));
  font-family: var(--agy-lite-font-family, var(--font-sans, inherit));
}
[${SIDEBAR_ATTR}][hidden] { display: none; }
[${SIDEBAR_ATTR}] .agy-es-hdr {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground, #8a8f98);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  transition: background-color 140ms ease, color 140ms ease;
}
[${SIDEBAR_ATTR}] .agy-es-hdr:hover {
  background: var(--sidebar-muted, var(--secondary, rgba(128,128,128,0.12)));
  color: var(--foreground, inherit);
}
[${SIDEBAR_ATTR}] .agy-es-badge {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 1px 6px;
  border-radius: 9999px;
  background: var(--secondary, rgba(128,128,128,0.15));
  color: var(--muted-foreground, #8a8f98);
}
[${SIDEBAR_ATTR}] .agy-es-badge[data-running="true"] {
  background: rgba(34, 197, 94, 0.16);
  color: #15803d;
}
[${SIDEBAR_ATTR}] .agy-es-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
[${SIDEBAR_ATTR}][data-collapsed="true"] .agy-es-list { display: none; }
[${SIDEBAR_ATTR}] .agy-es-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--foreground, inherit);
  cursor: pointer;
  text-align: left;
  transition: background-color 140ms ease;
}
[${SIDEBAR_ATTR}] .agy-es-row:hover,
[${SIDEBAR_ATTR}] .agy-es-row[data-selected="true"] {
  background: var(--secondary, rgba(128,128,128,0.08));
}
[${SIDEBAR_ATTR}] .agy-es-row[data-selected="true"] { border-color: var(--border, rgba(128,128,128,0.16)); }
[${SIDEBAR_ATTR}] .agy-es-row .agy-es-dot { align-self: flex-start; margin-top: 5px; }
.agy-es-chevron { margin-left: auto; flex-shrink: 0; transition: transform 140ms ease; }
[${SIDEBAR_ATTR}][data-collapsed="true"] .agy-es-chevron { transform: rotate(-90deg); }
.agy-es-dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  flex-shrink: 0;
  background: #94a3b8;
}
.agy-es-dot[data-status="running"] {
  background: #22c55e;
  animation: agy-es-pulse 1.6s ease-in-out infinite;
}
.agy-es-dot[data-status="completed"] { background: #10b981; }
.agy-es-dot[data-status="error"] { background: #ef4444; }
.agy-es-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.agy-es-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-es-sub {
  font-size: 12px;
  line-height: 1.35;
  color: var(--muted-foreground, #8a8f98);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-es-stop {
  border: 1px solid var(--border, rgba(128,128,128,0.25));
  background: transparent;
  color: var(--muted-foreground, #8a8f98);
  border-radius: 8px;
  min-width: 28px;
  min-height: 28px;
  padding: 0 5px;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  flex-shrink: 0;
}
.agy-es-stop:hover {
  background: rgba(239, 68, 68, 0.14);
  color: #ef4444;
  border-color: rgba(239, 68, 68, 0.4);
}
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
  font-family: var(--agy-lite-font-family, var(--font-sans, inherit));
  max-width: calc(100vw - 32px);
  max-height: min(76vh, 640px);
  z-index: 4600;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--card, var(--background, #ffffff));
  color: var(--foreground, inherit);
  box-shadow: 0 16px 40px rgba(0,0,0,0.22);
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
  font-size: 14px; font-weight: 600; line-height: 1.35;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
[${DRAWER_ATTR}] .agy-es-dhdr { align-items: flex-start; }
[${DRAWER_ATTR}] .agy-es-dhdr > .agy-es-dot { margin-top: 6px; }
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
[${DRAWER_ATTR}] .agy-es-dmetrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
[${DRAWER_ATTR}] .agy-es-kpi { background: var(--secondary, rgba(128,128,128,0.08)); border: 1px solid var(--border); border-radius: 10px; padding: 8px 10px; min-width: 0; }
[${DRAWER_ATTR}] .agy-es-kpi-value { font-size: 14px; font-weight: 700; font-variant-numeric: tabular-nums; }
[${DRAWER_ATTR}] .agy-es-kpi-sub { font-size: 12px; color: var(--muted-foreground); margin-top: 3px; }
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
[${DRAWER_ATTR}] .agy-es-dtext { font-size: 13px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; padding: 10px 12px; border-radius: 10px; background: var(--secondary, rgba(128,128,128,0.08)); max-height: 240px; overflow-y: auto; }
[${DRAWER_ATTR}] .agy-es-error { font-size: 13px; padding: 10px 12px; border-radius: 10px; color: var(--destructive, #ef4444); background: rgba(239,68,68,0.08); border: 1px solid color-mix(in srgb, var(--destructive, #ef4444) 25%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; }

[data-agy-lite-dot-history] {
  min-width: 0;
  margin-top: 6px;
  padding: 8px 12px;
  border-top: 1px solid var(--border, rgba(128,128,128,0.16));
  font-family: var(--agy-lite-font-family, var(--font-sans, inherit));
}
.agy-dot-jobs { max-height: min(30vh, 280px); overflow-y: auto; }
.agy-dot-job { padding: 6px 0; }
.agy-dot-job[data-status="blocked"] .agy-es-title { color: var(--destructive, #ef4444); }
.agy-dot-job[data-status="stale"] .agy-es-title { color: var(--muted-foreground); }

@keyframes agy-es-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}
`;

function chevronIcon() {
  return svgEl('svg', { class: 'agy-es-chevron', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'aria-hidden': 'true' },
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
  const row = doc?.querySelector?.(OVERVIEW_ROW_SEL);
  if (row?.parentNode) return row.parentNode;
  const host = doc?.querySelector?.(OVERVIEW_HOST_SEL);
  if (host) return host;
  return null;
}

export function selectVisibleExternalWorkers(sessions, convId = '') {
  const list = Array.isArray(sessions) ? sessions : [];
  const running = list.filter((s) => s?.status === 'running');
  const rest = list.filter((s) => s?.status !== 'running');
  const sameConv = convId ? rest.filter((s) => s?.conversationId === convId) : [];
  const others = convId ? rest.filter((s) => s?.conversationId !== convId) : rest;
  return [...running, ...sameConv, ...others].slice(0, 6);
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

  function render() {
    const host = enabled && findRightSidebarContainer();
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
    const sig = JSON.stringify([lang, failed, rows]);
    if (section?.parentNode === host && signature === sig) return;
    const scroll = section?.querySelector('.agy-dot-jobs')?.scrollTop || 0;
    const list = el('div', { class: 'agy-dot-jobs' }, rows.map(([id, status, mode, repo, ref, summary, time, draft, findings]) => {
      const title = [modes[mode] || 'Ping', repo, ref, labels[status]].filter(Boolean).join(' · ');
      return el('div', { class: 'agy-dot-job', 'data-agy-lite-dot-job': id, 'data-status': status },
        el('div', { class: 'agy-es-title', title }, title),
        el('div', { class: 'agy-es-sub', title: id }, [time, id.slice(0, 8)].filter(Boolean).join(' · ')),
        draft ? el('div', { class: 'agy-es-sub', dir: 'auto' }, draft) : null,
        findings ? el('div', { class: 'agy-es-sub' }, findings) : null,
        summary ? el('div', { class: 'agy-es-sub', title: summary, dir: 'auto' }, summary) : null);
    }));
    const next = el('section', { 'data-agy-lite-dot-history': true, 'aria-label': 'Dot Git' },
      el('div', { class: 'agy-es-title' }, 'Dot Git'),
      el('div', { class: 'agy-es-sub' }, tr(lang, 'Lịch sử trên máy · mọi hội thoại', 'Local history · all conversations')),
      failed ? el('div', { class: 'agy-es-sub' }, tr(lang, 'Không đọc được lịch sử.', 'Could not load history.')) : list);
    if (section?.parentNode === host) host.replaceChild(next, section);
    else { section?.remove(); host.append(next); }
    section = next;
    signature = sig;
    list.scrollTop = scroll;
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
    let selectedId = '';
    let sidebarEl = null;
    let floatEl = null;
    let drawerEl = null;
    let pollTimer = null;
    let obsTimer = null;
    let destroyed = false;
    let inFlight = false;
    let rendering = false;
    let lastRenderSig = '';
    let lastDrawerSig = '';
    const stepsExpanded = new Map();

    const L = () => getLang(settings);

    const closeDrawer = () => {
      selectedId = '';
      stepsExpanded.clear();
      lastDrawerSig = '';
      drawerEl?.remove?.();
      drawerEl = null;
    };

    const onKeyDown = (ev) => {
      if (ev?.key === 'Escape' && drawerEl) {
        closeDrawer();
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
      let maxWidth = viewport > 0 ? Math.min(420, Math.max(220, viewport - 32)) : 420;
      if (rect?.left > 0 && viewport > 0) {
        const available = Math.floor(rect.left - 24);
        if (available >= 260) {
          right = Math.round(viewport - rect.left + 12);
          maxWidth = Math.min(420, available);
        } else {
          maxWidth = Math.max(220, viewport - 32);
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
        onclick: () => { closeDrawer(); render(); },
      }, svgEl('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'aria-hidden': 'true' },
        svgEl('path', { d: 'M6 6l12 12M18 6 6 18' }))));

      const steps = Array.isArray(s.steps) ? s.steps : [];
      const stepCount = Array.isArray(s.steps) ? steps.length : (Number(s.stepsCount) || 0);
      const speed = Number.isFinite(s.avgTps) && s.avgTps > 0 ? s.avgTps
        : (Number.isFinite(s.latestTps) && s.latestTps > 0 ? s.latestTps : null);
      const kpi = (value, sub = '') => el('div', { class: 'agy-es-kpi' },
        el('div', { class: 'agy-es-kpi-value' }, value),
        sub ? el('div', { class: 'agy-es-kpi-sub' }, sub) : null);
      const scrollKids = [el('div', { class: 'agy-es-dmetrics' },
        kpi(`in ${formatTokens(inp)}`, cached > 0 ? `cache ${formatTokens(cached)} (${cachePct}%)` : ''),
        kpi(`out ${formatTokens(out)}`),
        kpi(speed == null ? '—' : `${speed} tok/s`),
        kpi(elapsedSec || '—', `${stepCount} ${tr(lang, 'bước', 'steps')}`))];

      if (s.error) scrollKids.push(el('div', { class: 'agy-es-error', role: 'alert' }, s.error));
      if (s.text) {
        scrollKids.push(el('section', { class: 'agy-es-output' },
          el('div', { class: 'agy-es-section-title' }, tr(lang, 'Kết quả', 'Output')),
          el('div', { class: 'agy-es-dtext' }, String(s.text))));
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
          el('span', { class: 'agy-es-dot', 'data-status': s.status || 'completed' }),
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
      positionDrawer();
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
        const visible = enabled ? selectVisibleExternalWorkers(sessions, convId) : [];
        const runningCount = visible.filter((s) => s.status === 'running').length;
        const anchor = enabled ? findRightSidebarContainer(document) : null;
        const lang = L();
        const sig = [
          enabled ? 1 : 0, anchor ? 'sb' : 'fl', collapsed ? 1 : 0, selectedId, lang,
          ...visible.map((s) => `${s.sessionId}:${s.status}:${Array.isArray(s.steps) ? s.steps.length : 0}:${s.usage?.input || 0}:${s.usage?.cacheRead || 0}:${s.avgTps ?? ''}:${String(s.text || '').length}`),
        ].join('|');
        const alreadyMounted = anchor ? sidebarEl?.parentNode === anchor : (runningCount > 0 ? Boolean(floatEl?.isConnected) : !floatEl);
        if (sig === lastRenderSig && alreadyMounted) {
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

          const badgeText = runningCount > 0
            ? `${runningCount} ${tr(lang, 'chạy', 'run')}`
            : String(visible.length);

          const hdr = el('button', {
            type: 'button',
            class: 'agy-es-hdr',
            'data-agy-lite-ext-toggle': 'true',
            'aria-expanded': String(!collapsed),
            onclick: () => { collapsed = !collapsed; lastRenderSig = ''; render(); },
          },
            el('span', null, tr(lang, 'Subagent ngoài', 'External Subagents')),
            el('span', { class: 'agy-es-badge', 'data-running': String(runningCount > 0) }, badgeText),
            chevronIcon());

          const list = el('div', { class: 'agy-es-list' }, visible.map((s) => {
            const rowKids = [
              el('span', { class: 'agy-es-dot', 'data-status': s.status || 'completed' }),
              el('div', { class: 'agy-es-body' },
                el('div', { class: 'agy-es-title', title: s.role || s.model || s.sessionId }, s.role || s.model || s.sessionId.slice(0, 12)),
                el('div', { class: 'agy-es-sub' }, formatWorkerSubline(s, lang))),
            ];
            if (s.status === 'running') {
              rowKids.push(el('button', {
                type: 'button',
                class: 'agy-es-stop',
                title: tr(lang, 'Dừng subagent này', 'Stop this subagent'),
                'data-agy-lite-ext-cancel': s.sessionId,
                onclick: (ev) => void handleCancel(s.sessionId, ev),
              }, '■'));
            }
            const toggleRow = () => {
              stepsExpanded.clear();
              selectedId = selectedId === s.sessionId ? '' : s.sessionId;
              lastRenderSig = '';
              lastDrawerSig = '';
              render();
            };
            return el('div', {
              role: 'button',
              tabindex: '0',
              class: 'agy-es-row',
              'data-agy-lite-ext-row': s.sessionId,
              'data-selected': String(selectedId === s.sessionId),
              onclick: toggleRow,
              onkeydown: (ev) => {
                if (ev?.target && ev.target !== ev.currentTarget) return;
                if (ev?.key === 'Enter' || ev?.key === ' ') {
                  ev?.preventDefault?.();
                  toggleRow();
                }
              },
            }, ...rowKids);
          }));

          const nextSidebar = el('div', { [SIDEBAR_ATTR]: '', 'data-collapsed': String(collapsed) }, hdr, list);
          if (sidebarEl?.parentNode === anchor) {
            anchor.replaceChild(nextSidebar, sidebarEl);
          } else {
            sidebarEl?.remove?.();
            anchor.append(nextSidebar);
          }
          sidebarEl = nextSidebar;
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
                lastRenderSig = '';
                lastDrawerSig = '';
                render();
              },
            },
              el('span', { class: 'agy-es-dot', 'data-status': 'running' }),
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
          if (!sidebarEl?.isConnected && findRightSidebarContainer(document)) {
            if (obsTimer) return;
            obsTimer = setTimeout(() => {
              obsTimer = null;
              if (!destroyed && !rendering && settings.externalModels !== false && !sidebarEl?.isConnected && findRightSidebarContainer(document)) {
                render();
              }
            }, 250);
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

// Native Antigravity-styled Quota Bar USD Value Meter Launcher & Dedicated 880x620 2-Pane Modal.
// Mirror of import-wizard.js visual architecture: zero innerHTML, native classes & CSS vars, VI/EN.
import { el, svgEl, injectStyle } from '../core/dom.js';
import { tr, fmtDateTime } from '../core/i18n.js';
import { formatTokens } from '../core/format.js';

const CSS = `
.agy-qm-backdrop{position:fixed;inset:0;z-index:5100;display:flex;align-items:center;justify-content:center;padding:32px;background:rgba(0,0,0,.35);font-family:var(--font-sans,var(--agy-lite-font-family,inherit))}
.agy-qm-dialog{width:min(880px,calc(100vw - 64px));height:min(620px,calc(100vh - 64px));max-width:none;max-height:none}
.agy-qm-sidebar{width:200px;flex-shrink:0}
.agy-qm-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.agy-qm-stack{display:flex;flex-direction:column;gap:10px}
.agy-qm-models{margin-top:6px;padding-top:6px;border-top:1px dashed var(--border);display:flex;flex-direction:column;gap:4px}
.agy-qm-model-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto auto;align-items:center;gap:10px;font-size:12px;line-height:1.35;font-variant-numeric:tabular-nums}
.agy-qm-model-tok{color:var(--muted-foreground);white-space:nowrap;text-align:right}
.agy-qm-model-cost{color:var(--foreground);font-weight:500;min-width:56px;text-align:right;white-space:nowrap}
.agy-qm-select{height:28px;padding:0 8px;border-radius:8px;background:var(--muted);border:1px solid var(--border);color:var(--foreground);font-size:var(--text-sm,13px);outline:none;max-width:240px}
.agy-qm-num{width:76px;height:28px;padding:0 8px;border-radius:8px;background:var(--muted);border:1px solid var(--border);color:var(--foreground);font-size:var(--text-sm,13px);text-align:right;font-variant-numeric:tabular-nums;outline:none}
.agy-qm-tone-ok{background:rgba(34,197,94,0.14);color:#22c55e;border-color:rgba(34,197,94,0.3)}
.agy-qm-tone-info{background:rgba(59,130,246,0.14);color:#3b82f6;border-color:rgba(59,130,246,0.3)}
.agy-qm-tone-warn{background:rgba(245,158,11,0.16);color:#f59e0b;border-color:rgba(245,158,11,0.32)}
.agy-qm-tone-err{background:rgba(239,68,68,0.14);color:var(--destructive,#e5534b);border-color:rgba(239,68,68,0.3)}
.agy-qm-run-hdr{padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:12px;cursor:pointer;transition:background-color 120ms ease}
.agy-qm-run-hdr:hover{background:var(--secondary)}
.agy-qm-run-detail{padding:10px 14px 12px 34px;border-top:1px solid var(--border);background:var(--muted)}
`;

const FALLBACK_CLOSE_D = 'M480-437.85L277.08-234.92q-8.31,8.31-20.88,8.5t-21.27-8.5T226.23-256t8.69-21.08L437.85-480L234.92-682.92q-8.31-8.31-8.5-20.88t8.5-21.27T256-733.77t21.08,8.69L480-522.15L682.92-725.08q8.31-8.31 20.88-8.5t21.27,8.5T733.77-704t-8.69,21.08L522.15-480L725.08-277.08q8.31,8.31 8.5,20.88t-8.5,21.27T704-226.23t-21.08-8.69L480-437.85Z';
const FALLBACK_CHEVRON_D = 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z';
const SMALL_SAMPLE_THRESHOLD = 0.15;

function fmtUsd(v) {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return '–';
  if (n >= 100) return `$${n.toFixed(1)}`;
  if (n >= 10) return `$${n.toFixed(2)}`;
  if (n >= 0.01 || n === 0) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(3)}`;
}

function fmtPct(frac) {
  const n = Math.max(0, Math.min(1, Number(frac) || 0)) * 100;
  return `${n.toFixed(1).replace(/\.0$/, '')}%`;
}

function fmtBars(n) {
  const v = Number(n) || 0;
  return v.toFixed(2).replace(/\.?0+$/, '') || '0';
}

function groupLabel(gk, fallback, lang) {
  if (gk === 'gemini') return 'Gemini';
  if (gk === 'claude') return 'Claude / GPT';
  return fallback || tr(lang, 'Khác', 'Other');
}

function windowLabel(win, lang) {
  return win === 'weekly' ? tr(lang, 'Tuần', 'Weekly') : tr(lang, '5 giờ', '5h');
}

function reasonMeta(reason, lang) {
  if (reason === 'exhausted') return [tr(lang, 'Hết 0%', 'Depleted'), 'ok'];
  if (reason === 'reset') return [tr(lang, 'Reset chu kỳ', 'Cycle reset'), 'info'];
  if (reason === 'account_switch') return [tr(lang, 'Đổi tài khoản', 'Account switch'), 'warn'];
  if (reason === 'sign_out') return [tr(lang, 'Đăng xuất', 'Sign out'), 'warn'];
  return [tr(lang, 'Chốt thủ công', 'Manual'), 'neutral'];
}

export function createQuotaMeterUi({
  rpc,
  getLang,
  getSettings,
  onEnableQuotaMeter,
  C = {},
  section: sectionProp,
  rowEl: rowElProp,
  closeIcon: closeIconProp,
  chevronIcon: chevronIconProp,
}) {
  const L = () => (typeof getLang === 'function' ? getLang() : 'vi');
  const callRpc = (m, p, o) => (typeof rpc?.call === 'function' ? rpc.call(m, p, o) : rpc(m, p, o));

  const removeStyle = typeof document !== 'undefined' && (document.head || document.documentElement)
    ? injectStyle('quota-meter-ui', CSS)
    : () => {};

  const mkCloseIcon = () => (typeof closeIconProp === 'function'
    ? closeIconProp()
    : svgEl('svg', { width: 20, height: 20, viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true' }, svgEl('path', { d: FALLBACK_CLOSE_D })));
  const mkChevron = (expanded) => (typeof chevronIconProp === 'function'
    ? chevronIconProp(expanded)
    : svgEl('svg', { width: 14, height: 14, viewBox: '0 -960 960 960', fill: 'currentColor', class: `shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`, 'aria-hidden': 'true' }, svgEl('path', { d: FALLBACK_CHEVRON_D })));

  const mkSection = (title, rows) => (typeof sectionProp === 'function'
    ? sectionProp(title, rows)
    : el('div', { class: 'space-y-2' },
      el('div', { class: 'flex flex-col gap-1' }, el('div', { class: 'flex items-center justify-between' },
        el('div', { class: 'flex items-center gap-1.5' }, el('h3', { class: 'm-0 font-medium' }, title)))),
      el('div', {}, el('div', { class: 'agy-card bg-transparent rounded-xl border border-border overflow-hidden divide-y divide-border' }, rows))));

  const mkRow = (label, desc, ctl, opts = {}) => (typeof rowElProp === 'function'
    ? rowElProp(label, desc, ctl, opts)
    : el('div', { class: C.row || 'py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center' },
      el('div', { class: 'min-w-0 flex-1 flex flex-col gap-0.5' },
        el('div', { class: 'flex min-w-0 items-center gap-1.5' }, el('span', { class: 'min-w-0' }, label)),
        desc ? el('span', { class: 'text-sm text-muted-foreground whitespace-pre-wrap' }, desc) : null),
      ctl ? el('div', { class: 'shrink-0' }, typeof ctl === 'function' ? ctl() : ctl) : null));

  const badge = (text, tone = 'neutral', title = '') => {
    const toneCls = tone === 'ok' ? 'agy-qm-tone-ok' : tone === 'info' ? 'agy-qm-tone-info' : tone === 'warn' ? 'agy-qm-tone-warn' : tone === 'err' ? 'agy-qm-tone-err' : '';
    const base = C.badge || 'text-[10px] font-semibold leading-none bg-secondary text-secondary-foreground px-1.5 py-0.5 rounded-full select-none border border-border whitespace-nowrap shrink-0';
    return el('span', { class: toneCls ? `${base} ${toneCls}` : base, title: title || null }, text);
  };

  // Persistent launcher container inside panel.js
  const root = el('div', { 'data-agy-lite-quota-meter-ui': true, class: 'flex flex-col gap-6' });

  // Launcher state
  let summaryState = { status: 'idle', data: null, error: '' };
  let summarySeq = 0;

  // Dedicated modal state
  let modalBackdrop = null;
  let modalDialog = null;
  let modalEmail = '';
  let modalTab = 'overview'; // 'overview' | 'history' | 'pricing'
  let detailState = { status: 'idle', data: null, error: '' };
  let detailSeq = 0;
  let filterWindow = 'all'; // 'all' | '5h' | 'weekly'
  let filterGroup = 'all'; // 'all' | 'gemini' | 'claude'
  let collapsedRuns = new Set();
  let confirmClearEmail = '';
  let busy = false;
  let pricingDraft = null; // { [modelKey]: { input, cache, output } }
  let pricingNotice = '';
  let pricingError = '';

  function initPricingDraftFrom(pricingView) {
    const draft = {};
    const defaults = pricingView?.defaults || [];
    const overrides = pricingView?.overrides || {};
    const discovered = pricingView?.discoveredModels || [];
    for (const d of defaults) {
      const ov = overrides[d.model];
      draft[d.model] = {
        input: String(ov ? ov.input : d.input),
        cache: String(ov ? ov.cache : d.cache),
        output: String(ov ? ov.output : d.output),
      };
    }
    for (const dm of discovered) {
      const ov = overrides[dm.model];
      draft[dm.model] = {
        input: ov ? String(ov.input) : '',
        cache: ov ? String(ov.cache) : '',
        output: ov ? String(ov.output) : '',
      };
    }
    pricingDraft = draft;
  }

  async function load({ silent = false } = {}) {
    const seq = ++summarySeq;
    if (!silent) {
      summaryState = { ...summaryState, status: 'loading', error: '' };
      render();
    }
    try {
      const data = await callRpc('quotaMeter.summary', {});
      if (seq !== summarySeq) return;
      summaryState = { status: 'done', data, error: '' };
      render();
      if (modalBackdrop && modalTab !== 'pricing') {
        if (modalEmail) void loadDetail(modalEmail, { silent: true });
        else renderModal();
      }
    } catch (e) {
      if (seq !== summarySeq) return;
      summaryState = { status: 'error', data: summaryState.data, error: String(e?.message ?? e) };
      render();
    }
  }

  async function loadDetail(email, { silent = false } = {}) {
    const seq = ++detailSeq;
    if (!email) {
      detailState = { status: 'done', data: null, error: '' };
      if (!pricingDraft && summaryState.data?.pricing) initPricingDraftFrom(summaryState.data.pricing);
      renderModal();
      return;
    }
    if (!silent) {
      detailState = { ...detailState, status: 'loading', error: '' };
      renderModal();
    }
    try {
      const data = await callRpc('quotaMeter.accountDetail', { email });
      if (seq !== detailSeq) return;
      if (data?.ok === false) {
        detailState = { status: 'error', data: null, error: data.error || 'Lỗi tải chi tiết.' };
      } else {
        detailState = { status: 'done', data, error: '' };
        if (modalTab !== 'pricing' || !pricingDraft) {
          initPricingDraftFrom(data?.pricing || summaryState.data?.pricing);
        }
      }
      renderModal();
    } catch (e) {
      if (seq !== detailSeq) return;
      detailState = { status: 'error', data: detailState.data, error: String(e?.message ?? e) };
      renderModal();
    }
  }

  function closeModal() {
    if (!modalBackdrop) return false;
    modalBackdrop.remove();
    modalBackdrop = null;
    modalDialog = null;
    confirmClearEmail = '';
    pricingNotice = '';
    pricingError = '';
    return true;
  }

  function openModal(email = '', initialTab = 'overview') {
    const lang = L();
    modalTab = ['overview', 'history', 'pricing'].includes(initialTab) ? initialTab : 'overview';
    const knownAccounts = summaryState.data?.accounts || [];
    modalEmail = email || summaryState.data?.activeAccount || knownAccounts[0]?.email || '';
    collapsedRuns = new Set();
    filterWindow = 'all';
    filterGroup = 'all';
    confirmClearEmail = '';
    pricingNotice = '';
    pricingError = '';
    pricingDraft = null;

    if (!modalBackdrop && typeof document !== 'undefined' && document.body) {
      modalDialog = el('div', {
        class: `${C.dialog || 'agy-dialog bg-background overflow-hidden flex flex-col relative rounded-2xl shadow-2xl border border-border'} agy-qm-dialog`,
        role: 'dialog',
        'aria-label': tr(lang, 'Chi tiết đo giá trị quota', 'Quota Value Meter Details'),
        'aria-modal': 'true',
      });
      modalBackdrop = el('div', {
        class: 'agy-qm-backdrop',
        style: 'app-region: no-drag;',
        'data-agy-lite-qm-modal': 'true',
        onclick: (ev) => { if (ev.target === modalBackdrop) closeModal(); },
      }, modalDialog);
      document.body.append(modalBackdrop);
    }

    if (!summaryState.data) void load({ silent: true });
    if (modalEmail) void loadDetail(modalEmail);
    else {
      if (summaryState.data?.pricing) initPricingDraftFrom(summaryState.data.pricing);
      renderModal();
    }
  }

  async function handleFinalize({ email, groupKey, window }) {
    if (busy) return;
    busy = true;
    render();
    if (modalBackdrop) renderModal();
    try {
      await callRpc('quotaMeter.finalizeNow', { email: email || '', groupKey: groupKey || '', window: window || '' });
      await load({ silent: true });
      if (modalBackdrop && modalEmail) await loadDetail(modalEmail, { silent: true });
    } catch (e) {
      summaryState = { ...summaryState, error: String(e?.message ?? e) };
    } finally {
      busy = false;
      render();
      if (modalBackdrop) renderModal();
    }
  }

  async function handleDeleteRun(runId) {
    if (busy || !runId) return;
    busy = true;
    renderModal();
    try {
      await callRpc('quotaMeter.deleteRun', { runId });
      collapsedRuns.delete(runId);
      await load({ silent: true });
      if (modalEmail) await loadDetail(modalEmail, { silent: true });
    } catch (e) {
      detailState = { ...detailState, error: String(e?.message ?? e) };
    } finally {
      busy = false;
      renderModal();
    }
  }

  async function handleClearAccount(email) {
    if (busy || !email) return;
    if (confirmClearEmail !== email) {
      confirmClearEmail = email;
      renderModal();
      return;
    }
    busy = true;
    confirmClearEmail = '';
    renderModal();
    try {
      await callRpc('quotaMeter.clearAccount', { email });
      collapsedRuns.clear();
      await load({ silent: true });
      await loadDetail(email, { silent: true });
    } catch (e) {
      detailState = { ...detailState, error: String(e?.message ?? e) };
    } finally {
      busy = false;
      renderModal();
    }
  }

  async function handleSavePricing() {
    const lang = L();
    if (busy || !pricingDraft) return;
    const pricingView = detailState.data?.pricing || summaryState.data?.pricing || { defaults: [], overrides: {} };
    const defaultByKey = new Map((pricingView.defaults || []).map((d) => [d.model, d]));
    const overrides = {};
    for (const [mKey, row] of Object.entries(pricingDraft)) {
      const si = String(row.input ?? '').trim();
      const sc = String(row.cache ?? '').trim();
      const so = String(row.output ?? '').trim();
      if (!si && !sc && !so) {
        if (pricingView.overrides?.[mKey]) overrides[mKey] = null;
        continue;
      }
      const input = Number(si);
      const cache = Number(sc);
      const output = Number(so);
      if (!Number.isFinite(input) || input < 0 || !Number.isFinite(cache) || cache < 0 || !Number.isFinite(output) || output < 0) {
        pricingError = tr(lang, `Đơn giá không hợp lệ ở model "${mKey}".`, `Invalid rate for model "${mKey}".`);
        pricingNotice = '';
        renderModal();
        return;
      }
      const def = defaultByKey.get(mKey);
      if (def && def.input === input && def.cache === cache && def.output === output) {
        overrides[mKey] = null;
      } else {
        overrides[mKey] = { input, cache, output };
      }
    }
    busy = true;
    pricingError = '';
    pricingNotice = '';
    renderModal();
    try {
      const res = await callRpc('quotaMeter.setPricing', { overrides });
      if (res?.ok === false) {
        pricingError = res.error || tr(lang, 'Không thể lưu bảng giá.', 'Could not save pricing.');
      } else {
        if (res?.pricing) initPricingDraftFrom(res.pricing);
        pricingNotice = tr(lang, 'Đã lưu bảng giá và tính lại toàn bộ lịch sử.', 'Pricing saved and all historical runs recalculated.');
        await load({ silent: true });
        if (modalEmail) await loadDetail(modalEmail, { silent: true });
      }
    } catch (e) {
      pricingError = String(e?.message ?? e);
    } finally {
      busy = false;
      renderModal();
    }
  }

  async function handleResetPricing() {
    const lang = L();
    if (busy) return;
    busy = true;
    pricingError = '';
    pricingNotice = '';
    renderModal();
    try {
      const res = await callRpc('quotaMeter.setPricing', { resetDefaults: true });
      if (res?.pricing) initPricingDraftFrom(res.pricing);
      pricingNotice = tr(lang, 'Đã khôi phục bảng giá công khai mặc định.', 'Restored default public API pricing.');
      await load({ silent: true });
      if (modalEmail) await loadDetail(modalEmail, { silent: true });
    } catch (e) {
      pricingError = String(e?.message ?? e);
    } finally {
      busy = false;
      renderModal();
    }
  }

  function roleBadge(role, lang) {
    if (role === 'execution') return badge('Execution', 'info');
    if (role === 'compaction') return badge(tr(lang, 'Nén ngữ cảnh', 'Compaction'), 'warn');
    return null;
  }

  function renderModelBreakdown(models, lang, { testAttr = '' } = {}) {
    if (!Array.isArray(models) || !models.length) return null;
    const rows = models.map((m) => {
      const outTitle = (m.thinking || 0) > 0
        ? tr(lang, `Gồm ${formatTokens(m.thinking)} thinking tokens`, `Includes ${formatTokens(m.thinking)} thinking tokens`)
        : '';
      const costTitle = m.rate
        ? `${tr(lang, 'Đơn giá', 'Rate')}: $${m.rate.input} / $${m.rate.cache} / $${m.rate.output} / 1M`
          + (m.inputCostUsd != null
            ? ` · In ${fmtUsd(m.inputCostUsd)} · Cache ${fmtUsd(m.cacheCostUsd)} · Out ${fmtUsd(m.outputCostUsd)}`
            : '')
        : '';
      return el('div', { class: 'agy-qm-model-row' },
        el('div', { class: 'flex items-center gap-1.5 min-w-0' },
          el('span', { class: 'font-medium text-foreground truncate', title: m.label || m.modelKey }, m.label || m.modelKey),
          roleBadge(m.role, lang),
          el('span', { class: 'text-muted-foreground shrink-0' }, `(${m.requests} req)`),
          !m.priced ? badge(tr(lang, 'Chưa có giá', 'Unpriced'), 'warn') : null),
        el('span', { class: 'agy-qm-model-tok' }, `In ${formatTokens(m.input)}`),
        el('span', { class: 'agy-qm-model-tok' }, `Cache ${formatTokens(m.cacheRead)}`),
        el('span', { class: 'agy-qm-model-tok', title: outTitle || null }, `Out ${formatTokens(m.output)}`),
        el('span', { class: 'agy-qm-model-cost', title: costTitle || null }, m.priced ? fmtUsd(m.costUsd) : '–'));
    });
    const attrs = { class: 'agy-qm-models' };
    if (testAttr) attrs[testAttr] = 'true';
    return el('div', attrs, rows);
  }

  function renderLiveBarCard(bar, lang, { detailed = false } = {}) {
    const gLbl = groupLabel(bar.groupKey, bar.groupName, lang);
    const wLbl = windowLabel(bar.window, lang);
    const deltaPct = fmtPct(bar.confirmedQuotaUsed);
    const hasEst = bar.liveEstimatedFullBarUsd != null;
    const estText = hasEst ? `~${fmtUsd(bar.liveEstimatedFullBarUsd)} / ${tr(lang, 'thanh', 'bar')}` : tr(lang, 'Chờ dữ liệu…', 'Waiting…');
    const confTok = bar.confirmedTokens || { input: 0, output: 0, cacheRead: 0, requests: 0 };
    const hasConfTok = (confTok.requests || 0) > 0;
    const pendTok = bar.pendingTokens || { input: 0, output: 0, cacheRead: 0, requests: 0 };
    const hasPend = (bar.pendingCostUsd || 0) > 0 || (pendTok.requests || 0) > 0;
    const hasRefill = (bar.refillObserved || 0) >= 0.005;
    const isSmallSample = (bar.confirmedQuotaUsed || 0) >= 0.001 && (bar.confirmedQuotaUsed || 0) < SMALL_SAMPLE_THRESHOLD;
    const smallSampleTip = tr(
      lang,
      `Mới đo ${deltaPct} thanh — ước tính quy đổi 100% thanh có thể dao động cho tới khi dùng thêm.`,
      `Only ${deltaPct} measured — 100% bar extrapolation may fluctuate until more quota is used.`,
    );
    return el('div', {
      class: 'p-3 rounded-xl border border-border bg-muted/40 flex flex-col gap-1.5',
      'data-agy-lite-qm-live-bar': `${bar.groupKey}-${bar.window}`,
    },
    el('div', { class: 'flex items-center justify-between gap-2' },
      el('div', { class: 'flex items-center gap-1.5 min-w-0 flex-wrap' },
        el('span', { class: 'font-medium text-sm text-foreground truncate' }, `${gLbl} · ${wLbl}`),
        bar.exhaustedRecorded ? badge(tr(lang, 'Đã cạn', 'Depleted'), 'ok') : null,
        isSmallSample ? badge(tr(lang, 'Mẫu nhỏ', 'Small sample'), 'warn', smallSampleTip) : null,
        hasRefill ? badge(tr(lang, `Hồi +${fmtPct(bar.refillObserved)}`, `Refill +${fmtPct(bar.refillObserved)}`), 'info') : null),
      bar.canFinalize
        ? el('button', {
            type: 'button',
            class: C.btnGhost || C.btn,
            disabled: busy,
            'data-agy-lite-qm-finalize': `${bar.groupKey}-${bar.window}`,
            onclick: () => handleFinalize({ email: bar.email, groupKey: bar.groupKey, window: bar.window }),
          }, tr(lang, 'Chốt lượt', 'Save run'))
        : null),
    el('div', { class: 'text-lg font-semibold text-foreground tabular-nums' }, estText),
    el('div', { class: 'text-xs text-muted-foreground tabular-nums' },
      `${fmtPct(bar.startRemaining)} → ${fmtPct(bar.lastRemaining)} (-${deltaPct}) · ${tr(lang, 'Thực', 'Actual')}: ${fmtUsd(bar.confirmedCostUsd)}`),
    hasConfTok
      ? el('div', { class: 'text-xs text-muted-foreground tabular-nums' },
          `Token: In ${formatTokens(confTok.input)} · Cache ${formatTokens(confTok.cacheRead)} · Out ${formatTokens(confTok.output)} (${confTok.requests} req)`)
      : null,
    detailed && bar.confirmedModels?.length
      ? renderModelBreakdown(bar.confirmedModels, lang, { testAttr: 'data-agy-lite-qm-live-models' })
      : null,
    hasPend
      ? el('div', { class: 'text-xs text-muted-foreground tabular-nums mt-0.5' },
          tr(
            lang,
            `Đang chờ khớp quota: ${fmtUsd(bar.pendingCostUsd)} (${pendTok.requests || 0} req · In ${formatTokens(pendTok.input)} · Cache ${formatTokens(pendTok.cacheRead)} · Out ${formatTokens(pendTok.output)})`,
            `Pending quota sync: ${fmtUsd(bar.pendingCostUsd)} (${pendTok.requests || 0} req · In ${formatTokens(pendTok.input)} · Cache ${formatTokens(pendTok.cacheRead)} · Out ${formatTokens(pendTok.output)})`,
          ))
      : null,
    detailed && bar.pendingModels?.length
      ? renderModelBreakdown(bar.pendingModels, lang)
      : null);
  }

  function accountSummaryLine(acc, lang) {
    const parts = [];
    for (const s of acc.summaries || []) {
      if (!s.runCount || s.weightedAvgFullBarUsd == null) continue;
      const g = groupLabel(s.groupKey, s.groupName, lang);
      const w = s.window === 'weekly' ? tr(lang, 'Tuần', 'Wk') : '5h';
      parts.push(`${g} ${w}: ~${fmtUsd(s.weightedAvgFullBarUsd)} (${s.runCount})`);
    }
    if (parts.length) return parts.join(' · ');
    if (acc.liveBars?.length) {
      return tr(lang, `Đang theo dõi ${acc.liveBars.length} thanh quota — chưa có lượt hoàn tất.`, `Tracking ${acc.liveBars.length} quota bars — no completed runs yet.`);
    }
    return tr(lang, 'Chưa có lượt đo nào.', 'No measurement runs yet.');
  }

  function renderModalOverviewTab(detail, lang) {
    const nodes = [];
    if (!detail) {
      return [el('div', { class: 'text-sm text-muted-foreground py-6 text-center' },
        tr(lang, 'Chưa có tài khoản nào được ghi nhận. Hãy sử dụng Antigravity để hệ thống tự động bắt đầu đo.', 'No accounts recorded yet. Use Antigravity and metering will start automatically.'))];
    }

    if (detail.liveBars?.length) {
      nodes.push(el('div', { class: 'space-y-2' },
        el('div', { class: 'flex items-center justify-between gap-2' },
          el('h3', { class: 'm-0 font-medium' }, tr(lang, 'Đang đo trực tiếp (Live)', 'Live tracking')),
          el('span', { class: 'text-xs text-muted-foreground' }, tr(lang, 'Tự chốt khi chạm 0%, reset chu kỳ hoặc đổi tài khoản', 'Auto-saves on 0%, cycle reset, or account switch'))),
        el('div', { class: 'agy-qm-stack' }, detail.liveBars.map((b) => renderLiveBarCard(b, lang, { detailed: true })))));
    }

    const withRuns = (detail.summaries || []).filter((s) => s.runCount > 0);
    if (!withRuns.length) {
      nodes.push(mkSection(tr(lang, 'Trung bình theo từng thanh quota', 'Average USD per full quota bar'), [
        mkRow(
          tr(lang, 'Chưa có lượt đo hoàn tất cho tài khoản này', 'No completed runs for this account yet'),
          tr(lang, 'Khi thanh quota tụt ≥ 0.1% rồi reset, chạm 0%, đổi tài khoản hoặc bấm "Chốt lượt", kết quả sẽ tự lưu vào đây.', 'Once quota drops ≥ 0.1% and resets, depletes, switches account, or you click "Save run", results appear here.'),
          null,
        ),
      ]));
      return nodes;
    }

    // Group summaries by quota group (Gemini vs Claude/GPT)
    const byGroup = new Map();
    for (const s of withRuns) {
      const list = byGroup.get(s.groupKey) || [];
      list.push(s);
      byGroup.set(s.groupKey, list);
    }

    for (const [gk, list] of byGroup.entries()) {
      const gName = groupLabel(gk, list[0]?.groupName, lang);
      const rows = list.map((s) => {
        const wLbl = windowLabel(s.window, lang);
        const avgStr = s.weightedAvgFullBarUsd != null ? `~${fmtUsd(s.weightedAvgFullBarUsd)} / ${tr(lang, 'thanh', 'bar')}` : '–';
        const subLines = [
          `${tr(lang, 'Tổng đã đo', 'Measured')}: ${fmtBars(s.totalQuotaUsed)} ${tr(lang, 'thanh', 'bars')} (${s.runCount} ${tr(lang, 'lượt', 'runs')}) · ${tr(lang, 'Thực chi', 'Actual')}: ${fmtUsd(s.totalCostUsd)}`,
          `${tr(lang, 'TB đơn', 'Simple avg')}: ${fmtUsd(s.simpleAvgFullBarUsd)} · ${tr(lang, 'Thấp–Cao', 'Min–Max')}: ${fmtUsd(s.minFullBarUsd)} – ${fmtUsd(s.maxFullBarUsd)}`,
          `Token: In ${formatTokens(s.totalTokens.input)} · Cache ${formatTokens(s.totalTokens.cacheRead)} · Out ${formatTokens(s.totalTokens.output)} (${s.totalTokens.requests} req)`,
        ];
        const titleNode = el('div', { class: 'flex items-center gap-2 flex-wrap' },
          el('span', { class: 'font-medium text-foreground' }, `${tr(lang, 'Thanh', 'Bar')} ${wLbl}`),
          s.fullRunCount > 0 ? badge(`${s.fullRunCount} ${tr(lang, 'đủ thanh', 'full')}`, 'ok') : null,
          s.totalTokens.unpricedRequests > 0 ? badge(tr(lang, `${s.totalTokens.unpricedRequests} req chưa có giá`, `${s.totalTokens.unpricedRequests} unpriced req`), 'warn') : null);
        const rowNode = mkRow(
          titleNode,
          subLines.join('\n'),
          el('div', { class: 'text-right tabular-nums' },
            el('div', { class: 'text-base font-semibold text-foreground' }, avgStr),
            el('div', { class: 'text-xs text-muted-foreground' }, tr(lang, 'TB có trọng số', 'Weighted avg'))),
        );
        if (s.models?.length) {
          return el('div', { class: 'flex flex-col' },
            rowNode,
            el('div', { class: 'px-3 pb-2.5' }, renderModelBreakdown(s.models, lang, { testAttr: 'data-agy-lite-qm-summary-models' })));
        }
        return rowNode;
      });
      nodes.push(mkSection(`${gName} — ${tr(lang, 'Giá trị trung bình 100% thanh', 'Average 100% bar value')}`, rows));
    }

    return nodes;
  }

  function renderModalHistoryTab(detail, lang) {
    const runs = detail?.runs || [];
    const winFilters = [
      ['all', tr(lang, 'Tất cả thanh', 'All bars')],
      ['5h', tr(lang, '5 giờ', '5h')],
      ['weekly', tr(lang, 'Tuần', 'Weekly')],
    ];
    const grpFilters = [
      ['all', tr(lang, 'Tất cả nhóm', 'All groups')],
      ['gemini', 'Gemini'],
      ['claude', 'Claude / GPT'],
    ];

    const filtered = runs.filter((r) => (
      (filterWindow === 'all' || r.window === filterWindow)
      && (filterGroup === 'all' || r.groupKey === filterGroup)
    ));

    const allCollapsed = filtered.length > 0 && filtered.every((r) => collapsedRuns.has(r.id));
    const filterBar = el('div', { class: 'flex flex-wrap items-center justify-between gap-2' },
      el('div', { class: 'flex flex-wrap items-center gap-2' },
        el('div', { class: C.segWrap },
          winFilters.map(([val, lbl]) => el('button', {
            type: 'button',
            'data-agy-lite-qm-filter-window': val,
            class: filterWindow === val ? C.segActive : C.segIdle,
            onclick: () => { filterWindow = val; renderModal(); },
          }, lbl))),
        el('div', { class: C.segWrap },
          grpFilters.map(([val, lbl]) => el('button', {
            type: 'button',
            'data-agy-lite-qm-filter-group': val,
            class: filterGroup === val ? C.segActive : C.segIdle,
            onclick: () => { filterGroup = val; renderModal(); },
          }, lbl)))),
      filtered.length > 0
        ? el('button', {
            type: 'button',
            class: C.btnGhost || C.btn,
            'data-agy-lite-qm-toggle-all': true,
            onclick: () => {
              if (allCollapsed) {
                for (const r of filtered) collapsedRuns.delete(r.id);
              } else {
                for (const r of filtered) collapsedRuns.add(r.id);
              }
              renderModal();
            },
          }, allCollapsed ? tr(lang, 'Mở rộng tất cả', 'Expand all') : tr(lang, 'Thu gọn tất cả', 'Collapse all'))
        : null);

    if (!filtered.length) {
      return [
        filterBar,
        el('div', { class: 'text-sm text-muted-foreground py-8 text-center' },
          runs.length
            ? tr(lang, 'Không có lượt đo nào khớp bộ lọc.', 'No runs match the current filter.')
            : tr(lang, 'Chưa có lượt đo nào được lưu cho tài khoản này.', 'No runs recorded for this account yet.')),
      ];
    }

    const cards = filtered.map((r) => {
      const expanded = !collapsedRuns.has(r.id);
      const [rLbl, rTone] = reasonMeta(r.endReason, lang);
      const gLbl = groupLabel(r.groupKey, r.groupName, lang);
      const wLbl = windowLabel(r.window, lang);
      const timeRange = r.startedAt && r.endedAt
        ? `${fmtDateTime(r.startedAt)} → ${fmtDateTime(r.endedAt)}`
        : fmtDateTime(r.endedAt || r.startedAt);
      const hasRefill = (r.refillObserved || 0) >= 0.005;
      const isSmallSample = (r.quotaUsed || 0) < SMALL_SAMPLE_THRESHOLD;
      const smallSampleTip = tr(
        lang,
        `Mới đo ${fmtPct(r.quotaUsed)} thanh — ước tính quy đổi 100% thanh có thể dao động khi mẫu nhỏ.`,
        `Only ${fmtPct(r.quotaUsed)} measured — 100% bar extrapolation may fluctuate on small samples.`,
      );

      const header = el('div', {
        class: 'agy-qm-run-hdr',
        'data-agy-lite-qm-run-toggle': r.id,
        onclick: () => {
          if (collapsedRuns.has(r.id)) collapsedRuns.delete(r.id);
          else collapsedRuns.add(r.id);
          renderModal();
        },
      },
      el('div', { class: 'flex items-start gap-2 min-w-0 flex-1' },
        mkChevron(expanded),
        el('div', { class: 'flex flex-col gap-0.5 min-w-0 flex-1' },
          el('div', { class: 'flex items-center flex-wrap gap-1.5' },
            badge(`${gLbl} · ${wLbl}`),
            badge(rLbl, rTone),
            isSmallSample ? badge(tr(lang, 'Mẫu nhỏ', 'Small sample'), 'warn', smallSampleTip) : null,
            hasRefill ? badge(tr(lang, `Hồi +${fmtPct(r.refillObserved)}`, `Refill +${fmtPct(r.refillObserved)}`), 'info') : null,
            r.unpricedRequests > 0 ? badge(tr(lang, `${r.unpricedRequests} chưa định giá`, `${r.unpricedRequests} unpriced`), 'warn') : null),
          el('div', { class: 'text-xs text-muted-foreground tabular-nums' },
            `${fmtPct(r.startRemaining)} → ${fmtPct(r.endRemaining)} (-${fmtPct(r.quotaUsed)}) · ${timeRange}`),
          el('div', { class: 'text-xs text-muted-foreground tabular-nums' },
            `In ${formatTokens(r.tokens.input)} · Cache ${formatTokens(r.tokens.cacheRead)} · Out ${formatTokens(r.tokens.output)} · ${r.tokens.requests} req`))),
      el('div', { class: 'flex items-center gap-3 shrink-0' },
        el('div', { class: 'text-right tabular-nums' },
          el('div', { class: 'text-sm font-semibold text-foreground' }, `~${fmtUsd(r.estimatedFullBarUsd)} / ${tr(lang, 'thanh', 'bar')}`),
          el('div', { class: 'text-xs text-muted-foreground' }, `${tr(lang, 'Thực', 'Actual')}: ${fmtUsd(r.costUsd)}`)),
        el('button', {
          type: 'button',
          class: C.btnGhost || C.btn,
          disabled: busy,
          'data-agy-lite-qm-run-del': r.id,
          onclick: (ev) => {
            ev?.stopPropagation?.();
            void handleDeleteRun(r.id);
          },
        }, tr(lang, 'Xóa', 'Delete'))));

      let detailEl = null;
      if (expanded) {
        const modelList = renderModelBreakdown(r.models || [], lang);
        detailEl = el('div', { class: 'agy-qm-run-detail flex flex-col gap-1', 'data-agy-lite-qm-run-detail': r.id },
          el('div', { class: 'text-xs text-muted-foreground tabular-nums' },
            `${tr(lang, 'Tổng token', 'Total tokens')}: In ${formatTokens(r.tokens.input)} · Cache ${formatTokens(r.tokens.cacheRead)} · Out ${formatTokens(r.tokens.output)} · ${r.tokens.requests} requests`),
          modelList || el('div', { class: 'text-xs text-muted-foreground' }, tr(lang, 'Không có chi tiết model.', 'No per-model details.')));
      }

      return el('div', { class: 'agy-card rounded-xl border border-border overflow-hidden', 'data-agy-lite-qm-run': r.id },
        header,
        detailEl);
    });

    return [filterBar, el('div', { class: 'flex flex-col gap-2.5' }, cards)];
  }

  function renderModalPricingTab(lang) {
    const pricingView = detailState.data?.pricing || summaryState.data?.pricing || { defaults: [], overrides: {}, discoveredModels: [] };
    if (!pricingDraft) initPricingDraftFrom(pricingView);

    const intro = el('div', { class: 'flex flex-wrap items-center justify-between gap-2' },
      el('span', { class: 'text-sm text-muted-foreground flex-1 min-w-0' }, tr(
        lang,
        'Đơn giá API công khai (USD / 1 triệu token). Sửa giá sẽ tự động tính lại toàn bộ lịch sử và trung bình.',
        'Public API rates (USD per 1M tokens). Editing rates automatically recalculates all historical runs and averages.',
      )),
      el('div', { class: 'flex items-center gap-1.5 shrink-0' },
        el('button', {
          type: 'button',
          class: C.btn,
          disabled: busy,
          'data-agy-lite-qm-price-reset': true,
          onclick: () => handleResetPricing(),
        }, tr(lang, 'Khôi phục mặc định', 'Reset defaults')),
        el('button', {
          type: 'button',
          class: C.btnPrimary,
          disabled: busy,
          'data-agy-lite-qm-price-save': true,
          onclick: () => handleSavePricing(),
        }, tr(lang, 'Lưu bảng giá', 'Save pricing'))));

    const banners = [];
    if (pricingError) banners.push(el('div', { class: 'rounded-xl border p-2.5 text-sm agy-qm-tone-err' }, pricingError));
    if (pricingNotice) banners.push(el('div', { class: 'rounded-xl border p-2.5 text-sm agy-qm-tone-ok' }, pricingNotice));

    const makeRateRow = (mKey, label, isOverridden) => {
      const d = pricingDraft[mKey] || (pricingDraft[mKey] = { input: '', cache: '', output: '' });
      const mkNum = (field, ph) => {
        const inp = el('input', {
          type: 'text',
          inputmode: 'decimal',
          class: 'agy-qm-num',
          placeholder: ph,
          'data-agy-lite-qm-price-input': `${mKey}:${field}`,
          oninput: (ev) => { d[field] = String(ev?.target?.value ?? inp.value ?? ''); },
        });
        inp.value = d[field];
        return inp;
      };
      return el('div', {
        class: 'py-2 px-3 flex items-center justify-between gap-3',
        'data-agy-lite-qm-price-model': mKey,
      },
      el('div', { class: 'flex items-center gap-1.5 min-w-0 flex-1' },
        el('span', { class: 'text-sm font-medium text-foreground truncate' }, label),
        isOverridden ? badge(tr(lang, 'Tùy chỉnh', 'Custom'), 'info') : null),
      el('div', { class: 'flex items-center gap-2 shrink-0' },
        el('label', { class: 'flex items-center gap-1 text-xs text-muted-foreground' }, 'In', mkNum('input', '0')),
        el('label', { class: 'flex items-center gap-1 text-xs text-muted-foreground' }, 'Cache', mkNum('cache', '0')),
        el('label', { class: 'flex items-center gap-1 text-xs text-muted-foreground' }, 'Out', mkNum('output', '0'))));
    };

    const defaults = pricingView.defaults || [];
    const overrides = pricingView.overrides || {};
    const geminiRows = defaults.filter((d) => d.group === 'gemini').map((d) => makeRateRow(d.model, d.model, Boolean(overrides[d.model])));
    const claudeRows = defaults.filter((d) => d.group !== 'gemini').map((d) => makeRateRow(d.model, d.model, Boolean(overrides[d.model])));
    const discovered = pricingView.discoveredModels || [];
    const discRows = discovered.map((d) => makeRateRow(d.model, d.label || d.model, Boolean(overrides[d.model])));

    const sections = [intro, ...banners];
    if (geminiRows.length) sections.push(mkSection('Gemini Models ($ / 1M tokens)', geminiRows));
    if (claudeRows.length) sections.push(mkSection('Claude & GPT Models ($ / 1M tokens)', claudeRows));
    if (discRows.length) sections.push(mkSection(tr(lang, 'Model phát hiện thêm (chưa có giá mặc định)', 'Additional discovered models'), discRows));
    return sections;
  }

  function renderModal() {
    if (!modalBackdrop || !modalDialog) return;
    const lang = L();
    const detail = detailState.data;
    const accounts = summaryState.data?.accounts || [];

    const closeBtn = el('button', {
      type: 'button',
      class: C.close || 'agy-button h-7 w-7 rounded-lg absolute z-30 top-4 right-4',
      'aria-label': tr(lang, 'Đóng', 'Close'),
      'data-agy-lite-qm-close': true,
      onclick: () => closeModal(),
    }, mkCloseIcon());

    let accountSwitcher = null;
    if (accounts.length > 1) {
      const sel = el('select', {
        class: 'agy-qm-select',
        'data-agy-lite-qm-account-switch': true,
        onchange: (ev) => {
          const next = String(ev?.target?.value ?? sel.value ?? '');
          if (next && next !== modalEmail) {
            modalEmail = next;
            collapsedRuns.clear();
            confirmClearEmail = '';
            void loadDetail(next);
          }
        },
      }, accounts.map((a) => {
        const opt = el('option', { value: a.email }, a.isActive ? `${a.email} (${tr(lang, 'Đang dùng', 'Active')})` : a.email);
        if (a.email === modalEmail) opt.setAttribute('selected', '');
        return opt;
      }));
      sel.value = modalEmail;
      accountSwitcher = sel;
    }

    const header = el('div', { class: 'px-6 pt-5 pb-4 border-b border-border flex items-center justify-between gap-4 pr-14 shrink-0' },
      el('div', { class: 'min-w-0 flex-1 flex flex-col gap-0.5' },
        el('div', { class: 'flex items-center gap-2 min-w-0' },
          el('h2', { class: 'text-xl m-0 font-medium text-foreground truncate' }, modalEmail || tr(lang, 'Đo giá trị quota', 'Quota Value Meter')),
          detail?.planName ? badge(detail.planName) : null,
          detail?.isActive ? badge(tr(lang, 'Đang dùng', 'Active'), 'ok') : null),
        el('div', { class: 'text-sm text-muted-foreground truncate' }, tr(
          lang,
          'Chi tiết giá trị $ token theo giá công khai cho từng thanh 5 giờ & Tuần.',
          'Public-API USD token value breakdown per 5-hour & weekly quota bar.',
        ))),
      el('div', { class: 'flex items-center gap-2 shrink-0' },
        accountSwitcher,
        el('button', {
          type: 'button',
          class: C.btn,
          disabled: busy,
          onclick: () => {
            if (modalEmail) void loadDetail(modalEmail);
            else void load();
          },
        }, tr(lang, 'Làm mới', 'Refresh'))));

    const runCount = detail?.runs?.length ?? 0;
    const tabs = [
      ['overview', tr(lang, 'Tổng quan & Trung bình', 'Overview & Averages'), null],
      ['history', tr(lang, 'Lịch sử lượt đo', 'Run history'), runCount],
      ['pricing', tr(lang, 'Bảng giá công khai', 'Public pricing'), null],
    ];

    const sidebar = el('div', { class: 'agy-qm-sidebar h-full flex flex-col bg-sidebar border-r border-border' },
      el('div', { class: 'flex-1 flex flex-col gap-0.5 overflow-y-auto py-3', 'data-native-scrollbar': '' },
        tabs.map(([id, lbl, cnt]) => {
          const sel = id === modalTab;
          return el('div', { class: 'relative group/nav-item mx-2' },
            el('button', {
              type: 'button',
              'data-agy-lite-qm-tab': id,
              'aria-current': sel ? 'page' : null,
              class: sel ? C.navSel : C.navUns,
              onclick: () => {
                modalTab = id;
                pricingNotice = '';
                pricingError = '';
                renderModal();
              },
            },
            el('span', { class: sel ? C.navSelSpan : C.navUnsSpan }, lbl),
            cnt != null ? el('span', { class: 'text-sm text-muted-foreground shrink-0 tabular-nums' }, String(cnt)) : null));
        })),
      el('div', { class: 'border-t border-border p-3 flex flex-col gap-1 text-xs text-muted-foreground tabular-nums' },
        el('div', {}, `${tr(lang, 'Số lượt đã lưu', 'Saved runs')}: ${runCount}`),
        el('div', {}, `${tr(lang, 'Tổng $ thực đo', 'Total measured')}: ${fmtUsd(detail?.totalCostUsd ?? 0)}`),
        el('div', { class: 'mt-1' }, tr(lang, 'Tự chốt khi hết 0%, reset hoặc đổi acc.', 'Auto-saves on 0%, reset, or switch.'))));

    let rightNodes;
    if (detailState.status === 'loading' && !detail && modalTab !== 'pricing') {
      rightNodes = [el('div', { class: 'text-sm text-muted-foreground py-8 text-center' }, tr(lang, 'Đang tải…', 'Loading…'))];
    } else if (detailState.error && modalTab !== 'pricing') {
      rightNodes = [el('div', { class: 'rounded-xl border p-3 text-sm agy-qm-tone-err' }, detailState.error)];
    } else if (modalTab === 'history') {
      rightNodes = renderModalHistoryTab(detail, lang);
    } else if (modalTab === 'pricing') {
      rightNodes = renderModalPricingTab(lang);
    } else {
      rightNodes = renderModalOverviewTab(detail, lang);
    }

    const rightPane = el('div', { class: 'flex-1 min-w-0 overflow-y-auto p-5 flex flex-col gap-5', 'data-native-scrollbar': '' }, rightNodes);
    const middle = el('div', { class: 'flex flex-1 min-h-0 overflow-hidden' }, sidebar, rightPane);

    const isConfirmingClear = Boolean(modalEmail && confirmClearEmail === modalEmail);
    const footer = el('div', { class: 'px-6 py-3 border-t border-border flex items-center justify-between gap-4 shrink-0' },
      el('div', { class: 'text-sm text-muted-foreground truncate flex-1' },
        tr(lang, 'Số liệu tách biệt theo từng tài khoản và lưu cục bộ trong plugin_data.', 'Tracked separately per account and stored locally in plugin_data.')),
      el('div', { class: 'flex items-center gap-2 shrink-0' },
        modalEmail
          ? el('button', {
              type: 'button',
              class: isConfirmingClear ? `${C.btn} agy-qm-tone-err` : C.btnGhost || C.btn,
              disabled: busy,
              'data-agy-lite-qm-clear-account': modalEmail,
              onclick: () => handleClearAccount(modalEmail),
            }, isConfirmingClear
              ? tr(lang, 'Bấm lần nữa để xóa hết', 'Click again to clear')
              : tr(lang, 'Xóa lịch sử acc này', 'Clear account history'))
          : null,
        el('button', { type: 'button', class: C.btn, onclick: () => closeModal() }, tr(lang, 'Đóng', 'Close'))));

    modalDialog.replaceChildren(closeBtn, header, middle, footer);
  }

  // Launcher page rendered inside panel.js -> Công cụ -> Đo giá trị quota
  function render() {
    const lang = L();
    const s = typeof getSettings === 'function' ? getSettings() : { quotaMeter: true };
    if (s?.quotaMeter === false) {
      root.replaceChildren(
        mkSection(tr(lang, 'Đo giá trị quota', 'Quota Value Meter'), [
          mkRow(
            tr(lang, 'Tính năng Đo giá trị quota đang tắt', 'Quota Value Meter is disabled'),
            tr(lang, 'Bật tính năng này để tự động đo giá trị $ token theo giá công khai trên từng thanh quota 5 giờ & Tuần của mỗi tài khoản.', 'Enable this setting to automatically measure public-API USD value per 5h & weekly quota bar for each account.'),
            el('button', {
              type: 'button',
              class: C.btnPrimary,
              'data-agy-lite-qm-enable': true,
              onclick: () => onEnableQuotaMeter?.(),
            }, tr(lang, 'Bật Đo giá trị quota', 'Enable Quota Meter')),
          ),
        ]),
      );
      return root;
    }

    const topBar = el('div', { class: 'flex flex-wrap items-center justify-between gap-2' },
      el('span', { class: 'text-sm text-muted-foreground min-w-0 flex-1' }, tr(
        lang,
        'Tự động đo không cần chờ về 0% — tự chốt lượt khi cạn hạn mức, khi reset chu kỳ hoặc khi đổi tài khoản.',
        'Measures automatically without needing 0% — auto-saves runs on depletion, cycle reset, or account switch.',
      )),
      el('div', { class: 'flex items-center gap-1.5 shrink-0' },
        el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-qm-open-pricing': true,
          onclick: () => openModal(summaryState.data?.activeAccount || '', 'pricing'),
        }, tr(lang, 'Bảng giá công khai', 'Public pricing')),
        el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-qm-refresh': true,
          onclick: () => {
            try {
              const Ev = globalThis.CustomEvent;
              if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:quota-meter-refresh'));
            } catch { /* ignore */ }
            void load();
          },
        }, tr(lang, 'Làm mới', 'Refresh'))));

    const nodes = [topBar];
    if (summaryState.error) {
      nodes.push(el('div', { class: 'rounded-xl border p-3 text-sm agy-qm-tone-err' }, summaryState.error));
    }
    if (summaryState.status === 'loading' && !summaryState.data) {
      nodes.push(el('div', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Đang tải…', 'Loading…')));
      root.replaceChildren(...nodes);
      return root;
    }

    const data = summaryState.data || { activeAccount: null, accounts: [] };
    const accounts = data.accounts || [];
    const activeAcc = accounts.find((a) => a.isActive) || null;

    // Section 1: Active Live tracking
    if (activeAcc && activeAcc.liveBars?.length) {
      nodes.push(mkSection(tr(lang, 'Đang đo trực tiếp', 'Live tracking'), [
        el('div', { class: 'p-3 flex flex-col gap-2.5' },
          el('div', { class: 'flex items-center justify-between gap-2' },
            el('div', { class: 'flex items-center gap-1.5 min-w-0' },
              el('span', { class: 'font-medium text-foreground truncate' }, activeAcc.email),
              activeAcc.planName ? badge(activeAcc.planName) : null,
              badge(tr(lang, 'Đang đo tự động', 'Auto-measuring'), 'ok')),
            el('button', {
              type: 'button',
              class: C.btn,
              'data-agy-lite-qm-open': activeAcc.email,
              onclick: () => openModal(activeAcc.email, 'overview'),
            }, tr(lang, 'Xem chi tiết…', 'View details…'))),
          el('div', { class: 'agy-qm-grid' }, activeAcc.liveBars.map((b) => renderLiveBarCard(b, lang)))),
      ]));
    } else {
      nodes.push(mkSection(tr(lang, 'Đang đo trực tiếp', 'Live tracking'), [
        mkRow(
          activeAcc ? activeAcc.email : tr(lang, 'Chưa có phiên đang chạy', 'No active measurement session'),
          tr(lang, 'Hệ thống tự bắt đầu ghi nhận ngay khi bạn đăng nhập và gửi yêu cầu có tiêu hao quota.', 'Measurement starts automatically as soon as you sign in and send requests that consume quota.'),
          null,
        ),
      ]));
    }

    // Section 2: Per-account list
    const accRows = accounts.length
      ? accounts.map((acc) => {
          const titleNode = el('div', { class: 'flex items-center flex-wrap gap-1.5 min-w-0' },
            el('span', { class: 'font-medium text-foreground truncate' }, acc.email),
            acc.planName ? badge(acc.planName) : null,
            acc.isActive ? badge(tr(lang, 'Đang dùng', 'Active'), 'ok') : null,
            badge(`${acc.runCount} ${tr(lang, 'lượt', 'runs')}`));
          return el('div', { 'data-agy-lite-qm-account': acc.email },
            mkRow(
              titleNode,
              accountSummaryLine(acc, lang),
              el('button', {
                type: 'button',
                class: C.btn,
                'data-agy-lite-qm-open': acc.email,
                onclick: () => openModal(acc.email, 'overview'),
              }, tr(lang, 'Xem chi tiết…', 'View details…')),
            ));
        })
      : [mkRow(tr(lang, 'Chưa có tài khoản nào có dữ liệu đo.', 'No accounts have measurement data yet.'), '', null)];

    nodes.push(mkSection(tr(lang, 'Tài khoản đã đo', 'Measured accounts'), accRows));
    root.replaceChildren(...nodes);
    return root;
  }

  return {
    render,
    load,
    openModal,
    closeModal,
    isModalOpen: () => Boolean(modalBackdrop),
    unmount: () => {
      closeModal();
      removeStyle();
    },
    getRoot: () => root,
    getModal: () => modalBackdrop,
  };
}

// Native Antigravity-styled Import Launcher & Dedicated Fixed-Size 2-Pane Modal.
// - Opening the Import tab NEVER auto-scans: user explicitly picks ONE source at a time.
// - Each source opens its own fixed-size Settings-style modal (880x620) with strict single-source scan.
// - Uses only Antigravity's native classes, typography, spacing, and CSS variables.
import { el, svgEl, injectStyle } from '../core/dom.js';
import { tr, fmtDateTime } from '../core/i18n.js';

const fold = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

const CSS = `
.agy-imp-backdrop{position:fixed;inset:0;z-index:5100;display:flex;align-items:center;justify-content:center;padding:32px;background:rgba(0,0,0,.35);font-family:var(--font-sans,var(--agy-lite-font-family,inherit))}
.agy-imp-dialog{width:min(880px,calc(100vw - 64px));height:min(620px,calc(100vh - 64px));max-width:none;max-height:none}
.agy-imp-sidebar{width:200px;flex-shrink:0}
.agy-imp-check{width:15px;height:15px;margin:0;accent-color:var(--primary);cursor:pointer;flex-shrink:0}
.agy-imp-check:disabled{opacity:.45;cursor:not-allowed}
.agy-imp-select{height:28px;padding:0 8px;border-radius:8px;background:var(--muted);border:1px solid var(--border);color:var(--foreground);font-size:var(--text-sm,13px);outline:none;max-width:210px}
.agy-imp-tone-ok{background:rgba(34,197,94,0.14);color:#22c55e;border-color:rgba(34,197,94,0.3)}
.agy-imp-tone-warn{background:rgba(245,158,11,0.16);color:#f59e0b;border-color:rgba(245,158,11,0.32)}
.agy-imp-tone-err{background:rgba(239,68,68,0.14);color:var(--destructive,#e5534b);border-color:rgba(239,68,68,0.3)}
.agy-imp-group-hdr{padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:12px;background:transparent}
.agy-imp-conv-row{padding:8px 12px 8px 34px;display:flex;align-items:center;justify-content:space-between;gap:12px;cursor:pointer;transition:background-color 120ms ease}
.agy-imp-conv-row:hover{background:var(--secondary)}
`;

const FALLBACK_SEARCH_D = 'M781.69-136.92L530.46-388.16q-30,24.77-69,38.77t-80.69,14q-102.46,0-173.54-71.08T136.16-580t71.08-173.54t173.54-71.08t173.54,71.08T625.38-580q0,42.85-14.38,81.85t-38.38,67.85L823.84-179.08l-42.15,42.15ZM380.77-395.38q77.31,0 130.96-53.65T565.39-580T511.73-710.96T380.77-764.62T249.81-710.96T196.15-580t53.65,130.96t130.96,53.65Z';
const FALLBACK_CLOSE_D = 'M480-437.85L277.08-234.92q-8.31,8.31-20.88,8.5t-21.27-8.5T226.23-256t8.69-21.08L437.85-480L234.92-682.92q-8.31-8.31-8.5-20.88t8.5-21.27T256-733.77t21.08,8.69L480-522.15L682.92-725.08q8.31-8.31 20.88-8.5t21.27,8.5T733.77-704t-8.69,21.08L522.15-480L725.08-277.08q8.31,8.31 8.5,20.88t-8.5,21.27T704-226.23t-21.08-8.69L480-437.85Z';
const FALLBACK_CHEVRON_D = 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z';

function makeCheckbox({ checked = false, disabled = false, attrs = {}, onchange }) {
  const input = el('input', {
    type: 'checkbox',
    class: 'agy-imp-check',
    ...attrs,
    onchange: (e) => onchange?.(Boolean(e?.target?.checked ?? input.checked)),
  });
  input.checked = Boolean(checked);
  input.disabled = Boolean(disabled);
  if (checked) input.setAttribute('checked', '');
  if (disabled) input.setAttribute('disabled', '');
  return input;
}

function makeTextInput({ value = '', placeholder = '', cls = '', attrs = {}, oninput }) {
  const input = el('input', {
    type: 'text',
    placeholder,
    class: cls,
    ...attrs,
    oninput: (e) => oninput?.(String(e?.target?.value ?? input.value ?? '')),
  });
  input.value = String(value);
  return input;
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function readFileAsBase64(file) {
  if (typeof file?.arrayBuffer === 'function') {
    return arrayBufferToBase64(await file.arrayBuffer());
  }
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => {
        const res = String(fr.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      fr.onerror = () => reject(fr.error || new Error('READ_FAILED'));
      fr.readAsDataURL(file);
    });
  }
  throw new Error('FILE_READ_UNSUPPORTED');
}

export function createImportWizard({
  rpc,
  getLang,
  getSettings,
  onEnableImporter,
  getLocalProjects,
  C,
  INPUT_CLS,
  section: sectionProp,
  rowEl: rowElProp,
  searchIcon: searchIconProp,
  closeIcon: closeIconProp,
  chevronIcon: chevronIconProp,
}) {
  const L = () => (typeof getLang === 'function' ? getLang() : 'vi');
  const callRpc = (method, params, opts) => (typeof rpc?.call === 'function' ? rpc.call(method, params, opts) : rpc(method, params, opts));

  const removeStyle = typeof document !== 'undefined' && (document.head || document.documentElement)
    ? injectStyle('import-wizard', CSS)
    : () => {};

  const mkSearchIcon = () => (typeof searchIconProp === 'function'
    ? searchIconProp()
    : svgEl('svg', { width: 16, height: 16, class: 'absolute left-2 text-muted-foreground pointer-events-none', viewBox: '0 -960 960 960', fill: 'currentColor', 'aria-hidden': 'true' }, svgEl('path', { d: FALLBACK_SEARCH_D })));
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

  const badge = (text, tone = 'neutral') => {
    const toneCls = tone === 'ok' ? 'agy-imp-tone-ok' : tone === 'warn' ? 'agy-imp-tone-warn' : tone === 'err' ? 'agy-imp-tone-err' : '';
    const base = C.badge || 'text-[10px] font-semibold leading-none bg-secondary text-secondary-foreground px-1.5 py-0.5 rounded-full select-none border border-border whitespace-nowrap shrink-0';
    return el('span', { class: toneCls ? `${base} ${toneCls}` : base }, text);
  };

  // Persistent launcher root (lives inside panel.js's `import` page)
  const root = el('div', { 'data-agy-lite-import-wizard': true, class: 'flex flex-col gap-6' });

  // Launcher history state
  let historyState = { loaded: false, loading: false, entries: [], error: '' };

  // Dedicated modal state (100% isolated per chosen source)
  let modalBackdrop = null;
  let modalDialog = null;
  let activeSource = ''; // 'claude-code' | 'codex' | 'chatgpt' | 'deepseek-harness'
  let modalStage = 'loading'; // 'loading' | 'file-pick' | 'review' | 'report'
  let modalTab = 'conversations'; // 'conversations' | 'memories' | 'extras'
  let busy = false;
  let scanning = false;
  let errorMsg = '';

  // ChatGPT file state (used only when activeSource === 'chatgpt')
  let chatgptPath = '';
  let chatgptFileName = '';
  let chatgptBase64 = '';
  let chatgptFileSize = 0;
  let loadedChatGptFile = null;

  // Single-source scan & selection state
  let scanId = '';
  let plan = null;
  let treeFilter = 'all'; // 'all' | 'merge-existing' | 'create-project' | 'missing-folder'
  let searchQuery = '';
  let allowUpdate = false;
  let pluginName = 'imported-agent-setup';
  let expandedProjects = new Set();
  let groupPageLimits = new Map();

  let selProjectKeys = new Set();
  let selConvKeys = new Set();
  let selMemoryKeys = new Set();
  let selMcpNames = new Set();
  let wrapSseNames = new Set();
  let selSkillKeys = new Set();
  let selAgentNames = new Set();
  let selInstKeys = new Set();
  let projectOverrides = {};
  let report = null;

  // Persistent DOM nodes inside the modal so search typing never loses focus
  let treeListWrap = null;
  let applyBtnRef = null;
  let footerSummaryRef = null;
  let sidebarSummaryRef = null;

  const searchInput = makeTextInput({
    value: '',
    placeholder: 'Tìm dự án, hội thoại…',
    cls: C.search || INPUT_CLS,
    attrs: { 'data-agy-lite-import-search': true },
    oninput: (v) => {
      searchQuery = v;
      if (modalTab === 'conversations') renderGroupedTree();
      else renderModal();
    },
  });

  const chatgptPathInput = makeTextInput({
    value: '',
    placeholder: 'C:\\Users\\...\\chatgpt-export.zip',
    cls: INPUT_CLS,
    attrs: { 'data-agy-lite-import-chatgpt-path': true },
    oninput: (v) => { chatgptPath = v; },
  });

  const pluginNameInput = makeTextInput({
    value: pluginName,
    placeholder: 'imported-agent-setup',
    cls: INPUT_CLS,
    attrs: { 'data-agy-lite-import-plugin-name': true },
    oninput: (v) => { pluginName = v; },
  });

  const isConvNew = (c) => c.status === 'import' || c.status === 'new';
  const isConvSelectable = (c) => isConvNew(c) || (allowUpdate && c.status !== 'skip-empty');
  const actionRank = (a) => (a === 'merge-existing' ? 0 : a === 'create-project' ? 1 : a === 'standalone' ? 2 : 3);

  function sourceTitle(src, lang) {
    if (src === 'claude-code') return tr(lang, 'Nhập từ Claude Code', 'Import from Claude Code');
    if (src === 'codex') return tr(lang, 'Nhập từ ChatGPT / Codex', 'Import from ChatGPT / Codex');
    if (src === 'deepseek-harness') return tr(lang, 'Nhập từ DeepSeek Harness', 'Import from DeepSeek Harness');
    if (src === 'chatgpt') return tr(lang, 'Nhập từ ChatGPT Web Export', 'Import from ChatGPT Web Export');
    return tr(lang, 'Nhập dữ liệu', 'Import data');
  }

  function initSelectionFromPlan(p) {
    selProjectKeys = new Set();
    selConvKeys = new Set();
    selMemoryKeys = new Set();
    selMcpNames = new Set();
    wrapSseNames = new Set();
    selSkillKeys = new Set();
    selAgentNames = new Set();
    selInstKeys = new Set();
    projectOverrides = {};
    expandedProjects = new Set();
    groupPageLimits = new Map();
    allowUpdate = false;
    treeFilter = 'all';
    searchQuery = '';
    searchInput.value = '';
    modalTab = 'conversations';

    const projByKey = new Map((p?.projects || []).map((pr) => [pr.key, pr]));
    const convs = p?.conversations || [];
    for (const c of convs) {
      const parentProj = projByKey.get(c.projectKey);
      if (isConvNew(c) && parentProj?.action !== 'missing-folder') {
        selConvKeys.add(`${c.source}::${c.sourceSessionId}`);
      }
    }
    const activeProjs = (p?.projects || [])
      .filter((pr) => pr.conversationCount > 0 && pr.action !== 'missing-folder')
      .sort((a, b) => actionRank(a.action) - actionRank(b.action) || (b.conversationCount || 0) - (a.conversationCount || 0));

    let activeConvTotal = 0;
    for (const pr of activeProjs) {
      activeConvTotal += pr.conversationCount || 0;
      if (pr.action === 'create-project' || pr.action === 'merge-existing') {
        selProjectKeys.add(pr.key);
      }
    }
    const toExpand = activeConvTotal <= 40 ? activeProjs : activeProjs.slice(0, 3);
    for (const pr of toExpand) expandedProjects.add(pr.key);

    for (const mcp of p?.mcpServers || []) {
      if (mcp.status === 'import' || mcp.status === 'renamed') selMcpNames.add(mcp.name);
    }
    for (const s of p?.skills || []) {
      if (s.status === 'import') selSkillKeys.add(`${s.source}::${s.name}`);
    }
    for (const a of p?.agents || []) {
      selAgentNames.add(a.name);
    }
  }

  function countSelectedTotal() {
    return selProjectKeys.size + selConvKeys.size + selMemoryKeys.size
      + selMcpNames.size + selSkillKeys.size + selAgentNames.size + selInstKeys.size;
  }

  function selectionSummaryText(lang) {
    const parts = [];
    if (selConvKeys.size > 0) parts.push(`${selConvKeys.size} ${tr(lang, 'hội thoại', 'conversations')}`);
    if (selProjectKeys.size > 0) parts.push(`${selProjectKeys.size} ${tr(lang, 'dự án', 'projects')}`);
    const extraCount = selMemoryKeys.size + selMcpNames.size + selSkillKeys.size + selAgentNames.size + selInstKeys.size;
    if (extraCount > 0) parts.push(`${extraCount} ${tr(lang, 'mục khác', 'other items')}`);
    if (!parts.length) return tr(lang, 'Chưa chọn mục nào', 'Nothing selected');
    return `${tr(lang, 'Đã chọn', 'Selected')}: ${parts.join(' · ')}`;
  }

  function applyButtonLabel(lang) {
    if (busy) return tr(lang, 'Đang nhập…', 'Importing…');
    if (selConvKeys.size > 0) return tr(lang, `Nhập ${selConvKeys.size} hội thoại`, `Import ${selConvKeys.size} conversations`);
    const extraCount = selMemoryKeys.size + selMcpNames.size + selSkillKeys.size + selAgentNames.size + selInstKeys.size;
    if (extraCount > 0) return tr(lang, `Nhập ${extraCount} mục`, `Import ${extraCount} items`);
    return tr(lang, 'Nhập dữ liệu', 'Import');
  }

  function updateSelectionChrome() {
    const lang = L();
    const total = countSelectedTotal();
    if (applyBtnRef) {
      const disabled = busy || scanning || modalStage !== 'review' || total === 0;
      applyBtnRef.disabled = disabled;
      if (disabled) applyBtnRef.setAttribute('disabled', '');
      else applyBtnRef.removeAttribute('disabled');
      applyBtnRef.textContent = applyButtonLabel(lang);
    }
    if (footerSummaryRef) {
      footerSummaryRef.textContent = `${selectionSummaryText(lang)} · ${tr(lang, 'File nguồn không bị sửa', 'Source files stay untouched')}`;
    }
    if (sidebarSummaryRef) {
      sidebarSummaryRef.textContent = selectionSummaryText(lang);
    }
  }

  function allTargetProjects() {
    const map = new Map();
    for (const p of plan?.existingProjects || []) {
      if (p?.id) map.set(p.id, { id: p.id, name: p.name || p.id });
    }
    const local = typeof getLocalProjects === 'function' ? getLocalProjects() : [];
    for (const p of local || []) {
      if (p?.id && !map.has(p.id)) map.set(p.id, { id: p.id, name: p.name || p.id });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async function runSingleSourceScan(source, extraPayload = {}) {
    if (scanning || busy) return;
    scanning = true;
    errorMsg = '';
    modalStage = 'loading';
    renderModal();
    try {
      const payload = { sources: [source], ...extraPayload };
      const res = await callRpc('import.scan', payload, { timeoutMs: 60000 });
      if (!res?.ok || !res.plan) {
        errorMsg = res?.error || tr(L(), 'Không quét được dữ liệu.', 'Failed to scan source.');
        modalStage = source === 'chatgpt' ? 'file-pick' : 'review';
      } else {
        const srcEntry = (res.sources || []).find((s) => s.source === source);
        const srcErrs = srcEntry?.errors || [];
        if (srcErrs.length && !srcEntry?.available) {
          errorMsg = srcErrs.join(' · ');
          modalStage = source === 'chatgpt' ? 'file-pick' : 'review';
        } else {
          scanId = res.scanId;
          plan = res.plan;
          loadedChatGptFile = res.chatgptFile || null;
          initSelectionFromPlan(plan);
          if (srcErrs.length) errorMsg = srcErrs.join(' · ');
          modalStage = 'review';
        }
      }
    } catch (e) {
      errorMsg = e?.message || String(e);
      modalStage = source === 'chatgpt' ? 'file-pick' : 'review';
    } finally {
      scanning = false;
      renderModal();
    }
  }

  async function pickChatGptFileAndScan() {
    if (scanning || busy) return;
    try {
      const picked = await callRpc('import.pickFile', {});
      if (picked?.ok && picked.filePath) {
        chatgptPath = picked.filePath;
        chatgptPathInput.value = picked.filePath;
        chatgptBase64 = '';
        chatgptFileName = '';
        chatgptFileSize = 0;
        await runSingleSourceScan('chatgpt', { chatgptFilePath: picked.filePath });
      }
    } catch (err) {
      errorMsg = err?.message || String(err);
      renderModal();
    }
  }

  async function runApply() {
    if (busy || !scanId) return;
    busy = true;
    errorMsg = '';
    updateSelectionChrome();
    try {
      const selection = {
        projectKeys: [...selProjectKeys],
        conversationKeys: [...selConvKeys],
        memoryKeys: [...selMemoryKeys],
        mcpNames: [...selMcpNames],
        wrapLegacySseNames: [...wrapSseNames],
        skillNames: [...selSkillKeys],
        agentNames: [...selAgentNames],
        instructionNames: [...selInstKeys],
        projectOverrides: { ...projectOverrides },
        allowUpdate,
        pluginName: pluginName.trim() || 'imported-agent-setup',
      };
      const res = await callRpc('import.apply', { scanId, selection });
      if (!res?.ok) {
        errorMsg = res?.error || tr(L(), 'Nhập dữ liệu bị hủy hoặc lỗi.', 'Import cancelled or failed.');
      } else {
        report = res;
        modalStage = 'report';
        if (historyState.loaded) loadHistory();
      }
    } catch (e) {
      errorMsg = e?.message || String(e);
    } finally {
      busy = false;
      renderModal();
    }
  }

  async function loadHistory() {
    historyState = { ...historyState, loading: true, error: '' };
    render();
    try {
      const res = await callRpc('import.history', {});
      historyState = {
        loaded: true,
        loading: false,
        entries: Array.isArray(res?.entries) ? res.entries : [],
        error: '',
      };
    } catch (e) {
      historyState = { loaded: true, loading: false, entries: [], error: e?.message || String(e) };
    }
    render();
  }

  function closeModal() {
    if (!modalBackdrop) return false;
    modalBackdrop.remove?.();
    if (modalBackdrop.parentNode?.children) {
      const idx = modalBackdrop.parentNode.children.indexOf(modalBackdrop);
      if (idx >= 0) modalBackdrop.parentNode.children.splice(idx, 1);
      modalBackdrop.parentNode = null;
    }
    modalBackdrop = null;
    modalDialog = null;
    activeSource = '';
    scanning = false;
    busy = false;
    errorMsg = '';
    return true;
  }

  function openModal(source) {
    closeModal();
    activeSource = source;
    scanId = '';
    plan = null;
    report = null;
    errorMsg = '';
    loadedChatGptFile = null;
    chatgptPath = '';
    chatgptPathInput.value = '';
    chatgptBase64 = '';
    chatgptFileName = '';
    chatgptFileSize = 0;

    modalDialog = el('div', {
      class: 'agy-dialog agy-imp-dialog bg-background overflow-hidden flex flex-col relative settings-modal-container outline-none animate-modalScaleIn rounded-2xl shadow-2xl border border-border',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': sourceTitle(source, L()),
    });
    modalBackdrop = el('div', {
      class: 'agy-imp-backdrop settings-modal-backdrop',
      style: 'app-region: no-drag;',
      'data-agy-lite-import-modal': source,
      onclick: (ev) => { if (ev.target === modalBackdrop) closeModal(); },
    }, modalDialog);

    (document.body || document.documentElement).append(modalBackdrop);

    if (source === 'chatgpt') {
      modalStage = 'file-pick';
      renderModal();
    } else {
      runSingleSourceScan(source);
    }
  }

  function renderGroupedTree() {
    if (!treeListWrap || !plan) return;
    const lang = L();
    const q = fold(searchQuery.trim());
    const targets = allTargetProjects();

    const convsByProject = new Map();
    for (const c of plan.conversations || []) {
      const arr = convsByProject.get(c.projectKey) || [];
      arr.push(c);
      convsByProject.set(c.projectKey, arr);
    }

    const visibleGroups = [];
    for (const p of plan.projects || []) {
      const allProjConvs = convsByProject.get(p.key) || [];
      if (!allProjConvs.length) continue;
      if (treeFilter === 'merge-existing' && p.action !== 'merge-existing') continue;
      if (treeFilter === 'create-project' && p.action !== 'create-project') continue;
      if (treeFilter === 'missing-folder' && p.action !== 'missing-folder') continue;

      let matchedConvs = allProjConvs;
      if (q) {
        const projMatches = fold(p.name).includes(q) || fold(p.cwd).includes(q);
        if (!projMatches) {
          matchedConvs = allProjConvs.filter((c) => fold(c.title).includes(q));
          if (!matchedConvs.length) continue;
        }
      }
      visibleGroups.push({ project: p, allConvs: allProjConvs, visibleConvs: matchedConvs });
    }

    visibleGroups.sort((a, b) => (
      actionRank(a.project.action) - actionRank(b.project.action)
      || (b.allConvs.length - a.allConvs.length)
      || String(a.project.name || '').localeCompare(String(b.project.name || ''))
    ));

    if (!visibleGroups.length) {
      treeListWrap.replaceChildren(
        el('div', { class: 'agy-card bg-transparent rounded-xl border border-border p-5 text-sm text-muted-foreground text-center' },
          q
            ? tr(lang, 'Không tìm thấy dự án hay hội thoại nào khớp từ khóa.', 'No matching projects or conversations found.')
            : tr(lang, 'Không có hội thoại nào trong nguồn này.', 'No conversations found in this source.'),
        ),
      );
      return;
    }

    const cards = visibleGroups.map(({ project: p, allConvs, visibleConvs }) => {
      const selectableConvs = allConvs.filter(isConvSelectable);
      const selectedInGroup = allConvs.filter((c) => selConvKeys.has(`${c.source}::${c.sourceSessionId}`)).length;
      const isExpanded = Boolean(q) || expandedProjects.has(p.key);

      const masterCb = makeCheckbox({
        checked: selectedInGroup > 0 || selProjectKeys.has(p.key),
        disabled: selectableConvs.length === 0 && p.action !== 'create-project' && p.action !== 'merge-existing',
        attrs: { 'data-agy-lite-import-proj-cb': p.key },
        onchange: (on) => {
          if (on) {
            if (p.action === 'create-project' || p.action === 'merge-existing') selProjectKeys.add(p.key);
            for (const c of selectableConvs) selConvKeys.add(`${c.source}::${c.sourceSessionId}`);
          } else {
            selProjectKeys.delete(p.key);
            for (const c of allConvs) selConvKeys.delete(`${c.source}::${c.sourceSessionId}`);
          }
          renderGroupedTree();
          updateSelectionChrome();
        },
      });

      const actionBadge = p.action === 'create-project'
        ? badge(tr(lang, 'Tạo mới', 'New'), 'ok')
        : p.action === 'merge-existing'
          ? badge(tr(lang, 'Gộp sẵn', 'Merge'), 'neutral')
          : p.action === 'missing-folder'
            ? badge(tr(lang, 'Thư mục cũ', 'Missing dir'), 'warn')
            : badge('ChatGPT', 'neutral');

      let remapEl = null;
      if (p.action === 'missing-folder' || p.action === 'standalone') {
        const curVal = projectOverrides[p.key] || 'outside-of-project';
        const sel = el('select', {
          class: 'agy-imp-select',
          'data-agy-lite-import-remap': p.key,
          onchange: (e) => { projectOverrides[p.key] = e?.target?.value ?? sel.value; },
        },
        el('option', { value: 'outside-of-project' }, tr(lang, 'Ngoài dự án', 'Outside of project')),
        ...targets.map((t) => el('option', { value: t.id }, `${tr(lang, 'Vào:', 'Into:')} ${t.name}`)),
        );
        sel.value = curVal;
        remapEl = sel;
      }

      const hdr = el('div', { class: 'agy-imp-group-hdr' },
        el('div', { class: 'flex items-start gap-2.5 min-w-0 flex-1' },
          masterCb,
          el('div', {
            class: 'min-w-0 flex-1 cursor-pointer select-none',
            'data-agy-lite-import-group-toggle': p.key,
            onclick: () => {
              if (expandedProjects.has(p.key)) expandedProjects.delete(p.key);
              else expandedProjects.add(p.key);
              renderGroupedTree();
            },
          },
          el('div', { class: 'flex items-center gap-1.5 flex-wrap' },
            mkChevron(isExpanded),
            el('span', { class: 'font-medium text-foreground truncate' }, p.name || p.key),
            actionBadge,
            badge(`${selectedInGroup}/${allConvs.length}`, selectedInGroup > 0 ? 'ok' : 'neutral'),
          ),
          p.cwd ? el('div', { class: 'text-sm text-muted-foreground truncate mt-0.5' }, p.cwd) : null,
          ),
        ),
        remapEl,
      );

      let convBody = null;
      if (isExpanded) {
        const limit = groupPageLimits.get(p.key) || 25;
        const slice = visibleConvs.slice(0, limit);
        const rows = slice.map((c) => {
          const ck = `${c.source}::${c.sourceSessionId}`;
          const canSelect = isConvSelectable(c);
          const cb = makeCheckbox({
            checked: selConvKeys.has(ck),
            disabled: !canSelect,
            attrs: { 'data-agy-lite-import-conv-cb': ck },
            onchange: (on) => {
              if (on) {
                selConvKeys.add(ck);
                if (p.action === 'create-project' || p.action === 'merge-existing') selProjectKeys.add(p.key);
              } else {
                selConvKeys.delete(ck);
                const anyLeft = allConvs.some((x) => selConvKeys.has(`${x.source}::${x.sourceSessionId}`));
                if (!anyLeft) selProjectKeys.delete(p.key);
              }
              renderGroupedTree();
              updateSelectionChrome();
            },
          });
          const stBadge = isConvNew(c)
            ? badge(tr(lang, 'Mới', 'New'), 'ok')
            : c.status === 'skip-duplicate'
              ? badge(tr(lang, 'Đã nhập', 'Imported'), 'neutral')
              : c.status === 'update-available'
                ? badge(tr(lang, 'Cập nhật', 'Updated'), 'warn')
                : badge(tr(lang, 'Rỗng', 'Empty'), 'neutral');

          const when = fmtDateTime(c.updatedAtMs || c.createdAtMs);
          return el('label', { class: 'agy-imp-conv-row' },
            el('div', { class: 'flex items-center gap-2.5 min-w-0 flex-1' },
              cb,
              el('div', { class: 'min-w-0 flex-1' },
                el('div', { class: 'text-foreground truncate' }, c.title || c.sourceSessionId),
                el('div', { class: 'text-sm text-muted-foreground' },
                  when ? `${c.messageCount} ${tr(lang, 'tin nhắn', 'messages')} · ${when}` : `${c.messageCount} ${tr(lang, 'tin nhắn', 'messages')}`),
              ),
            ),
            stBadge,
          );
        });

        if (visibleConvs.length > limit) {
          rows.push(el('div', { class: 'py-2 px-3 flex justify-center' },
            el('button', {
              type: 'button',
              class: C.btnGhost,
              onclick: () => { groupPageLimits.set(p.key, limit + 25); renderGroupedTree(); },
            }, tr(lang, `Xem thêm (${visibleConvs.length - limit} còn lại)`, `Show more (${visibleConvs.length - limit} more)`)),
          ));
        }
        convBody = el('div', { class: 'border-t border-border divide-y divide-border' }, rows);
      }

      return el('div', {
        class: 'agy-card bg-transparent rounded-xl border border-border overflow-hidden',
        'data-agy-lite-import-group': p.key,
      }, hdr, convBody);
    });

    treeListWrap.replaceChildren(...cards);
  }

  function renderModalMemoriesTab(lang) {
    const out = [];
    const q = fold(searchQuery.trim());
    const projNameByKey = new Map((plan.projects || []).map((p) => [p.key, p.name || p.key]));
    const importableMemories = (plan.memories || []).filter((m) => m.status === 'import' && !m.exceedsLimit && (!q || fold(m.targetName || m.fileName).includes(q) || fold(projNameByKey.get(m.projectKey) || m.projectSlug).includes(q)));

    if (importableMemories.length) {
      out.push(el('div', { class: 'flex items-center justify-end gap-1.5' },
        el('button', {
          type: 'button',
          class: C.btnGhost,
          onclick: () => { for (const m of importableMemories) selMemoryKeys.add(`${m.projectSlug}::${m.fileName}`); renderModal(); },
        }, tr(lang, 'Chọn tất cả bộ nhớ', 'Select all memories')),
        el('button', {
          type: 'button',
          class: C.btnGhost,
          onclick: () => { selMemoryKeys.clear(); renderModal(); },
        }, tr(lang, 'Bỏ chọn', 'Clear')),
      ));
      out.push(mkSection(
        tr(lang, `Bộ nhớ dự án — tùy chọn (${importableMemories.length})`, `Project memories — optional (${importableMemories.length})`),
        importableMemories.slice(0, 60).map((m) => {
          const key = `${m.projectSlug}::${m.fileName}`;
          const pLabel = projNameByKey.get(m.projectKey) || m.projectSlug;
          return mkRow(
            el('div', { class: 'flex items-center gap-2 min-w-0' }, badge(pLabel), el('span', { class: 'truncate' }, m.targetName || m.fileName)),
            m.cwd ? `${m.cwd}\\.agents\\rules\\${m.targetName}` : '',
            makeCheckbox({
              checked: selMemoryKeys.has(key),
              onchange: (on) => { if (on) selMemoryKeys.add(key); else selMemoryKeys.delete(key); updateSelectionChrome(); },
            }),
          );
        }),
      ));
    }

    const instList = (plan.instructions || []).filter((inst) => !q || fold(inst.name).includes(q));
    if (instList.length) {
      out.push(mkSection(
        tr(lang, `Chỉ dẫn toàn cục — tùy chọn (${instList.length})`, `Global instructions — optional (${instList.length})`),
        instList.map((inst) => {
          const key = `${inst.source}::${inst.name}`;
          return mkRow(
            el('div', { class: 'flex items-center gap-2 min-w-0' },
              el('span', { class: 'truncate' }, inst.name),
              badge(`${Math.ceil((inst.sizeBytes || 0) / 1024)} KB`, inst.exceedsLimit ? 'err' : 'neutral')),
            inst.exceedsLimit ? tr(lang, 'Vượt quá giới hạn 24 KB của quy tắc toàn cục.', 'Exceeds the 24 KB rule size limit.') : (inst.sourcePath || ''),
            makeCheckbox({
              checked: selInstKeys.has(key),
              disabled: inst.exceedsLimit,
              onchange: (on) => { if (on) selInstKeys.add(key); else selInstKeys.delete(key); updateSelectionChrome(); },
            }),
          );
        }),
      ));
    }

    return out.length ? out : [el('div', { class: 'text-sm text-muted-foreground' }, tr(lang, 'Không có bộ nhớ hay chỉ dẫn nào.', 'No memories or instructions found.'))];
  }

  function renderModalExtrasTab(lang) {
    const out = [];
    const q = fold(searchQuery.trim());

    const mcps = (plan.mcpServers || []).filter((m) => !q || fold(m.name).includes(q));
    if (mcps.length) {
      out.push(mkSection(
        `MCP Servers (${mcps.length})`,
        mcps.map((m) => {
          const disabled = m.status === 'skip-identical';
          const pv = m.preview || {};
          const envKeys = Array.isArray(pv.envKeys) ? pv.envKeys : (pv.env && typeof pv.env === 'object' ? Object.keys(pv.env) : []);
          const varNames = Array.isArray(pv.variables) ? pv.variables.map((v) => (typeof v === 'string' ? v : v?.name)).filter(Boolean) : [];
          const details = [];
          if (pv.command) details.push(`cmd: ${pv.command}`);
          if (pv.url) details.push(`url: ${pv.url}`);
          if (envKeys.length) details.push(`env: ${envKeys.join(', ')}`);
          if (varNames.length) details.push(`vars: ${varNames.join(', ')}`);
          const hasLegacySse = (m.warnings || []).some((w) => w.code === 'legacy-sse');

          const descNode = el('div', { class: 'flex flex-col gap-1' },
            details.length ? el('span', {}, details.join(' · ')) : null,
            hasLegacySse
              ? el('label', { class: 'inline-flex items-center gap-1.5 cursor-pointer' },
                makeCheckbox({
                  checked: wrapSseNames.has(m.name),
                  onchange: (on) => { if (on) wrapSseNames.add(m.name); else wrapSseNames.delete(m.name); },
                }),
                tr(lang, 'Bọc bằng npx mcp-remote (SSE cũ)', 'Wrap with npx mcp-remote (legacy SSE)'),
              )
              : null,
          );

          return mkRow(
            el('div', { class: 'flex items-center gap-2 min-w-0' },
              el('span', { class: 'truncate font-medium' }, m.name),
              disabled ? badge(tr(lang, 'Đã giống hệt', 'Identical')) : badge(tr(lang, 'Nhập', 'Import'), 'ok')),
            descNode,
            makeCheckbox({
              checked: selMcpNames.has(m.name),
              disabled,
              attrs: { 'data-agy-lite-import-mcp-cb': m.name },
              onchange: (on) => { if (on) selMcpNames.add(m.name); else selMcpNames.delete(m.name); updateSelectionChrome(); },
            }),
          );
        }),
      ));
    }

    const importableSkills = (plan.skills || []).filter((s) => s.status === 'import' && (!q || fold(s.name).includes(q)));
    const skippedSkillsCount = (plan.skills || []).filter((s) => s.status !== 'import').length;
    if (importableSkills.length || skippedSkillsCount > 0) {
      const skillRows = importableSkills.map((s) => {
        const key = `${s.source}::${s.name}`;
        return mkRow(
          el('div', { class: 'flex items-center gap-2' }, el('span', {}, s.name), badge(tr(lang, 'Mới', 'New'), 'ok')),
          s.description || '',
          makeCheckbox({
            checked: selSkillKeys.has(key),
            onchange: (on) => { if (on) selSkillKeys.add(key); else selSkillKeys.delete(key); updateSelectionChrome(); },
          }),
        );
      });
      if (skippedSkillsCount > 0) {
        skillRows.push(mkRow(
          tr(lang, `Đã bỏ qua ${skippedSkillsCount} kỹ năng đã cài sẵn trong Antigravity`, `Skipped ${skippedSkillsCount} already-installed skills`),
          '',
          null,
        ));
      }
      out.push(mkSection(tr(lang, `Kỹ năng & lệnh (${importableSkills.length})`, `Skills & commands (${importableSkills.length})`), skillRows));
    }

    const agents = (plan.agents || []).filter((a) => !q || fold(a.name).includes(q));
    if (agents.length) {
      out.push(mkSection(
        `Subagents (${agents.length})`,
        agents.map((a) => mkRow(
          a.name,
          a.description || '',
          makeCheckbox({
            checked: selAgentNames.has(a.name),
            onchange: (on) => { if (on) selAgentNames.add(a.name); else selAgentNames.delete(a.name); updateSelectionChrome(); },
          }),
        )),
      ));
    }

    out.push(mkSection(
      tr(lang, 'Plugin đóng gói (dễ gỡ trong Plugins Manager)', 'Reversible plugin bundle'),
      [mkRow(
        tr(lang, 'Tên plugin', 'Plugin name'),
        tr(lang, 'Mọi MCP, kỹ năng, subagent và chỉ dẫn sẽ được lưu trong 1 plugin độc lập.', 'All imported MCP, skills, subagents, and instructions are packaged into one plugin.'),
        el('div', { style: 'width:220px' }, pluginNameInput),
      )],
    ));

    return out;
  }

  function renderModal() {
    if (!modalDialog) return;
    const lang = L();

    // Subtitle in fixed header
    let subtitle = '';
    if (modalStage === 'loading') subtitle = tr(lang, 'Đang quét dữ liệu nguồn…', 'Scanning source data…');
    else if (modalStage === 'file-pick') subtitle = tr(lang, 'Chọn file xuất dữ liệu (.zip hoặc conversations.json)', 'Choose an export file (.zip or conversations.json)');
    else if (modalStage === 'report') subtitle = tr(lang, 'Hoàn tất nhập dữ liệu', 'Import complete');
    else if (plan) {
      const pCount = (plan.projects || []).filter((p) => p.conversationCount > 0).length;
      const cCount = (plan.conversations || []).length;
      subtitle = loadedChatGptFile?.fileName
        ? `${loadedChatGptFile.fileName} · ${cCount} ${tr(lang, 'hội thoại', 'conversations')}`
        : `${pCount} ${tr(lang, 'dự án', 'projects')} · ${cCount} ${tr(lang, 'hội thoại', 'conversations')}`;
    }

    const headerActionBtn = modalStage === 'review'
      ? (activeSource === 'chatgpt'
        ? el('button', { type: 'button', class: C.btnGhost, onclick: () => { modalStage = 'file-pick'; renderModal(); } }, tr(lang, 'Đổi file', 'Change file'))
        : el('button', { type: 'button', class: C.btnGhost, 'data-agy-lite-import-scan': true, onclick: () => runSingleSourceScan(activeSource) }, tr(lang, 'Quét lại', 'Rescan')))
      : null;

    const header = el('div', { class: 'px-6 py-4 border-b border-border flex items-center justify-between gap-4 shrink-0 pr-12' },
      el('div', { class: 'min-w-0 flex-1 flex flex-col gap-0.5' },
        el('h2', { class: 'text-xl m-0 font-medium text-foreground truncate' }, sourceTitle(activeSource, lang)),
        subtitle ? el('div', { class: 'text-sm text-muted-foreground truncate' }, subtitle) : null,
      ),
      headerActionBtn,
    );

    const closeBtn = el('button', {
      type: 'button',
      class: C.close,
      'aria-label': tr(lang, 'Đóng', 'Close'),
      'data-agy-lite-import-modal-close': true,
      onclick: () => closeModal(),
    }, mkCloseIcon());

    const errBanner = errorMsg
      ? el('div', { class: 'mx-6 mt-3 px-3 py-2 rounded-lg border text-sm agy-imp-tone-err', 'data-agy-lite-import-error': true }, errorMsg)
      : null;

    let middle = null;

    if (modalStage === 'loading') {
      middle = el('div', { class: 'flex-1 min-h-0 flex items-center justify-center p-8 text-sm text-muted-foreground' },
        tr(lang, `Đang đọc dữ liệu từ ${sourceTitle(activeSource, lang).replace(/^Nhập từ /i, '')}…`, `Reading data…`),
      );
    } else if (modalStage === 'file-pick') {
      middle = el('div', { class: 'flex-1 min-h-0 overflow-y-auto p-6 flex flex-col gap-5', 'data-native-scrollbar': '' },
        mkSection(tr(lang, 'Chọn file ChatGPT Web Export', 'Choose ChatGPT Web Export file'), [
          mkRow(
            tr(lang, 'Chọn file trên máy', 'Choose local file'),
            tr(lang, 'Hỗ trợ gói .zip (kể cả gói nhiều file conversations-000.json) hoặc conversations.json, tối đa 50 MB.', 'Supports .zip archives (including sharded exports) or conversations.json up to 50 MB.'),
            el('button', {
              type: 'button',
              class: C.btnPrimary,
              'data-agy-lite-import-browse': true,
              onclick: () => pickChatGptFileAndScan(),
            }, tr(lang, 'Chọn file (.zip / .json)…', 'Browse (.zip / .json)…')),
          ),
          mkRow(
            tr(lang, 'Dán đường dẫn file', 'Paste local path'),
            tr(lang, 'Nhập đường dẫn tuyệt đối rồi bấm Quét file.', 'Enter an absolute path and click Scan file.'),
            el('div', { class: 'flex items-center gap-2', style: 'width:320px' },
              el('div', { class: 'flex-1 min-w-0' }, chatgptPathInput),
              el('button', {
                type: 'button',
                class: C.btn,
                'data-agy-lite-import-scan-chatgpt': true,
                onclick: () => {
                  if (!chatgptPath.trim()) {
                    errorMsg = tr(lang, 'Hãy chọn hoặc nhập đường dẫn file trước.', 'Please pick or enter a file path first.');
                    renderModal();
                    return;
                  }
                  runSingleSourceScan('chatgpt', { chatgptFilePath: chatgptPath.trim() });
                },
              }, tr(lang, 'Quét file', 'Scan file')),
            ),
          ),
          mkRow(
            tr(lang, 'Tải nhanh file nhỏ (< 300 KB)', 'Quick upload (< 300 KB)'),
            tr(lang, 'Chỉ dùng cho file .json nhỏ; file lớn hãy dùng nút Chọn file ở trên.', 'For small .json files only; use Browse above for larger exports.'),
            el('input', {
              type: 'file',
              accept: '.json,.zip',
              'data-agy-lite-import-file': true,
              class: 'text-sm text-muted-foreground',
              onchange: async (e) => {
                const f = e?.target?.files?.[0];
                if (!f) return;
                if ((f.size || 0) > 300 * 1024) {
                  errorMsg = tr(lang, 'File lớn hơn 300 KB — hãy dùng nút "Chọn file (.zip / .json)…" ở trên.', 'File exceeds 300 KB — please use the "Browse (.zip / .json)…" button above.');
                  renderModal();
                  return;
                }
                try {
                  chatgptFileName = f.name || 'conversations.json';
                  chatgptFileSize = f.size || 0;
                  chatgptBase64 = await readFileAsBase64(f);
                  await runSingleSourceScan('chatgpt', { chatgptBase64, chatgptFileName });
                } catch (err) {
                  errorMsg = err?.message || String(err);
                  renderModal();
                }
              },
            }),
          ),
        ]),
        el('div', { class: 'text-sm text-muted-foreground' }, tr(
          lang,
          'Cách lấy file: mở chatgpt.com → Settings → Data controls → Export data, tải gói .zip từ email của OpenAI.',
          'How to export: open chatgpt.com → Settings → Data controls → Export data, then download the .zip from OpenAI.',
        )),
      );
    } else if (modalStage === 'report' && report) {
      const pl = report.plugin || {};
      const rows = [
        mkRow(tr(lang, 'Hội thoại đã nhập', 'Conversations imported'), '', el('span', { class: 'font-medium text-foreground' }, String(report.conversationsImported || 0))),
        mkRow(tr(lang, 'Dự án tạo mới', 'Projects created'), '', el('span', { class: 'text-secondary-foreground' }, String(report.projectsCreated || 0))),
        mkRow(tr(lang, 'Dự án gộp sẵn', 'Projects merged'), '', el('span', { class: 'text-secondary-foreground' }, String(report.projectsMerged || 0))),
        mkRow(tr(lang, 'Bộ nhớ đã ghi', 'Memories written'), '', el('span', { class: 'text-secondary-foreground' }, String(report.memoriesWritten || 0))),
      ];
      const reportNodes = [
        el('div', { class: 'rounded-xl border p-3.5 text-sm agy-imp-tone-ok' },
          el('div', { class: 'font-medium' }, tr(lang, 'Hoàn tất nhập dữ liệu!', 'Import complete!')),
          el('div', { class: 'mt-1 text-foreground' }, tr(
            lang,
            'Hãy mở lại Antigravity để danh sách dự án, hội thoại gốc và plugin mới xuất hiện đầy đủ.',
            'Please reopen Antigravity so newly imported projects, native conversations, and plugins appear.',
          )),
        ),
        mkSection(tr(lang, 'Kết quả', 'Summary'), rows),
      ];
      if ((pl.requiredVariables || []).length) {
        reportNodes.push(el('div', { class: 'rounded-xl border p-3.5 text-sm agy-imp-tone-warn' },
          el('div', { class: 'font-medium' }, tr(lang, 'Cần điền biến môi trường MCP trước khi bật plugin', 'MCP variables required before enabling plugin')),
          el('div', { class: 'mt-1 text-foreground' }, tr(
            lang,
            `Plugin "${pl.name}" đang tạm tắt. Mở Plugins Manager và điền: ${pl.requiredVariables.join(', ')}.`,
            `Plugin "${pl.name}" starts disabled. Open Plugins Manager and fill in: ${pl.requiredVariables.join(', ')}.`,
          )),
        ));
      }
      if (pl.written) {
        reportNodes.push(mkSection(tr(lang, `Plugin đã tạo: ${pl.name}`, `Plugin created: ${pl.name}`), [
          mkRow(pl.dir, `MCP: ${pl.mcpWritten || 0} · Skills: ${pl.skillsWritten || 0} · Agents: ${pl.agentsWritten || 0} · Rules: ${pl.rulesWritten || 0}`, badge(pl.enabled ? tr(lang, 'Đã bật', 'Enabled') : tr(lang, 'Tạm tắt', 'Disabled'), pl.enabled ? 'ok' : 'warn')),
        ]));
      }
      if ((report.errors || []).length) {
        reportNodes.push(mkSection(tr(lang, `Lỗi (${report.errors.length})`, `Errors (${report.errors.length})`),
          report.errors.map((e) => mkRow(`[${e.kind}] ${e.name || e.title || e.key || ''}`, e.error, null))));
      }
      middle = el('div', { class: 'flex-1 min-h-0 overflow-y-auto p-6 flex flex-col gap-5', 'data-native-scrollbar': '' }, reportNodes);
    } else if (modalStage === 'review' && plan) {
      const convTotal = (plan.conversations || []).length;
      const memTotal = (plan.memories || []).filter((m) => m.status === 'import' && !m.exceedsLimit).length + (plan.instructions || []).length;
      const extraTotal = (plan.mcpServers || []).length + (plan.skills || []).length + (plan.agents || []).length;

      const tabs = [
        ['conversations', tr(lang, 'Hội thoại', 'Conversations'), convTotal],
        ...(memTotal > 0 ? [['memories', tr(lang, 'Bộ nhớ & Chỉ dẫn', 'Memories & Rules'), memTotal]] : []),
        ...(extraTotal > 0 ? [['extras', tr(lang, 'MCP & Kỹ năng', 'MCP & Skills'), extraTotal]] : []),
      ];
      if (!tabs.some(([id]) => id === modalTab)) modalTab = 'conversations';

      searchInput.setAttribute('placeholder', tr(lang, 'Tìm kiếm…', 'Search…'));
      sidebarSummaryRef = el('div', { class: 'text-sm text-muted-foreground' }, selectionSummaryText(lang));
      const allowUpdateCb = makeCheckbox({
        checked: allowUpdate,
        attrs: { 'data-agy-lite-import-allow-update': true },
        onchange: (on) => {
          allowUpdate = on;
          if (modalTab === 'conversations') renderGroupedTree();
        },
      });

      const sidebar = el('div', { class: 'agy-imp-sidebar h-full flex flex-col bg-sidebar border-r border-border' },
        el('div', { class: 'p-2.5' }, el('div', { class: C.searchWrap }, mkSearchIcon(), searchInput)),
        el('div', { class: 'flex-1 flex flex-col gap-0.5 overflow-y-auto py-1', 'data-native-scrollbar': '' },
          tabs.map(([id, lbl, cnt]) => {
            const sel = id === modalTab;
            return el('div', { class: 'relative group/nav-item mx-2' },
              el('button', {
                type: 'button',
                'data-agy-lite-import-tab': id,
                'aria-current': sel ? 'page' : null,
                class: sel ? C.navSel : C.navUns,
                onclick: () => { modalTab = id; searchQuery = ''; searchInput.value = ''; renderModal(); },
              },
              el('span', { class: sel ? C.navSelSpan : C.navUnsSpan }, lbl),
              el('span', { class: 'text-sm text-muted-foreground shrink-0' }, String(cnt)),
              ),
            );
          }),
        ),
        el('div', { class: 'border-t border-border p-3 flex flex-col gap-2' },
          sidebarSummaryRef,
          el('label', { class: 'flex items-center gap-2 text-sm text-muted-foreground cursor-pointer' },
            allowUpdateCb,
            tr(lang, 'Nhập lại mục đã có', 'Allow duplicates'),
          ),
        ),
      );

      let rightNodes = [];
      if (modalTab === 'conversations') {
        const activeProjs = (plan.projects || []).filter((p) => p.conversationCount > 0);
        const hasMissing = activeProjs.some((p) => p.action === 'missing-folder');
        const allExpanded = activeProjs.length > 0 && activeProjs.every((p) => expandedProjects.has(p.key));
        const filters = [
          ['all', tr(lang, 'Tất cả', 'All')],
          ['merge-existing', tr(lang, 'Gộp sẵn', 'Merge')],
          ['create-project', tr(lang, 'Tạo mới', 'New')],
          ...(hasMissing ? [['missing-folder', tr(lang, 'Thư mục cũ', 'Old dirs')]] : []),
        ];
        treeListWrap = el('div', { class: 'flex flex-col gap-3' });
        renderGroupedTree();

        rightNodes = [
          el('div', { class: 'flex flex-wrap items-center justify-between gap-2' },
            el('div', { class: C.segWrap },
              ...filters.map(([f, lbl]) => el('button', {
                type: 'button',
                class: treeFilter === f ? C.segActive : C.segIdle,
                onclick: () => { treeFilter = f; renderModal(); },
              }, lbl)),
            ),
            el('div', { class: 'flex items-center gap-1' },
              el('button', {
                type: 'button',
                class: C.btnGhost,
                onclick: () => {
                  for (const p of plan.projects || []) {
                    if ((p.action === 'create-project' || p.action === 'merge-existing') && p.conversationCount > 0) selProjectKeys.add(p.key);
                  }
                  for (const c of plan.conversations || []) {
                    if (isConvNew(c)) selConvKeys.add(`${c.source}::${c.sourceSessionId}`);
                  }
                  renderGroupedTree();
                  updateSelectionChrome();
                },
              }, tr(lang, 'Chọn mới', 'Select new')),
              el('button', {
                type: 'button',
                class: C.btnGhost,
                onclick: () => {
                  selProjectKeys.clear();
                  selConvKeys.clear();
                  renderGroupedTree();
                  updateSelectionChrome();
                },
              }, tr(lang, 'Bỏ chọn', 'Clear')),
              el('button', {
                type: 'button',
                class: C.btnGhost,
                onclick: () => {
                  if (allExpanded) expandedProjects.clear();
                  else for (const p of activeProjs) expandedProjects.add(p.key);
                  renderGroupedTree();
                },
              }, allExpanded ? tr(lang, 'Thu gọn', 'Collapse') : tr(lang, 'Mở rộng', 'Expand')),
            ),
          ),
          treeListWrap,
        ];
      } else if (modalTab === 'memories') {
        rightNodes = renderModalMemoriesTab(lang);
      } else if (modalTab === 'extras') {
        rightNodes = renderModalExtrasTab(lang);
      }

      const rightPane = el('div', { class: 'flex-1 min-w-0 overflow-y-auto p-5 flex flex-col gap-4', 'data-native-scrollbar': '' }, rightNodes);
      middle = el('div', { class: 'flex flex-1 min-h-0 overflow-hidden' }, sidebar, rightPane);
    }

    // Fixed bottom footer
    footerSummaryRef = el('div', { class: 'text-sm text-muted-foreground truncate flex-1' },
      modalStage === 'review'
        ? `${selectionSummaryText(lang)} · ${tr(lang, 'File nguồn không bị sửa', 'Source files stay untouched')}`
        : tr(lang, 'Chỉ đọc dữ liệu nguồn — không sửa hay xóa file gốc.', 'Read-only on source files — originals are never modified.'),
    );

    const footerRight = [
      el('button', { type: 'button', class: C.btn, onclick: () => closeModal() }, modalStage === 'report' ? tr(lang, 'Xong', 'Done') : tr(lang, 'Đóng', 'Close')),
    ];
    if (modalStage === 'review') {
      applyBtnRef = el('button', {
        type: 'button',
        class: C.btnPrimary,
        'data-agy-lite-import-apply': true,
        onclick: () => runApply(),
      }, applyButtonLabel(lang));
      footerRight.push(applyBtnRef);
    } else {
      applyBtnRef = null;
    }

    const footer = el('div', { class: 'px-6 py-3 border-t border-border flex items-center justify-between gap-4 shrink-0' },
      footerSummaryRef,
      el('div', { class: 'flex items-center gap-2 shrink-0' }, footerRight),
    );

    modalDialog.replaceChildren(
      closeBtn,
      header,
      ...(errBanner ? [errBanner] : []),
      ...(middle ? [middle] : [el('div', { class: 'flex-1 min-h-0 flex items-center justify-center p-8 text-sm text-muted-foreground' }, tr(lang, 'Không có dữ liệu.', 'No data.'))]),
      footer,
    );
    updateSelectionChrome();
  }

  // Launcher page rendered inside panel.js -> Tools -> Import (ZERO auto-scan!)
  function render() {
    const lang = L();
    const s = typeof getSettings === 'function' ? getSettings() : { importer: true };
    if (s?.importer === false) {
      root.replaceChildren(
        mkSection(tr(lang, 'Nhập dữ liệu', 'Data importer'), [
          mkRow(
            tr(lang, 'Tính năng Nhập dữ liệu đang tắt', 'Data importer is disabled'),
            tr(lang, 'Bật tính năng này để nhập dự án và hội thoại từ Claude Code, ứng dụng ChatGPT / Codex, DeepSeek Harness và ChatGPT Web Export.', 'Enable this setting to import projects and conversations from Claude Code, ChatGPT / Codex App, DeepSeek Harness, and ChatGPT Web Export.'),
            el('button', {
              type: 'button',
              class: C.btnPrimary,
              'data-agy-lite-import-enable': true,
              onclick: () => onEnableImporter?.(),
            }, tr(lang, 'Bật Nhập dữ liệu', 'Enable Importer')),
          ),
        ]),
      );
      return root;
    }

    const sourcesSection = mkSection(tr(lang, 'Chọn nguồn để nhập', 'Choose a source to import'), [
      mkRow(
        'Claude Code',
        tr(lang, 'Dự án, hội thoại, bộ nhớ dự án, MCP và kỹ năng từ ~/.claude.', 'Projects, conversations, project memories, MCP servers, and skills from ~/.claude.'),
        el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-import-launch': 'claude-code',
          onclick: () => openModal('claude-code'),
        }, tr(lang, 'Mở trình nhập…', 'Open importer…')),
        { id: 'imp-src-claude' },
      ),
      mkRow(
        tr(lang, 'ChatGPT / Codex (ứng dụng Windows)', 'ChatGPT / Codex (Desktop App)'),
        tr(lang, 'Hội thoại tương tác, MCP và kỹ năng từ ứng dụng ChatGPT / Codex (~/.codex).', 'Interactive conversations, MCP servers, and skills from the ChatGPT / Codex app (~/.codex).'),
        el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-import-launch': 'codex',
          onclick: () => openModal('codex'),
        }, tr(lang, 'Mở trình nhập…', 'Open importer…')),
        { id: 'imp-src-codex' },
      ),
      mkRow(
        'DeepSeek Harness (dsh)',
        tr(lang, 'Dự án, hội thoại, MCP và kỹ năng từ DeepSeek Harness (~/.dsh).', 'Projects, conversations, MCP servers, and skills from DeepSeek Harness (~/.dsh).'),
        el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-import-launch': 'deepseek-harness',
          onclick: () => openModal('deepseek-harness'),
        }, tr(lang, 'Mở trình nhập…', 'Open importer…')),
        { id: 'imp-src-dsh' },
      ),
      mkRow(
        'ChatGPT Web Export (.zip / .json)',
        tr(lang, 'Nhập từ file xuất dữ liệu tải về tại chatgpt.com (tối đa 50 MB).', 'Import from a data export downloaded at chatgpt.com (up to 50 MB).'),
        el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-import-launch': 'chatgpt',
          onclick: () => openModal('chatgpt'),
        }, tr(lang, 'Chọn file & nhập…', 'Choose file…')),
        { id: 'imp-src-chatgpt' },
      ),
    ]);

    const histRows = [
      mkRow(
        tr(lang, 'Hội thoại đã nhập', 'Imported conversations'),
        historyState.loaded
          ? (historyState.error
            ? `${tr(lang, 'Lỗi', 'Error')}: ${historyState.error}`
            : tr(lang, `Đã lưu ${historyState.entries.length} mục trong sổ theo dõi chống trùng lặp.`, `${historyState.entries.length} entries recorded in the anti-duplicate ledger.`))
          : tr(lang, 'Xem danh sách các hội thoại đã nhập trước đây.', 'View conversations imported in previous runs.'),
        el('button', {
          type: 'button',
          class: C.btn,
          'data-agy-lite-import-history-btn': true,
          disabled: historyState.loading,
          onclick: () => loadHistory(),
        }, historyState.loading
          ? tr(lang, 'Đang tải…', 'Loading…')
          : (historyState.loaded ? tr(lang, 'Làm mới', 'Refresh') : tr(lang, 'Xem lịch sử', 'View history'))),
        { id: 'imp-hist-hdr' },
      ),
    ];

    if (historyState.loaded && !historyState.error && historyState.entries.length) {
      const recent = [...historyState.entries].reverse().slice(0, 30);
      for (const e of recent) {
        histRows.push(mkRow(
          e.title || e.sourceSessionId,
          `${e.source} · ${e.messageCount || 0} ${tr(lang, 'tin nhắn', 'messages')}${e.importedAt ? ` · ${fmtDateTime(e.importedAt)}` : ''}`,
          badge(e.targetProjectId === 'outside-of-project' ? tr(lang, 'Ngoài dự án', 'Outside') : tr(lang, 'Trong dự án', 'In project')),
        ));
      }
    }

    const historySection = mkSection(tr(lang, 'Lịch sử nhập', 'Import history'), histRows);

    root.replaceChildren(sourcesSection, historySection);
    return root;
  }

  return {
    render,
    openModal,
    closeModal,
    unmount: () => {
      closeModal();
      removeStyle();
    },
    getRoot: () => root,
    getModal: () => modalBackdrop,
    reset: () => {
      closeModal();
      historyState = { loaded: false, loading: false, entries: [], error: '' };
    },
  };
}

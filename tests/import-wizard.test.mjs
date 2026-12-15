import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImportWizard } from '../renderer/features/import-wizard.js';

function fakeNode(tag) {
  return {
    nodeType: 1, tag, attrs: {}, children: [], parentNode: null, style: {}, className: '', listeners: {}, value: '', checked: false, disabled: false,
    get textContent() { return this._t ?? this.children.map((c) => (c.nodeType === 3 ? c.t : c.textContent)).join(''); },
    set textContent(v) { this._t = v; },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'disabled') this.disabled = true;
      if (k === 'checked') this.checked = true;
    },
    getAttribute(k) { return this.attrs[k] ?? null; },
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'disabled') this.disabled = false;
      if (k === 'checked') this.checked = false;
    },
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    },
    addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
    click() { for (const f of [...(this.listeners.click ?? [])]) f({ target: this }); },
    trigger(type, ev = {}) { for (const f of [...(this.listeners[type] ?? [])]) f({ target: this, ...ev }); },
    append(...c) {
      for (const x of c) {
        if (x.nodeType === 3) { this.children.push(x); continue; }
        if (x.parentNode) {
          const idx = x.parentNode.children.indexOf(x);
          if (idx >= 0) x.parentNode.children.splice(idx, 1);
        }
        x.parentNode = this;
        this.children.push(x);
      }
    },
    replaceChildren(...c) {
      for (const x of this.children) if (x.nodeType === 1) x.parentNode = null;
      this.children = [];
      this.append(...c);
    },
  };
}

function installFakeDom() {
  const prevDoc = globalThis.document;
  const body = fakeNode('body');
  const head = fakeNode('head');
  globalThis.document = {
    body,
    head,
    documentElement: body,
    getElementById: (id) => find(head, 'id', id),
    createElement: fakeNode,
    createElementNS: (_ns, t) => fakeNode(t),
    createTextNode: (t) => ({ nodeType: 3, t: String(t) }),
  };
  return { body, restore: () => { globalThis.document = prevDoc; } };
}

function find(root, attr, val = null) {
  const stack = [root];
  while (stack.length) {
    const n = stack.shift();
    if (!n || n.nodeType !== 1) continue;
    if (attr in n.attrs && (val === null || n.attrs[attr] === val)) return n;
    stack.push(...(n.children || []));
  }
  return null;
}

const MOCK_C = {
  btn: 'btn',
  btnPrimary: 'btn-p',
  btnGhost: 'btn-g',
  close: 'cls',
  badge: 'bdg',
  row: 'row',
  searchWrap: 'srchw',
  search: 'srch',
  navSel: 'nsel',
  navSelSpan: 'nsel-s',
  navUns: 'nuns',
  navUnsSpan: 'nuns-s',
  segWrap: 'sw',
  segActive: 'sa',
  segIdle: 'si',
};

test('import-wizard launcher does NOT auto-scan; each source opens isolated 2-pane modal with persistent search, remap, and apply', async () => {
  const { body, restore } = installFakeDom();
  try {
    const rpcCalls = [];
    const mockPlan = {
      summary: {
        projects: { total: 2, createNew: 1, mergeExisting: 0, missingFolder: 1, standalone: 0 },
        conversations: { total: 2, import: 2, skipDuplicate: 0, updateAvailable: 0, skipEmpty: 0 },
        memories: { total: 0, import: 0, skipMissingFolder: 0 },
        mcpServers: { total: 1, import: 1, renamed: 0, skipIdentical: 0 },
        skills: { total: 0, import: 0, skipExisting: 0 },
      },
      projects: [
        { key: 'p-1', sources: ['claude-code'], name: 'Alpha', cwd: 'C:\\Work\\Alpha', action: 'create-project', conversationCount: 1 },
        { key: 'p-2', sources: ['claude-code'], name: 'Ghost', cwd: 'C:\\Missing\\Ghost', action: 'missing-folder', conversationCount: 1 },
      ],
      conversations: [
        { source: 'claude-code', sourceSessionId: 's1', title: 'Alpha chat', projectKey: 'p-1', status: 'import', messageCount: 4 },
        { source: 'claude-code', sourceSessionId: 's2', title: 'Ghost chat', projectKey: 'p-2', status: 'import', messageCount: 2 },
      ],
      memories: [],
      mcpServers: [{
        name: 'my-mcp',
        source: 'claude-code',
        status: 'import',
        preview: { command: 'npx', env: { TOKEN: '<redacted>' }, variables: [{ name: 'TOKEN', title: 'Token', description: 'API token' }] },
        warnings: [],
      }],
      skills: [],
      agents: [],
      instructions: [],
      warnings: [{ code: 'missing-folder', message: 'Project folder does not exist on disk: C:\\Missing\\Ghost' }],
      existingProjects: [{ id: 'proj-existing', name: 'Existing LSD' }],
    };

    const wiz = createImportWizard({
      rpc: {
        call: async (method, params, opts) => {
          rpcCalls.push([method, params, opts]);
          if (method === 'import.pickFile') return { ok: true, filePath: 'C:\\Downloads\\chatgpt-export.zip' };
          if (method === 'import.scan') {
            return {
              ok: true,
              scanId: 'imp_abc123',
              chatgptFile: params?.chatgptFilePath ? { filePath: params.chatgptFilePath, fileName: 'chatgpt-export.zip', sizeBytes: 1024 } : null,
              sources: (params?.sources || []).map((s) => ({ source: s, available: true, errors: [] })),
              plan: mockPlan,
            };
          }
          if (method === 'import.apply') {
            return {
              ok: true,
              projectsCreated: 1,
              projectsMerged: 0,
              conversationsImported: 1,
              conversationsFailed: 0,
              memoriesWritten: 0,
              plugin: { written: true, name: 'imported-agent-setup', dir: 'C:\\plugins\\imported-agent-setup', enabled: false, mcpWritten: 1, skillsWritten: 0, agentsWritten: 0, rulesWritten: 0, requiredVariables: ['TOKEN'] },
              errors: [],
            };
          }
          if (method === 'import.history') {
            return { ok: true, entries: [{ source: 'claude-code', sourceSessionId: 's1', title: 'Alpha chat', messageCount: 4, targetProjectId: 'proj-1', importedAt: '2026-12-09T09:00:00Z' }] };
          }
          throw new Error(`unexpected ${method}`);
        },
      },
      getLang: () => 'vi',
      getSettings: () => ({ importer: true }),
      onEnableImporter: () => {},
      getLocalProjects: () => [],
      C: MOCK_C,
      INPUT_CLS: 'inp',
    });

    const root = wiz.render();
    // 1. Launcher renders 3 separate sources and triggers ZERO scans on render
    assert.equal(rpcCalls.length, 0);
    const launchClaude = find(root, 'data-agy-lite-import-launch', 'claude-code');
    const launchCodex = find(root, 'data-agy-lite-import-launch', 'codex');
    const launchDsh = find(root, 'data-agy-lite-import-launch', 'deepseek-harness');
    const launchChatGpt = find(root, 'data-agy-lite-import-launch', 'chatgpt');
    assert.ok(launchClaude && launchCodex && launchDsh && launchChatGpt);

    // 2. Launch Claude Code -> isolated single-source scan inside dedicated fixed modal
    launchClaude.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(rpcCalls[0][0], 'import.scan');
    assert.deepEqual(rpcCalls[0][1].sources, ['claude-code']);
    const modal = find(body, 'data-agy-lite-import-modal', 'claude-code');
    assert.ok(modal);

    // Missing-folder group is unchecked by default
    const ghostCb = find(modal, 'data-agy-lite-import-proj-cb', 'p-2');
    assert.ok(ghostCb);
    assert.equal(ghostCb.checked, false);

    // Persistent search input keeps exact DOM identity across keystrokes
    const searchEl = find(modal, 'data-agy-lite-import-search');
    assert.ok(searchEl);
    searchEl.value = 'Ghost';
    searchEl.trigger('input');
    assert.equal(find(modal, 'data-agy-lite-import-search'), searchEl);
    assert.equal(find(modal, 'data-agy-lite-import-group', 'p-1'), null);
    assert.ok(find(modal, 'data-agy-lite-import-group', 'p-2'));

    // Remap missing-folder project directly on its card header
    const remapSel = find(modal, 'data-agy-lite-import-remap', 'p-2');
    assert.ok(remapSel);
    remapSel.value = 'proj-existing';
    remapSel.trigger('change');

    // Switch left sidebar tab to MCP & Skills -> redacted preview without [object Object]
    const extrasTab = find(modal, 'data-agy-lite-import-tab', 'extras');
    assert.ok(extrasTab);
    extrasTab.click();
    assert.match(modal.textContent, /vars: TOKEN/);
    assert.doesNotMatch(modal.textContent, /\[object Object\]/);

    // Apply -> Report inside the same modal
    const applyBtn = find(modal, 'data-agy-lite-import-apply');
    assert.ok(applyBtn);
    applyBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    const applyCall = rpcCalls.find(([m]) => m === 'import.apply');
    assert.ok(applyCall);
    assert.equal(applyCall[1].scanId, 'imp_abc123');
    assert.equal(applyCall[1].selection.projectOverrides['p-2'], 'proj-existing');
    assert.match(modal.textContent, /Hoàn tất nhập dữ liệu!/);
    assert.match(modal.textContent, /TOKEN/);

    // Close modal cleanly
    assert.equal(wiz.closeModal(), true);
    assert.equal(find(body, 'data-agy-lite-import-modal'), null);

    // 3. Launch Codex -> isolated single-source scan for ['codex'] ONLY
    launchCodex.click();
    await new Promise((r) => setTimeout(r, 10));
    const codexScan = rpcCalls[rpcCalls.length - 1];
    assert.equal(codexScan[0], 'import.scan');
    assert.deepEqual(codexScan[1].sources, ['codex']);
    wiz.closeModal();

    // 3b. Launch DeepSeek Harness -> isolated single-source scan for ['deepseek-harness'] ONLY
    launchDsh.click();
    await new Promise((r) => setTimeout(r, 10));
    const dshModal = find(body, 'data-agy-lite-import-modal', 'deepseek-harness');
    assert.ok(dshModal);
    const dshScan = rpcCalls[rpcCalls.length - 1];
    assert.equal(dshScan[0], 'import.scan');
    assert.deepEqual(dshScan[1].sources, ['deepseek-harness']);
    wiz.closeModal();

    // 4. Launch ChatGPT Web -> opens file chooser first (no scan until file picked!)
    const beforeGpt = rpcCalls.length;
    launchChatGpt.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(rpcCalls.length, beforeGpt);
    const gptModal = find(body, 'data-agy-lite-import-modal', 'chatgpt');
    assert.ok(gptModal);
    const browseBtn = find(gptModal, 'data-agy-lite-import-browse');
    assert.ok(browseBtn);
    browseBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(rpcCalls[beforeGpt][0], 'import.pickFile');
    assert.equal(rpcCalls[beforeGpt + 1][0], 'import.scan');
    assert.deepEqual(rpcCalls[beforeGpt + 1][1].sources, ['chatgpt']);
    assert.equal(rpcCalls[beforeGpt + 1][1].chatgptFilePath, 'C:\\Downloads\\chatgpt-export.zip');
    wiz.closeModal();

    // 5. History section on launcher loads import.history
    const histBtn = find(root, 'data-agy-lite-import-history-btn');
    histBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.match(root.textContent, /Alpha chat/);
    wiz.unmount();
  } finally {
    restore();
  }
});

test('import-wizard renders enable button when settings.importer === false', () => {
  const { restore } = installFakeDom();
  try {
    let enabled = false;
    const wiz = createImportWizard({
      rpc: { call: async () => ({}) },
      getLang: () => 'vi',
      getSettings: () => ({ importer: false }),
      onEnableImporter: () => { enabled = true; },
      C: MOCK_C,
      INPUT_CLS: 'inp',
    });
    const root = wiz.render();
    const btn = find(root, 'data-agy-lite-import-enable');
    assert.ok(btn);
    btn.click();
    assert.equal(enabled, true);
    wiz.unmount();
  } finally {
    restore();
  }
});

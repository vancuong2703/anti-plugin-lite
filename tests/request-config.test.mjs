import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGE_UPDATE_RULE,
  EFFICIENT_IO_RULE,
  buildEfficientIoRule,
  configureRequest,
  isAutoCommitRequest,
  transformStageSegment,
  requestConfigFeature,
} from '../renderer/features/request-config.js';

const I = {
  CascadeConfigSchema: 'CascadeConfig',
  CheckpointConfigSchema: 'CheckpointConfig',
  CascadePlannerConfigSchema: 'CascadePlannerConfig',
  PromptSectionCustomizationConfigSchema: 'PromptSectionCustomizationConfig',
  PromptSectionSchema: 'PromptSection',
};
const tc = (_s, obj) => structuredClone(obj ?? {});
const Wb = (s, obj) => ({ $typeName: s, ...(obj ?? {}) });
const schema = { I, tc, Wb, resolveName: 'mockResolve', segmentName: 'mockSegment' };

test('configureRequest injects stageUpdates, efficientIO, and contextLimit without duplicates', () => {
  const base = { plannerConfig: { promptSectionCustomizationConfig: { appendPromptSections: [{ title: 'user_rule', content: 'keep' }] } } };
  const c1 = configureRequest(base, { stageUpdates: true, efficientIO: true, contextLimit: 500000 }, schema);
  assert.equal(c1.checkpointConfig.maxTokenLimit, 500000);
  assert.equal(c1.checkpointConfig.tokenThreshold, 500000);
  assert.equal(c1.plannerConfig.noToolExplanation, false);
  assert.equal(c1.plannerConfig.noToolSummary, false);
  const sections = c1.plannerConfig.promptSectionCustomizationConfig.appendPromptSections;
  assert.equal(sections.length, 3);
  assert.equal(sections[0].title, 'user_rule');
  assert.equal(sections[1].content, STAGE_UPDATE_RULE);
  assert.equal(sections[2].content, EFFICIENT_IO_RULE);

  // Re-running does not duplicate injected sections
  const c2 = configureRequest(c1, { stageUpdates: true, efficientIO: false, contextLimit: 0 }, schema);
  const s2 = c2.plannerConfig.promptSectionCustomizationConfig.appendPromptSections;
  assert.equal(s2.length, 2);
  assert.equal(s2[1].content, STAGE_UPDATE_RULE);
});

test('configureRequest returns base untouched on missing schema or error', () => {
  const base = { x: 1 };
  assert.equal(configureRequest(base, { stageUpdates: true }, null), base);
  assert.equal(configureRequest(base, { stageUpdates: true }, { I, tc: () => { throw new Error('boom'); }, Wb }), base);
  assert.equal(configureRequest(base, { stageUpdates: false, efficientIO: false, contextLimit: 0 }, schema), base);
});

test('isAutoCommitRequest detects trajectoryType 23 on payload or store', () => {
  const store = { getState: () => ({ trajectorySummaries: { summaries: { cAuto: { trajectoryMetadata: { trajectoryType: 23 } }, cNorm: { trajectoryType: 1 } } } }) };
  assert.equal(isAutoCommitRequest({ trajectoryType: 23 }, store), true);
  assert.equal(isAutoCommitRequest({ cascadeId: 'cAuto' }, store), true);
  assert.equal(isAutoCommitRequest({ cascadeId: 'cNorm' }, store), false);
});

test('transformStageSegment switches collapsible to inline while running and moves updates on done', () => {
  const upd = { type: 'step', step: { step: { case: 'plannerResponse', value: { response: 'Step 1...' } } } };
  const tool = { type: 'step', step: { step: { case: 'runCommand', value: {} } } };
  const base = { leadingSteps: [upd], body: { type: 'collapsible', isActive: true, content: { groups: [tool] } } };

  const running = transformStageSegment(base, { isRunning: true }, { stageUpdates: true, isAutoCommit: false });
  assert.equal(running.body.type, 'inline');

  const done = transformStageSegment(
    { leadingSteps: [upd], body: { type: 'collapsible', isActive: false, content: { groups: [tool] } } },
    { isRunning: false },
    { stageUpdates: true, isAutoCommit: false },
  );
  assert.equal(done.leadingSteps.length, 0);
  assert.equal(done.body.type, 'collapsible');
  assert.equal(done.body.defaultExpanded, false);
  assert.equal(done.body.triggerVisible, true);
  assert.deepEqual(done.body.content.groups, [upd, tool]);
});

test('requestConfigFeature mounts hooks, skips auto-commit, and restores cleanly on unmount', () => {
  const scope = {
    mockResolve: (x) => ({ raw: x }),
    mockSegment: (a) => ({ leadingSteps: [], body: { type: 'collapsible', isActive: false, content: { groups: [] } } }),
  };
  const origResolve = scope.mockResolve;
  const origSegment = scope.mockSegment;
  const sent = [];
  const origSend = (p) => { sent.push(p); return 'ok'; };
  const service = { sendUserCascadeMessage: origSend };
  const store = { getState: () => ({ trajectorySummaries: { summaries: { cAuto: { trajectoryType: 23 } } } }) };

  const un = requestConfigFeature.mount({
    scope,
    settings: { stageUpdates: true, efficientIO: false, contextLimit: 256000 },
    caps: { service, store, cascadeSchema: schema },
  });

  const resolved = scope.mockResolve({ cascadeId: 'c1' });
  assert.equal(resolved.checkpointConfig.maxTokenLimit, 256000);
  const autoResolved = scope.mockResolve({ cascadeId: 'cAuto' });
  assert.equal(autoResolved.checkpointConfig, undefined);

  service.sendUserCascadeMessage({ cascadeId: 'c1', cascadeConfig: {} });
  assert.equal(sent[0].cascadeConfig.checkpointConfig.maxTokenLimit, 256000);
  service.sendUserCascadeMessage({ cascadeId: 'cAuto', cascadeConfig: {} });
  assert.equal(sent[1].cascadeConfig.checkpointConfig, undefined);

  un();
  assert.equal(scope.mockResolve, origResolve);
  assert.equal(scope.mockSegment, origSegment);
  assert.equal(service.sendUserCascadeMessage, origSend);
});

test('requestConfigFeature injects external orchestrator prompt section only in orchestrator mode', () => {
  const scope = { mockResolve: (a) => ({ ...(a?.base || {}) }) };
  const service = { sendUserCascadeMessage: (p) => p };

  const un1 = requestConfigFeature.mount({
    scope,
    settings: {
      stageUpdates: false,
      efficientIO: false,
      contextLimit: 0,
      externalModels: true,
      externalMode: 'orchestrator',
      externalSubagents: true,
      externalDefaultModel: 'prov_1::deepseek-chat',
      externalPermission: 'workspace-write',
    },
    caps: { service, store: null, cascadeSchema: schema },
  });
  const cfg = scope.mockResolve({});
  const sec = cfg.plannerConfig.promptSectionCustomizationConfig.appendPromptSections.find((s) => s.title === 'agy_lite_external_orchestrator');
  assert.ok(sec);
  assert.ok(sec.content.includes('prov_1::deepseek-chat'));
  un1();

  // Direct mode does not inject orchestrator rule
  const un2 = requestConfigFeature.mount({
    scope,
    settings: {
      stageUpdates: false,
      efficientIO: false,
      contextLimit: 0,
      externalModels: true,
      externalMode: 'direct',
      externalSubagents: true,
      externalDefaultModel: 'prov_1::deepseek-chat',
    },
    caps: { service, store: null, cascadeSchema: schema },
  });
  const cfg2 = scope.mockResolve({});
  assert.equal(cfg2.plannerConfig, undefined);
  un2();
});

test('requestConfigFeature re-patches a replaced service from the ticker (E3)', () => {
  const scope = { mockResolve: (x) => x };
  const mk = () => { const sent = []; return { sent, sendUserCascadeMessage: (p) => { sent.push(p); } }; };
  const s1 = mk();
  const s2 = mk();
  let current = s1;
  let tick = null;
  const un = requestConfigFeature.mount({
    scope,
    settings: { contextLimit: 256000 },
    caps: { service: s1, store: null, cascadeSchema: schema },
    ticker: { subscribe: (fn) => { tick = fn; return () => {}; } },
    resolveService: () => current,
  });
  current = s2;
  tick();
  tick(); // idempotent
  s2.sendUserCascadeMessage({ cascadeId: 'c1', cascadeConfig: {} });
  assert.equal(s2.sent[0].cascadeConfig.checkpointConfig.maxTokenLimit, 256000);
  un();
  s2.sendUserCascadeMessage({ cascadeId: 'c1', cascadeConfig: {} });
  assert.deepEqual(s2.sent[1].cascadeConfig, {});
});

test('requestConfigFeature sends exactly once when the native send throws synchronously (E3)', () => {
  let calls = 0;
  const service = { sendUserCascadeMessage: () => { calls++; throw new Error('boom'); } };
  requestConfigFeature.mount({
    scope: {},
    settings: { contextLimit: 256000 },
    caps: { service, store: null, cascadeSchema: schema },
  });
  assert.throws(() => service.sendUserCascadeMessage({ cascadeId: 'c1', cascadeConfig: {} }), /boom/);
  assert.equal(calls, 1);
});

test('requestConfigFeature wrappers are pass-through after unmount when another layer wrapped on top (M8)', () => {
  const scope = { mockResolve: (x) => ({ raw: x }) };
  const service = { sendUserCascadeMessage: (p) => p };
  const un = requestConfigFeature.mount({
    scope,
    settings: { contextLimit: 256000 },
    caps: { service, store: null, cascadeSchema: schema },
  });
  const ours = service.sendUserCascadeMessage;
  const layered = (p) => ours(p);
  service.sendUserCascadeMessage = layered; // another layer on top
  const ourResolve = scope.mockResolve;
  scope.mockResolve = (x) => ourResolve(x);
  un();
  assert.equal(service.sendUserCascadeMessage({ cascadeId: 'c', cascadeConfig: {} }).cascadeConfig.checkpointConfig, undefined);
  assert.equal(scope.mockResolve({}).checkpointConfig, undefined);
});

test('requestConfigFeature does not attach cascadeConfig when configureRequest fails (M9)', () => {
  const service = { sendUserCascadeMessage: (p) => p };
  const badSchema = { ...schema, tc: () => { throw new Error('x'); } };
  requestConfigFeature.mount({
    scope: {},
    settings: { contextLimit: 256000 },
    caps: { service, store: null, cascadeSchema: badSchema },
  });
  const out = service.sendUserCascadeMessage({ cascadeId: 'c' });
  assert.equal('cascadeConfig' in out, false);
});

test('requestConfigFeature on 2.39 (null resolver names) patches only the service and leaves scope untouched', () => {
  const scope = {};
  const sent = [];
  const service = { sendUserCascadeMessage: (p) => { sent.push(p); } };
  const un = requestConfigFeature.mount({
    scope,
    settings: { stageUpdates: true, efficientIO: false, contextLimit: 0 },
    caps: { service, store: null, cascadeSchema: { I, tc, Wb, resolveName: null, segmentName: null } },
  });
  service.sendUserCascadeMessage({ cascadeId: 'c1', cascadeConfig: {} });
  const sections = sent[0].cascadeConfig.plannerConfig.promptSectionCustomizationConfig.appendPromptSections;
  assert.ok(sections.some((x) => x.title === 'agy_lite_stage_updates'));
  assert.deepEqual(Object.keys(scope), []);
  un();
});

test('buildEfficientIoRule dynamically advertises fast MCP tools per settings and extraSettingKeys includes them', () => {
  assert.equal(buildEfficientIoRule({ fastTools: false }), EFFICIENT_IO_RULE);

  const readOnly = buildEfficientIoRule({ fastTools: true, fastToolsWrite: false, fastToolsExec: false });
  assert.ok(readOnly.includes('quick_outline'));
  assert.ok(readOnly.includes('read_slices'));
  assert.ok(readOnly.includes('batch_search'));
  assert.ok(readOnly.includes('>150k'));
  assert.ok(!readOnly.includes('apply_edits'));
  assert.ok(!readOnly.includes('run_checks'));

  const full = buildEfficientIoRule({ fastTools: true, fastToolsWrite: true, fastToolsExec: true });
  assert.ok(full.includes('apply_edits'));
  assert.ok(full.includes('run_checks'));

  const cfg = configureRequest({}, { efficientIO: true, fastTools: true, fastToolsWrite: true, fastToolsExec: false }, schema);
  const sec = cfg.plannerConfig.promptSectionCustomizationConfig.appendPromptSections[0];
  assert.ok(sec.content.includes('quick_outline'));
  assert.ok(sec.content.includes('apply_edits'));
  assert.ok(!sec.content.includes('run_checks'));

  assert.ok(requestConfigFeature.extraSettingKeys.includes('fastTools'));
  assert.ok(requestConfigFeature.extraSettingKeys.includes('fastToolsWrite'));
  assert.ok(requestConfigFeature.extraSettingKeys.includes('fastToolsExec'));
});

// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-client.js (configureRequest, setStageUpdates)
import { currentConversationId } from '../core/conversation.js';
import { resolveService } from '../core/bindings.js';

export const STAGE_UPDATE_RULE = 'During this task, communicate brief visible progress updates in the user-facing response alongside tool calls. Before the first substantial tool action, write one concise sentence explaining the immediate next action and its purpose. After a meaningful finding, change of direction, or a few execution steps, write one or two concise sentences stating the result and next action. These are intermediate updates, not final answers: continue executing the task after each update. Do not narrate every command. Do not put updates only in private thinking, tool summaries, task artifacts, or notify_user. Use the user language. Never invent progress or expose private reasoning.';

export const EFFICIENT_IO_RULE = 'Reduce unnecessary model round trips while respecting the task and platform permissions. Locate relevant files and symbols with available purpose-built search tools first; otherwise prefer rg when available, respect ignore rules, and use commands appropriate to the operating system. Batch already-known, independent searches and file reads in the same tool round when supported. Keep dependent operations sequential and honor any user-requested sequence. Read sufficient surrounding code once; read small relevant files whole and bounded regions of large files. Reuse unchanged information. Prefer focused edits that preserve unrelated work. Run the checks appropriate to the change and avoid redundant checks after they pass. Report meaningful milestones rather than narrating every command. Lead the final response with the result; keep detail proportional to the task and honor explicit requests for detailed explanations. Do not assume any fixed command allowlist or promised performance gain.';

export function buildEfficientIoRule({
  fastTools = false,
  fastToolsWrite = false,
  fastToolsExec = false,
} = {}) {
  if (!fastTools) return EFFICIENT_IO_RULE;
  const clauses = [
    EFFICIENT_IO_RULE,
    'Fast local MCP routing: for 1-2 small files (<=800 lines), prefer native read_file whole (~7ms).',
    'For large files (>800 lines) or multi-file orientation, call quick_outline (up to 40 files) first, then read_slices (<=8.8 KB UTF-8).',
    'Consolidate multiple independent lookups into one batch_search (up to 20 queries: text, regex, symbol, related, glob, fuzzy, read-only git).',
  ];
  if (fastToolsWrite) {
    clauses.push('For coordinated multi-file edits, use apply_edits (staged in memory with safe unique fuzzy fallback and atomic rollback).');
  }
  if (fastToolsExec) {
    clauses.push('For parallel build/test/lint verification, use run_checks (compact output with error hydration).');
  }
  clauses.push('In long sessions (>150k context), consider offloading heavy bulk reads or image inspection to a subagent when available, permitted, and modality-compatible; never send sensitive data externally without explicit permission.');
  return clauses.join(' ');
}

const VALID_LIMITS = new Set([256000, 500000, 1000000]);
const SECTION_NAMES = ['agy_lite_stage_updates', 'agy_lite_efficient_io', 'agy_lite_external_orchestrator'];

export function buildExternalOrchestratorRule(target, permission = 'ask') {
  return `External Orchestrator Mode is active (target="${target}", permission="${permission}"). Act as the orchestrator: plan briefly, delegate local codebase exploration, editing, debugging, and reviews to the external API model via MCP tools external_worker_run (pass cwd, target="${target}", and optional zero-copy filePaths) or external_ask (target="${target}", filePaths). external_worker_run runs asynchronously in the background so end your turn after launching (do not block in waitOnly polling loops) to let the user keep chatting; verify and summarize results concisely in the user's language.`;
}

function isAutoCommitEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return entry.trajectoryType === 23
    || entry.trajectoryMetadata?.trajectoryType === 23
    || entry.metadata?.trajectoryType === 23;
}

export function isAutoCommitRequest(payload, store) {
  if (isAutoCommitEntry(payload)) return true;
  const cid = payload?.cascadeId || payload?.conversationId;
  if (!cid || !store) return false;
  try {
    const summary = store.getState?.()?.trajectorySummaries?.summaries?.[cid];
    return isAutoCommitEntry(summary);
  } catch {
    return false;
  }
}

export function configureRequest(base, opts, schema) {
  try {
    const {
      stageUpdates = false,
      efficientIO = false,
      fastTools = false,
      fastToolsWrite = false,
      fastToolsExec = false,
      contextLimit = 0,
      externalOrchestratorTarget = '',
      externalPermission = 'ask',
    } = opts ?? {};
    const limit = VALID_LIMITS.has(contextLimit) ? contextLimit : 0;
    const orchTarget = typeof externalOrchestratorTarget === 'string' ? externalOrchestratorTarget.trim() : '';
    if (!stageUpdates && !efficientIO && !limit && !orchTarget) return base;
    const { I, tc, Wb } = schema ?? {};
    if (!I?.CascadeConfigSchema || typeof tc !== 'function' || typeof Wb !== 'function') return base;

    const config = tc(I.CascadeConfigSchema, base ?? Wb(I.CascadeConfigSchema, {}));
    if (limit > 0 && I.CheckpointConfigSchema) {
      config.checkpointConfig = Wb(I.CheckpointConfigSchema, {
        ...config.checkpointConfig,
        maxTokenLimit: limit,
        tokenThreshold: limit,
      });
    }
    if (stageUpdates && I.CascadePlannerConfigSchema) {
      config.plannerConfig ||= Wb(I.CascadePlannerConfigSchema, {});
      config.plannerConfig.noToolExplanation = false;
      config.plannerConfig.noToolSummary = false;
    }
    if ((stageUpdates || efficientIO || orchTarget) && I.CascadePlannerConfigSchema && I.PromptSectionCustomizationConfigSchema && I.PromptSectionSchema) {
      config.plannerConfig ||= Wb(I.CascadePlannerConfigSchema, {});
      const prompts = config.plannerConfig.promptSectionCustomizationConfig
        || Wb(I.PromptSectionCustomizationConfigSchema, {});
      const kept = (prompts.appendPromptSections || []).filter((p) => !SECTION_NAMES.includes(p?.title));
      prompts.appendPromptSections = [
        ...kept,
        ...(stageUpdates ? [Wb(I.PromptSectionSchema, { title: SECTION_NAMES[0], content: STAGE_UPDATE_RULE })] : []),
        ...(efficientIO ? [Wb(I.PromptSectionSchema, {
          title: SECTION_NAMES[1],
          content: buildEfficientIoRule({ fastTools, fastToolsWrite, fastToolsExec }),
        })] : []),
        ...(orchTarget ? [Wb(I.PromptSectionSchema, { title: SECTION_NAMES[2], content: buildExternalOrchestratorRule(orchTarget, externalPermission) })] : []),
      ];
      config.plannerConfig.promptSectionCustomizationConfig = prompts;
    }
    return config;
  } catch {
    return base;
  }
}

const isPlannerUpdate = (g) => Boolean(
  g && g.type === 'step'
  && g.step?.step?.case === 'plannerResponse'
  && g.step.step.value?.response?.trim(),
);

export function transformStageSegment(result, arg0, { stageUpdates = false, isAutoCommit = false } = {}) {
  if (!stageUpdates || isAutoCommit || result?.body?.type !== 'collapsible') return result;
  const leading = Array.isArray(result.leadingSteps) ? result.leadingSteps : [];
  const updates = leading.filter(isPlannerUpdate);
  const groups = Array.isArray(result.body.content?.groups) ? result.body.content.groups : [];
  if (!updates.length && !groups.some(isPlannerUpdate)) return result;
  const active = Boolean(result.body.isActive || (arg0?.isRunning && arg0?.isLastTurn && arg0?.segment?.isLatest));
  if (active) {
    return { ...result, body: { type: 'inline', content: result.body.content } };
  }
  return {
    ...result,
    leadingSteps: leading.filter((g) => !isPlannerUpdate(g)),
    body: {
      ...result.body,
      defaultExpanded: false,
      isActive: false,
      triggerVisible: true,
      content: { ...result.body.content, groups: [...updates, ...groups] },
    },
  };
}

function isWritable(obj, prop) {
  try {
    const d = Object.getOwnPropertyDescriptor(obj, prop);
    return !d || Boolean(d.writable || d.configurable);
  } catch {
    return false;
  }
}

export const requestConfigFeature = {
  id: 'request-config',
  settingKey: null,
  extraSettingKeys: ['stageUpdates', 'efficientIO', 'fastTools', 'fastToolsWrite', 'fastToolsExec', 'contextLimit', 'externalModels', 'externalMode', 'externalDefaultModel', 'externalSubagents', 'externalPermission'],
  requires: ['service', 'cascadeSchema'],
  mount(ctx) {
    const { settings = {}, caps = {} } = ctx;
    const externalOrchestratorTarget = (
      settings.externalModels !== false
      && settings.externalMode === 'orchestrator'
      && settings.externalSubagents !== false
      && typeof settings.externalDefaultModel === 'string'
      && settings.externalDefaultModel.includes('::')
    ) ? settings.externalDefaultModel.trim() : '';
    const opts = {
      stageUpdates: Boolean(settings.stageUpdates),
      efficientIO: Boolean(settings.efficientIO),
      fastTools: Boolean(settings.fastTools),
      fastToolsWrite: Boolean(settings.fastTools && settings.fastToolsWrite),
      fastToolsExec: Boolean(settings.fastTools && settings.fastToolsExec),
      contextLimit: VALID_LIMITS.has(settings.contextLimit) ? settings.contextLimit : 0,
      externalOrchestratorTarget,
      externalPermission: settings.externalPermission || 'ask',
    };
    const active = opts.stageUpdates || opts.efficientIO || opts.contextLimit > 0 || Boolean(opts.externalOrchestratorTarget);
    if (!active) return () => {};

    const schema = caps.cascadeSchema;
    const scope = ctx.scope ?? globalThis;
    const restorers = [];
    // After unmount, wrappers that could not be unwound (another layer wrapped on top) stay in place
    // but become pass-through.
    let live = true;

    // 1. Wrap CascadeConfig resolver on globalThis. Resolver/segment wraps only apply when those are
    // writable globals (<= 2.38); on 2.39 they are closure-bound (names null) and only the service patch (2) applies.
    const { resolveName, segmentName, I, Wb } = schema;
    if (resolveName && typeof scope[resolveName] === 'function' && isWritable(scope, resolveName)) {
      const origResolve = scope[resolveName];
      const wrappedResolve = function (...args) {
        const res = origResolve.apply(this, args);
        if (!live) return res;
        if (args.some((a) => isAutoCommitRequest(a, caps.store))) return res;
        return configureRequest(res, opts, schema);
      };
      scope[resolveName] = wrappedResolve;
      restorers.push(() => { if (scope[resolveName] === wrappedResolve) scope[resolveName] = origResolve; });
    }

    // 2. Wrap service.sendUserCascadeMessage (re-applied if the service object is replaced)
    const patched = new WeakSet();
    function patchService(service) {
      if (!service || typeof service.sendUserCascadeMessage !== 'function' || patched.has(service)) return;
      const origSend = service.sendUserCascadeMessage;
      const wrappedSend = function (payload, ...rest) {
        let next = payload;
        if (live) {
          try {
            if (payload && !isAutoCommitRequest(payload, caps.store)) {
              const base = payload.cascadeConfig
                ? payload.cascadeConfig
                : (I?.CascadeConfigSchema && typeof Wb === 'function' ? Wb(I.CascadeConfigSchema, {}) : null);
              if (base) {
                const nextConfig = configureRequest(base, opts, schema);
                if (nextConfig && nextConfig !== base) next = { ...payload, cascadeConfig: nextConfig };
              }
            }
          } catch { next = payload; /* building the payload failed: send it untouched */ }
        }
        // Outside the try: a synchronous throw from the native send must not trigger a second send.
        return origSend.call(this, next, ...rest);
      };
      service.sendUserCascadeMessage = wrappedSend;
      patched.add(service);
      restorers.push(() => { if (service.sendUserCascadeMessage === wrappedSend) service.sendUserCascadeMessage = origSend; });
    }
    patchService(caps.service);
    const findService = ctx.resolveService ?? (() => resolveService(globalThis.document));
    const unsubTick = ctx.ticker?.subscribe?.(() => {
      if (!live) return;
      let fresh = null;
      try { fresh = findService(); } catch { fresh = null; }
      if (fresh) patchService(fresh);
    });

    // 3. Wrap turn segment renderer for inline stage updates while running
    if (opts.stageUpdates && segmentName && typeof scope[segmentName] === 'function' && isWritable(scope, segmentName)) {
      const origSegment = scope[segmentName];
      const wrappedSegment = function (...args) {
        const res = origSegment.apply(this, args);
        if (!live) return res;
        try {
          const cid = currentConversationId(globalThis.location?.pathname);
          const auto = isAutoCommitRequest(args[0], caps.store) || (cid ? isAutoCommitRequest({ cascadeId: cid }, caps.store) : false);
          return transformStageSegment(res, args[0], { stageUpdates: true, isAutoCommit: auto });
        } catch {
          return res;
        }
      };
      scope[segmentName] = wrappedSegment;
      restorers.push(() => { if (scope[segmentName] === wrappedSegment) scope[segmentName] = origSegment; });
    }

    return () => {
      live = false;
      unsubTick?.();
      for (const fn of restorers.reverse()) {
        try { fn(); } catch { /* ignore */ }
      }
    };
  },
};

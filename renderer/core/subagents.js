// Subagent relationships derived from store.getState().trajectorySummaries.summaries.
const MAX_DEPTH = 8;

function parentOf(entry) {
  if (!entry) return '';
  const meta = entry.trajectoryMetadata || {};
  return String(meta.parentConversationId || entry.parentConversationId || meta.parentCascadeId || entry.parentCascadeId || '').trim();
}

const summariesOf = (state) => state?.trajectorySummaries?.summaries ?? {};

export function subagentIdSet(state) {
  const out = new Set();
  const s = summariesOf(state);
  for (const id of Object.keys(s)) if (parentOf(s[id])) out.add(id);
  return out;
}

export function listSubagents(state, conversationId) {
  const s = summariesOf(state);
  const out = [];
  for (const id of Object.keys(s)) {
    if (id === conversationId) continue;
    let cur = id;
    let depth = 0;
    let found = false;
    while (depth < MAX_DEPTH) {
      const parent = parentOf(s[cur]);
      if (!parent || parent === cur) break;
      depth++;
      if (parent === conversationId) { found = true; break; }
      cur = parent;
    }
    if (found) out.push({ id, title: String(s[id].summary || s[id].annotations?.title || id), depth });
  }
  return out.sort((a, b) => a.depth - b.depth);
}

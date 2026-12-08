import test from 'node:test';
import assert from 'node:assert/strict';
import { listSubagents, subagentIdSet } from '../renderer/core/subagents.js';

const state = {
  trajectorySummaries: {
    summaries: {
      root: { summary: 'Root' },
      c1: { summary: 'Child 1', trajectoryMetadata: { parentConversationId: 'root' } },
      g1: { annotations: { title: 'Grand' }, parentCascadeId: 'c1' },
      other: { summary: 'Other' },
      o1: { summary: 'Other child', parentConversationId: 'other' },
    },
  },
};

test('listSubagents returns children and grandchildren only', () => {
  assert.deepEqual(listSubagents(state, 'root'), [
    { id: 'c1', title: 'Child 1', depth: 1 },
    { id: 'g1', title: 'Grand', depth: 2 },
  ]);
  assert.deepEqual(listSubagents(state, 'nope'), []);
  assert.deepEqual(listSubagents(null, 'root'), []);
});

test('listSubagents survives parent cycles', () => {
  const s = { trajectorySummaries: { summaries: { a: { parentConversationId: 'b' }, b: { parentConversationId: 'a' } } } };
  assert.deepEqual(listSubagents(s, 'root'), []);
});

test('subagentIdSet holds every id that has a parent', () => {
  assert.deepEqual([...subagentIdSet(state)].sort(), ['c1', 'g1', 'o1']);
});

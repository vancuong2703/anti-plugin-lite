import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, validateToolArgs } from '../scripts/external-agent-mcp.mjs';

test('validateToolArgs rejects foreign UNC cwd while allowing local and WSL UNC paths', () => {
  assert.equal(
    validateToolArgs('external_worker_run', { prompt: 'hi', cwd: '\\\\evil-server\\share\\repo' }),
    'cwd must be a local absolute path',
  );
  assert.equal(
    validateToolArgs('external_worker_run', { prompt: 'hi', cwd: '//evil-server/share/repo' }),
    'cwd must be a local absolute path',
  );
  assert.equal(
    validateToolArgs('external_worker_run', { prompt: 'hi', cwd: 'relative/path' }),
    'cwd must be an absolute path',
  );
  assert.equal(
    validateToolArgs('external_worker_run', { prompt: 'hi', cwd: '\\\\wsl.localhost\\Ubuntu\\home\\dev' }),
    '',
  );
  assert.equal(
    validateToolArgs('external_worker_run', { prompt: 'hi', cwd: 'C:\\repo\\project' }),
    '',
  );
});

test('external_ask and external_worker_run accept and advertise xhigh thinkingLevel', () => {
  const askTool = TOOLS.find((t) => t.name === 'external_ask');
  const runTool = TOOLS.find((t) => t.name === 'external_worker_run');
  assert.ok(askTool.inputSchema.properties.thinkingLevel.enum.includes('xhigh'));
  assert.ok(runTool.inputSchema.properties.thinkingLevel.enum.includes('xhigh'));
  assert.equal(validateToolArgs('external_ask', { prompt: 'hi', thinkingLevel: 'xhigh' }), '');
  assert.equal(validateToolArgs('external_worker_run', { prompt: 'hi', thinkingLevel: 'xhigh' }), '');
});

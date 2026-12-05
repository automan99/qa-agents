import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

test('capabilities describes pipelines, skills, methods, agents, and rules', async () => {
  const app = buildServer(loadConfig({ token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const response = await app.inject({ url: '/api/capabilities', headers: auth });
  assert.equal(response.statusCode, 200);
  const body = response.json();

  assert.equal(body.pipelines.length, 4);
  const pipelineIds = body.pipelines.map(
    (pipeline: { id: string }) => pipeline.id,
  );
  assert.ok(pipelineIds.includes('first-design'));
  assert.ok(pipelineIds.includes('change'));
  assert.ok(pipelineIds.includes('automation'));
  assert.ok(pipelineIds.includes('automation-change'));

  const first = body.pipelines.find(
    (pipeline: { id: string }) => pipeline.id === 'first-design',
  );
  assert.deepEqual(
    first.phases.map((phase: { id: string }) => phase.id),
    ['A1', 'A2', 'A3', 'A4', 'A4.5', 'A5', 'A6', 'A7', 'A5.5', 'A7.5', 'A8', 'A9'],
  );
  assert.equal(first.phases[0].agent, 'requirement-analyzer');

  assert.equal(body.skills.length, 28);
  assert.equal(body.methods.length, 42);
  assert.equal(body.agents.length, 21);
  assert.ok(body.rulesSummary.byScope.global >= 1);
  await app.close();
});

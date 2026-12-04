#!/usr/bin/env node
/**
 * Apply the built ATD DSH bundle against a stub Cordis context using the real
 * @deepseek-ai/dsh-tools package.
 *
 * Requirement: the bundle directory must be resolvable as
 * `<node_modules>/dsh-atd-test-design` (or otherwise have dsh-tools resolvable
 * from its location), because ESM resolution is based on the real path.
 *
 * Usage:
 *   node evaluation/dsh_apply_smoke.mjs /path/to/node_modules/dsh-atd-test-design
 */

import path from 'node:path'
import { pathToFileURL } from 'node:url'

const bundleDir = path.resolve(process.argv[2] || 'dist/dsh')
const moduleUrl = pathToFileURL(path.join(bundleDir, 'index.js')).href
const workflowUrl = pathToFileURL(
  path.join(bundleDir, 'workflow-tool.js'),
).href

const tools = []
const skills = []
const hooks = []
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  skills: { register: (skill) => skills.push(skill) },
  on: (name, handler) => hooks.push({ name, handler }),
  get: () => undefined,
}

const workflowTools = []
const workflowCtx = {
  tools: { register: (tool) => workflowTools.push(tool) },
  workflowEngine: { start: () => ({}) },
}

try {
  const mod = await import(moduleUrl)
  mod.apply(ctx)
  const workflowMod = await import(workflowUrl)
  workflowMod.apply(workflowCtx)
  console.log(
    JSON.stringify(
      {
        ok: true,
        toolCount: tools.length,
        skillCount: skills.length,
        hookCount: hooks.length,
        workflowToolCount: workflowTools.length,
        toolNames: tools
          .map((tool) => tool.name || tool.spec?.name || '<unknown>')
          .slice(0, 8),
        workflowToolNames: workflowTools.map(
          (tool) => tool.name || tool.spec?.name || '<unknown>',
        ),
        hookNames: hooks.map((hook) => hook.name),
      },
      null,
      2,
    ),
  )
  if (tools.length === 0 || skills.length === 0) process.exitCode = 1
} catch (error) {
  console.log(
    JSON.stringify(
      { ok: false, error: String((error && error.stack) || error) },
      null,
      2,
    ),
  )
  process.exitCode = 1
}

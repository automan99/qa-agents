/**
 * 自动化流水线的 DSH 工作流加载与执行。
 *
 * 独立于 lib/workflow.js，避免与 HITL/设计/变更工作流的重构互相干扰。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const AUTOMATION_PROMPT_FILES = {
  designer: 'automation-designer.md',
  'code-generator': 'automation-code-generator.md',
  'execution-analyst': 'automation-execution-analyst.md',
  reviewer: 'automation-reviewer.md',
}

export const AUTOMATION_WORKFLOW_META = {
  name: 'atd-automation',
  description:
    '运行 ATD 自动化设计、生成、执行、审批与评审流水线（E1–E9、E11，门禁 E-G1–E-G4；E10 失败归因未单独编排，E12/E-G5 封存与发布经 CLI）。',
  whenToUse:
    '当首次测试设计已批准，需要生成自动化代码、执行并完成自动化评审时使用。',
  phases: [
    { title: 'E1-E2 自动化设计' },
    { title: 'E3-E4 规划与脚手架' },
    { title: 'E5-E7 代码生成与静态校验' },
    { title: 'E8-E9 预检与执行' },
    { title: 'E 预审批' },
    { title: 'E 覆盖台账' },
    { title: 'E11 评审' },
  ],
}

export const AUTOMATION_CHANGE_WORKFLOW_META = {
  name: 'atd-automation-change',
  description:
    '运行 ATD 自动化增量变更与回归流水线（E-C1–E-C5，门禁 E-C-G1–E-C-G5，封存新基线）。',
  whenToUse:
    '当文档或测试设计发生变化，需要只重新生成受影响自动化代码并做回归时使用。',
  phases: [
    { title: 'E-C1 变更集' },
    { title: 'E-C2-E-C3 增量规划与脚手架' },
    { title: 'E-C3 静态校验' },
    { title: 'E-C4 回归执行' },
    { title: 'E-C 预审批' },
    { title: 'E-C 覆盖台账' },
    { title: 'E-C5 回归评审' },
    { title: 'E-C 后审批' },
    { title: 'E-C-G5 增量封存门禁' },
    { title: '封存增量基线' },
  ],
}

function loadAssets(workflowFile, meta) {
  const script = readFileSync(path.join(ROOT, 'workflows', workflowFile), 'utf8')
  const prompts = {}
  for (const [key, file] of Object.entries(AUTOMATION_PROMPT_FILES)) {
    prompts[key] = readFileSync(
      path.join(ROOT, 'runtime', 'prompts', file),
      'utf8',
    ).replaceAll('${PLUGIN_ROOT}', ROOT)
  }
  return { script, prompts, meta }
}

export function loadAutomationWorkflowAssets() {
  return loadAssets('automation.workflow.js', AUTOMATION_WORKFLOW_META)
}

export function loadAutomationChangeWorkflowAssets() {
  return loadAssets(
    'automation-change.workflow.js',
    AUTOMATION_CHANGE_WORKFLOW_META,
  )
}

export async function runAutomationWorkflow(ctx, exec, args) {
  if (!exec?.agent) {
    throw new Error('ATD 工作流需要活跃的代理执行上下文。')
  }
  if (!args?.run_dir) {
    throw new Error('atd_run_automation_workflow 需要 run_dir。')
  }
  if (!args?.project) {
    throw new Error('atd_run_automation_workflow 需要 project。')
  }
  const { script, prompts, meta } = loadAutomationWorkflowAssets()
  const run = ctx.workflowEngine.start({
    script,
    meta,
    args: {
      run_dir: args.run_dir,
      project: args.project,
      provider: args.provider ?? 'mock-pytest',
      automation: args.automation !== false,
      review: args.review !== false,
      code_root: args.code_root,
      max_parallel: args.max_parallel ?? 4,
      prompts,
    },
    parent: exec.agent,
    signal: exec.signal,
  })
  try {
    const result = await run.result
    return {
      runId: run.id,
      stopReason: result.stopReason,
      error: result.error ?? null,
      value: result.value ?? null,
      agentsStarted: result.agentsStarted,
    }
  } finally {
    await run.dispose()
  }
}

export async function runAutomationChangeWorkflow(ctx, exec, args) {
  if (!exec?.agent) {
    throw new Error('ATD 工作流需要活跃的代理执行上下文。')
  }
  for (const required of ['run_dir', 'baseline_dir', 'project']) {
    if (!args?.[required]) {
      throw new Error(`atd_run_automation_change_workflow 需要 ${required}。`)
    }
  }
  const { script, prompts, meta } = loadAutomationChangeWorkflowAssets()
  const run = ctx.workflowEngine.start({
    script,
    meta,
    args: {
      run_dir: args.run_dir,
      baseline_dir: args.baseline_dir,
      project: args.project,
      provider: args.provider ?? 'mock-pytest',
      review: args.review !== false,
      code_root: args.code_root,
      max_parallel: args.max_parallel ?? 4,
      prompts,
    },
    parent: exec.agent,
    signal: exec.signal,
  })
  try {
    const result = await run.result
    return {
      runId: run.id,
      stopReason: result.stopReason,
      error: result.error ?? null,
      value: result.value ?? null,
      agentsStarted: result.agentsStarted,
    }
  } finally {
    await run.dispose()
  }
}

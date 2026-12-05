import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const PROMPT_FILES = {
  a1: 'requirement-analyzer.md',
  a2: 'experience-retriever.md',
  a3: 'test-strategist.md',
  a4: 'test-modeler.md',
  a5: 'test-point-designer.md',
  a6: 'module-case-designer.md',
  a7: 'risk-explorer.md',
  a8: 'independent-reviewer.md',
  a9: 'document-assembler.md',
}

export const CHANGE_PROMPT_FILES = {
  change: 'change-analyzer.md',
  incremental: 'incremental-designer.md',
  regression: 'regression-reviewer.md',
  assembler: 'document-assembler.md',
}

export const CHANGE_WORKFLOW_META = {
  name: 'atd-change',
  description: '运行 ATD 变更与增量流水线（C1–C7）。',
  whenToUse:
    '当文档发生变化，测试资产需要增量更新时使用。',
  phases: [
    { title: 'C1 文档差异' },
    { title: 'C2 语义变更分析' },
    { title: 'C3 影响分析' },
    { title: 'C4 变更规划' },
    { title: 'C5 增量设计' },
    { title: 'C6 回归评审' },
    { title: 'C6B 文档渲染' },
    { title: 'C7 基线发布' },
  ],
}

export const AUTOMATION_PROMPT_FILES = {
  designer: 'automation-designer.md',
  'code-generator': 'automation-code-generator.md',
  'execution-analyst': 'automation-execution-analyst.md',
  reviewer: 'automation-reviewer.md',
}

export const AUTOMATION_WORKFLOW_META = {
  name: 'atd-automation',
  description: '运行 ATD 自动化设计、生成、执行与评审流水线（E1–E12）。',
  whenToUse:
    '当首次测试设计已批准，需要生成自动化代码、执行并完成自动化评审时使用。',
  phases: [
    { title: 'E1-E2 自动化设计' },
    { title: 'E3-E4 规划与脚手架' },
    { title: 'E5-E7 代码生成与静态校验' },
    { title: 'E8-E9 预检与执行' },
    { title: 'E11 评审' },
  ],
}

export const AUTOMATION_CHANGE_WORKFLOW_META = {
  name: 'atd-automation-change',
  description: '运行 ATD 自动化增量变更与回归流水线（E-C1–E-C5）。',
  whenToUse:
    '当文档或测试设计发生变化，需要只重新生成受影响自动化代码并做回归时使用。',
  phases: [
    { title: 'E-C1 变更集' },
    { title: 'E-C2-E-C3 增量规划与脚手架' },
    { title: 'E-C3 静态校验' },
    { title: 'E-C4 回归执行' },
    { title: 'E-C5 回归评审' },
  ],
}

export const WORKFLOW_META = {
  name: 'atd-design',
  description: '运行 ATD 首次验收测试设计流水线（A1–A9）。',
  whenToUse:
    '当需要为需求文档完成一次完整、带门禁的验收测试设计时使用。',
  phases: [
    { title: 'A1 需求分析' },
    { title: 'A2 经验检索' },
    { title: 'A3 测试策略' },
    { title: 'A4 测试建模' },
    { title: 'A5 测试点设计' },
    { title: 'A6 模块用例' },
    { title: 'A7 风险探索' },
    { title: 'A8 独立评审' },
    { title: 'A9 文档装配' },
  ],
}

export function loadWorkflowAssets() {
  const script = readFileSync(
    path.join(ROOT, 'workflows', 'design.workflow.js'),
    'utf8',
  )
  const prompts = {}
  for (const [key, file] of Object.entries(PROMPT_FILES)) {
    prompts[key] = readFileSync(
      path.join(ROOT, 'runtime', 'prompts', file),
      'utf8',
    ).replaceAll('${PLUGIN_ROOT}', ROOT)
  }
  return { script, prompts, meta: WORKFLOW_META }
}

export function loadChangeWorkflowAssets() {
  const script = readFileSync(
    path.join(ROOT, 'workflows', 'change.workflow.js'),
    'utf8',
  )
  const prompts = {}
  for (const [key, file] of Object.entries(CHANGE_PROMPT_FILES)) {
    prompts[key] = readFileSync(
      path.join(ROOT, 'runtime', 'prompts', file),
      'utf8',
    ).replaceAll('${PLUGIN_ROOT}', ROOT)
  }
  return { script, prompts, meta: CHANGE_WORKFLOW_META }
}

export function loadAutomationWorkflowAssets() {
  const script = readFileSync(
    path.join(ROOT, 'workflows', 'automation.workflow.js'),
    'utf8',
  )
  const prompts = {}
  for (const [key, file] of Object.entries(AUTOMATION_PROMPT_FILES)) {
    prompts[key] = readFileSync(
      path.join(ROOT, 'runtime', 'prompts', file),
      'utf8',
    ).replaceAll('${PLUGIN_ROOT}', ROOT)
  }
  return { script, prompts, meta: AUTOMATION_WORKFLOW_META }
}

export function loadAutomationChangeWorkflowAssets() {
  const script = readFileSync(
    path.join(ROOT, 'workflows', 'automation-change.workflow.js'),
    'utf8',
  )
  const prompts = {}
  for (const [key, file] of Object.entries(AUTOMATION_PROMPT_FILES)) {
    prompts[key] = readFileSync(
      path.join(ROOT, 'runtime', 'prompts', file),
      'utf8',
    ).replaceAll('${PLUGIN_ROOT}', ROOT)
  }
  return { script, prompts, meta: AUTOMATION_CHANGE_WORKFLOW_META }
}

export async function runDesignWorkflow(ctx, exec, args) {
  if (!exec?.agent) {
    throw new Error('ATD 工作流需要活跃的代理执行上下文。')
  }
  if (!args?.run_dir) {
    throw new Error('atd_run_design_workflow 需要 run_dir。')
  }
  const { script, prompts, meta } = loadWorkflowAssets()
  const run = ctx.workflowEngine.start({
    script,
    meta,
    args: {
      run_dir: args.run_dir,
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

export async function runChangeWorkflow(ctx, exec, args) {
  if (!exec?.agent) {
    throw new Error('ATD 工作流需要活跃的代理执行上下文。')
  }
  for (const required of [
    'run_dir',
    'baseline_dir',
    'new_baseline_dir',
    'old_doc',
    'new_doc',
    'document_id',
    'old_version',
    'new_version',
  ]) {
    if (!args?.[required]) {
      throw new Error(`atd_run_change_workflow 需要 ${required}。`)
    }
  }
  const { script, prompts, meta } = loadChangeWorkflowAssets()
  const run = ctx.workflowEngine.start({
    script,
    meta,
    args: {
      run_dir: args.run_dir,
      baseline_dir: args.baseline_dir,
      new_baseline_dir: args.new_baseline_dir,
      old_doc: args.old_doc,
      new_doc: args.new_doc,
      document_id: args.document_id,
      old_version: args.old_version,
      new_version: args.new_version,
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

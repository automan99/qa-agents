/**
 * 自动化流水线的 DSH 工作流加载与执行。
 *
 * 独立于 lib/workflow.js，避免与 HITL/设计/变更工作流的重构互相干扰。
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 与 lib/workflow.js 保持同一套 CLI 解析顺序。放在这里供统一入口
 * `atd_run_workflow` 调用 `plan-workflow`，避免把子进程逻辑复制进
 * workflow-tool.js（现有静态测试禁止在该文件出现 child_process）。
 */
const CLI_CANDIDATES = [
  {
    // 打包后的 DSH bundle：tools/atd/cli.js 与 lib/ 同级。
    args: [path.join(ROOT, 'tools', 'atd', 'cli.js')],
    cwd: ROOT,
  },
  {
    // 源码仓库：沿用测试/开发环境的 tsx 加载器。
    args: [
      '--import',
      'tsx',
      path.resolve(ROOT, '..', '..', 'tools', 'atd', 'cli.ts'),
    ],
    cwd: path.resolve(ROOT, '..', '..'),
  },
]

function resolveCli() {
  for (const candidate of CLI_CANDIDATES) {
    const target = candidate.args[candidate.args.length - 1]
    if (existsSync(target)) return candidate
  }
  throw new Error('找不到 ATD 工具平面（tools/atd/cli.js 或 tools/atd/cli.ts）。')
}

function parseJsonLoose(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function runCliJson(argv, signal) {
  const cli = resolveCli()
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [...cli.args, ...argv, '--json'],
      {
        cwd: cli.cwd,
        signal,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env },
      },
    )
    return {
      ok: true,
      exitCode: 0,
      data: parseJsonLoose(stdout),
      stdout,
      stderr: '',
    }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error
    const stdout = String(error?.stdout ?? '')
    return {
      ok: false,
      exitCode: typeof error?.code === 'number' ? error.code : 1,
      data: parseJsonLoose(stdout),
      stdout,
      stderr: String(error?.stderr ?? error?.message ?? error),
    }
  }
}

/** 通过工具平面生成 `workflow-plan-ir`；只读，不创建 run。 */
export async function planWorkflowViaCli(args, signal) {
  if (!args?.project) {
    throw new Error('atd_run_workflow 需要 project。')
  }
  const argv = ['plan-workflow', '--project', args.project]
  const docs = Array.isArray(args.docs)
    ? args.docs
    : String(args.docs ?? '')
        .split(/\r?\n/)
        .map((doc) => doc.trim())
        .filter(Boolean)
  for (const doc of docs) {
    argv.push('--doc', doc)
  }
  if (args.root) argv.push('--root', args.root)
  if (args.baseline_dir) argv.push('--baseline-dir', args.baseline_dir)
  if (args.automation) argv.push('--automation', args.automation)
  if (args.intent) argv.push('--intent', args.intent)
  if (
    args.run_dir &&
    existsSync(path.join(String(args.run_dir), 'run.json'))
  ) {
    argv.push('--existing-run', args.run_dir)
  }
  const result = await runCliJson(argv, signal)
  if (!result.ok || !result.data) {
    const detail =
      result.data?.message ?? result.stderr ?? `退出码 ${result.exitCode}`
    throw new Error(`plan-workflow 失败：${detail}`)
  }
  return result.data
}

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
      publish: args.publish === true,
      target_root: args.target_root,
      baseline_dir: args.baseline_dir ?? args.baseline_out,
      baseline_out: args.baseline_out,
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
      publish: args.publish === true,
      target_root: args.target_root,
      baseline_out: args.baseline_out,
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

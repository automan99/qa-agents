import { execFile } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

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

export const WORKFLOW_META = {
  name: 'atd-design',
  description: '运行 ATD 全新测试设计流水线（A1–A9）。',
  whenToUse:
    '当需要为需求文档完成一次完整、带门禁的全新测试设计时使用。',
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

/**
 * 全新测试设计按 HITL 门禁切分的段。
 * `phases` 用于从 run.json.phases 判断段是否完成；`stage`/`phase` 是段末评审目标。
 */
export const DESIGN_SEGMENTS = Object.freeze([
  {
    id: 'seg1',
    file: 'design-seg1.workflow.js',
    phases: ['A1'],
    gate: 'G1',
    stage: 'requirement',
    phase: 'A1',
  },
  {
    id: 'seg2',
    file: 'design-seg2.workflow.js',
    phases: ['A2', 'A3'],
    gate: 'G2',
    stage: 'strategy',
    phase: 'A3',
  },
  {
    id: 'seg3',
    file: 'design-seg3.workflow.js',
    phases: ['A4', 'A5'],
    gate: 'G3',
    stage: 'test_points',
    phase: 'A5',
  },
  {
    id: 'seg4',
    file: 'design-seg4.workflow.js',
    phases: ['A6', 'A7', 'A8'],
    gate: 'G4',
    stage: 'cases',
    phase: 'A8',
    canStopBeforeA8: true,
  },
  {
    // G5 是纯技术门禁，永不触发人工评审。
    id: 'seg5',
    file: 'design-seg5.workflow.js',
    phases: ['A9'],
    gate: 'G5',
    stage: null,
    phase: null,
  },
])

/** 变更流水线按 HITL 门禁切分的段；没有 test_points / strategy 门禁。 */
export const CHANGE_SEGMENTS = Object.freeze([
  {
    id: 'seg1',
    file: 'change-seg1.workflow.js',
    phases: ['C1', 'C2'],
    gate: 'C-G1',
    stage: 'requirement',
    phase: 'C2',
  },
  {
    id: 'seg2',
    file: 'change-seg2.workflow.js',
    phases: ['C3', 'C4', 'C5', 'C6'],
    gate: 'C-G4',
    stage: 'cases',
    phase: 'C6',
  },
  {
    id: 'seg3',
    file: 'change-seg3.workflow.js',
    phases: ['C6B', 'C7'],
    gate: null,
    stage: null,
    phase: null,
  },
])

const WORKFLOWS = {
  design: {
    kind: 'design',
    segments: DESIGN_SEGMENTS,
    promptFiles: PROMPT_FILES,
    meta: WORKFLOW_META,
    runTool: 'atd_run_design_workflow',
    resumeTool: 'atd_resume_design_workflow',
    required: ['run_dir'],
  },
  change: {
    kind: 'change',
    segments: CHANGE_SEGMENTS,
    promptFiles: CHANGE_PROMPT_FILES,
    meta: CHANGE_WORKFLOW_META,
    runTool: 'atd_run_change_workflow',
    resumeTool: 'atd_resume_change_workflow',
    required: [
      'run_dir',
      'baseline_dir',
      'new_baseline_dir',
      'old_doc',
      'new_doc',
      'document_id',
      'old_version',
      'new_version',
    ],
  },
}

/* ------------------------------------------------------------------ */
/* 资源加载                                                            */
/* ------------------------------------------------------------------ */

function normalizeSegment(config, value) {
  if (value === undefined || value === null || value === '') return null
  const needle = String(value)
  const found = config.segments.find(
    (segment) =>
      segment.id === needle ||
      `${config.kind}-${segment.id}` === needle ||
      segment.file === needle ||
      `${config.kind}-${segment.id}.workflow.js` === needle,
  )
  if (!found) {
    throw new Error(
      `未知的 ${config.kind} workflow 段：${needle}；` +
        `可用段：${config.segments.map((segment) => segment.id).join(', ')}`,
    )
  }
  return found
}

function loadAssets(config, segmentValue) {
  const segment = normalizeSegment(config, segmentValue ?? 'seg1') ?? config.segments[0]
  const script = readFileSync(path.join(ROOT, 'workflows', segment.file), 'utf8')
  // 打包后 runtime/ 与 lib/ 同级；源码仓库里 runtime/ 在仓库根。
  const runtimeRoot = existsSync(path.join(ROOT, 'runtime', 'prompts'))
    ? ROOT
    : path.resolve(ROOT, '..', '..')
  const prompts = {}
  for (const [key, file] of Object.entries(config.promptFiles)) {
    prompts[key] = readFileSync(
      path.join(runtimeRoot, 'runtime', 'prompts', file),
      'utf8',
    ).replaceAll('${PLUGIN_ROOT}', ROOT)
  }
  return { script, prompts, meta: config.meta, segment: segment.id }
}

export function loadWorkflowAssets(segment = 'seg1') {
  return loadAssets(WORKFLOWS.design, segment)
}

export function loadChangeWorkflowAssets(segment = 'seg1') {
  return loadAssets(WORKFLOWS.change, segment)
}

/* ------------------------------------------------------------------ */
/* 工具平面与运行状态                                                    */
/* ------------------------------------------------------------------ */

const CLI_CANDIDATES = [
  {
    // 打包后的 DSH bundle：tools/atd/cli.js 与 lib/ 同级。
    args: [path.join(ROOT, 'tools', 'atd', 'cli.js')],
    cwd: ROOT,
  },
  {
    // 源码仓库：沿用测试/开发环境的 tsx 加载器。
    args: ['--import', 'tsx', path.resolve(ROOT, '..', '..', 'tools', 'atd', 'cli.ts')],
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
    const { stdout, stderr } = await execFileAsync(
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
      stderr,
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

function readRun(runDir) {
  const file = path.join(runDir, 'run.json')
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(
      `run.json 不可读（${file}）：` +
        `${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function phaseStatus(run, phase) {
  return run?.phases?.[phase]?.status ?? null
}

/**
 * reopen-review 不会改动阶段状态，而 update-phase 目前不接受 awaiting_review。
 * 在工具面无法直接完成该迁移时，这里用与 tools/atd/locking.ts 相同的
 * O_EXCL 运行锁 + 临时文件原子 rename 写入 run.json，避免并发读看到截断 JSON。
 */
const LOCK_FILE = '.lifecycle.lock'
const LOCK_TIMEOUT_MS = 2000
const LOCK_POLL_MS = 20

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function withRunLock(runDir, body) {
  mkdirSync(runDir, { recursive: true })
  const lockPath = path.join(runDir, LOCK_FILE)
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  let descriptor = -1
  for (;;) {
    try {
      descriptor = openSync(lockPath, 'wx', 0o600)
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      if (Date.now() >= deadline) {
        throw new Error(`等待运行锁超时：${lockPath}`)
      }
      sleepSync(LOCK_POLL_MS)
    }
  }
  try {
    writeSync(descriptor, String(process.pid))
    return body()
  } finally {
    try {
      closeSync(descriptor)
    } catch {
      /* 描述符可能已关闭 */
    }
    try {
      unlinkSync(lockPath)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
}

function writeJsonAtomic(file, data) {
  const temp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}-${Date.now()}-${Math.random()
      .toString(16)
      .slice(2)}.tmp`,
  )
  try {
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    renameSync(temp, file)
  } finally {
    try {
      rmSync(temp, { force: true })
    } catch {
      /* 忽略清理失败 */
    }
  }
}

function markPhaseAwaiting(runDir, phase) {
  withRunLock(runDir, () => {
    const run = readRun(runDir)
    if (!run) return
    run.phases = run.phases ?? {}
    run.phases[phase] = {
      ...(run.phases[phase] ?? {}),
      status: 'awaiting_review',
    }
    writeJsonAtomic(path.join(runDir, 'run.json'), run)
  })
}

function segmentDone(run, segment) {
  return segment.phases.every((phase) => phaseStatus(run, phase) === 'passed')
}

function hitlEnabled(run, stage) {
  if (!stage) return false
  return run?.hitl?.[stage] === true
}

function nextSegmentId(config, stage, phase) {
  const segment = config.segments.find(
    (item) => item.stage === stage && item.phase === phase,
  )
  if (!segment) return null
  const index = config.segments.indexOf(segment)
  return config.segments[index + 1]?.id ?? null
}

/* ------------------------------------------------------------------ */
/* 评审交互                                                            */
/* ------------------------------------------------------------------ */

/**
 * 返回“启动时不能从头执行”的评审：未通过的活动评审，或已通过但尚未
 * 由 resume 工具继续的评审（phase 仍为 awaiting_review）。
 */
async function findBlockingReview(runDir, run, signal) {
  const result = await runCliJson(
    ['list-reviews', '--run-dir', runDir],
    signal,
  )
  const items = Array.isArray(result?.data?.items) ? result.data.items : []
  const active = items.find(
    (item) => item.status === 'open' || item.status === 'changes_requested',
  )
  if (active) return active
  return (
    items.find(
      (item) => phaseStatus(run, item.phase) === 'awaiting_review',
    ) ?? null
  )
}

async function latestReviewForStage(runDir, stage, signal) {
  const result = await runCliJson(
    ['list-reviews', '--run-dir', runDir, '--stage', stage],
    signal,
  )
  const items = Array.isArray(result?.data?.items) ? result.data.items : []
  return items[items.length - 1] ?? null
}

/**
 * 读取当前评审产物里的条目 ID。reopen-review 要求把返工涉及的条目显式列在
 * --items 里；对 test_points 门禁我们传入全部当前测试点，避免因无法在宿主
 * 重算语义哈希而漏掉被 A7.5/A5.5 改动的条目。
 */
function currentReviewItems(runDir, stage) {
  const artifact =
    stage === 'test_points'
      ? 'test-point-ir.json'
      : stage === 'cases'
        ? 'test-case-ir.json'
        : null
  if (!artifact) return []
  const file = path.join(runDir, 'artifacts', artifact)
  if (!existsSync(file)) return []
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const list = stage === 'test_points' ? data?.test_points : data?.test_cases
    if (!Array.isArray(list)) return []
    const key = stage === 'test_points' ? 'id' : 'case_id'
    return list
      .map((item) => item?.[key])
      .filter((value) => typeof value === 'string' && value.length > 0)
  } catch {
    return []
  }
}

function reviewPendingResponse(runDir, info, extra = {}) {
  const blockers =
    Array.isArray(info?.blockers) && info.blockers.length > 0
      ? info.blockers
      : info?.review_id
        ? [`评审 ${info.review_id} 尚未通过`]
        : ['评审尚未通过']
  return {
    status: 'review_pending',
    run_dir: runDir,
    stage: info?.stage ?? null,
    phase: info?.phase ?? null,
    review_id: info?.review_id ?? null,
    error: info?.error ?? 'review_pending',
    blockers,
    ...extra,
  }
}

function failureResponse(runDir, segment, error, extra = {}) {
  return {
    status: 'failed',
    run_dir: runDir,
    segment: segment?.id ?? null,
    error: error instanceof Error ? error.message : String(error),
    ...extra,
  }
}

/* ------------------------------------------------------------------ */
/* 段执行                                                              */
/* ------------------------------------------------------------------ */

function segmentArgs(config, args, segment, startPhase, stopBeforeA8) {
  const result = {
    run_dir: args.run_dir,
    max_parallel: args.max_parallel ?? 4,
    segment: `${config.kind}-${segment.id}`,
  }
  for (const key of [
    'baseline_dir',
    'new_baseline_dir',
    'old_doc',
    'new_doc',
    'document_id',
    'old_version',
    'new_version',
    'envelope_mode',
  ]) {
    if (args[key] !== undefined) result[key] = args[key]
  }
  if (startPhase) result.start_phase = startPhase
  if (stopBeforeA8) result.stop_before_a8 = true
  return result
}

async function executeSegment(
  ctx,
  exec,
  config,
  args,
  segment,
  startPhase,
  stopBeforeA8,
) {
  if (!ctx?.workflowEngine?.start) {
    throw new Error(`${config.runTool} 需要 workflowEngine。`)
  }
  const { script, prompts, meta } = loadAssets(config, segment.id)
  const run = ctx.workflowEngine.start({
    script,
    meta,
    args: {
      ...segmentArgs(config, args, segment, startPhase, stopBeforeA8),
      prompts,
    },
    parent: exec.agent,
    signal: exec.signal,
  })
  try {
    const result = await run.result
    if (result?.error) {
      return {
        failure: result.error,
        stopReason: result.stopReason ?? 'error',
        runId: run.id,
        value: result.value ?? null,
      }
    }
    return {
      failure: null,
      stopReason: result?.stopReason ?? 'completed',
      runId: run.id,
      value: result?.value ?? null,
    }
  } finally {
    await run.dispose?.()
  }
}

/**
 * 从 startIndex 开始连续执行段，遇到已启用 HITL 的段末门禁时打开评审并返回
 * awaiting_review；全部完成返回 completed。
 */
async function runSegments(ctx, exec, config, args, startIndex, startPhase) {
  const runDir = args.run_dir
  const completed = []
  const gates = {}
  let index = startIndex
  let phaseForStart = startPhase

  while (index < config.segments.length) {
    const segment = config.segments[index]
    const runBefore = readRun(runDir)

    let testPointsReview = null
    let stopBeforeA8 = false
    if (
      segment.canStopBeforeA8 &&
      hitlEnabled(runBefore, 'test_points') &&
      !phaseForStart
    ) {
      testPointsReview = await latestReviewForStage(
        runDir,
        'test_points',
        exec.signal,
      )
      stopBeforeA8 = testPointsReview?.status === 'approved'
    }

    let outcome
    try {
      outcome = await executeSegment(
        ctx,
        exec,
        config,
        args,
        segment,
        phaseForStart,
        stopBeforeA8,
      )
    } catch (error) {
      return failureResponse(runDir, segment, error)
    }
    if (outcome.failure) {
      return failureResponse(runDir, segment, outcome.failure, {
        runId: outcome.runId,
        stopReason: outcome.stopReason,
      })
    }

    // 设计 S4：A7.5/A5.5 改动测试点后，A8 前先确认 test_points 评审。
    if (outcome.value?.status === 'stop_before_a8') {
      const check = await runCliJson(
        ['check-review', '--run-dir', runDir, '--stage', 'test_points'],
        exec.signal,
      )
      const data = check.data ?? {}
      if (data.ok === true) {
        // 产物未变，评审仍有效；只续跑 A8，不重复 A6/A7。
        phaseForStart = 'A8'
        continue
      }
      if (data.error === 'review_stale') {
        const reviewId = data.review_id ?? testPointsReview?.review_id
        if (!reviewId) {
          return failureResponse(
            runDir,
            segment,
            'test_points 评审 stale，但找不到可重开的评审 ID。',
          )
        }
        const reopened = await runCliJson(
          (() => {
            const reopenArgs = [
              'reopen-review',
              '--run-dir',
              runDir,
              '--id',
              reviewId,
            ]
            const itemIds = currentReviewItems(runDir, 'test_points')
            if (itemIds.length > 0) reopenArgs.push('--items', itemIds.join(','))
            return reopenArgs
          })(),
          exec.signal,
        )
        if (!reopened.ok || reopened.data?.ok === false) {
          return failureResponse(
            runDir,
            segment,
            reopened.data?.message ?? reopened.stderr ?? '重开评审失败。',
          )
        }
        markPhaseAwaiting(runDir, 'A5')
        return {
          status: 'awaiting_review',
          run_dir: runDir,
          stage: 'test_points',
          phase: 'A5',
          review_id: reopened.data?.review_id ?? reviewId,
          next_segment: segment.id,
          resume_phase: 'A8',
          completed_segments: completed,
          gates,
        }
      }
      return reviewPendingResponse(runDir, {
        stage: 'test_points',
        phase: 'A5',
        review_id: data.review_id ?? testPointsReview?.review_id ?? null,
        error: data.error ?? 'review_pending',
        blockers: data.blockers ?? [],
      })
    }

    phaseForStart = null
    completed.push(segment.id)
    gates[segment.gate ?? segment.id] = 'pass'

    const runAfter = readRun(runDir)
    if (segment.gate && hitlEnabled(runAfter, segment.stage)) {
      const opened = await runCliJson(
        [
          'open-review',
          '--run-dir',
          runDir,
          '--stage',
          segment.stage,
          '--phase',
          segment.phase,
        ],
        exec.signal,
      )
      if (!opened.ok || opened.data?.ok === false) {
        const data = opened.data ?? {}
        if (data.error === 'another_review_open' || data.error === 'reopen_required') {
          return reviewPendingResponse(runDir, {
            stage: data.review?.stage ?? segment.stage,
            phase: data.review?.phase ?? segment.phase,
            review_id: data.review?.review_id ?? null,
            error: data.error,
            blockers: [data.message ?? data.error],
          })
        }
        return failureResponse(
          runDir,
          segment,
          data.message ?? opened.stderr ?? '打开评审失败。',
          { error_code: data.error ?? null },
        )
      }
      return {
        status: 'awaiting_review',
        run_dir: runDir,
        review_id: opened.data.review.review_id,
        stage: segment.stage,
        phase: segment.phase,
        next_segment: config.segments[index + 1]?.id ?? null,
        completed_segments: completed,
        gates,
      }
    }

    index += 1
  }

  return {
    status: 'completed',
    run_dir: runDir,
    completed_segments: completed,
    gates,
  }
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

function validateCommon(config, ctx, exec, args, requireInputs = true) {
  if (!exec?.agent) {
    throw new Error('ATD 工作流需要活跃的代理执行上下文。')
  }
  const required = requireInputs ? config.required : ['run_dir']
  for (const name of required) {
    if (!args?.[name]) {
      throw new Error(`${config.runTool} 需要 ${name}。`)
    }
  }
  if (!ctx?.workflowEngine?.start) {
    throw new Error(`${config.runTool} 需要 workflowEngine。`)
  }
}

async function runWorkflow(config, ctx, exec, args) {
  validateCommon(config, ctx, exec, args)
  const runDir = args.run_dir
  const run = readRun(runDir)

  if (run) {
    const blocking = await findBlockingReview(runDir, run, exec.signal)
    if (blocking) {
      return reviewPendingResponse(runDir, blocking, {
        next_segment: nextSegmentId(config, blocking.stage, blocking.phase),
      })
    }
  }

  let startIndex
  if (args.start_segment) {
    startIndex = config.segments.indexOf(
      normalizeSegment(config, args.start_segment),
    )
  } else if (!run) {
    startIndex = 0
  } else {
    startIndex = config.segments.findIndex(
      (segment) => !segmentDone(run, segment),
    )
    if (startIndex === -1) {
      return {
        status: 'completed',
        run_dir: runDir,
        completed_segments: [],
        gates: {},
        message: '所有阶段已完成。',
      }
    }
  }

  return await runSegments(ctx, exec, config, args, startIndex, null)
}

async function resumeWorkflow(config, ctx, exec, args) {
  validateCommon(config, ctx, exec, args, false)
  const runDir = args.run_dir
  const run = readRun(runDir)
  if (!run) {
    throw new Error(`${config.resumeTool} 需要已初始化的 run.json。`)
  }

  const targetSegment = args.segment
    ? normalizeSegment(config, args.segment)
    : null
  const blocking = await findBlockingReview(runDir, run, exec.signal)

  let stage
  let phase
  let reviewId
  if (blocking) {
    stage = blocking.stage
    phase = blocking.phase
    reviewId = blocking.review_id
  } else if (targetSegment?.stage) {
    stage = targetSegment.stage
    phase = targetSegment.phase
    reviewId = (await latestReviewForStage(runDir, stage, exec.signal))
      ?.review_id
  } else {
    throw new Error(
      `${config.resumeTool} 无法确定要恢复的评审阶段；请提供 segment。`,
    )
  }

  const checked = await runCliJson(
    ['check-review', '--run-dir', runDir, '--stage', stage],
    exec.signal,
  )
  const check = checked.data ?? {}
  if (check.ok !== true) {
    return reviewPendingResponse(
      runDir,
      {
        stage,
        phase,
        review_id: check.review_id ?? reviewId ?? null,
        error: check.error ?? 'review_pending',
        blockers: check.blockers ?? [],
      },
      { next_segment: nextSegmentId(config, stage, phase) ?? targetSegment?.id ?? null },
    )
  }

  const updated = await runCliJson(
    [
      'update-phase',
      '--run-dir',
      runDir,
      '--phase',
      phase,
      '--status',
      'passed',
    ],
    exec.signal,
  )
  if (!updated.ok) {
    throw new Error(
      `${config.resumeTool} 无法把阶段 ${phase} 置为 passed：` +
        `${updated.data?.message ?? updated.stderr}`,
    )
  }

  // 用 run.json.phases 重新推导首个未完成段，而不是简单地取“评审段之后”。
  // 这样重复调用 resume 不会重跑已完成的段；stale 重审后也能直接跳到
  // seg4 中尚未完成的 A8。
  const runAfter = readRun(runDir)
  const nextIndex = config.segments.findIndex(
    (segment) => !segmentDone(runAfter, segment),
  )

  if (nextIndex === -1 || nextIndex >= config.segments.length) {
    return {
      status: 'completed',
      run_dir: runDir,
      completed_segments: [],
      gates: {},
    }
  }

  const nextSegment = config.segments[nextIndex]
  const firstUnpassed = nextSegment.phases.find(
    (item) => phaseStatus(runAfter, item) !== 'passed',
  )
  const startPhase =
    firstUnpassed && firstUnpassed !== nextSegment.phases[0]
      ? firstUnpassed
      : null

  return await runSegments(
    ctx,
    exec,
    config,
    args,
    nextIndex,
    startPhase,
  )
}

export async function runDesignWorkflow(ctx, exec, args) {
  return await runWorkflow(WORKFLOWS.design, ctx, exec, args)
}

export async function runChangeWorkflow(ctx, exec, args) {
  return await runWorkflow(WORKFLOWS.change, ctx, exec, args)
}

export async function resumeDesignWorkflow(ctx, exec, args) {
  return await resumeWorkflow(WORKFLOWS.design, ctx, exec, args)
}

export async function resumeChangeWorkflow(ctx, exec, args) {
  return await resumeWorkflow(WORKFLOWS.change, ctx, exec, args)
}

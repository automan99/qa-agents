import { defineTool } from '@deepseek-ai/dsh-tools'
import { runWorkerPool } from './lib/dispatch.js'
import {
  resumeChangeWorkflow,
  resumeDesignWorkflow,
  runChangeWorkflow,
  runDesignWorkflow,
} from './lib/workflow.js'
import {
  planWorkflowViaCli,
  runAutomationChangeWorkflow,
  runAutomationWorkflow,
} from './lib/automation-workflow.js'

export const name = 'atd-workflows'
export const inject = ['tools', 'workflowEngine']

function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function segmentParameter(description) {
  return {
    type: 'string',
    description,
  }
}

/** resume 计划用 current_step，其余计划取第一个启用的 step。 */
function selectUnifiedStep(plan) {
  const steps = Array.isArray(plan?.steps) ? plan.steps : []
  if (plan?.intent === 'resume') {
    const current = plan.current_step
    const matched = steps.find(
      (step) => step.step_id === current || step.kind === current,
    )
    if (matched) return matched
  }
  return steps.find((step) => step.enabled !== false) ?? null
}

async function runUnifiedWorkflow(ctx, exec, args) {
  const plan = await planWorkflowViaCli(args, exec?.signal)

  if (plan?.confirmation?.required === true && args.confirm !== true) {
    return { plan, requires_confirmation: true, dispatched: false }
  }

  // plan.detected.existing_run 是 run_id，不是路径；派发只使用显式 run_dir。
  const runDir = args.run_dir ?? null
  const step = selectUnifiedStep(plan)
  if (!runDir) {
    return {
      plan,
      requires_run_init: true,
      dispatched: false,
      recommended_first_step: step,
    }
  }
  if (!step) {
    return { plan, dispatched: false, reason: '计划没有可执行的 step。' }
  }

  if (step.kind === 'change') {
    // 变更工作流需要计划不携带的 old_doc/new_doc/version 参数，交给宿主命令。
    return {
      plan,
      requires_host_command: '/atd-test-design:change',
      dispatched: false,
    }
  }

  if (step.kind === 'automation-change' && !args.baseline_dir) {
    return { plan, requires_baseline: true, dispatched: false }
  }

  let result
  if (step.kind === 'automation') {
    result = await runAutomationWorkflow(ctx, exec, {
      run_dir: runDir,
      project: args.project,
      provider: args.provider,
      review: args.review,
      publish: args.publish,
      target_root: args.target_root,
      baseline_dir: args.baseline_dir,
      baseline_out: args.baseline_out,
    })
  } else if (step.kind === 'automation-change') {
    result = await runAutomationChangeWorkflow(ctx, exec, {
      run_dir: runDir,
      baseline_dir: args.baseline_dir ?? args.baseline_out,
      project: args.project,
      provider: args.provider,
      review: args.review,
      publish: args.publish,
      target_root: args.target_root,
      baseline_out: args.baseline_out,
    })
  } else if (step.kind === 'first-design') {
    result = await runDesignWorkflow(ctx, exec, { run_dir: runDir })
  } else {
    return {
      plan,
      dispatched: false,
      reason: `未知的 step kind：${String(step.kind)}`,
    }
  }

  return { plan, dispatched: true, result }
}

export function apply(ctx) {
  ctx.tools.register(
    defineTool({
      name: 'atd_run_design_workflow',
      description:
        '以原生 DSH 分段工作流运行 ATD A1–A9 首次设计流水线。' +
        '从首个未完成的段（或 start_segment）开始连续执行；在已启用 HITL 的' +
        'G1–G4 门禁后打开评审并返回 {status:"awaiting_review", review_id, ' +
        'stage, phase, next_segment}。已有活动评审时返回 review_pending，' +
        '只有 atd_resume_design_workflow 可以继续。G5 不做人工评审。',
      parameters: {
        run_dir: { type: 'string', required: true, description: 'ATD 运行目录' },
        start_segment: segmentParameter(
          '强制起始段：seg1…seg5（默认从 run.json.phases 推导首个未完成段）',
        ),
        max_parallel: {
          type: 'number',
          description: '每批最多的模块设计器数量，默认 4',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await runDesignWorkflow(ctx, exec, args)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'atd_resume_design_workflow',
      description:
        '评审通过后继续 ATD 首次设计分段工作流。先执行 check-review；' +
        '未通过返回 review_pending；通过后把评审阶段置为 passed，并从下一个' +
        '段（或 stop_before_a8 时的 A8）继续，直到下一个已启用 HITL 的门禁' +
        '或全部完成。',
      parameters: {
        run_dir: { type: 'string', required: true, description: 'ATD 运行目录' },
        segment: segmentParameter(
          '刚停下等待评审的段：seg1…seg5（省略时按 awaiting_review 阶段推导）',
        ),
        max_parallel: {
          type: 'number',
          description: '每批最多的模块设计器数量，默认 4',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await resumeDesignWorkflow(ctx, exec, args)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'atd_run_change_workflow',
      description:
        '以原生 DSH 分段工作流运行 ATD C1–C7 变更流水线。需要已初始化的' +
        '变更运行、现有基线以及新旧文档路径。在已启用 HITL 的 C-G1 / C-G4 ' +
        '后打开评审并返回 awaiting_review；已有活动评审时返回 review_pending。',
      parameters: {
        run_dir: { type: 'string', required: true },
        baseline_dir: { type: 'string', required: true },
        new_baseline_dir: { type: 'string', required: true },
        old_doc: { type: 'string', required: true },
        new_doc: { type: 'string', required: true },
        document_id: { type: 'string', required: true },
        old_version: { type: 'string', required: true },
        new_version: { type: 'string', required: true },
        start_segment: segmentParameter(
          '强制起始段：seg1…seg3（默认从 run.json.phases 推导首个未完成段）',
        ),
        max_parallel: {
          type: 'number',
          description: '每批最多的增量设计器数量，默认 4',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await runChangeWorkflow(ctx, exec, args)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'atd_resume_change_workflow',
      description:
        '评审通过后继续 ATD 变更分段工作流。先执行 check-review；未通过返回' +
        'review_pending；通过后把评审阶段置为 passed 并从下一段继续。变更路径' +
        '没有 test_points / strategy 评审，只在 C-G1 / C-G4 启用时停下。' +
        '继续 seg2/seg3 时需要提供与原运行相同的基线与文档参数。',
      parameters: {
        run_dir: { type: 'string', required: true },
        segment: segmentParameter(
          '刚停下等待评审的段：seg1…seg3（省略时按 awaiting_review 阶段推导）',
        ),
        baseline_dir: { type: 'string' },
        new_baseline_dir: { type: 'string' },
        old_doc: { type: 'string' },
        new_doc: { type: 'string' },
        document_id: { type: 'string' },
        old_version: { type: 'string' },
        new_version: { type: 'string' },
        max_parallel: {
          type: 'number',
          description: '每批最多的增量设计器数量，默认 4',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await resumeChangeWorkflow(ctx, exec, args)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'atd_run_automation_workflow',
      description:
        '以原生 DSH 工作流运行 ATD E1–E9、E11 自动化流水线（E10 失败归因' +
        '未单独编排；E12/E-G5 封存与发布经 CLI）：设计、规划、' +
        '脚手架、代码生成、静态校验、预检、执行与评审。默认 provider 为 ' +
        'mock-pytest（仅契约演示）；真实执行请传 pytest-local。',
      parameters: {
        run_dir: { type: 'string', required: true, description: 'ATD 运行目录' },
        project: { type: 'string', required: true, description: '项目标识' },
        provider: {
          type: 'string',
          description: 'mock-pytest（默认）或 pytest-local',
        },
        automation: {
          type: 'boolean',
          description: '是否启用自动化流水线，默认 true',
        },
        review: {
          type: 'boolean',
          description: '是否运行 E11 自动化评审与 E-G4，默认 true',
        },
        publish: {
          type: 'boolean',
          description: '是否运行 E12 发布与 E-G5，默认 false',
        },
        target_root: {
          type: 'string',
          description: 'publish=true 时的目标仓库根目录',
        },
        baseline_dir: {
          type: 'string',
          description:
            'publish=true 时的新基线目录；publish 与 seal 都成功后由封存步骤写入',
        },
        code_root: {
          type: 'string',
          description: '可选代码根目录，默认 <run_dir>/workspace/code',
        },
        max_parallel: {
          type: 'number',
          description: '代码生成阶段的最大并行模块数，默认 4',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await runAutomationWorkflow(ctx, exec, args)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'atd_run_automation_change_workflow',
      description:
        '以原生 DSH 工作流运行 ATD E-C1–E-C5 自动化增量流水线（门禁 ' +
        'E-C-G1–E-C-G5，E-C-G5 通过后封存新基线）：变更集、' +
        '增量规划、增量脚手架、回归执行与回归评审；publish=true 时在封存后' +
        '发布代码并运行 E-G5。',
      parameters: {
        run_dir: { type: 'string', required: true, description: '新运行目录' },
        baseline_dir: {
          type: 'string',
          required: true,
          description: '已发布基线目录',
        },
        project: { type: 'string', required: true, description: '项目标识' },
        provider: {
          type: 'string',
          description: 'mock-pytest（默认）或 pytest-local',
        },
        review: {
          type: 'boolean',
          description: '是否运行 E-C5 回归评审与 E-G4，默认 true',
        },
        publish: {
          type: 'boolean',
          description:
            '是否在 E-C-G4 后发布、封存基线并运行 E-G5，默认 false',
        },
        target_root: {
          type: 'string',
          description: 'publish=true 时的目标仓库根目录',
        },
        code_root: {
          type: 'string',
          description: '可选代码根目录，默认沿用增量计划的 code_root',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await runAutomationChangeWorkflow(ctx, exec, args)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'atd_run_workflow',
      description:
        'DSH 统一入口：先调用确定性 Run Router（plan-workflow）生成计划，确认后' +
        '按计划的第一个启用 step 派发首次设计、变更、自动化或自动化增量工作流。' +
        'confirmation.required 为 true 且 confirm 不为 true 时只返回计划；' +
        '没有 run_dir 时返回 requires_run_init；变更 step 需要宿主执行 ' +
        '/atd-test-design:change。',
      parameters: {
        project: { type: 'string', required: true, description: '项目标识' },
        docs: {
          type: 'string',
          description: '换行分隔的文档路径；纯自动化场景可省略',
        },
        root: {
          type: 'string',
          description: 'ATD 根目录，默认 .atd',
        },
        baseline_dir: {
          type: 'string',
          description: '可选基线目录；automation-change 必填，publish 时作为封存目标',
        },
        automation: {
          type: 'string',
          description: 'off | auto（默认） | full',
        },
        intent: {
          type: 'string',
          description: 'auto（默认） | design | change | automation',
        },
        run_dir: {
          type: 'string',
          description: '已初始化的运行目录；存在 run.json 时按 resume 规划',
        },
        confirm: {
          type: 'boolean',
          description: '确认执行计划，默认 false（只返回计划）',
        },
        provider: {
          type: 'string',
          description: '传给自动化工作流：mock-pytest（默认）或 pytest-local',
        },
        review: {
          type: 'boolean',
          description: '传给自动化工作流：是否运行评审与 E-G4，默认 true',
        },
        publish: {
          type: 'boolean',
          description: '传给自动化工作流：是否发布、封存并运行 E-G5，默认 false',
        },
        target_root: {
          type: 'string',
          description: '传给自动化工作流：publish=true 时的目标仓库根目录',
        },
        baseline_out: {
          type: 'string',
          description: '传给自动化工作流：发布后封存的新基线目录',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await runUnifiedWorkflow(ctx, exec, args)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'atd_run_case_workers',
      description:
        '通过受控本地 worker pool 认领并执行用例设计任务。任务来自确定性' +
        '文件队列，每个任务启动一次 worker.workflow.js；worker 只写草稿，' +
        '合并与门禁仍由工具平面执行。',
      parameters: {
        run_dir: { type: 'string', required: true, description: 'ATD 运行目录' },
        stage: {
          type: 'string',
          required: true,
          description: '队列阶段，例如 A6',
        },
        tasks: {
          type: 'array',
          required: true,
          description: '任务信封数组',
        },
        prompt: {
          type: 'string',
          required: true,
          description: '传给每个 worker 的角色 prompt',
        },
        max_workers: {
          type: 'number',
          description: '并发 worker 数量，默认 4',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render,
      },
      async execute(args, exec) {
        return await runWorkerPool(ctx, exec, args)
      },
    }),
  )
}

import { defineTool } from '@deepseek-ai/dsh-tools'
import { runChangeWorkflow, runDesignWorkflow } from './lib/workflow.js'

export const name = 'atd-workflows'
export const inject = ['tools', 'workflowEngine']

function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

export function apply(ctx) {
  ctx.tools.register(
    defineTool({
      name: 'atd_run_design_workflow',
      description:
        '以原生 DSH 工作流运行 ATD A1–A9 首次设计流水线。' +
        '运行目录必须已初始化，文档必须已解析。',
      parameters: {
        run_dir: { type: 'string', required: true, description: 'ATD 运行目录' },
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
      name: 'atd_run_change_workflow',
      description:
        '以原生 DSH 工作流运行 ATD C1–C7 变更流水线。需要' +
        '已初始化的变更运行、现有基线以及新旧文档路径。',
      parameters: {
        run_dir: { type: 'string', required: true },
        baseline_dir: { type: 'string', required: true },
        new_baseline_dir: { type: 'string', required: true },
        old_doc: { type: 'string', required: true },
        new_doc: { type: 'string', required: true },
        document_id: { type: 'string', required: true },
        old_version: { type: 'string', required: true },
        new_version: { type: 'string', required: true },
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
}

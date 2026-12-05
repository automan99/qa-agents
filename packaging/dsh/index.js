import { defineTool } from '@deepseek-ai/dsh-tools'
import { assertCapabilities } from './lib/capabilities.js'
import { runAtdCli } from './lib/cli.js'
import { executeConsoleTool } from './lib/console.js'
import { registerHooks } from './lib/hooks.js'
import { registerSkills } from './lib/skills.js'
import { TOOL_SPECS } from './lib/tools.js'

export const name = 'atd-test-design'
export const inject = ['tools', 'skills']

function renderResult(_args, value) {
  const text = value.ok
    ? value.stdout || '（无输出）'
    : `退出码 ${value.exitCode}\n${value.stderr || value.stdout}`
  return [{ type: 'text', text }]
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

export function apply(ctx) {
  assertCapabilities(ctx)
  registerSkills(ctx)
  registerHooks(ctx)

  for (const spec of TOOL_SPECS) {
    const nodeTool = spec.transport === 'node'
    ctx.tools.register(
      defineTool({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: nodeTool ? renderJson : renderResult,
        },
        async execute(args, exec) {
          if (nodeTool) return await executeConsoleTool(args, exec)
          return runAtdCli(spec.buildArgs(args), exec.signal)
        },
      }),
    )
  }
}

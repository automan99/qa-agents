// 通用 worker 工作流：一个任务信封 → 一次 agent 调用 → 一个结果信封。
// 由 runWorkerPool 通过 ctx.workflowEngine.start 启动，参数为
// { envelope, prompt }。worker 只产出草稿，不推进阶段、门禁或覆盖率。

const envelope = args.envelope || {}
const prompt = args.prompt || ''

const result = await agent(prompt, { label: envelope.task_id })

return { status: 'completed', task_id: envelope.task_id, result }

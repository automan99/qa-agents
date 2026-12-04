# ATD 运行时契约（Runtime Contract）

本文件定义每个适配器（adapter）都必须提供的与宿主无关能力。它是一份设计契约，不是可执行接口。

## AgentRuntime

- `capabilities() -> RuntimeCapabilities`
- `create_agent(profile: AgentProfile, task: AgentTask) -> AgentHandle`
- `execute_agent(handle: AgentHandle) -> AgentResult`
- `cancel_agent(agent_id: str) -> None`
- `dispose_agent(agent_id: str) -> None`

## SkillRuntime

- `discover_skills(query: SkillQuery) -> SkillMetadata[]`
- `load_skill(skill_id: str, version: str | None) -> SkillDefinition`

## WorkflowRuntime

- `execute_workflow(workflow: WorkflowDefinition, inputs: dict) -> WorkflowResult`

## ContextRuntime

- `build_context(task: AgentTask) -> AgentContext`
- `compact_context(context: AgentContext) -> AgentContext`

## ToolRuntime

- 工具以 `tools/atd/tool_contract.json` 中的稳定名称寻址。
- 主机可以把它们暴露为 MCP 工具、原生工具或 CLI 包装层。
- 对于相同输入，工具输出必须是确定性的。

## 适配器义务

- 把每项能力映射为 `native`、`adapted`、`emulated` 或 `unverified`。
- 不要把主机特定代码放入 `core/` 和核心资产（canonical assets）。
- 强制项目隔离和最小权限的工具访问。
- 在所有主机之间保持产物路径和公共外层字段一致。
- 以标准 `audit.jsonl` 格式发出审计事件。
- 在上下文压缩（compaction）之前，把持久事实检查点写入产物。
- 当所需能力未经验证时，默认拒绝（fail closed）。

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

## ExecutionAdapter

执行适配器（ExecutionAdapter）把自动化计划落到具体执行引擎（provider）。它只负责执行与采集，不做通过判定。

- `capabilities() -> AdapterCapabilities`：声明支持的 `scenes`、`env_types`、引擎版本和必需的外部命令。
- `preflight(input) -> PreflightReport`：输入为 environment profile 与自动化计划；只报告，不修改环境，阻断项由工具平面裁决。
- `execute(input) -> RawExecutionResult`：输入为执行计划与受控工作区；只运行并采集原始报告，不做通过判定。
- `parse(raw) -> ExecutionReport`：把原始结果结构化为执行报告，必须保留原始报告路径与哈希。也可以由工具平面的 `record-execution` 统一做规范化；此时适配器只返回原始结果。

### 约束

- 适配器是不可信组件（untrusted）：它只执行并返回原始结果。
- 工具平面负责哈希、分类（通过/失败/环境失败/flaky）与门禁计算。
- 适配器不得写 `run.json`、门禁结果、覆盖台账或审计事件。
- `mock-*` provider 只用于契约与门禁测试；真实保障必须使用真实 provider。

### Provider

| Provider | 用途 | 依赖 |
|---|---|---|
| `mock-pytest` | 仅 conformance：返回确定性伪造执行结果，不运行真实代码 | 无 |
| `pytest-local` | 本地 `common` 场景的常规执行 | Python、pytest |

## 适配器义务

- 把每项能力映射为 `native`、`adapted`、`emulated` 或 `unverified`。
- 不要把主机特定代码放入 `core/` 和核心资产（canonical assets）。
- 强制项目隔离和最小权限的工具访问。
- 在所有主机之间保持产物路径和公共外层字段一致。
- 以标准 `audit.jsonl` 格式发出审计事件。
- 在上下文压缩（compaction）之前，把持久事实检查点写入产物。
- 当所需能力未经验证时，默认拒绝（fail closed）。

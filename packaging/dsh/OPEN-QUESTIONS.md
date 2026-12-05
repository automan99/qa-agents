# DSH 待确认问题（Open Questions）

已根据官方文档确认：

- Cordis 插件形态：函数/对象/类导出 `apply(ctx)`，并带有
  `name` 和可选的 `inject`。
- 插件包格式：`package.json` 含 `dsh.bundle.patch`、`cordis.patch.yml`，
  并通过 `dsh plugin --profile <name> add <path>` 安装。
- 最新发布的 DSH：`0.2.2-rc.5`（npm `latest`），Node `>=24.9.0`。
- Web 和 Desktop 使用不同 profile；需要分别安装同一个插件包。
- 工具：`ctx.tools.register(defineTool({...}))`，带有类型化参数、标准输出和 `exec.signal`。
- 技能：`ctx.skills.register({ name, description, content, provider, invocation })`。
- Workflow（工作流）：`ctx.workflowEngine.start({script, meta, args, parent, signal})`；
  脚本可使用 `agent()`、`parallel()`、`pipeline()`、`phase()` 和 `log()`。
- 子代理：宿主 `subagent` 工具，由 `ctx.subagents` 提供方支撑。

仍需针对目标安装验证：

1. Desktop 应用的具体构建版本，以及其插件管理器对本地目录/tarball 的行为。
2. 所选 Web/Desktop 预设是否会组合 `dsh-tool-workflow`，从而出现
   `atd_run_design_workflow`；否则使用顺序执行的技能路径。
3. 对插件包宿主侧 Node 子进程的沙箱/审批策略。
4. Desktop profile 是否应自动加载 `atd-pipeline` 技能。
5. 原生设计与变更工作流已实现。其提示词和 JSON 交接由合成录制夹具以及一次实时 Claude CLI 冒烟响应
   （`evaluation/model-fixtures/live/`）覆盖。由模型驱动的 DSH 工作流运行仍待完成，并且会消耗提供方配额；在声称完整宿主级模型兼容之前应运行它。
6. pre-tool-use 路径防护通过 `ctx.on('tools/pre-execute')` 注册，并以
   `ctx.hooks.register` 作为回退。注册已在 DSH `0.2.2-rc.5` 上验证
   （`apply()` 注册了 2 个 hook）；从 handler 抛出异常是拒绝执行还是仅记录日志仍未验证。
7. 已在隔离 `DSH_HOME` 中使用 DSH `0.2.2-rc.5` 验证插件包组合
   （`--dump-config` + 真实 `apply()`；当前 registry 为 57 个工具、59 个技能、2 个 hook、2 个工作流工具）。
   `atd_console` 加入后需重跑一次宿主级 `apply()`。参见
   `evaluation/dsh-live-verification.md`。
8. 当缺少 `ctx.tools`/`ctx.skills` 时，插件包现在采用默认拒绝（fail closed）策略
   （`lib/capabilities.js`）。需要验证宿主如何呈现抛出的 `apply()` 错误（插件加载失败还是悄悄跳过）。
9. 如果 Desktop 构建落后于 npm，是否应把 `engines.dsh` 收窄到确切的 Desktop 构建。

参考资料：

- https://deepseek-harness.github.io/deepseek-harness/
- https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/extension-cookbook.md
- https://deepseek-harness.github.io/deepseek-harness/develop/basic/publish.md
- https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/workflow.md

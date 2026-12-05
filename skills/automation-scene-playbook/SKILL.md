---
name: automation-scene-playbook
description: 自动化场景手册：说明 common、browser、mcp、desktop 四类场景的适用范围与前置条件；当前仅实现本地 pytest 的 common 场景，browser/mcp/desktop 依赖 automation-session 与 lingce 且尚未实现，不得声称支持。
version: 1.0.0
---

# 自动化场景手册（Automation Scene Playbook）

## 何时使用

- 规划或执行自动化时，需要为用例选择场景（scene）并说明依据。
- 用例请求 `browser` / `mcp` / `desktop`，需要判断能否执行以及如何上报不支持。
- 对应阶段：`AUTO-E7`、`AUTO-E8`。

## 场景清单与实现状态

| 场景 | 用途 | 当前实现状态 |
|---|---|---|
| `common` | 纯逻辑、接口、文件与本地进程的 pytest 测试 | **已实现**：本地 `pytest`（`pytest-local`） |
| `browser` | 浏览器/Web UI 交互 | **未实现**：需要 `automation-session` + lingce |
| `mcp` | MCP 工具与协议交互 | **未实现**：需要 `automation-session` + lingce |
| `desktop` | 桌面应用 UI 操作 | **未实现**：需要 `automation-session` + lingce |

重要事实：当前工具平面只接线了本地 pytest 的 `common` 场景。
`automation-plan-ir` 可以为用例声明 `browser` / `mcp` / `desktop`，但执行侧没有对应
适配器；`automation-session` 与 lingce 集成尚不存在。**不得声称这些场景已支持或已执行。**

## 如何选择 `common` 场景

优先使用 `common`，除非用例的核心风险只能通过真实 UI 或协议交互验证。

- 接口契约、业务逻辑、数据校验、异常与边界 → `common`。
- 文件/配置/进程级行为 → `common`，必要时用本地子进程。
- 需要真实浏览器渲染、MCP 工具发现或桌面控件操作 → 不属于 `common`，
  按未实现场景上报，不得用 mock 伪装。

场景选择写入 `automation-plan-ir` 的 `scenes` 字段（如 `["common"]`），
由规划和执行工具读取；代理不改写工具产物。

## 预检要求（`common`）

执行前必须通过预检，任一项失败即 fail closed：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" preflight-execution \
  --run-dir "<run_dir>" --provider pytest-local --json
```

- `python_not_available`：本地无可用 Python。
- `pytest_not_available`：`python3 -m pytest` 不可用。
- `code_root_missing`：`code-manifest` 指向的代码根不存在。

预检失败时不写执行报告、不声称已运行、不进入 E-G3。

## 请求不支持场景时如何上报

当用例或计划要求 `browser` / `mcp` / `desktop`：

1. 明确说明该场景当前未实现，并指出依赖 `automation-session` + lingce。
2. 不要降级为 `mock-pytest` 冒充真实交互，也不要声称该用例已验证。
3. 把该用例标记为无法执行/待能力建设，附计划中的 `scenes` 与原因。
4. 将其归因到 `capability_missing`（见 `automation-failure-triage`），
   交由用户决定是否建设能力或调整用例范围。
5. 其余 `common` 用例可正常预检与执行，不受阻断。

## 硬性约束

- 不声称 `browser` / `mcp` / `desktop` 已支持、已执行或已通过。
- 不伪造执行证据或覆盖率；`automation-coverage-ir` 只由工具平面计算。
- 场景能力缺失按 `capability_missing` 处理，不靠放宽断言或 mock 掩盖。

# DSH 适配器（Cordis 插件包）

状态：基于官方 Cordis 插件模型构建的**可安装插件包**。适配器是一个 Cordis 插件 `dsh-atd-test-design`，外加核心资产和 Node 工具平面。

## 插件包布局

```
package.json          dsh.bundle.patch -> ./cordis.patch.yml
cordis.patch.yml      插入 id atd-test-design
index.js              apply(ctx)：注册技能 + atd_* 工具
lib/cli.js            使用 exec.signal 运行 Node 工具平面
lib/console.js        启动/停止/查询随附控制台（atd_console）
lib/skills.js         为 skills/ 和 methods/ 调用 ctx.skills.register
lib/tools.js          工具规格 + CLI argv 映射
skills/ methods/ ...  build.mjs 复制的核心资产
tools/atd/            确定性 Node 工具平面（开发态 cli.ts，发布态 cli.js）
runtime/prompts/      子代理角色提示词
workflows/            候选 DAG 工作流（不自动安装）
```

## 安装

```bash
dsh plugin --profile atd add ./dist/dsh
dsh --profile atd --dump-config
dsh --profile atd
```

## 与官方 DSH 扩展点的映射

| ATD 关注点 | DSH 机制 |
|---|---|
| 确定性工具 | `ctx.tools.register(defineTool(...))` |
| 技能 | `ctx.skills.register({name, description, content, invocation})` |
| 代理角色 | 宿主 subagent 工具/提供方；提示词位于 `runtime/prompts/` |
| DAG/工作流 | 宿主工作流引擎；候选 YAML 位于 `workflows/` |
| Hook/审计 | 如有需要，使用 `ctx.on('agent/pre-step' | 'tools/pre-execute' | 'tools/post-execute', ...)` |
| 产物存储 | 项目本地的 `.atd/` 目录 |
| 生命周期 | Cordis Fiber；注册会自动释放 |

## 需要针对目标安装验证

- DSH 的确切版本和 `engines.dsh` 范围。
- 所选 profile 中是否存在 `dsh-tool-subagent` / `dsh-tool-workflow`。
- 宿主侧 Node 子进程的沙箱/审批策略。
- profile 的 persona 是否应自动加载 `atd-pipeline`。

官方文档：<https://deepseek-harness.github.io/deepseek-harness/>

# DSH 实时验证（2026-12-04）

## 已验证范围

使用隔离的 `DSH_HOME` 和 npm 安装的目标 DSH 系列：

- DSH 包：`@deepseek-ai/dsh@0.2.2-rc.5`
- `@deepseek-ai/dsh-tools`：`0.0.1-rc.1`
- Node：`v22.23.2`
- 插件包：`build.py --target dsh` 的输出（`dist/dsh`）

已验证：

1. **Profile 组合** —— 包含
   `bundles: ["@deepseek-ai/dsh-base", "dsh-atd-test-design"]` 的 profile 可通过
   `dsh --profile <name> --dump-config` 组合成功（退出码 0）。组合后的配置包含：
   - `atd-test-design` → `dsh-atd-test-design`
   - `atd-workflows` → `dsh-atd-test-design/workflow-tool.js`
2. **对真实宿主包的插件 apply** —— 使用真实 `@deepseek-ai/dsh-tools` 调用
   `apply(ctx)` 成功，并注册：
   - **87 个工具**（当前 registry 数量；本文件 2026-12-04 的 apply 记录早于 `atd_console` 以及统一入口/用例导入导出工具，宿主级 apply 需重跑）
   - **67 个技能**
   - **2 个 hook**：`tools/pre-execute`、`tool/pre-execute`
   - **8 个工作流工具**（来自 `workflow-tool.js`，使用 stub
     `ctx.workflowEngine`）：`atd_run_design_workflow`、
     `atd_resume_design_workflow`、`atd_run_change_workflow`、
     `atd_resume_change_workflow`、`atd_run_case_workers`、
     `atd_run_automation_workflow`、`atd_run_automation_change_workflow`、
     `atd_run_workflow`
3. **工具形状** —— 注册的工具暴露 `name`、`description`、
   `parameters`、`output`、`execute`；技能暴露 `name`、`description`、
   `content`、`provider`、`invocation`，与预期的宿主形状一致。

## 未验证

- 未执行由模型驱动的 DSH 运行（`atd_run_design_workflow` /
  `atd_run_change_workflow`）；这需要提供方凭据并消耗模型配额。
- 从 pre-tool-use handler 抛出异常时，是拒绝执行还是仅记录日志。
- 原生工作流中的 Human Approval / Loop 节点语义。
- Desktop profile（仅组合了无头/组合 profile）。

## 复现

```bash
npm install --prefix /tmp/atd-dsh-target @deepseek-ai/dsh@0.2.2-rc.5
node build.mjs --target dsh --out /tmp/atd-dist-live
cp -a /tmp/atd-dist-live/dsh /tmp/atd-dsh-target/node_modules/dsh-atd-test-design

mkdir -p /tmp/atd-dsh-home/profiles/atdtest
ln -s /tmp/atd-dsh-target/node_modules /tmp/atd-dsh-home/profiles/atdtest/node_modules
cat > /tmp/atd-dsh-home/profiles/atdtest/package.json <<'JSON'
{
  "name": "dsh-profile-atdtest",
  "private": true,
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "dsh-atd-test-design"]
    }
  }
}
JSON

DSH_HOME=/tmp/atd-dsh-home \
  /tmp/atd-dsh-target/node_modules/.bin/dsh --profile atdtest --dump-config
```

Apply 检查：在 profile 内使用一个小型 Node 模块，导入 `dsh-atd-test-design`，并用 stub `tools`/`skills`/`on` 能力调用 `apply()`，然后统计注册数量。实际使用的检查记录在会话日志中；当插件包位于某个 profile 的 `node_modules` 下时，`evaluation/dsh_apply_smoke.mjs` 是可复用形式。

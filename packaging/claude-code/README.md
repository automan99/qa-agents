# Claude Code 插件包

由 `node build.mjs --target claude-code --out dist` 生成到 `dist/claude-code/`：

- `.claude-plugin/plugin.json`
- `commands/`（`run`、`status`、`automate`、`automation-run`、`automation-review`、`cases`、`design`、`change`、`console`）
- `hooks/hooks.json`（pre-tool-use 路径防护 + stop 决策等待检查）
- `agents/`（完整角色名单）
- `skills/`、`rules/`、`schemas/`、`orchestration/`、`tools/`
- `runtime/contracts/`、`runtime/profiles/`、`runtime/capabilities/`
- `console/`（单文件服务 + 前端静态资源）

安装方式二选一：

```bash
# 仓库根的 .claude-plugin/marketplace.json 把 dist/claude-code 声明为本地插件
claude plugin marketplace add ./
claude plugin install atd-test-design@atd-local

# 或使用宿主提供的本地插件目录安装入口
```

暴露的命令：

```
/atd-test-design:run <docs...> [--project NAME] [--automation off|auto|full]
/atd-test-design:status [--run-dir <run>] [docs...] [--project NAME]
/atd-test-design:automate --run-dir <run> [--project NAME] [--code-root DIR]
/atd-test-design:automation-run --run-dir <run> [--code-root DIR]
/atd-test-design:automation-review --run-dir <run>
/atd-test-design:cases import <source> --run-dir <run> --project <id>
/atd-test-design:cases export <test-case-ir.json> --out <dir>
/atd-test-design:design <docs...> [--project NAME]
/atd-test-design:change <new-docs...> --project NAME --baseline PATH
/atd-test-design:console [--stop] [--port N]
```

`run` 是统一入口：`plan-workflow` 生成计划并等待确认，再按 step 执行全新测试设计、变更或
自动化；`design` 与 `change` 保留为显式别名。`design` 跑完 A1–A9 及 G1–G5；`change` 跑
C1–C7，包含 C-G4、生命周期校验和不可变基线发布。`console` 启动本地控制台并把 URL 写入
`.atd/console.json`（0600）。控制台读取插件内置规则（只读）和工作区覆盖层；编辑内置规则会
写入同 ID 的 `project` 作用域覆盖，内置文件不变。

文档可以是 Markdown/文本、OpenAPI（已解析 components/refs）、PDF、DOCX、XLSX，或带
`antiword` 的旧式 `.doc` / 内置 SheetJS 解析的旧式 `.xls`。设置 `ATD_ALLOWED_ROOTS` 可限制
运行/基线/输出路径；随附的 `hooks/hooks.json` 会为 Bash/Write/Edit/Read 安装相同的允许列表
防护。自定义脱敏模式使用 `--redaction-patterns`，`--block-on-redactions` 会在检测到敏感值时
停止解析。生命周期批准还要求通过的评审/回归报告，并获取带日志恢复的排他运行锁。

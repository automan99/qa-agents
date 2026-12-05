# Claude Code 插件包（M5）

由 `build.py` 生成到 `dist/claude-code/`：

- `.claude-plugin/plugin.json`
- `commands/design.md`、`commands/change.md`、`commands/console.md`
- `hooks/hooks.json`（pre-tool-use 路径防护）
- `agents/`（完整角色名单）
- `skills/`、`rules/`、`schemas/`、`orchestration/`、`tools/`
- `runtime/contracts/`、`runtime/profiles/`、`runtime/capabilities/`
- `console/`（单文件服务 + 前端静态资源）

使用宿主的插件命令把生成的目录安装为本地插件。暴露的命令：

```
/atd-test-design:design <docs...>
/atd-test-design:change <new-docs...> --project NAME --baseline PATH
/atd-test-design:console [--stop] [--port N]
```

`design` 运行 A1–A9 阶段及 G1–G5。`change` 运行 C1–C7，包含 C-G4、生命周期校验和不可变基线发布。`console` 启动本地控制台并把 URL 写入 `.atd/console.json`（0600）。控制台读取插件内置规则（只读）和项目覆盖层（默认 `$PWD/rules`）；编辑内置规则会写入同 ID 的 `project` 作用域覆盖，内置文件不变。

文档可以是 Markdown/文本、OpenAPI（已解析 components/refs）、PDF、DOCX 或 XLSX；旧式 `.doc`/`.xls` 会被拒绝并提示转换。设置 `ATD_ALLOWED_ROOTS` 可限制运行/基线/输出路径；随附的 `hooks/hooks.json` 会为 Bash/Write/Edit/Read 安装相同的允许列表防护。自定义脱敏模式使用 `--redaction-patterns`，`--block-on-redactions` 会在检测到敏感值时停止解析。生命周期批准还要求通过的评审/回归报告，并获取带日志恢复的排他运行锁。

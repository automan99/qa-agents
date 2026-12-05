# ATD Console

本地 Web 控制台：运行/代理/产物/规则/能力/设置。它只读运行数据，规则编辑是唯一写操作。

## 规则来源与写入

控制台读取两层规则：

- 插件内置规则（`<插件根>/rules`）：只读；内置强制规则不可编辑。
- 项目覆盖层（默认 `<--root 的父目录>/rules`）：可写。可用 `--rules-root` 指定其他目录。

编辑内置规则时，控制台在覆盖层写入同 ID、`project` 作用域的覆盖规则，内置文件保持不变。
新规则只能使用 `project` 或 `user` 作用域。

工具面调用优先使用 `cli.js` / `dist/cli.js` / `cli.ts`。

## 主题

- **默认深色**；右上角太阳/月亮按钮切换浅色。选择写入 `localStorage` 的 `atd-theme`。
- 浅色是同一套 token 的可选映射，不是独立样式；所有页面共享同一组变量。
- token 定义在 `console/web/src/styles.css`：`--canvas`、`--surface`、`--surface-2`、
  `--border`、`--text`、`--text-muted`、`--accent`、`--accent-ink`、`--track` 等。
- 字体为 Inter Variable 与 JetBrains Mono，随前端构建本地打包，不依赖外网。
- 指引页的流水线是横向轨道：上方为阶段与门禁节点，轨道下方是「阶段职责」表和
  「门禁检查」说明。

## 开发

```bash
npm --prefix console install
npm --prefix console/web install
npm --prefix console run dev        # 后端，127.0.0.1:5174
npm --prefix console/web run dev    # 前端，Vite 代理 /api 到 5174
```

浏览器打开 Vite 地址，首次带 `?token=<token>`；token 会存入 `localStorage`。

## 构建与运行

```bash
npm --prefix console run build        # esbuild 单文件 dist/main.js
npm --prefix console/web run build    # 前端静态资源 dist/
node console/dist/main.js --root .atd --rules-root ./rules
```

`main.js` 会写入 `.atd/console.json`（0600）：

```json
{"port":5174,"token":"…","pid":1234,"started_at":"…"}
```

正常退出（SIGINT/SIGTERM）时删除该文件；pid 不匹配时不会删除别人的实例。

## 插件命令

安装生成的插件后：

```
/atd-test-design:console
/atd-test-design:console --stop
```

## 测试

```bash
npm --prefix console test
npm --prefix console/web test
```

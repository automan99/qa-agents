# ATD Console

本地 Web 控制台：运行/代理/产物/规则/能力/设置。它只读运行数据，规则编辑是唯一写操作。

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
node console/dist/main.js --root .atd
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

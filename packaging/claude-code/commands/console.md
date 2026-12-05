---
description: 启动 ATD 本地控制台
argument-hint: [--stop] [--port N]
---

# ATD Console

启动或停止本地 ATD 控制台。控制台只读运行数据；规则编辑是唯一写操作。不要在这里运行设计/变更流水线。

## 启动

先检查 `.atd/console.json`。如果文件存在且其中的 `pid` 仍在运行（`kill -0 <pid>` 成功），直接输出文件里的 URL，不要重复启动：

```
http://127.0.0.1:<port>/?token=<token>
```

否则启动：

```bash
mkdir -p .atd
if [ -f .atd/console.json ]; then
  PID=$(node -e "process.stdout.write(String(JSON.parse(require('node:fs').readFileSync('.atd/console.json','utf8')).pid))")
  if ! kill -0 "$PID" 2>/dev/null; then rm -f .atd/console.json; fi
fi
umask 077
nohup node "${CLAUDE_PLUGIN_ROOT}/console/main.js" \
  --root "$PWD/.atd" \
  --web-root "${CLAUDE_PLUGIN_ROOT}/console/web/dist" \
  > .atd/console.log 2>&1 &
chmod 600 .atd/console.log
for i in $(seq 1 50); do [ -f .atd/console.json ] && break; sleep 0.1; done
```

如果用户传了 `--port <N>`，在启动命令后加 `--port <N>`。

然后读取 `.atd/console.json`，向用户输出：

```
ATD 控制台已启动：http://127.0.0.1:<port>/?token=<token>
```

如果 `.atd/console.json` 没有出现，读取 `.atd/console.log` 并报告错误，停止。

## 停止

用户传 `--stop` 时：

```bash
node --input-type=module - <<'JS'
import { existsSync, readFileSync, unlinkSync } from 'node:fs';

const path = '.atd/console.json';
if (!existsSync(path)) {
  console.log('ATD console is not running');
  process.exit(0);
}
const data = JSON.parse(readFileSync(path, 'utf8'));
try {
  process.kill(Number(data.pid), 'SIGTERM');
} catch (error) {
  if (error.code !== 'ESRCH') throw error;
}
try {
  unlinkSync(path);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
console.log('ATD console stopped');
JS
```

## 约束

- 只绑定 `127.0.0.1`；URL 含 token，不要把它写进产物或提交。
- 不修改运行产物、门禁或生命周期；规则编辑通过 API 校验后写入。
- 控制台读取插件内置规则（只读）和项目覆盖层（默认 `$PWD/rules`）；编辑内置规则会生成
  同 ID 的 `project` 作用域覆盖，内置文件不变。内置强制规则在控制台中只读。
- 控制台正常退出时会删除自己的 `.atd/console.json`；pid 不匹配时不要删除别人的实例。
- 启动失败时报告日志，不要伪造 URL。

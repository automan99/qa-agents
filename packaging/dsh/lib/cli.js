import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
export const CLI_PATH = path.join(PLUGIN_ROOT, 'tools', 'atd', 'cli.js')

function abortError() {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('操作已中止。', 'AbortError')
  }
  const error = new Error('操作已中止。')
  error.name = 'AbortError'
  return error
}

/**
 * 运行 ATD Node 工具平面。
 * @param {string[]} argv cli.js 之后的 CLI 参数
 * @param {AbortSignal | undefined} signal 宿主取消信号
 * @returns {Promise<{ok: boolean, exitCode: number, stdout: string, stderr: string}>}
 */
export async function runAtdCli(argv, signal) {
  if (signal?.aborted) throw abortError()
  const node = process.execPath
  try {
    const { stdout, stderr } = await execFileAsync(node, [CLI_PATH, ...argv], {
      signal,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env },
    })
    return { ok: true, exitCode: 0, stdout, stderr }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw abortError()
    if (error?.code === 'ENOENT') {
      throw new Error(
        `ATD 工具平面无法启动 Node（${node}）。` +
          '请安装 Node.js 20+ 后重试。',
      )
    }
    const exitCode = typeof error?.code === 'number' ? error.code : 1
    return {
      ok: false,
      exitCode,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? error?.message ?? error),
    }
  }
}

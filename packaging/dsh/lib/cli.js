import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
export const CLI_PATH = path.join(PLUGIN_ROOT, 'tools', 'atd', 'cli.py')

function abortError() {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('操作已中止。', 'AbortError')
  }
  const error = new Error('操作已中止。')
  error.name = 'AbortError'
  return error
}

/**
 * 运行 ATD Python 工具平面。
 * @param {string[]} argv cli.py 之后的 CLI 参数
 * @param {AbortSignal | undefined} signal 宿主取消信号
 * @returns {Promise<{ok: boolean, exitCode: number, stdout: string, stderr: string}>}
 */
export async function runAtdCli(argv, signal) {
  if (signal?.aborted) throw abortError()
  const python = process.env.DSH_ATD_PYTHON || 'python3'
  try {
    const { stdout, stderr } = await execFileAsync(python, [CLI_PATH, ...argv], {
      signal,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    })
    return { ok: true, exitCode: 0, stdout, stderr }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw abortError()
    if (error?.code === 'ENOENT') {
      throw new Error(
        `ATD 工具平面无法启动 Python（${python}）。` +
          '请安装 Python 3.11+ 或设置 DSH_ATD_PYTHON。',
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

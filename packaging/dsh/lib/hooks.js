/**
 * DSH 路径防护 hook。
 *
 * 宿主 hook API 尚未验证，因此注册采用尽力而为策略，缺少 hook 子系统时
 * 退化为空操作。纯路径判断辅助函数会导出，供宿主契约测试和 CLI 防护使用。
 */

import path from 'node:path'

const PATH_FLAGS = new Set([
  '--run-dir',
  '--baseline-dir',
  '--baseline',
  '--root',
  '--out',
  '--artifact',
  '--report',
])

export function allowedRoots(env = process.env) {
  return String(env.ATD_ALLOWED_ROOTS || '')
    .split(path.delimiter)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => path.resolve(item))
}

export function isWithin(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function checkPath(candidate, roots = allowedRoots()) {
  if (roots.length === 0) return []
  const resolved = path.resolve(candidate)
  if (roots.some((root) => isWithin(root, resolved))) return []
  return [`tool path outside allowed roots: ${resolved}`]
}

function splitCommand(command) {
  // 尽力按空白分词；需要精确解析 shell 时，以 Python 防护为准。
  return String(command || '').match(/"[^"]*"|'[^']*'|\S+/g) || []
}

export function candidatePaths(toolName, toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return []
  if (toolName === 'Bash') {
    const tokens = splitCommand(toolInput.command)
    const paths = []
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index].replace(/^["']|["']$/g, '')
      if (PATH_FLAGS.has(token) && index + 1 < tokens.length) {
        paths.push(tokens[index + 1].replace(/^["']|["']$/g, ''))
        index += 1
        continue
      }
      const [flag, ...rest] = token.split('=')
      if (PATH_FLAGS.has(flag) && rest.length) paths.push(rest.join('='))
    }
    return paths
  }
  const paths = []
  for (const key of ['file_path', 'path', 'notebook_path', 'target_file']) {
    const value = toolInput[key]
    if (typeof value === 'string' && path.resolve(value).split(path.sep).includes('.atd')) {
      paths.push(value)
    }
  }
  return paths
}

export function evaluateToolInput(toolName, toolInput, roots = allowedRoots()) {
  const errors = []
  for (const candidate of candidatePaths(toolName, toolInput)) {
    errors.push(...checkPath(candidate, roots))
  }
  return errors.length
    ? { decision: 'deny', reason: errors.join('; ') }
    : { decision: 'allow', reason: '' }
}

export function registerHooks(ctx) {
  if (!ctx) return false
  const handler = (event) => {
    const toolName = event?.toolName || event?.tool_name || ''
    const toolInput = event?.toolInput || event?.tool_input || event?.args || {}
    const result = evaluateToolInput(toolName, toolInput)
    if (result.decision === 'deny') {
      throw new Error(`ATD 路径防护：${result.reason}`)
    }
  }
  // ctx.on 是文档中给出的 DSH hook 入口；ctx.hooks.register 作为回退，
  // 供直接暴露 hook 注册表的 Cordis 构建使用。
  const names = ['tools/pre-execute', 'tool/pre-execute']
  if (typeof ctx.on === 'function') {
    for (const name of names) ctx.on(name, handler)
    return true
  }
  if (ctx.hooks && typeof ctx.hooks.register === 'function') {
    for (const name of names) ctx.hooks.register(name, handler)
    return true
  }
  return false
}

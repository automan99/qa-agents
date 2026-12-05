import { spawn } from 'node:child_process'
import { access, chmod, mkdir, open, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPath } from './hooks.js'

const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
const CONSOLE_ENTRY = path.join(PLUGIN_ROOT, 'console', 'main.js')
const WEB_ROOT = path.join(PLUGIN_ROOT, 'console', 'web', 'dist')
const WAIT_MS = 5_000
const STOP_WAIT_MS = 2_000
const POLL_MS = 50

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export function resolveRoot(value) {
  return path.resolve(String(value || '.atd'))
}

export function instancePath(root) {
  return path.join(resolveRoot(root), 'console.json')
}

export function consoleUrl(info) {
  return `http://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`
}

export async function readConsoleInstance(root) {
  let data
  try {
    data = JSON.parse(await readFile(instancePath(root), 'utf8'))
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  if (
    typeof data.port !== 'number' ||
    !Number.isInteger(data.port) ||
    typeof data.token !== 'string' ||
    !data.token ||
    typeof data.pid !== 'number' ||
    !Number.isInteger(data.pid)
  ) {
    return null
  }
  return data
}

export function isProcessAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function assertAllowed(root) {
  const errors = checkPath(root)
  if (errors.length > 0) {
    throw new Error(errors.join('; '))
  }
}

function validatePort(port) {
  if (port === undefined || port === null || port === '') return
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid port: ${port}`)
  }
}

export async function consoleStatus(args = {}) {
  const root = resolveRoot(args.root)
  const info = await readConsoleInstance(root)
  const running = Boolean(info && isProcessAlive(info.pid))
  if (!running) {
    return {
      ok: true,
      action: 'status',
      root,
      running: false,
      ...(info ? { stale: true, pid: info.pid } : {}),
    }
  }
  return {
    ok: true,
    action: 'status',
    root,
    running: true,
    url: consoleUrl(info),
    port: info.port,
    pid: info.pid,
  }
}

export async function startConsole(args = {}) {
  const root = resolveRoot(args.root)
  assertAllowed(root)
  if (args.rules_root) {
    assertAllowed(path.resolve(String(args.rules_root)))
  }
  validatePort(args.port)
  await mkdir(root, { recursive: true })

  const existing = await readConsoleInstance(root)
  if (existing && isProcessAlive(existing.pid)) {
    return {
      ok: true,
      action: 'start',
      root,
      running: true,
      started: false,
      url: consoleUrl(existing),
      port: existing.port,
      pid: existing.pid,
    }
  }
  if (existing) {
    await rm(instancePath(root), { force: true })
  }

  await access(CONSOLE_ENTRY)
  await access(path.join(WEB_ROOT, 'index.html'))

  const logPath = path.join(root, 'console.log')
  const logHandle = await open(logPath, 'a', 0o600)
  try {
    await chmod(logPath, 0o600)
    const nodeBinary = process.env.DSH_ATD_NODE || process.execPath
    const argv = [
      CONSOLE_ENTRY,
      '--root',
      root,
      '--web-root',
      WEB_ROOT,
    ]
    if (args.port !== undefined && args.port !== null && args.port !== '') {
      argv.push('--port', String(args.port))
    }
    if (args.rules_root) {
      argv.push('--rules-root', path.resolve(String(args.rules_root)))
    }
    const child = spawn(nodeBinary, argv, {
      detached: true,
      stdio: ['ignore', logHandle.fd, logHandle.fd],
      cwd: process.cwd(),
      env: { ...process.env },
    })
    child.on('error', () => {})
    child.unref()
  } finally {
    await logHandle.close()
  }

  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    const info = await readConsoleInstance(root)
    if (info && isProcessAlive(info.pid)) {
      return {
        ok: true,
        action: 'start',
        root,
        running: true,
        started: true,
        url: consoleUrl(info),
        port: info.port,
        pid: info.pid,
        log: logPath,
      }
    }
    await sleep(POLL_MS)
  }
  throw new Error(`console did not start within ${WAIT_MS}ms; see ${logPath}`)
}

export async function stopConsole(args = {}) {
  const root = resolveRoot(args.root)
  assertAllowed(root)
  const info = await readConsoleInstance(root)
  if (!info) {
    return {
      ok: true,
      action: 'stop',
      root,
      running: false,
      stopped: false,
    }
  }

  let alive = isProcessAlive(info.pid)
  if (alive) {
    try {
      process.kill(info.pid, 'SIGTERM')
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error
      alive = false
    }
  }
  const deadline = Date.now() + STOP_WAIT_MS
  while (alive && Date.now() < deadline) {
    await sleep(POLL_MS)
    alive = isProcessAlive(info.pid)
  }
  if (!alive) {
    await rm(instancePath(root), { force: true })
  }
  return {
    ok: true,
    action: 'stop',
    root,
    running: alive,
    stopped: !alive,
    pid: info.pid,
  }
}

export async function executeConsoleTool(args = {}) {
  const action = String(args.action || '')
  if (!['start', 'stop', 'status'].includes(action)) {
    return {
      ok: false,
      action,
      error: 'action must be start, stop or status',
    }
  }
  try {
    if (action === 'start') return await startConsole(args)
    if (action === 'stop') return await stopConsole(args)
    return await consoleStatus(args)
  } catch (error) {
    return {
      ok: false,
      action,
      root: resolveRoot(args.root),
      error: String((error && error.message) || error),
    }
  }
}

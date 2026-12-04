import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function parseSkill(text, fallbackName) {
  const lines = text.split(/\r?\n/)
  let name = fallbackName
  let description = ''
  let body = text
  if (lines[0]?.trim() === '---') {
    const closing = lines.indexOf('---', 1)
    if (closing > 0) {
      const fields = {}
      for (const line of lines.slice(1, closing)) {
        const separator = line.indexOf(':')
        if (separator <= 0) continue
        fields[line.slice(0, separator).trim()] = line
          .slice(separator + 1)
          .trim()
      }
      if (fields.name) name = fields.name
      if (fields.description) description = fields.description
      body = lines.slice(closing + 1).join('\n').trim()
    }
  }
  if (!description) {
    const first = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('#'))
    description = first || `ATD 资产 ${name}`
  }
  return { name, description, content: body }
}

function registerFile(ctx, filePath, fallbackName) {
  let text
  try {
    text = readFileSync(filePath, 'utf8')
  } catch (error) {
    console.error(`[atd-test-design] 无法读取技能 ${filePath}：`, error)
    return
  }
  const skill = parseSkill(text, fallbackName)
  if (!SKILL_NAME.test(skill.name)) {
    console.error(
      `[atd-test-design] 已跳过不符合 kebab-case 的技能名：${skill.name}`,
    )
    return
  }
  try {
    ctx.skills.register({
      name: skill.name,
      description: skill.description,
      content: skill.content,
      provider: 'atd-test-design',
      invocation: { modelInvocable: true, userInvocable: true },
    })
  } catch (error) {
    console.error(`[atd-test-design] 无法注册技能 ${skill.name}：`, error)
  }
}

function registerDirectory(ctx, root, fileName) {
  let entries
  try {
    entries = readdirSync(root)
  } catch {
    return
  }
  for (const entry of entries) {
    const directory = path.join(root, entry)
    try {
      if (!statSync(directory).isDirectory()) continue
    } catch {
      continue
    }
    registerFile(ctx, path.join(directory, fileName), entry)
  }
}

function registerCatalog(ctx) {
  let catalog
  try {
    catalog = JSON.parse(
      readFileSync(path.join(ROOT, 'methods', 'catalog.json'), 'utf8'),
    )
  } catch (error) {
    console.error('[atd-test-design] 无法读取方法目录：', error)
    return
  }
  let existing = new Set()
  try {
    existing = new Set(readdirSync(path.join(ROOT, 'methods', 'functional')))
  } catch {}
  for (const method of catalog.methods || []) {
    if (!method?.id || existing.has(method.id)) continue
    const signals = (method.signals || []).join(', ')
    const content =
      `# ${method.name}\n\n${method.guidance}\n\n` +
      `分组：${method.group}\n信号：${signals}\n` +
      `需要补充的信息：${(method.requires_info || []).join(', ') || '无'}`
    try {
      ctx.skills.register({
        name: method.id,
        description:
          method.description || `ATD ${method.group} 方法：${method.name}`,
        content,
        provider: 'atd-test-design',
        invocation: { modelInvocable: true, userInvocable: true },
      })
    } catch (error) {
      console.error(`[atd-test-design] 无法注册方法 ${method.id}：`, error)
    }
  }
}

/** 注册内置技能、测试方法和方目录。 */
export function registerSkills(ctx) {
  registerDirectory(ctx, path.join(ROOT, 'skills'), 'SKILL.md')
  registerDirectory(ctx, path.join(ROOT, 'methods', 'functional'), 'METHOD.md')
  registerCatalog(ctx)
}

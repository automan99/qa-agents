/**
 * ATD DSH 插件包的默认拒绝（fail-closed）能力检查。
 *
 * tools 和 skills 是必需能力；可选能力（hooks、workflows）在宿主未提供时
 * 退化为空操作。
 */

export const REQUIRED_CAPABILITIES = ['tools', 'skills']

export function missingCapabilities(ctx) {
  const missing = []
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    missing.push('tools')
  }
  if (!ctx || !ctx.skills || typeof ctx.skills.register !== 'function') {
    missing.push('skills')
  }
  return missing
}

export function assertCapabilities(ctx) {
  const missing = missingCapabilities(ctx)
  if (missing.length) {
    throw new Error(
      `ATD 需要 DSH 能力：${missing.join(', ')}；拒绝注册不完整的插件`,
    )
  }
  return true
}

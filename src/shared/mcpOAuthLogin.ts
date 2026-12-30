/**
 * Codex 0.180 的 `mcpServer/oauth/login` 返回 `authorizationUrl`。
 * 旧版和现有界面契约用 `authorization_url`。两种都认，并且只接受 http(s)。
 */
export function readMcpAuthorizationUrl(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const nested =
    record.data && typeof record.data === 'object' ? (record.data as Record<string, unknown>) : null
  const raw =
    record.authorization_url ??
    record.authorizationUrl ??
    nested?.authorization_url ??
    nested?.authorizationUrl
  if (typeof raw !== 'string') return null
  const url = raw.trim()
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    // 保留原始字符串。URL.toString() 会给无路径的地址补上 `/`，登录链接不能被改写。
    return url
  } catch {
    return null
  }
}

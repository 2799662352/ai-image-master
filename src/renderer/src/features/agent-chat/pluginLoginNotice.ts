import type { AgentNotice } from '../../../../types/agent'

export interface PluginLoginEvent {
  name: string
  success: boolean
  error?: string | null
}

/** Chat-visible result of an MCP / plugin OAuth login. Id is stable per server
 *  and outcome so a repeat of the same result replaces the previous banner. */
export function pluginLoginNotice(event: PluginLoginEvent): AgentNotice {
  const name = event.name.trim() || '插件'
  return {
    id: `plugin-login:${name}:${event.success ? 'ok' : 'fail'}`,
    kind: 'pluginLogin',
    level: event.success ? 'info' : 'warning',
    message: event.success
      ? `${name} 已登录，对话里可以直接用这个插件。`
      : `${name} 登录未完成${event.error ? `：${event.error}` : '。'}`,
  }
}

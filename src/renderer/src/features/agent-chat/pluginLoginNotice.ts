import type { AgentNotice } from '../../../../types/agent'

export interface PluginLoginEvent {
  name: string
  success: boolean
  error?: string | null
}

/** One current outcome per connector, including across failed retries. */
export function pluginLoginNotice(event: PluginLoginEvent): AgentNotice {
  const name = event.name.trim() || '插件'
  return {
    id: `plugin-login:${name}`,
    kind: 'pluginLogin',
    details: { server: event.name },
    level: event.success ? 'info' : 'warning',
    message: event.success
      ? `${name} 已登录`
      : `${name} 登录未完成${event.error ? `：${event.error}` : '。'}`,
  }
}

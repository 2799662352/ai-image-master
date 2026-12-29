import { clipboard, ipcMain } from 'electron'
import type { ExternalMcpSnapshot } from '../../shared/externalMcp'
import { CATIMATION_MCP_HOST, CATIMATION_MCP_PORT, CATIMATION_MCP_TOKEN_HEADER } from './config'
import {
  getExternalMcpToken,
  isExternalMcpEnabled,
  regenerateExternalMcpToken,
  setExternalMcpEnabled,
} from './externalAccess'

const endpoint = (port: number): string => `http://${CATIMATION_MCP_HOST}:${port}/mcp`

export function buildExternalMcpConfig(port: number, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'image-master': {
          url: endpoint(port),
          headers: { [CATIMATION_MCP_TOKEN_HEADER]: token },
        },
      },
    },
    null,
    2,
  )
}

export function registerExternalMcpIpc(getPort: () => number | null): void {
  const snapshot = (): ExternalMcpSnapshot => {
    const port = getPort()
    return {
      enabled: isExternalMcpEnabled(),
      url: port === null ? null : endpoint(port),
      stablePort: port === null || port === CATIMATION_MCP_PORT,
    }
  }

  ipcMain.handle('mcp-external:get', () => snapshot())

  ipcMain.handle('mcp-external:set-enabled', async (_event, enabled: unknown) => {
    await setExternalMcpEnabled(enabled === true)
    return snapshot()
  })

  ipcMain.handle('mcp-external:regenerate-token', async () => {
    await regenerateExternalMcpToken()
    return snapshot()
  })

  // 配置片段在主进程直接写剪贴板,口令不进渲染端。
  ipcMain.handle('mcp-external:copy-config', () => {
    const port = getPort()
    const token = getExternalMcpToken()
    if (port === null || !token) return { ok: false }
    clipboard.writeText(buildExternalMcpConfig(port, token))
    return { ok: true }
  })
}

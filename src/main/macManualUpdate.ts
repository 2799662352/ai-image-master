/**
 * macOS Beta 的"手动更新"。
 *
 * electron-updater 在 macOS 上要求应用有有效的开发者签名才能原地更新
 * (Squirrel.Mac 会校验新包与旧包的签名一致),而 Mac Beta 目前只有 ad-hoc 签名,
 * 并且发布流水线刻意不产出 `latest-mac.yml`。所以 darwin 上**不创建**
 * `AutoUpdater`(否则它每次启动都去 COS 找一个永远 404 的文件并报错重试),
 * 改为注册同名的 IPC 通道,让设置页的"检查更新"等按钮得到一句明确的指引,
 * 而不是 "No handler registered" 的异常。
 *
 * 通道名与 `updater.ts` 的 `setupIPC` 一一对应(含 preload 仍在用的旧通道名)。
 * Windows 的自动更新路径完全不受影响:这个模块只在 darwin 注册。
 */
import type { IpcMain } from 'electron'

export const MAC_BETA_DOWNLOAD_PAGE = 'https://2799662352.github.io/ai-image-master/'

export function manualUpdateMessage(downloadPageUrl: string): string {
  return `macOS Beta 暂不支持应用内自动更新,请到下载页获取新版本:${downloadPageUrl}`
}

export function usesManualUpdates(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin'
}

const REFUSED_CHANNELS = [
  'updater:check',
  'check-for-update',
  'updater:download',
  'download-update',
  'updater:install',
  'install-update',
  'updater:cancelDownload',
  'updater:updateConfig',
] as const

const VERSION_CHANNELS = ['updater:getVersion', 'get-app-version'] as const

export function registerManualUpdateIpc(
  ipc: Pick<IpcMain, 'handle'>,
  options: { getVersion: () => string; downloadPageUrl?: string },
): string[] {
  const downloadPageUrl = options.downloadPageUrl ?? MAC_BETA_DOWNLOAD_PAGE
  const refusal = () => ({ success: false, error: manualUpdateMessage(downloadPageUrl) })
  const registered: string[] = []

  for (const channel of REFUSED_CHANNELS) {
    ipc.handle(channel, refusal)
    registered.push(channel)
  }
  for (const channel of VERSION_CHANNELS) {
    ipc.handle(channel, () => options.getVersion())
    registered.push(channel)
  }
  ipc.handle('updater:getStatus', () => ({
    isCheckingUpdate: false,
    isDownloading: false,
    downloadRetryCount: 0,
    config: { provider: undefined, autoDownload: false, allowPrerelease: false, channel: 'latest' },
  }))
  registered.push('updater:getStatus')
  ipc.handle('updater:getChannel', () => 'latest')
  registered.push('updater:getChannel')
  ipc.handle('updater:setChannel', () => ({ success: false, error: manualUpdateMessage(downloadPageUrl) }))
  registered.push('updater:setChannel')
  return registered
}

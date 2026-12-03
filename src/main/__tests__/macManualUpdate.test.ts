import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  MAC_BETA_DOWNLOAD_PAGE,
  manualUpdateMessage,
  registerManualUpdateIpc,
  usesManualUpdates,
} from '../macManualUpdate'

type Handler = (...args: unknown[]) => unknown

function fakeIpc() {
  const handlers = new Map<string, Handler>()
  return {
    handlers,
    ipc: {
      handle: vi.fn((channel: string, handler: Handler) => {
        if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
        handlers.set(channel, handler)
      }),
    },
  }
}

function channelsRegisteredBy(source: string): string[] {
  return [...source.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((match) => match[1] as string)
}

describe('usesManualUpdates', () => {
  it('is true only on macOS', () => {
    expect(usesManualUpdates('darwin')).toBe(true)
    expect(usesManualUpdates('win32')).toBe(false)
    expect(usesManualUpdates('linux')).toBe(false)
  })
})

describe('registerManualUpdateIpc', () => {
  it('answers update / download / install requests with the download page instead of throwing', async () => {
    const { ipc, handlers } = fakeIpc()
    registerManualUpdateIpc(ipc as never, { getVersion: () => '4.9.51' })
    for (const channel of ['updater:check', 'check-for-update', 'updater:download', 'download-update', 'updater:install', 'install-update']) {
      const result = (await handlers.get(channel)?.()) as { success: boolean; error: string }
      expect(result.success, channel).toBe(false)
      expect(result.error, channel).toContain(MAC_BETA_DOWNLOAD_PAGE)
    }
  })

  it('still reports the real app version on both the new and the legacy channel', async () => {
    const { ipc, handlers } = fakeIpc()
    registerManualUpdateIpc(ipc as never, { getVersion: () => '4.9.51' })
    expect(await handlers.get('updater:getVersion')?.()).toBe('4.9.51')
    expect(await handlers.get('get-app-version')?.()).toBe('4.9.51')
  })

  it('reports an idle status that never claims a download or a check is running', async () => {
    const { ipc, handlers } = fakeIpc()
    registerManualUpdateIpc(ipc as never, { getVersion: () => '4.9.51' })
    const status = (await handlers.get('updater:getStatus')?.()) as Record<string, unknown>
    expect(status.isCheckingUpdate).toBe(false)
    expect(status.isDownloading).toBe(false)
    expect(status.downloadRetryCount).toBe(0)
  })

  it('refuses channel and config changes (there is no updater to configure)', async () => {
    const { ipc, handlers } = fakeIpc()
    registerManualUpdateIpc(ipc as never, { getVersion: () => '4.9.51' })
    expect(((await handlers.get('updater:setChannel')?.('beta')) as { success: boolean }).success).toBe(false)
    expect(((await handlers.get('updater:updateConfig')?.({})) as { success: boolean }).success).toBe(false)
    expect(await handlers.get('updater:getChannel')?.()).toBe('latest')
  })

  it('honours a custom download page and names it in the message', async () => {
    const { ipc, handlers } = fakeIpc()
    registerManualUpdateIpc(ipc as never, { getVersion: () => '1.0.0', downloadPageUrl: 'https://example.test/dl' })
    const result = (await handlers.get('updater:check')?.()) as { error: string }
    expect(result.error).toBe(manualUpdateMessage('https://example.test/dl'))
  })

  it('covers every channel that updater.ts registers, so the UI never hits "No handler registered"', () => {
    const updaterSource = readFileSync(path.join(__dirname, '..', 'updater.ts'), 'utf8')
    const real = channelsRegisteredBy(updaterSource)
    expect(real.length).toBeGreaterThan(10)
    const { ipc } = fakeIpc()
    const mine = registerManualUpdateIpc(ipc as never, { getVersion: () => 'x' })
    expect(mine.slice().sort()).toEqual(real.slice().sort())
  })

  it('registers each channel exactly once (a duplicate would throw at startup)', () => {
    const { ipc } = fakeIpc()
    const channels = registerManualUpdateIpc(ipc as never, { getVersion: () => 'x' })
    expect(new Set(channels).size).toBe(channels.length)
  })
})

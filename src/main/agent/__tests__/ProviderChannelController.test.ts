import { describe, expect, it, vi } from 'vitest'
import type { CodexWorkspacePaths } from '../../../types/agent'
import {
  ProviderChannelController,
  ProviderChannelRecoveryError,
  type ProviderChannelBackend,
} from '../ProviderChannelController'

const paths: CodexWorkspacePaths = {
  personalConfigToml: 'personal-config.toml',
  personalSkillsRoot: 'personal-skills',
  workspaceConfigToml: 'workspace-config.toml',
  workspaceSkillsRoot: 'workspace-skills',
  runtimeConfigToml: 'runtime-config.toml',
  auditLogPath: 'audit.log',
}

function createBackend(): ProviderChannelBackend {
  let epoch = 1
  return {
    setProvider: vi.fn(),
    restartCodex: vi.fn(async () => {
      epoch += 1
    }),
    currentEpoch: vi.fn(() => epoch),
    isHealthy: vi.fn(() => true),
  }
}

function createController(
  backend: ProviderChannelBackend,
  initialChannelId: string,
): ProviderChannelController {
  return new ProviderChannelController({
    backend,
    paths,
    initialChannelId,
    getCustomProviders: () => [],
  })
}

describe('ProviderChannelController', () => {
  it('does not restart when the target channel is already active', async () => {
    const backend = createBackend()
    const controller = createController(backend, 'apiyi-standard')

    const result = await controller.apply('apiyi-standard')

    expect(result.changed).toBe(false)
    expect(backend.restartCodex).not.toHaveBeenCalled()
  })

  it('switches Right.Codes Grok through the Grok endpoint', async () => {
    const backend = createBackend()
    const controller = createController(backend, 'rightcode-standard')

    const result = await controller.apply('rightcode-grok')

    expect(result.changed).toBe(true)
    expect(backend.setProvider).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://rightapi.ai/grok/v1' }),
    )
    expect(backend.restartCodex).toHaveBeenCalledTimes(1)
  })

  it('restores the previous provider when a channel restart fails', async () => {
    const backend = createBackend()
    vi.mocked(backend.restartCodex!)
      .mockRejectedValueOnce(new Error('spawn failed'))
      .mockResolvedValueOnce(undefined)
    const controller = createController(backend, 'rightcode-standard')

    await expect(controller.apply('rightcode-grok')).rejects.toThrow(
      'spawn failed',
    )

    expect(backend.setProvider).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: 'rightcode-standard',
        baseUrl: 'https://rightapi.ai/codex/v1',
      }),
    )
    expect(controller.currentChannelId()).toBe('rightcode-standard')
  })

  it('combines apply and recovery failures without committing the new identity', async () => {
    const backend = createBackend()
    vi.mocked(backend.restartCodex!)
      .mockRejectedValueOnce(new Error('replacement unhealthy'))
      .mockRejectedValueOnce(new Error('recovery unhealthy'))
    const controller = createController(backend, 'rightcode-standard')

    await expect(controller.apply('rightcode-grok')).rejects.toThrow(
      /replacement unhealthy.*recovery unhealthy/i,
    )

    expect(backend.setProvider).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'rightcode-standard' }),
    )
    expect(controller.currentChannelId()).toBe('rightcode-standard')
  })

  it('force-verifies the current Channel during explicit recovery', async () => {
    const backend = createBackend()
    const controller = createController(backend, 'rightcode-standard')

    await controller.recover('rightcode-standard')

    expect(backend.setProvider).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rightcode-standard' }),
    )
    expect(backend.restartCodex).toHaveBeenCalledTimes(1)
    expect(controller.currentChannelId()).toBe('rightcode-standard')
  })

  it('rejects explicit recovery when restart does not create a new generation', async () => {
    const backend = createBackend()
    vi.mocked(backend.restartCodex!).mockResolvedValue(undefined)
    const controller = createController(backend, 'rightcode-standard')

    await expect(controller.recover('rightcode-standard')).rejects.toThrow(
      /generation|epoch/i,
    )
  })

  it('rejects explicit recovery when the restarted backend is unhealthy', async () => {
    const backend = createBackend()
    vi.mocked(backend.isHealthy!).mockReturnValue(false)
    const controller = createController(backend, 'rightcode-standard')

    await expect(controller.recover('rightcode-standard')).rejects.toThrow(
      /healthy|unhealthy/i,
    )
  })

  it('fails fast with a transient error (not recovery poison) when a turn is already running', async () => {
    const backend: ProviderChannelBackend = {
      ...createBackend(),
      hasInFlightWork: vi.fn(() => true),
    }
    const controller = createController(backend, 'rightcode-standard')

    const err = await controller.apply('rightcode-qwen').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(ProviderChannelRecoveryError)
    expect((err as Error).message).toMatch(/Current turn is running/)
    expect(backend.setProvider).not.toHaveBeenCalled()
    expect(backend.restartCodex).not.toHaveBeenCalled()
    expect(controller.currentChannelId()).toBe('rightcode-standard')
  })

  it('does not trigger a doomed rollback restart when a turn races in before restartCodex', async () => {
    let busy = false
    const backend: ProviderChannelBackend = {
      ...createBackend(),
      hasInFlightWork: vi.fn(() => busy),
      restartCodex: vi.fn(async () => {
        busy = true
        throw new Error(
          'Current turn is running; retry the Provider change after it completes',
        )
      }),
    }
    const controller = createController(backend, 'rightcode-standard')

    const err = await controller.apply('rightcode-qwen').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(ProviderChannelRecoveryError)
    expect((err as Error).message).toMatch(/Current turn is running/)
    expect(backend.restartCodex).toHaveBeenCalledTimes(1)
    expect(backend.setProvider).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'rightcode-standard' }),
    )
    expect(controller.currentChannelId()).toBe('rightcode-standard')
  })
})

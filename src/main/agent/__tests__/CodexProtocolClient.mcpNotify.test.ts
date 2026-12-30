import { describe, it, expect } from 'vitest'
import { CodexNotificationRouter } from '../codexNotificationRouter'

describe('MCP notification routing', () => {
  it('routes mcpServer/startupStatus/updated to mcp_status_updated event', () => {
    const router = new CodexNotificationRouter()
    const event = router.route('mcpServer/startupStatus/updated', {
      name: 'github',
      status: 'ready',
      error: null,
    })
    expect(event).toEqual({
      type: 'mcp_status_updated',
      name: 'github',
      status: 'ready',
      error: null,
    })
  })

  it('routes mcpServer/oauthLogin/completed to mcp_oauth_completed event', () => {
    const router = new CodexNotificationRouter()
    const event = router.route('mcpServer/oauthLogin/completed', {
      name: 'my-server',
      success: true,
      error: null,
    })
    expect(event).toEqual({
      type: 'mcp_oauth_completed',
      name: 'my-server',
      success: true,
      error: null,
    })
  })

  it('turns reauthenticationRequired into a login prompt when Codex sends no error text', () => {
    const router = new CodexNotificationRouter()
    expect(
      router.route('mcpServer/startupStatus/updated', {
        name: 'tripo',
        status: 'failed',
        error: null,
        failureReason: 'reauthenticationRequired',
      }),
    ).toEqual({
      type: 'mcp_status_updated',
      name: 'tripo',
      status: 'failed',
      error: '需要重新登录',
    })
  })

  it('routes mcpServer/startupStatus/updated with error', () => {
    const router = new CodexNotificationRouter()
    const event = router.route('mcpServer/startupStatus/updated', {
      name: 'broken',
      status: 'failed',
      error: 'spawn ENOENT',
    })
    expect(event).toEqual({
      type: 'mcp_status_updated',
      name: 'broken',
      status: 'failed',
      error: 'spawn ENOENT',
    })
  })

  it('forwards optional durationMs from Codex >= 0.174.0 (number or explicit null)', () => {
    const router = new CodexNotificationRouter()
    expect(
      router.route('mcpServer/startupStatus/updated', {
        name: 'catimation',
        status: 'ready',
        error: null,
        durationMs: 412,
      }),
    ).toEqual({
      type: 'mcp_status_updated',
      name: 'catimation',
      status: 'ready',
      error: null,
      durationMs: 412,
    })

    expect(
      router.route('mcpServer/startupStatus/updated', {
        name: 'catimation',
        status: 'starting',
        error: null,
        durationMs: null,
      }),
    ).toEqual({
      type: 'mcp_status_updated',
      name: 'catimation',
      status: 'starting',
      error: null,
      durationMs: null,
    })
  })
})

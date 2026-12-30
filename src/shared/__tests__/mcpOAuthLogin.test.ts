import { describe, expect, it } from 'vitest'
import { readMcpAuthorizationUrl } from '../mcpOAuthLogin'

describe('readMcpAuthorizationUrl', () => {
  it('reads Codex 0.180 camelCase and the older snake_case field', () => {
    expect(readMcpAuthorizationUrl({ authorizationUrl: 'https://auth.example/login' })).toBe(
      'https://auth.example/login',
    )
    expect(readMcpAuthorizationUrl({ authorization_url: 'https://auth.example/old' })).toBe(
      'https://auth.example/old',
    )
  })

  it('reads a nested data envelope and trims whitespace', () => {
    expect(
      readMcpAuthorizationUrl({ ok: true, data: { authorizationUrl: '  https://auth.example/nested  ' } }),
    ).toBe('https://auth.example/nested')
  })

  it('rejects missing, blank, and non-http URLs', () => {
    expect(readMcpAuthorizationUrl(null)).toBeNull()
    expect(readMcpAuthorizationUrl({ authorizationUrl: '   ' })).toBeNull()
    expect(readMcpAuthorizationUrl({ authorizationUrl: 'javascript:alert(1)' })).toBeNull()
    expect(readMcpAuthorizationUrl({ authorizationUrl: 'file:///tmp/login' })).toBeNull()
  })
})

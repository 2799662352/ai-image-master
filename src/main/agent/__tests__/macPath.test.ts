import { describe, expect, it, vi } from 'vitest'

import {
  MAC_STANDARD_PATH_DIRS,
  appendMacStandardPathDirs,
  fixMacProcessPath,
  loginShellPathCommand,
  mergeLoginShellPath,
  mergePathEntries,
  parseShellPathOutput,
  readLoginShellPath,
} from '../macPath'

const FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

describe('mergePathEntries', () => {
  it('keeps the first list ahead of the second and removes duplicates', () => {
    expect(mergePathEntries('/a:/b', '/b:/c')).toBe('/a:/b:/c')
    expect(mergePathEntries('/b:/c', '/a:/b')).toBe('/b:/c:/a')
  })

  it('tolerates undefined, empty and padded entries', () => {
    expect(mergePathEntries(undefined, undefined)).toBe('')
    expect(mergePathEntries('', '/x')).toBe('/x')
    expect(mergePathEntries('/x::/y: ', '')).toBe('/x:/y')
  })

  it('does not treat a prefix as a duplicate', () => {
    expect(mergePathEntries('/usr/local/bin', '/usr/local')).toBe('/usr/local/bin:/usr/local')
  })
})

describe('parseShellPathOutput', () => {
  const wrap = (value: string) => `__CATIMATION_PATH_START__${value}__CATIMATION_PATH_END__`

  it('extracts the PATH even when rc files print noise before and after', () => {
    expect(parseShellPathOutput(`Welcome!\nloading nvm...\n${wrap('/a:/b')}\nbye`)).toBe('/a:/b')
  })

  it('uses the last marker pair when an rc file echoes a marker-like string', () => {
    expect(parseShellPathOutput(`${wrap('/fake')}\n${wrap('/real:/path')}`)).toBe('/real:/path')
  })

  it('returns null for missing markers, an unterminated marker or an empty PATH', () => {
    expect(parseShellPathOutput('/usr/bin:/bin')).toBeNull()
    expect(parseShellPathOutput('__CATIMATION_PATH_START__/a:/b')).toBeNull()
    expect(parseShellPathOutput(wrap('  '))).toBeNull()
  })
})

describe('loginShellPathCommand', () => {
  it('runs an interactive login shell so nvm / asdf / brew shellenv are loaded', () => {
    const { command, args } = loginShellPathCommand('/bin/zsh')
    expect(command).toBe('/bin/zsh')
    expect(args[0]).toBe('-ilc')
    expect(args[1]).toContain('"$PATH"')
  })

  it('joins the PATH list explicitly for fish', () => {
    const { args } = loginShellPathCommand('/opt/homebrew/bin/fish')
    expect(args[1]).toContain('string join : $PATH')
    expect(args[1]).not.toContain('"$PATH"')
  })
})

describe('readLoginShellPath', () => {
  const output = '__CATIMATION_PATH_START__/opt/homebrew/bin:/Users/me/.nvm/bin__CATIMATION_PATH_END__'

  it('falls back to /bin/zsh when SHELL is missing or not absolute', async () => {
    for (const shell of [undefined, '', 'zsh']) {
      const run = vi.fn(async () => output)
      await readLoginShellPath({ SHELL: shell }, run)
      expect(run.mock.calls[0]?.[0]).toBe('/bin/zsh')
    }
  })

  it('uses the user shell and passes a bounded timeout', async () => {
    const run = vi.fn(async () => output)
    const result = await readLoginShellPath({ SHELL: '/bin/bash' }, run)
    expect(result).toBe('/opt/homebrew/bin:/Users/me/.nvm/bin')
    const [command, , options] = run.mock.calls[0] as unknown as [string, string[], { timeout: number }]
    expect(command).toBe('/bin/bash')
    expect(options.timeout).toBeGreaterThan(0)
    expect(options.timeout).toBeLessThanOrEqual(5000)
  })

  it('resolves null (never throws) when the shell fails or times out', async () => {
    await expect(readLoginShellPath({}, async () => { throw new Error('timeout') })).resolves.toBeNull()
  })
})

describe('appendMacStandardPathDirs', () => {
  it('appends Homebrew / /usr/local dirs after the Finder PATH, keeping its order', () => {
    const env: NodeJS.ProcessEnv = { PATH: FINDER_PATH }
    expect(appendMacStandardPathDirs(env, 'darwin')).toBe(true)
    expect(env.PATH).toBe(`${FINDER_PATH}:${MAC_STANDARD_PATH_DIRS.join(':')}`)
  })

  it('is idempotent', () => {
    const env: NodeJS.ProcessEnv = { PATH: FINDER_PATH }
    appendMacStandardPathDirs(env, 'darwin')
    const once = env.PATH
    expect(appendMacStandardPathDirs(env, 'darwin')).toBe(false)
    expect(env.PATH).toBe(once)
  })

  it('does not touch win32 or linux environments', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const env: NodeJS.ProcessEnv = { PATH: 'C:\\Windows' }
      expect(appendMacStandardPathDirs(env, platform)).toBe(false)
      expect(env.PATH).toBe('C:\\Windows')
    }
  })

  it('creates PATH when it is missing', () => {
    const env: NodeJS.ProcessEnv = {}
    appendMacStandardPathDirs(env, 'darwin')
    expect(env.PATH).toBe(MAC_STANDARD_PATH_DIRS.join(':'))
  })
})

describe('mergeLoginShellPath / fixMacProcessPath', () => {
  const shellOutput = '__CATIMATION_PATH_START__/Users/me/.nvm/bin:/opt/homebrew/bin:/usr/bin__CATIMATION_PATH_END__'

  it('puts the login shell entries first so user tools win over /usr/bin', async () => {
    const env: NodeJS.ProcessEnv = { PATH: FINDER_PATH, SHELL: '/bin/zsh' }
    expect(await mergeLoginShellPath(env, 'darwin', async () => shellOutput)).toBe(true)
    expect(env.PATH).toBe('/Users/me/.nvm/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin')
  })

  it('keeps PATH untouched when the shell cannot be read', async () => {
    const env: NodeJS.ProcessEnv = { PATH: FINDER_PATH }
    expect(await mergeLoginShellPath(env, 'darwin', async () => { throw new Error('x') })).toBe(false)
    expect(env.PATH).toBe(FINDER_PATH)
  })

  it('never spawns a shell off macOS', async () => {
    const run = vi.fn(async () => shellOutput)
    expect(await mergeLoginShellPath({ PATH: 'C:\\x' }, 'win32', run)).toBe(false)
    expect(run).not.toHaveBeenCalled()
    await fixMacProcessPath({ PATH: '/usr/bin' }, 'linux', undefined, run)
    expect(run).not.toHaveBeenCalled()
  })

  it('applies the synchronous standard dirs immediately, before the shell answers', async () => {
    const env: NodeJS.ProcessEnv = { PATH: FINDER_PATH, SHELL: '/bin/zsh' }
    let release: (value: string) => void = () => {}
    const run = vi.fn(() => new Promise<string>((resolve) => { release = resolve }))
    const pending = fixMacProcessPath(env, 'darwin', undefined, run)
    expect(env.PATH).toContain('/opt/homebrew/bin')
    expect(env.PATH?.startsWith(FINDER_PATH)).toBe(true)
    release(shellOutput)
    await pending
    expect(env.PATH?.startsWith('/Users/me/.nvm/bin')).toBe(true)
  })

  it('logs the outcome and never rejects when the shell is unavailable', async () => {
    const log = vi.fn()
    const env: NodeJS.ProcessEnv = { PATH: FINDER_PATH }
    await expect(fixMacProcessPath(env, 'darwin', log, async () => { throw new Error('boom') })).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0]?.[0])).toContain('kept standard dirs')
    expect(env.PATH).toContain('/opt/homebrew/bin')
  })
})

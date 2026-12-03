/**
 * macOS GUI 应用的 PATH 修复。
 *
 * 从 Finder / Dock 启动的 GUI 应用不经过用户的 shell,拿到的 PATH 只有
 * `/usr/bin:/bin:/usr/sbin:/sbin`。Codex 子进程里跑的 node / git / python /
 * Homebrew 安装的 ffmpeg 和 docker 因此全部"找不到命令"(Windows 的 PATH 是
 * 系统级的,没有这个问题)。做法与 VS Code / fix-path 一致:
 *
 *   1. 同步:把 Homebrew 与 /usr/local 的标准目录补到 PATH 末尾(立刻生效,零风险);
 *   2. 异步:读用户登录 shell 的 PATH(能拿到 nvm / asdf / pyenv / cargo 等),
 *      放到现有条目之前,超时 / 失败就保持第 1 步的结果。
 *
 * 只在 darwin 生效;所有副作用函数都接收 platform / env / 执行器,测试不依赖真实 shell。
 */
import { execFile } from 'node:child_process'
import path from 'node:path'

export const MAC_STANDARD_PATH_DIRS: readonly string[] = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/local/sbin',
]

const START_MARKER = '__CATIMATION_PATH_START__'
const END_MARKER = '__CATIMATION_PATH_END__'
const SHELL_PATH_TIMEOUT_MS = 4000

function splitEntries(value: string | undefined, delimiter: string): string[] {
  return (value ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

/** 去重合并,保持 `first` 在前、`second` 在后的顺序。 */
export function mergePathEntries(
  first: string | undefined,
  second: string | undefined,
  delimiter = ':',
): string {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const entry of [...splitEntries(first, delimiter), ...splitEntries(second, delimiter)]) {
    if (seen.has(entry)) continue
    seen.add(entry)
    merged.push(entry)
  }
  return merged.join(delimiter)
}

/** 从 `printf` 的输出里取出两个标记之间的 PATH;shell 的 rc 文件可能往 stdout 打印别的东西。 */
export function parseShellPathOutput(output: string): string | null {
  const start = output.lastIndexOf(START_MARKER)
  if (start < 0) return null
  const from = start + START_MARKER.length
  const end = output.indexOf(END_MARKER, from)
  if (end < 0) return null
  const value = output.slice(from, end).trim()
  return value.length > 0 ? value : null
}

export function loginShellPathCommand(shell: string): { command: string; args: string[] } {
  const name = path.posix.basename(shell)
  // fish 的 $PATH 是列表,直接 printf 会用空格连接。
  const printPath =
    name === 'fish'
      ? `printf '%s%s%s' ${START_MARKER} (string join : $PATH) ${END_MARKER}`
      : `printf '%s%s%s' ${START_MARKER} "$PATH" ${END_MARKER}`
  return { command: shell, args: ['-ilc', printPath] }
}

export type ShellRunner = (
  command: string,
  args: string[],
  options: { timeout: number; env: NodeJS.ProcessEnv },
) => Promise<string>

const runWithExecFile: ShellRunner = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { ...options, encoding: 'utf8', maxBuffer: 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
    child.stdin?.end()
  })

export async function readLoginShellPath(
  env: NodeJS.ProcessEnv,
  run: ShellRunner = runWithExecFile,
): Promise<string | null> {
  const shell = env.SHELL && env.SHELL.startsWith('/') ? env.SHELL : '/bin/zsh'
  const { command, args } = loginShellPathCommand(shell)
  try {
    const output = await run(command, args, {
      timeout: SHELL_PATH_TIMEOUT_MS,
      // 一些 rc 框架(oh-my-zsh)会在非交互式终端里弹更新提示。
      env: { ...env, DISABLE_AUTO_UPDATE: 'true', TERM: 'dumb' },
    })
    return parseShellPathOutput(output)
  } catch {
    return null
  }
}

/** 同步:补标准目录到 PATH 末尾。非 darwin 什么都不做。返回是否改动了 env。 */
export function appendMacStandardPathDirs(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'darwin') return false
  const before = env.PATH ?? ''
  const after = mergePathEntries(before, MAC_STANDARD_PATH_DIRS.join(':'))
  if (after === before) return false
  env.PATH = after
  return true
}

/** 异步:把登录 shell 的 PATH 放到现有条目之前。失败返回 false 且不改 env。 */
export async function mergeLoginShellPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  run?: ShellRunner,
): Promise<boolean> {
  if (platform !== 'darwin') return false
  const shellPath = await readLoginShellPath(env, run)
  if (!shellPath) return false
  const after = mergePathEntries(shellPath, env.PATH)
  if (after === env.PATH) return false
  env.PATH = after
  return true
}

/** 入口:先同步补标准目录,再在后台合并登录 shell 的 PATH。 */
export function fixMacProcessPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  log: (message: string) => void = () => {},
  run?: ShellRunner,
): Promise<void> {
  if (platform !== 'darwin') return Promise.resolve()
  appendMacStandardPathDirs(env, platform)
  return mergeLoginShellPath(env, platform, run)
    .then((merged) => log(`[macPath] login shell PATH ${merged ? 'merged' : 'unavailable, kept standard dirs'}`))
    .catch(() => log('[macPath] login shell PATH merge failed, kept standard dirs'))
}

import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  CLAUDE_56_DEFAULT_EFFORT,
  CLAUDE_56_EFFORTS,
  CLAUDE_56_MODELS,
  CLAUDE_56_WINDOW,
  isClaude56,
} from '../../shared/modelSettings'
import { atomicWriteFile } from './codexConfigStore'

type ModelRow = Record<string, unknown> & { slug: string }

// model_catalog_json replaces the entire catalog. Keep the bundled entries,
// including hidden utility models, intact. Only the missing Claude metadata
// needs to be supplied: Codex caps unknown slugs at 272K even with a 1M pin.
export function extendCodexCatalog(catalog: { models: ModelRow[] }) {
  const template = catalog.models.find((row) => row.slug === 'gpt-5.5')
  if (!template || typeof template.base_instructions !== 'string' || !template.base_instructions) {
    throw new Error('Bundled Codex catalog lacks the standard tool-mode template')
  }
  const instructions = template.base_instructions.replace(' based on GPT-5.', '.')
  const models = catalog.models.filter((row) => !isClaude56(row.slug))
  for (const slug of CLAUDE_56_MODELS) {
    const displayName = slug === 'claude-opus-5-6' ? 'Claude Opus 5.6' : 'Claude Sonnet 5.6'
    models.push({
      slug,
      display_name: displayName,
      description: displayName + '（百度 VOD / Miau 网关）。',
      visibility: 'list',
      priority: 100 + models.length,
      supported_in_api: true,
      base_instructions: instructions,
      shell_type: template.shell_type,
      truncation_policy: template.truncation_policy,
      include_skills_usage_instructions: true,
      include_plugin_usage_instructions: true,
      include_apps_usage_instructions: true,
      experimental_supported_tools: [],
      supports_search_tool: false,
      input_modalities: ['text', 'image'],
      support_verbosity: false,
      default_reasoning_summary: 'none',
      default_reasoning_level: CLAUDE_56_DEFAULT_EFFORT,
      supported_reasoning_levels: CLAUDE_56_EFFORTS.map((effort) => ({ effort, description: effort })),
      context_window: CLAUDE_56_WINDOW,
      max_context_window: CLAUDE_56_WINDOW,
      effective_context_window_percent: 100,
    })
  }
  return { ...catalog, models }
}

const run = promisify(execFile)
const catalogs = new Map<string, Promise<string>>()

// Read only the installed binary's offline catalog. Never edit the user's
// config.toml or models_cache.json. One export per binary/home per app run.
export function prepareClaudeCatalog(bin: string, home: string): Promise<string> {
  const key = JSON.stringify([bin, home])
  const cached = catalogs.get(key)
  if (cached) return cached
  const pending = (async () => {
    const { stdout } = await run(bin, ['debug', 'models', '--bundled'], {
      env: { ...process.env, CODEX_HOME: home },
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30_000,
      windowsHide: true,
    })
    const file = path.join(home, 'catimation-models-claude56.json')
    await atomicWriteFile(file, JSON.stringify(extendCodexCatalog(JSON.parse(stdout))))
    return file
  })()
  catalogs.set(key, pending)
  void pending.catch(() => catalogs.delete(key))
  return pending
}

import { describe, expect, it } from 'vitest'
import { extendCodexCatalog } from '../claudeModelCatalog'

describe('Claude 5.6 Codex catalog', () => {
  it('retains bundled models and gives both Claude slugs a real 1M ceiling', () => {
    const template = {
      slug: 'gpt-5.5',
      base_instructions: 'You are Codex, a coding agent based on GPT-5. Use tools.',
      shell_type: 'unified_exec',
      truncation_policy: { mode: 'tokens', limit: 10000 },
      max_context_window: 272_000,
      service_tiers: [{ id: 'priority' }],
    }
    const bundled = [template, { slug: 'codex-auto-review' }]
    const extended = extendCodexCatalog({ models: bundled })
    expect(extended.models.slice(0, 2)).toEqual(bundled)
    expect(extended.models).toHaveLength(4)
    expect(extendCodexCatalog(extended)).toEqual(extended)
    for (const model of extended.models.slice(2)) {
      expect(model).toMatchObject({
        base_instructions: 'You are Codex, a coding agent. Use tools.',
        context_window: 1_000_000,
        max_context_window: 1_000_000,
        effective_context_window_percent: 100,
        default_reasoning_level: 'medium',
        visibility: 'list',
        shell_type: 'unified_exec',
      })
      expect(model).not.toHaveProperty('service_tiers')
    }
  })
})

import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ToolRouter } from '../ToolRouter'
import { fields } from '../../../shared/hy3d'
import { READ_ONLY, READ_ONLY_REMOTE, WRITE_ADDITIVE, WRITE_ADDITIVE_REMOTE } from './annotations'
import { CATIMATION_3D_SKILL_CONTENT } from '../../agent/generated/firstPartySkills.generated'

export function registerHy3dTools(server: McpServer, router: ToolRouter) {
  const id = z.string().uuid()
  function register(
    name: string,
    description: string,
    schema: z.ZodObject,
    annotations:
      | typeof READ_ONLY
      | typeof READ_ONLY_REMOTE
      | typeof WRITE_ADDITIVE
      | typeof WRITE_ADDITIVE_REMOTE,
  ) {
    server.registerTool(name, { description, inputSchema: schema.strict(), annotations }, async (args) => {
      const data = await router.call(name, args as Record<string, unknown>)
      const content = [{ type: 'text' as const, text: JSON.stringify(data) }]
      if (name === 'list_3d_models') content.push({ type: 'text', text: CATIMATION_3D_SKILL_CONTENT })
      return { content }
    })
  }
  register(
    'list_3d_models',
    'Read available Miau 3D models for this billing pool and the catimation-3d workflow.',
    z.object({}),
    READ_ONLY_REMOTE,
  )
  register(
    'generate_3d',
    'CATIMATION Hunyuan text or image to 3D. Estimate first. Set estimateOnly=false only for authorized generation. Use prompt OR imageUrl (front), extra views optional. No canvas required. On success use check_3d_task, then place_3d_asset with target director. Returns jobs[].id. Never resubmit on uncertain.',
    z.object({
      ...fields,
      // The native validator enforces the discrete choices after MCP decoding.
      count: z.number().int().min(1).max(4).default(1).describe('Batch size, one of 1, 2 or 4'),
      estimateOnly: z.boolean().default(true),
    }),
    WRITE_ADDITIVE_REMOTE,
  )
  register(
    'import_3d_asset',
    'Import a self-contained GLB from the workspace into the independent 3D studio. Returns a stable id.',
    z.object({ path: z.string().min(1) }),
    WRITE_ADDITIVE,
  )
  register(
    'check_3d_task',
    'Query an existing job by its desktop id without submitting again.',
    z.object({ id }),
    READ_ONLY_REMOTE,
  )
  register(
    'list_3d_assets',
    'List accessible local 3D models and recent tasks with their desktop ids.',
    z.object({}),
    READ_ONLY,
  )
  register(
    'inspect_3d_asset',
    'Inspect a GLB with Khronos glTF Validator, mesh and skin metrics.',
    z.object({ id }),
    READ_ONLY,
  )
  register(
    'optimize_3d_asset',
    'Make a separate optimized GLB version. Ratio 1 deduplicates and prunes, lower values target a fraction of triangles.',
    z.object({ id, ratio: z.number().min(0.05).max(1) }),
    WRITE_ADDITIVE,
  )
  register(
    'place_3d_asset',
    'Send a model to the standalone 3D studio preview, director stage, cloud favorites or download dialog.',
    z.object({
      id,
      target: z.enum(['preview', 'director', 'favorite', 'download']),
      index: z.number().int().min(0).optional(),
    }),
    WRITE_ADDITIVE_REMOTE,
  )
}

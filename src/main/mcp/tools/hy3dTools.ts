import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ToolRouter } from '../ToolRouter'
import { fields } from '../../../shared/hy3d'
import { toolFields } from '../../../shared/hy3dMotion'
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
    'list_3d_tools',
    'List Hunyuan post-processing tools, one-based motion template IDs, and the independent TokenHub configuration status.',
    z.object({}),
    READ_ONLY,
  )
  register(
    'process_3d_asset',
    'Tencent TokenHub direct generation and processing, separate billing. For Polygen Image supply one reference, for Express and 3.6 Flash supply prompt or reference. For Mesh, Component, rigging, UV, retopology, texture and format supply sourceId or sourceUrl. Textures need reference and optional views. Preview by default. submit=true only after authorization. Local inputs are uploaded to COS after confirmation. Poll check_3d_task with the returned id.',
    z.object({ ...toolFields, submit: z.boolean().default(false) }),
    WRITE_ADDITIVE_REMOTE,
  )
  register(
    'generate_3d_motion',
    'Tencent TokenHub rigging or text-to-motion with separate billing. For rigging, set sourceId or sourceUrl and humanoid, motionType 1–48 for human templates. Motion takes prompt and duration 1–12 only, retargetUrl must be a compatible Hunyuan animation template output. Defaults to preview, submit=true only when authorized.',
    z.object({
      model: z.enum(['hy-3d-rigging', 'hy-3d-motion']),
      sourceId: toolFields.sourceId,
      sourceUrl: toolFields.sourceUrl,
      humanoid: toolFields.humanoid,
      motionType: toolFields.motionType,
      prompt: toolFields.prompt,
      duration: toolFields.duration,
      enableMesh: toolFields.enableMesh,
      autoDuration: toolFields.autoDuration,
      rewrite: toolFields.rewrite,
      retargetUrl: toolFields.retargetUrl,
      submit: z.boolean().default(false),
    }),
    WRITE_ADDITIVE_REMOTE,
  )
  register(
    'pack_3d_asset',
    'Local export to the save dialog. Choose GLB, mesh OBJ, USDZ, STL or 3MF and optionally package a simplified LOD with its original. No cloud submission.',
    z.object({
      id,
      format: z.enum(['GLB', 'OBJ', 'USDZ', 'STL', '3MF']),
      original: z.boolean().optional(),
      lod: z.boolean().optional(),
      highPoly: z.boolean().optional().describe('One uniform triangle subdivision for static GLB'),
      simulation: z.boolean().optional().describe('USDZ rigid body with convex-hull collision'),
      ratio: z.number().min(0.05).max(0.95).optional(),
      resolution: z.number().int().min(0).max(8192).optional(),
      material: z.enum(['PBR', 'Shaded']).optional(),
    }),
    WRITE_ADDITIVE,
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
    'Import a self-contained GLB or FBX from the workspace into the independent 3D studio. Returns a stable id.',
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
    'Inspect a GLB with Khronos glTF Validator or read FBX skeleton and animation metadata.',
    z.object({ id }),
    READ_ONLY,
  )
  register(
    'optimize_3d_asset',
    'Make a separate optimized GLB version. Set forRigging=true to fit Tencent’s 60 MB limit locally. Otherwise supply ratio (1 deduplicates and prunes, lower values target a fraction of triangles).',
    z.object({
      id,
      ratio: z.number().min(0.05).max(1).optional(),
      forRigging: z
        .boolean()
        .optional()
        .describe('Create a validated static GLB copy below the Tencent rigging size limit. No submission.'),
    }),
    WRITE_ADDITIVE,
  )
  register(
    'place_3d_asset',
    'Send a model to the standalone 3D studio preview, director stage, cloud favorites or download dialog. Use play for the first embedded clip on a compatible rig. Use part with index to import a split GLB component.',
    z.object({
      id,
      target: z.enum(['preview', 'director', 'favorite', 'download', 'play', 'part']),
      index: z.number().int().min(0).optional(),
    }),
    WRITE_ADDITIVE_REMOTE,
  )
}

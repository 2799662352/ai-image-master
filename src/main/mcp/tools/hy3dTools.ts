import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ToolRouter } from '../ToolRouter'
import { fields } from '../../../shared/hy3d'
import { toolFields } from '../../../shared/hy3dMotion'
import { READ_ONLY, READ_ONLY_REMOTE, WRITE_ADDITIVE, WRITE_ADDITIVE_REMOTE } from './annotations'
import { CATIMATION_3D_SKILL_CONTENT } from '../../agent/generated/firstPartySkills.generated'

export function registerHy3dTools(server: McpServer, router: ToolRouter) {
  const id = z.string().uuid()
  const billing = z
    .enum(['platform', 'tokenhub'])
    .optional()
    .describe('Billing lane. Omit to follow the current UI wallet. platform uses Miau platform credits, tokenhub uses the independent Tencent key.')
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
    'Read available dedicated 3D generation models for this billing pool. The catimation-3d workflow builds meshes in code first and calls these models only when the user asks.',
    z.object({}),
    READ_ONLY_REMOTE,
  )
  register(
    'list_3d_tools',
    'List the current billing source, the 11 platform post-processing models with per-task credit estimates, all TokenHub tool names, one-based motion template IDs (1-48), and the independent TokenHub configuration status.',
    z.object({}),
    READ_ONLY,
  )
  register(
    'process_3d_asset',
    'Hunyuan generation and post-processing on two isolated billing lanes. billing=platform: the 11 platform tool models (retopology, uv-3.0/4.0, polygen-mesh-3.0/-flash, texture-3.6/-flash, rigging, motion, format, component) billed to Miau platform credits; sourceId must reference a workbench model, sourceUrl/asciiFbx/retargetUrl are rejected. billing=tokenhub (or omitted on own-key): full Tencent catalog including Polygen Image and legacy models, billed to the independent Tencent key. Textures need reference and optional views. Preview by default. submit=true only after authorization; local inputs upload only after the desktop confirmation. Poll check_3d_task with the returned id.',
    z.object({ ...toolFields, billing, submit: z.boolean().default(false) }),
    WRITE_ADDITIVE_REMOTE,
  )
  register(
    'generate_3d_motion',
    'Rigging or text-to-motion on either billing lane (billing=platform uses platform credits and a workbench sourceId; tokenhub uses the independent Tencent key and also accepts sourceUrl/retargetUrl). For rigging set sourceId and humanoid, motionType 1–48 for human templates; GLB/FBX must stay within 60 MB. Motion takes prompt and duration 1–12 only. Defaults to preview, submit=true only when authorized.',
    z.object({
      model: z.enum(['hy-3d-rigging', 'hy-3d-motion']),
      billing,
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
    'Dedicated Hunyuan 3D generation. Call only when the user asks for a dedicated 3D generation model. Otherwise build the mesh in code and import the GLB. Uses the current billing source (platform credits or the self-filled Miau key; billing may pin platform). Estimate first. Set estimateOnly=false only for authorized generation. Use prompt OR imageUrl (front), extra views optional. 3.0 also supports LowPoly (no faceCount, optional polygonType) and Sketch (image required). Express uses enableGeometry instead of generateType. Runs in the background: poll check_3d_task and do not switch pages or call place_3d_asset unless the user asks. Returns jobs[].id and billingSource. Never resubmit on uncertain.',
    z.object({
      ...fields,
      // Express rejects an explicit generateType (even Normal); keep it optional so
      // MCP decoding does not inject the schema default into an Express request.
      generateType: z.enum(['Normal', 'Geometry', 'LowPoly', 'Sketch']).optional(),
      billing: z.enum(['platform', 'own-key']).optional().describe('Pin the generation wallet. Omit to follow the current UI billing source.'),
      // The native validator enforces the discrete choices after MCP decoding.
      count: z.number().int().min(1).max(4).default(1).describe('Batch size, one of 1, 2 or 4'),
      estimateOnly: z.boolean().default(true),
    }),
    WRITE_ADDITIVE_REMOTE,
  )
  register(
    'import_3d_asset',
    'Import a GLB, FBX, OBJ or ZIP (OBJ package) from the workspace into the independent 3D studio. GLB/FBX preview and stage directly; OBJ/ZIP are downloadable sources for cloud processing and format conversion. Returns a stable id.',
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
    'Send a model to the standalone 3D studio preview, director stage, cloud favorites or download dialog. Only when the user asks; a finished generation is not a request. preview, director and play leave the screen alone unless focus=true. Use play for the first embedded clip on a compatible rig. Use part with index to import a split GLB component.',
    z.object({
      id,
      target: z.enum(['preview', 'director', 'favorite', 'download', 'play', 'part']),
      index: z.number().int().min(0).optional(),
      focus: z.boolean().optional().describe('true only when the user asks to open or import it now. Omit to stay in the background.'),
    }),
    WRITE_ADDITIVE_REMOTE,
  )
}

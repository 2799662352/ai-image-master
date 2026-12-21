import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ToolRouter } from '../ToolRouter'
import { WRITE_ADDITIVE, WRITE_ADDITIVE_REMOTE, WRITE_IDEMPOTENT } from './annotations'

export function registerUiTools(server: McpServer, router: ToolRouter): void {
  async function deliver(tool: 'browser_open' | 'present', params: Record<string, unknown>) {
    const result = await router.call(tool, params) as Record<string, unknown>
    return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result }
  }
  server.registerTool('present', {
    description: 'Present finished files to the requesting conversation as clickable result cards. Pass existing absolute workspace paths. For interactive HTML prefer a self-contained document with local assets. In storyboard HTML give each shot a stable unique data-shot-id (e.g. 03), data-shot-version (e.g. v1), and data-shot-field=title|image|description|caption on its parts. Preserve IDs when reordering. Set open:true when asked to show the first HTML beside chat. Records current file references, not copies. Only display.state=displayed confirms a visible loaded page. opened alone means requested. If failed, hidden or expired, report that state and leave the result card for manual use.',
    annotations: WRITE_ADDITIVE,
    inputSchema: z.object({
      files: z.array(z.object({
        path: z.string().trim().min(1).max(4096),
        description: z.string().trim().max(200).optional(),
      })).min(1).max(8),
      open: z.boolean().default(false),
    }),
  }, params => deliver('present', params))
  server.registerTool('browser_open', {
    description: 'Show an HTTP(S) web page or a running localhost preview beside CATIMATION chat when the user asks to view it. For local HTML files use present. No browser reads or automation. Only display.state=displayed confirms a visible loaded page. opened means requested. Background chats get a link card.',
    annotations: WRITE_ADDITIVE_REMOTE,
    inputSchema: z.object({ url: z.string().url().regex(/^https?:\/\//i).max(8192) }),
  }, params => deliver('browser_open', params))

  server.registerTool('open_image_viewer', {
    description: 'Open CATIMATION image viewer with one or more image URLs.',
    annotations: WRITE_IDEMPOTENT,
    inputSchema: z.object({
      urls: z.array(z.string()).min(1),
      startIndex: z.number().int().min(0).default(0),
    }),
  }, async (params) => {
    await router.call('open_image_viewer', params)
    return { content: [{ type: 'text', text: 'opened' }] }
  })

  // Renderer 端 AgentToolExecutor.navigatePage 一直在(useTabStore.switchTab),
  // 此前 MCP 侧从未注册 —— 这里补上,agent 即可切主界面页签。
  server.registerTool('navigate_page', {
    description:
      "Switch the main app to a page tab. Tabs: generate(出图) | batch(批量) | compare(对比) | history(历史) | videoWorkbench(生成视频工作台) | understand(理解) | director(分镜/故事板页 — NOT the 3D Director Stage; for the 3D stage use director_open) | storyboardSplit | smartErase | portraitLibrary | promptTemplates | agentWorkspace | marketplace | settings.",
    inputSchema: z.object({
      tab: z.enum([
        'generate',
        'batch',
        'compare',
        'history',
        'videoWorkbench',
        'understand',
        'director',
        'storyboardSplit',
        'smartErase',
        'portraitLibrary',
        'promptTemplates',
        'agentWorkspace',
        'marketplace',
        'settings',
      ]),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (params) => {
    const result = await router.call('navigate_page', params as Record<string, unknown>)
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result as Record<string, unknown>,
    }
  })
}

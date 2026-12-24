// @vitest-environment node
// Exercise MCP registration, real renderer actions, the persistent desktop queue and both
// transports. Only Electron's window/IPC boundary, user selection, dialog and network are fakes.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import type { AgentToolRequest } from '../../../../types/agent'
import type { BrowserWindow } from 'electron'
import type { Scope, ModelJob } from '../../../../shared/hy3d'
import { startCatimationMcpServer, type McpRuntime } from '../../../mcp/server'
import { CATIMATION_MCP_HOST, CATIMATION_MCP_TOKEN_HEADER } from '../../../mcp/config'
import { agent3d } from '../../../../renderer/src/features/hy3d/actions'
import { registerHy3d } from '../ipc'

const f = vi.hoisted(() => ({
  dir: '',
  active: 'chat-A',
  scope: { wallet: 'platform', projectId: 2, producerProjectId: 7 } as Scope,
  decision: 1,
  handle: vi.fn(),
  send: vi.fn(),
  fetch: vi.fn(),
  confirm: vi.fn(),
  spend: vi.fn(),
  dispatchEvent: vi.fn(),
  pool: { projectId: 2, producerProjectId: 7 },
}))
vi.mock('electron', () => ({
  app: { getPath: () => f.dir },
  dialog: { showMessageBox: f.confirm },
  ipcMain: { handle: f.handle },
  net: { fetch: f.fetch },
}))
vi.mock('../../../file-explorer/fsIpc', () => ({ assertContained: vi.fn() }))
vi.mock('../../auth/authBaseUrl', () => ({ authBaseUrl: () => 'https://platform.invalid' }))
vi.mock('../../auth/credentials', () => ({ getCredential: () => ({ userId: 'user1' }) }))
vi.mock('../../auth/gatewayToken', () => ({
  getActivePool: () => f.pool,
  getActivePoolToken: () => 'mock-pool',
}))
vi.mock('../../auth/httpJson', () => ({ sendJson: f.send, requireToken: () => 'mock-user' }))
vi.mock('../../auth/gatewayHeaderInjector', () => ({ resolveGatewayOrigin: () => 'https://gateway.invalid' }))
vi.mock('../../wan3/credentials', () => ({ getWan3ApiKey: () => 'mock-personal' }))
vi.mock('../../customGateway', () => ({ isCustomGatewayActive: () => false }))
vi.mock('../../auth/platformSpend', () => ({ notePlatformSpend: f.spend }))
vi.mock('../../portraitLibrary/platformAssets', () => ({ listAssets: vi.fn(), uploadMedia: vi.fn() }))
vi.mock('../../../../renderer/src/stores/useQuotaStore', () => ({
  useQuotaStore: { getState: () => ({ billingSource: f.scope.wallet, selectedPool: f.scope }) },
}))
vi.mock('../../../../renderer/src/features/agent-chat/store', () => ({
  useAgentChatStore: { getState: () => ({ threadId: f.active }) },
}))

let server: McpRuntime | null = null
let session = ''
let sequence = 0
let target = ''
let ipc: (command: Record<string, unknown>) => Promise<any>
const fixture = resolve('src/renderer/src/features/hy3d/mint-camera.glb')
async function post(method: string, params: unknown) {
  return fetch(target, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      [CATIMATION_MCP_TOKEN_HEADER]: server!.token,
      ...(session ? { 'mcp-session-id': session } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      ...(method.startsWith('notifications') ? {} : { id: ++sequence }),
      method,
      params,
    }),
  })
}
async function call(name: string, args: Record<string, unknown>) {
  const r = await post('tools/call', { name, arguments: args, _meta: { threadId: 'caller-A' } })
  const text = await r.text()
  const msg = JSON.parse(
    text
      .split('\n')
      .find((x) => x.startsWith('data:'))
      ?.slice(5) ?? text,
  )
  if (msg.error || msg.result.isError) throw Error(msg.error?.message || msg.result.content[0].text)
  return JSON.parse(msg.result.content[0].text)
}
beforeAll(async () => {
  vi.stubEnv('HUNYUAN_TOKENHUB_API_KEY', 'test-hub-only')
  f.dir = await mkdtemp(join(tmpdir(), 'hy3d-offline-'))
  const webContents = {
    mainFrame: {},
    send: (_channel: string, req: AgentToolRequest) => {
      agent3d(req.toolName, req.params, req.threadId).then(
        (result) => server!.router.handleRendererResponse({ id: req.id, ok: true, result }),
        (e) => server!.router.handleRendererResponse({ id: req.id, ok: false, error: e.message }),
      )
    },
  }
  const win = { webContents } as unknown as BrowserWindow
  registerHy3d(() => win)
  const invoke = f.handle.mock.calls.find(([channel]) => channel === 'hy3d:request')![1]
  ipc = (command) =>
    invoke({ sender: webContents, senderFrame: webContents.mainFrame }, { scope: f.scope, ...command })
  vi.stubGlobal('window', { dispatchEvent: f.dispatchEvent, electronAPI: { hy3d: { request: ipc } } })
  f.confirm.mockImplementation(async () => ({ response: f.decision }))
  let n = 0
  f.send.mockImplementation(async (path: string, method: string) => {
    let data: unknown
    if (path === '/api/relay/v1/3d/models') data = { models: [{ id: 'hy-3d-3.6' }, { id: 'hy-3d-3.1' }] }
    else if (path === '/api/relay/hy3d/tasks' && method === 'POST') data = { videoId: 'hy3d_' + ++n }
    else if (path.endsWith('/save-asset')) data = { id: 3 }
    else if (path.startsWith('/api/relay/hy3d/tasks/'))
      data = {
        status: 'COMPLETED',
        cosTransferred: true,
        files: [
          { url: 'https://files.invalid/result.zip', type: 'obj' },
          { url: 'https://files.invalid/model.glb', persisted: true },
        ],
      }
    else throw Error('Unexpected platform route ' + path)
    return { status: 200, body: { success: true, data } }
  })
  f.fetch.mockImplementation(async (url: string, options: RequestInit) => {
    if (url.startsWith('https://tokenhub.tencentmaas.com/')) {
      expect(options.headers).toMatchObject({ Authorization: 'Bearer test-hub-only' })
      if (url.endsWith('/submit')) return Response.json({ id: '123456789987654321', status: 'queued' })
      if (url.endsWith('/query'))
        return Response.json({
          status: 'completed',
          result_credit_consumed: 10,
          data: [{ type: 'fbx', url: 'https://files.invalid/output.fbx' }],
        })
    }
    if (url === 'https://files.invalid/output.fbx')
      return new Response(
        new Uint8Array(
          await readFile(resolve('src/renderer/src/components/shared/image-editors/director/rig/y_bot.fbx')),
        ),
      )
    if (url === 'https://files.invalid/model.glb')
      return new Response(new Uint8Array(await readFile(fixture)))
    if (url === 'https://gateway.invalid/v1/models') return Response.json({ data: [{ id: 'hy-3d-3.6' }] })
    if (url === 'https://gateway.invalid/hy3d-tokenhub/submit') return Response.json({ id: 'own-job' })
    if (url === 'https://gateway.invalid/hy3d-tokenhub/tasks/own-job')
      return Response.json({
        status: 'completed',
        data: [{ key: 'obj', url: 'https://files.invalid/result.zip' }],
      })
    throw Error('Unexpected remote route ' + url)
  })
  server = await startCatimationMcpServer(win, 0)
  if (!server) throw Error('no MCP listener')
  server.router.setThreadResolver((caller) =>
    caller.threadId === 'caller-A' ? { threadId: 'chat-A', via: 'live' } : undefined,
  )
  target = 'http://' + CATIMATION_MCP_HOST + ':' + server.port + '/mcp'
  const init = await post('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: '3d-workbench-test', version: '1' },
  })
  session = init.headers.get('mcp-session-id')!
  await init.body?.cancel()
  await (await post('notifications/initialized', {})).body?.cancel()
})
afterAll(async () => {
  await server?.bridge?.close()
  if (server) await new Promise<void>((r) => server!.httpServer.close(() => r()))
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (f.dir) await rm(f.dir, { recursive: true, force: true })
})
describe('standalone 3D workflow through HTTP MCP', () => {
  it('defaults to a free estimate, rejects conflicting sources and honors a cancelled payment', async () => {
    const estimate = await call('generate_3d', { prompt: '台灯', count: 2 })
    expect(estimate).toMatchObject({ credits: 100, count: 2, model: 'hy-3d-3.6' })
    await expect(call('generate_3d', { prompt: '台灯', imageUrl: 'asset://a' })).rejects.toThrow(/文字/)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
    f.decision = 0
    expect(await call('generate_3d', { prompt: '台灯', estimateOnly: false })).toEqual({ cancelled: true })
    expect(f.send.mock.calls.every(([, method]) => method === 'GET')).toBe(true)
    f.decision = 1
  })
  it('submits a batch to the BFF, resolves real model bytes and shares workbench history', async () => {
    const input = {
      imageUrl: 'asset://front',
      multiViewImages: [{ viewType: 'left', url: 'asset://side' }],
      count: 2,
      texRes: '8k',
      estimateOnly: false,
    }
    const { jobs } = (await call('generate_3d', input)) as { jobs: ModelJob[] }
    expect(jobs).toHaveLength(2)
    expect(f.confirm.mock.calls.at(-1)![1].message).toContain('120 credits')
    const submits = f.send.mock.calls.filter(([path]) => path === '/api/relay/hy3d/tasks')
    expect(submits).toHaveLength(2)
    expect(submits[0][2]).toMatchObject({
      body: { imageUrl: 'asset://front', multiViewImages: input.multiViewImages },
      headers: { 'X-Project-Id': '2', 'X-Producer-Project-Id': '7' },
    })
    expect(submits[0][2].body).not.toHaveProperty('count')
    expect(f.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'hy3d-created' }))
    for (const { id } of jobs) {
      const job = await call('check_3d_task', { id })
      expect(job.status).toBe('completed')
      expect(job.files[0]).toMatchObject({ glb: true, persisted: true })
      expect(JSON.stringify(job)).not.toContain('files.invalid')
      expect((await ipc({ action: 'bytes', id })).length).toBe((await readFile(fixture)).length)
    }
    expect((await ipc({ action: 'list' })).length).toBe(2)
    expect((await call('list_3d_assets', {})).assets).toHaveLength(2)
    expect((await call('place_3d_asset', { id: jobs[0].id, target: 'favorite' })).saved).toBe(true)
    expect(await ipc({ action: 'list', thread: 'other' })).toEqual([])
    await expect(ipc({ action: 'bytes', thread: 'other', id: jobs[0].id })).rejects.toThrow()
    f.pool.producerProjectId = 9
    expect(await ipc({ action: 'list' })).toEqual([])
    f.pool.producerProjectId = 7
  })
  it('addresses the native gateway with snake_case fields, never forwards platform assets', async () => {
    f.scope = { wallet: 'own-key' }
    await expect(
      call('generate_3d', { imageUrl: 'asset://unsupported', estimateOnly: false }),
    ).rejects.toThrow(/人像库/)
    const { jobs } = await call('generate_3d', {
      prompt: '茶杯',
      enablePbr: true,
      faceCount: 6000,
      estimateOnly: false,
    })
    const request = f.fetch.mock.calls.find(([url]) => url.endsWith('/hy3d-tokenhub/submit'))!
    expect(JSON.parse(request[1].body)).toMatchObject({ prompt: '茶杯', enable_pbr: true, face_count: 6000 })
    expect(jobs[0].taskId).toBe('own-job')
    const job = await call('check_3d_task', { id: jobs[0].id })
    expect(job.files[0].glb).toBe(false)
    expect((await call('list_3d_assets', {})).assets).toHaveLength(1)
  })
  it('imports a local GLB into the same task history and rejects a detached caller', async () => {
    f.scope = { wallet: 'platform', projectId: 2, producerProjectId: 7 }
    const before = f.send.mock.calls.length
    const local = await call('import_3d_asset', { path: fixture })
    expect(local).toMatchObject({ local: true, status: 'completed', name: 'mint-camera.glb' })
    expect((await call('list_3d_assets', {})).assets[0].id).toBe(local.id)
    expect(f.send.mock.calls.length).toBe(before)
    f.active = 'chat-B'
    try {
      await expect(call('generate_3d', { prompt: '茶具', estimateOnly: false })).rejects.toThrow(/对话/)
    } finally {
      f.active = 'chat-A'
    }
    expect(f.send.mock.calls.length).toBe(before)
  })
  it('submits an independent rigging job, queries and caches the FBX via the real MCP routes', async () => {
    const tools = await call('list_3d_tools', {})
    expect(tools.motionPresets).toHaveLength(48)
    expect(JSON.stringify(tools)).not.toContain('test-hub-only')
    const input = {
      model: 'hy-3d-rigging',
      sourceUrl: 'https://example.com/character.glb',
      humanoid: true,
      motionType: 23,
    }
    const before = f.fetch.mock.calls.length
    expect((await call('generate_3d_motion', input)).submitted).toBe(false)
    expect(f.fetch.mock.calls.length).toBe(before)
    f.decision = 0
    expect((await call('generate_3d_motion', { ...input, submit: true })).cancelled).toBe(true)
    f.decision = 1
    expect(f.fetch.mock.calls.length).toBe(before)
    const created = await call('generate_3d_motion', { ...input, submit: true })
    expect(JSON.parse(f.fetch.mock.calls[before][1].body)).toMatchObject({
      model: input.model,
      file_3d: { url: input.sourceUrl, type: 'glb' },
      motion_type: 23,
    })
    expect(created.taskId).toBe('123456789987654321')
    const result = await call('check_3d_task', { id: created.id })
    expect(result.credits).toBe(10)
    expect(result.files[0].type).toBe('fbx')
    expect(JSON.parse(f.fetch.mock.calls[before + 1][1].body)).toEqual({
      model: input.model,
      id: created.taskId,
    })
    const bytes = await ipc({ action: 'fbx', id: created.id })
    expect(bytes.length).toBeGreaterThan(10000)
    expect((await ipc({ action: 'fbx', id: created.id })).length).toEqual(bytes.length)
    expect(f.fetch.mock.calls.filter(([u]) => u === 'https://files.invalid/output.fbx')).toHaveLength(1)
    await expect(call('process_3d_asset', { ...input, humanoid: false })).rejects.toThrow(/人形/)
  })
  it('sends the 138193 Polygen Image request from MCP without creating a source model', async () => {
    const reference = 'https://files.invalid/ref.png'
    const before = f.fetch.mock.calls.length
    const created = await call('process_3d_asset', {
      model: 'hy-3d-polygen-image',
      reference,
      faces: 9600,
      polygonType: 'quadrilateral',
      submit: true,
    })
    expect(JSON.parse(f.fetch.mock.calls[before][1].body)).toEqual({
      model: 'hy-3d-polygen-image',
      image_url: reference,
      num_of_faces: 9600,
      polygon_type: 'quadrilateral',
    })
    f.fetch.mockResolvedValueOnce(
      Response.json({
        status: 'completed',
        data: [{ glb_url: 'https://files.invalid/model.glb', obj_url: 'https://files.invalid/o.obj' }],
      }),
    )
    const done = await call('check_3d_task', { id: created.id })
    expect(done.files.map((x: { type: string }) => x.type)).toEqual(['glb', 'obj'])
    await ipc({ action: 'bytes', id: created.id })
  })
  it('does not resubmit or continue a paid batch when the acknowledgment is lost', async () => {
    f.scope = { wallet: 'platform', projectId: 2, producerProjectId: 7 }
    f.send
      .mockResolvedValueOnce({ status: 200, body: { success: true, data: { models: ['hy-3d-3.6'] } } })
      .mockRejectedValueOnce(Error('timeout'))
    const before = f.send.mock.calls.length
    const { jobs } = await call('generate_3d', { prompt: '瓷瓶', count: 4, estimateOnly: false })
    expect(jobs).toHaveLength(1)
    expect(jobs[0].status).toBe('uncertain')
    expect(f.send.mock.calls.length - before).toBe(2)
  })
})

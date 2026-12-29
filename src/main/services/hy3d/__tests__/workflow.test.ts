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
import { useTabStore } from '../../../../renderer/src/stores/useTabStore'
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
  useAgentChatStore: { getState: () => ({ threadId: f.active, isOpen: false, toggle: () => {} }) },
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
  vi.stubGlobal('sessionStorage', { setItem: vi.fn(), getItem: vi.fn() })
  f.confirm.mockImplementation(async () => ({ response: f.decision }))
  let n = 0
  f.send.mockImplementation(async (path: string, method: string) => {
    let data: unknown
    if (path === '/api/relay/v1/3d/models') data = { models: [{ id: 'hy-3d-3.6' }, { id: 'hy-3d-3.1' }, { id: 'hy-3d-rigging' }, { id: 'hy-3d-motion' }] }
    else if (path === '/api/relay/hy3d/tasks' && method === 'POST') data = { videoId: 'hy3d_' + ++n }
    else if (path === '/api/relay/hy3d/uploads' && method === 'POST')
      data = { url: 'https://files.invalid/uploaded.glb', fileSize: 4096 }
    else if (path.endsWith('/save-asset')) data = { id: 3 }
    else if (path.startsWith('/api/relay/hy3d/tasks/'))
      data = {
        status: 'COMPLETED',
        cosTransferred: true,
        resultCreditConsumed: 17,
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
    expect(await call('generate_3d', { prompt: '台灯', estimateOnly: false })).toEqual({ cancelled: true, billingSource: 'platform' })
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
    // 切池后历史任务按提交时保存的池仍可见可查，只是不能新建。
    f.pool.producerProjectId = 9
    expect((await ipc({ action: 'list' })).length).toBe(2)
    await expect(call('generate_3d', { prompt: '新瓶', estimateOnly: false })).rejects.toThrow(/计费池/)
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
    // 平台历史按保存池仍可见（2 个）+ 本次自填 Key 任务 1 个。
    expect((await call('list_3d_assets', {})).assets).toHaveLength(3)
  })
  it('imports a local GLB and keeps working after the user switches conversation', async () => {
    f.scope = { wallet: 'platform', projectId: 2, producerProjectId: 7 }
    const before = f.send.mock.calls.length
    const local = await call('import_3d_asset', { path: fixture })
    expect(local).toMatchObject({ local: true, status: 'completed', name: 'mint-camera.glb' })
    expect((await call('list_3d_assets', {})).assets[0].id).toBe(local.id)
    expect(f.send.mock.calls.length).toBe(before)
    f.active = 'chat-B'
    try {
      expect((await call('list_3d_assets', {})).assets[0].id).toBe(local.id)
      expect((await call('check_3d_task', { id: local.id })).status).toBe('completed')
      await expect(call('pack_3d_asset', { id: local.id, format: 'GLB' })).rejects.toThrow(/别的对话/)
      await expect(call('place_3d_asset', { id: local.id, target: 'download' })).rejects.toThrow(/别的对话/)
      // focus=true from a conversation the user is not looking at still leaves the screen alone.
      const hidden = await call('place_3d_asset', { id: local.id, target: 'preview', focus: true })
      expect(hidden.opened).toBe(false)
      expect(useTabStore.getState().activeTab).toBe('generate')
    } finally {
      f.active = 'chat-A'
    }
    expect(f.send.mock.calls.length).toBe(before)
  })
  it('leaves the screen alone unless the user asked to see the model', async () => {
    const { id } = (await call('list_3d_assets', {})).assets[0]
    useTabStore.setState({ activeTab: 'generate' })
    for (const target of ['preview', 'director', 'play']) {
      expect(await call('place_3d_asset', { id, target })).toMatchObject({ opened: false, id })
      expect(useTabStore.getState().activeTab).toBe('generate')
    }
    // While the user is on the 3D page a new copy must not replace their selection.
    useTabStore.setState({ activeTab: 'hy3d' })
    f.dispatchEvent.mockClear()
    await call('import_3d_asset', { path: fixture })
    expect(f.dispatchEvent).not.toHaveBeenCalled()
    useTabStore.setState({ activeTab: 'videoWorkbench' })
    await call('import_3d_asset', { path: fixture })
    expect(f.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'hy3d-created' }))
    expect(useTabStore.getState().activeTab).toBe('videoWorkbench')
    expect(await call('place_3d_asset', { id, target: 'preview', focus: true })).toMatchObject({ opened: true })
    expect(useTabStore.getState().activeTab).toBe('hy3d')
    useTabStore.setState({ activeTab: 'generate' })
  })
  it('submits an independent rigging job, queries and caches the FBX via the real MCP routes', async () => {
    const tools = await call('list_3d_tools', {})
    expect(tools.motionPresets).toHaveLength(48)
    expect(JSON.stringify(tools)).not.toContain('test-hub-only')
    const input = {
      model: 'hy-3d-rigging',
      billing: 'tokenhub',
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
    expect(created.billingSource).toBe('tokenhub')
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
      billing: 'tokenhub',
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
  it('uploads the local source only after confirmation and bills platform rigging with identity headers', async () => {
    f.scope = { wallet: 'platform', projectId: 2, producerProjectId: 7 }
    const local = await call('import_3d_asset', { path: fixture })
    const input = { model: 'hy-3d-rigging', sourceId: local.id, humanoid: true, motionType: 23 }
    const preview = await call('generate_3d_motion', input)
    expect(preview).toMatchObject({ submitted: false, billingSource: 'platform', credits: 10 })
    const uploads = () => f.send.mock.calls.filter(([path]) => path === '/api/relay/hy3d/uploads')
    expect(uploads()).toHaveLength(0)
    f.decision = 0
    expect(await call('generate_3d_motion', { ...input, submit: true })).toEqual({
      cancelled: true,
      billingSource: 'platform',
    })
    expect(uploads()).toHaveLength(0)
    f.decision = 1
    const created = await call('generate_3d_motion', { ...input, submit: true })
    expect(created.billingSource).toBe('platform')
    expect(uploads()).toHaveLength(1)
    expect(uploads()[0][2].headers).toMatchObject({
      'X-Project-Id': '2',
      'X-Producer-Project-Id': '7',
      'X-Platform-User-Id': 'user1',
    })
    const submits = f.send.mock.calls.filter(
      ([path, method]) => path === '/api/relay/hy3d/tasks' && method === 'POST',
    )
    const body = submits.at(-1)![2].body
    expect(body).toMatchObject({
      operation: 'rigging',
      model: 'hy-3d-rigging',
      sourceModelUrl: 'https://files.invalid/uploaded.glb',
      sourceVideoId: local.id,
      motionType: 23,
    })
    expect(body).not.toHaveProperty('sourceUrl')
    expect(body).not.toHaveProperty('asciiFbx')
    const result = await call('check_3d_task', { id: created.id })
    expect(result.status).toBe('completed')
    // 平台工具任务同样按保存池归属：切池后仍可查。
    f.pool.producerProjectId = 9
    expect((await call('check_3d_task', { id: created.id })).status).toBe('completed')
    f.pool.producerProjectId = 7
  })
  it('pins post-processing to platform even when the renderer uses a personal key', async () => {
    f.scope = { wallet: 'own-key', projectId: 2, producerProjectId: 7 }
    const input = { billing: 'platform', model: 'hy-3d-motion', prompt: 'walk', submit: true }
    const job = await call('generate_3d_motion', input)
    expect(job).toMatchObject({ billingSource: 'platform' })
    expect(await call('check_3d_task', { id: job.id })).toMatchObject({ status: 'completed', credits: 17 })
    f.scope = { wallet: 'platform', projectId: 2, producerProjectId: 7 }
    expect((await call('list_3d_assets', {})).assets.some((x: ModelJob) => x.id === job.id)).toBe(true)
    const before = f.confirm.mock.calls.length
    await expect(call('process_3d_asset', {
      billing: 'platform', model: 'hy-3d-uv-4.0', sourceId: job.id, submit: true,
    })).rejects.toThrow(/计费池未开放/)
    expect(f.confirm.mock.calls.length).toBe(before)
  })
  it('checks the actual GLB bytes for extensionless samples and derived copies', async () => {
    const bytes = new Uint8Array(await readFile(fixture))
    const sample = await ipc({ action: 'example', bytes })
    expect(sample).toMatchObject({ local: true, status: 'completed' })
    const copy = await ipc({ action: 'import', name: '薄荷相机 · 优化', bytes, sourceId: sample.id })
    expect(copy).toMatchObject({ local: true, sourceId: sample.id })
    await expect(ipc({ action: 'import', name: '损坏副本', bytes: bytes.slice(0, 20) })).rejects.toThrow(/GLB/)
  })
  it('imports local OBJ and ZIP sources with content verification', async () => {
    const objFile = join(f.dir, 'prop.obj')
    const zipFile = join(f.dir, 'prop-pack.zip')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(objFile, '# exported\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
    await writeFile(zipFile, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]))
    const obj = await call('import_3d_asset', { path: objFile })
    expect(obj).toMatchObject({ status: 'completed', name: 'prop.obj' })
    expect((await ipc({ action: 'list' })).find((j: ModelJob) => j.id === obj.id)?.localKind).toBe('obj')
    const zip = await call('import_3d_asset', { path: zipFile })
    expect(zip).toMatchObject({ status: 'completed', name: 'prop-pack.zip' })
    expect((await ipc({ action: 'list' })).find((j: ModelJob) => j.id === zip.id)?.localKind).toBe('zip')
    const bad = join(f.dir, 'fake.obj')
    await writeFile(bad, '<!DOCTYPE html><html>error page</html>')
    await expect(call('import_3d_asset', { path: bad })).rejects.toThrow(/网页|OBJ/)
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

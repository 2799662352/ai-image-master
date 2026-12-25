import { test, expect } from './fixtures/electron'
import { CodexNotificationRouter } from '../src/main/agent/codexNotificationRouter'
import { createServer } from 'node:http'
import sharp from 'sharp'
import { once } from 'node:events'
import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

// Geometry and annotation pixels are asserted in CSS pixels. Windows runners
// may start at 80% or 90% zoom depending on the virtual desktop.
test.beforeEach(async ({ electronApp, page }) => {
  await page.waitForLoadState('load', { timeout: 60_000 })
  // Use the real preference in the disposable profile: did-finish-load and
  // display changes reapply it, overwriting a transient setZoomFactor call.
  const zoom = await page.evaluate(async () => {
    const display = (window as any).electronAPI.display
    const snapshot = await display.setPreferences({ zoomMode: 'manual', zoomFactor: 1 })
    return snapshot.effectiveZoomFactor
  })
  expect(zoom).toBe(1)
  await electronApp.evaluate(({ BrowserWindow }) => {
    const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
    host.setContentSize(1384, 861)
  })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1384)
})

test('Agent browser shares the rendered page with annotation, preserves tabs and releases guests', async ({ page, electronApp }) => {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<title>Preview fixture</title><style>body{margin:0;background:#ff00ff}
      div{position:absolute;left:5%;width:80%;height:17%;top:2%;background:#00ff00}
      div+div{top:31%;background:#ff0000}</style><div>Live preview</div><div>Second</div>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing loopback port')
    const url = 'http://127.0.0.1:' + address.port + '/'
    const skip = page.locator('#cat-startup-root .dsu-skip')
    if (await skip.isVisible()) await skip.click()
    else await page.keyboard.press('Escape')
    await expect(page.getByRole('main')).toBeVisible({ timeout: 15000 })
    await page.keyboard.press('Control+Shift+A')
    await page.getByRole('button', { name: '浏览器', exact: true }).click()
    const external = page.getByRole('checkbox', { name: '聊天中的网页链接默认用系统浏览器打开' })
    await expect(external).toBeChecked()
    await external.uncheck()
    const input = page.getByRole('textbox', { name: '网址' })
    await input.fill(url)
    await input.press('Enter')
    const tabs = () => electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().flatMap(w => w.contentView.children.map((view: any) =>
        ({ title: view.webContents?.getTitle(), width: view.getBounds().width, visible: view.getVisible() }))))
    const live = async () => (await tabs()).find(t => t.title === 'Preview fixture')
    await expect.poll(async () => (await live())?.visible, { timeout: 12000 }).toBe(true)
    // Decorative overlays such as the desktop pet may cover a sample point,
    // but must not make the whole native browser disappear.
    await page.evaluate(() => {
      const overlay = document.createElement('div')
      overlay.id = 'passive-browser-overlay-test'
      overlay.dataset.browserPassiveOverlay = 'true'
      overlay.style.cssText = 'position:fixed;inset:45%;z-index:99999;pointer-events:auto'
      document.body.appendChild(overlay)
    })
    await page.waitForTimeout(350)
    await expect.poll(async () => (await live())?.visible).toBe(true)
    await page.evaluate(() => document.getElementById('passive-browser-overlay-test')?.remove())
    const root = page.getByRole('region', { name: 'File Explorer' })
    const panel = page.getByTestId('agent-chat-panel')
    const tree = root.locator('[data-workspace-tree]')
    const center = root.getByTestId('fx-viewer-column')
    await expect(tree).toBeVisible()
    const geometry = () => root.evaluate(el => {
      const rect = (q: string) => document.querySelector(q)!.getBoundingClientRect()
      const tree = rect('[data-workspace-tree]')
      const viewer = rect('[data-testid="fx-viewer-column"]')
      const toolbar = rect('[data-testid="viewer-tab-bar"]')
      const chat = rect('[data-testid="agent-chat-panel"]')
      const threads = rect('[data-testid="thread-sidebar"]')
      return { tree: tree.width, viewer: viewer.width, chat: chat.width, threads: threads.width,
        aligned: toolbar.left === viewer.left && tree.right <= viewer.left && viewer.right <= chat.left &&
          chat.right <= threads.left && el.scrollWidth === el.clientWidth }
    })
    const initial = await geometry()
    expect(initial.aligned).toBe(true)
    const size = await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const size = win.getContentSize()
      win.setContentSize(size[0] - 120, size[1])
      return size
    })
    await expect.poll(geometry).toEqual({ ...initial, viewer: initial.viewer - 120 })
    await expect.poll(async () => (await live())?.width).toBe(initial.viewer - 120)
    await electronApp.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
        .setContentSize(size[0], size[1])
    }, size)
    await expect.poll(geometry).toEqual(initial)
    await expect(center).toBeVisible()
    const bounds = async () => {
      const preview = await root.boundingBox()
      const chat = await panel.boundingBox()
      return preview && chat && preview.x >= chat.x + chat.width - 1
    }
    await root.getByRole('button', { name: '交换布局' }).click()
    await expect.poll(bounds).toBe(true)
    await root.getByRole('button', { name: '快速打开' }).click()
    await expect.poll(async () => (await live())?.visible).toBe(false)
    await expect(root.getByRole('combobox', { name: '快速打开' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await live())?.visible).toBe(true)
    await root.getByRole('button', { name: '交换布局' }).click()
    await expect.poll(bounds).toBe(false)
    await page.getByRole('button', { name: '全宽展示' }).click()
    await expect(tree).toBeHidden()
    await page.getByRole('button', { name: '手机宽度' }).click()
    await expect.poll(async () => (await live())?.width).toBe(390)
    await page.getByRole('button', { name: '返回分屏' }).click()
    await expect(tree).toBeVisible()
    await expect.poll(async () => (await live())?.width).toBe(390)
    await page.getByRole('button', { name: '标注', exact: true }).click()
    const area = page.getByTestId('region-surface')
    await expect(area).toBeVisible()
    await expect.poll(async () => (await live())?.visible).toBe(false)
    await area.locator('img').evaluate((img: HTMLImageElement) => img.decode())

    for (const [index, offset] of [0.05, 0.33].entries()) {
      const bounds = await area.boundingBox()
      if (!bounds) throw new Error('Missing screenshot bounds')
      const y = bounds.y + bounds.height * offset
      await page.mouse.move(bounds.x + bounds.width * 0.1, y)
      await page.mouse.down()
      await page.mouse.move(bounds.x + bounds.width * 0.7, y + bounds.height * 0.12, { steps: 5 })
      await page.mouse.up()

      // New selections focus and scroll their input on the following frame.
      // Let that transition finish before measuring the next pointer gesture.
      const note = page.getByLabel('标注 ' + (index + 1), { exact: true })
      await expect(note).toBeVisible()
      await expect(note).toBeFocused()
      await expect(page.getByRole('img', { name: '发送预览' })).toBeVisible()
    }
    await page.getByLabel('标注 1', { exact: true }).fill('片名左移')
    await page.getByLabel('标注 2', { exact: true }).fill('换成右对齐')
    const preview = page.getByRole('img', { name: '发送预览' })
    async function pixels() {
      await expect(preview).toBeVisible()
      return preview.evaluate(async (img: HTMLImageElement) => {
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        const ctx = c.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const data = ctx.getImageData(0, 0, c.width, c.height).data
        const colors = { green: 0, red: 0, magenta: 0 }
        for (let i = 0; i < data.length; i += 4) {
          const [r,g,b] = [data[i], data[i+1], data[i+2]]
          if (r > 220 && b > 220 && g < 40) colors.magenta++
          if (r > 220 && g < 40 && b < 40) colors.red++
          if (g > 220 && r < 40 && b < 40) colors.green++
        }
        return colors
      })
    }
    expect((await pixels()).magenta).toBe(0)
    expect((await pixels()).green).toBeGreaterThan(0)
    expect((await pixels()).red).toBeGreaterThan(0)
    await page.getByRole('button', { name: '整张可见画面' }).click()
    await expect.poll(async () => (await pixels()).magenta).toBeGreaterThan(0)
    await page.getByRole('button', { name: '仅发送选区' }).click()
    await page.getByLabel('删除标注 1', { exact: true }).click()
    expect((await pixels()).green).toBe(0)
    await page.getByText('撤销删除').click()
    await page.getByLabel('上移标注 2', { exact: true }).click()
    await expect(page.getByLabel('标注 1', { exact: true })).toHaveValue('换成右对齐')
    await page.getByLabel('下移标注 1', { exact: true }).click()
    await expect.poll(async () => (await pixels()).green).toBeGreaterThan(0)
    expect((await pixels()).magenta).toBe(0)
    const expected = await preview.getAttribute('src')
    await page.getByText('加入草稿 2').click()
    await expect(page.getByText(/2 条网页标注/)).toBeVisible()
    await expect.poll(async () => (await live())?.visible).toBe(true)
    // Capture the composer payload locally. No auth, model, or external services.
    await page.evaluate(() => {
      const w = window as any
      w.attempts = 0
      w.electronAPI.agent.sendMessage = async (args: any) => {
        if (!w.attempts++) throw new Error('模拟发送失败')
        const bytes = new Uint8Array(args.attachments[0].buffer)
        let raw = ''
        for (const byte of bytes) raw += String.fromCharCode(byte)
        w.png = 'data:image/png;base64,' + btoa(raw)
        w.lastAnnotation = [args.content, args.attachments.length, args.attachments[0].mime]
        return { threadId: 'browser-fixture' }
      }
    })
    const submit = page.locator('.agent-composer button[type=submit]').last()
    await submit.click()
    await expect(page.getByText('模拟发送失败')).toBeVisible()
    await page.getByText(/2 条网页标注/).click()
    await expect(page.getByRole('img', { name: '即将发送的标注图' })).toHaveAttribute('src', expected!)
    await page.getByText('调整选区与顺序').click()
    await expect(page.getByRole('dialog', { name: '调整网页标注' })).toBeVisible()
    await expect.poll(async () => (await live())?.visible).toBe(false)
    await expect(page.getByLabel('标注 2', { exact: true })).toHaveValue('换成右对齐')
    await page.getByText('保存修改 2').click()
    await expect.poll(async () => (await live())?.visible).toBe(true)
    await page.getByLabel('修改意见 1').fill('缩小片名')
    await submit.click()
    await expect.poll(() => page.evaluate(() => (window as any).lastAnnotation)).toEqual([
      expect.stringContaining('2. 换成右对齐'), 1, 'image/png',
    ])
    await expect.poll(async () => (await live())?.visible).toBe(true)
    expect(await page.evaluate(() => (window as any).png)).toBe(expected)
    await expect(page.getByText(/2 条网页标注/)).toHaveCount(0)
    await page.getByRole('button', { name: '快速打开', exact: true }).click()
    await expect(page.getByRole('combobox', { name: '快速打开' })).toBeFocused()
    await expect.poll(async () => (await live())?.visible).toBe(false)
    await page.getByRole('option', { name: '浏览器' }).click()
    await expect(external).not.toBeChecked()
    await external.check()
    await expect.poll(async () => (await live())?.visible).toBe(false)
    await root.getByRole('tab', { name: 'Preview fixture' }).click({ button: 'right' })
    await expect(root.getByRole('menuitem', { name: '添加到对话' })).toBeVisible()
    await expect(root.getByRole('menuitem', { name: '复制网址' })).toBeVisible()
    await root.getByRole('menuitem', { name: '添加到对话' }).click()
    const composer = page.locator('[data-agent-composer]')
    await expect(composer).toHaveValue(url)
    await expect(composer).toBeFocused()
    await composer.fill('')
    await root.getByRole('tab', { name: 'Preview fixture' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '关闭右侧标签' }).click()
    await expect(root.getByRole('tab')).toHaveCount(1)
    await root.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(root.getByRole('tab')).toHaveCount(2)
    await root.getByRole('tab', { name: 'Preview fixture' }).click()
    await expect.poll(async () => (await live())?.visible).toBe(true)
    await page.getByRole('button', { name: 'Close Preview fixture' }).click()
    await expect.poll(live).toBeUndefined()

    // Exercise the real isolated local scheme with a relative script and no model calls.
    const dir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const folder = join(dir, 'agent', 'uploads', 'browser-test')
    await mkdir(folder, { recursive: true })
    const notes = join(folder, '分镜稿.md')
    await writeFile(notes, '# 镜头草稿')
    await root.getByRole('button', { name: '快速打开' }).click()
    const search = root.getByRole('combobox', { name: '快速打开' })
    await search.fill(notes)
    await search.press('Enter')
    const fileTab = root.getByRole('tab', { name: '分镜稿.md', exact: true })
    await expect(fileTab).toHaveAttribute('aria-selected', 'true')
    await center.getByRole('button', { name: '预览', exact: true }).click()
    await expect(center.getByRole('heading', { name: '镜头草稿' })).toBeVisible()
    await root.getByRole('tab', { name: '浏览器', exact: true }).click()
    await expect(center.getByRole('textbox', { name: '网址' })).toBeVisible()
    await expect(tree).toBeVisible()
    await fileTab.click()
    await expect(center.getByRole('heading', { name: '镜头草稿' })).toBeVisible()
    await expect(root.getByRole('tablist')).toHaveCount(1)
    const path = join(folder, '提案.html')
    await writeFile(path, `<!doctype html><meta charset="utf-8"><title>Local</title>
      <style>body{margin:6%;font:16px system-ui;background:#f7f7f4;color:#26251e}
      header,footer{display:flex;align-items:center;justify-content:space-between;font-size:14px}
      article{margin:24px auto;position:relative;aspect-ratio:1.8;background:linear-gradient(#dde9ef,#eedbc2 54%,#718fa2 55%,#1b4556);overflow:hidden}
      h1{position:absolute;left:8%;bottom:5%;color:white;font:38px serif;letter-spacing:9px}
      i{position:absolute;top:22%;right:20%;width:14%;border-radius:50%;aspect-ratio:1;background:#fffae3}
      svg{width:100%;height:100%}</style>
      <header>浮光影像 <span>分镜提案　 /　 30 s</span></header>
      <article data-shot-id="03" data-shot-version="v1"><i></i><svg viewBox="0 0 360 200" preserveAspectRatio="none">
      <path d="M0 55 L110 109 242 119 360 85 V200 H0Z" fill="#50828e"/>
      <path d="M0 91 Q100 116 225 129 L360 99 V200 H0Z" fill="#27596a"/>
      <path d="M0 114 L126 150 275 138 360 119 V200 H0Z" fill="#183f51"/>
      </svg><h1 data-shot-field="title">潮汐之间</h1></article><footer>03　海平线 <span>00 – 06 s</span></footer>
      <script src="./app.js"></script>`)
    await writeFile(join(folder, 'app.js'), 'document.title = "潮汐之间"')
    // Exercise the workspace action against a real local HTML file. Only
    // the folder chooser is stubbed. The folder already belongs to this fixture.
    await page.evaluate(folder => {
      const w = window as any
      w.electronAPI.fs.pickFolder = async () => folder
      w.electronAPI.agent.setAllowedRoots = async () => [folder]
    }, folder)
    await tree.getByRole('button', { name: 'Open folder…' }).click()
    const openInside = root.getByRole('menuitem', { name: '在内置浏览器中打开' })
    await tree.getByRole('treeitem', { name: '分镜稿.md', exact: true }).click({ button: 'right' })
    await openInside.click()
    const mdBrowser = root.getByRole('tab', { name: '分镜稿.md · 预览', exact: true })
    await expect(mdBrowser).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => electronApp.evaluate(async ({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.find((v: any) => v.getVisible() && v.webContents?.getTitle() === '分镜稿.md') as any
      return view?.webContents.executeJavaScript('document.querySelector("article h1")?.textContent')
    })).toBe('镜头草稿')
    // A local file is shared read-only by default. Never include its absolute path.
    await expect(center.getByText('Agent 只读')).toBeVisible()
    await page.evaluate(() => {
      const w = window as any
      w.electronAPI.agent.sendToolResponse = (reply: unknown) => { w.localRead = reply }
    })
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.webContents.send('agent:tool-request', {
        toolName: 'browser_read', threadId: 'browser-fixture', id: 'read-markdown', params: {},
      })
    })
    await expect.poll(() => page.evaluate(() => (window as any).localRead?.result?.untrustedText)).toBe('镜头草稿')
    expect(JSON.stringify(await page.evaluate(() => (window as any).localRead))).not.toContain('browser-test')
    await center.getByRole('button', { name: '在文件查看器中打开' }).click()
    await expect(fileTab).toHaveAttribute('aria-selected', 'true')
    await expect(center.getByRole('heading', { name: '镜头草稿' })).toBeVisible()
    await fileTab.click({ button: 'right' })
    await openInside.click()
    await expect(mdBrowser).toHaveAttribute('aria-selected', 'true')
    await expect(mdBrowser).toHaveCount(1)
    await root.getByRole('button', { name: 'Close 分镜稿.md · 预览' }).click()
    const htmlFile = tree.getByRole('treeitem', { name: '提案.html' })
    await htmlFile.click({ button: 'right' })
    await openInside.click()
    const nativeLocal = async () => (await tabs()).filter(t => t.title === '潮汐之间')
    await expect.poll(async () => (await nativeLocal())[0]?.visible).toBe(true)
    await htmlFile.click({ button: 'right', position: { x: 140, y: 10 } })
    await expect(openInside).toBeVisible()
    await expect.poll(async () => (await nativeLocal())[0]?.visible).toBe(false)
    await openInside.click()
    await expect.poll(async () => (await nativeLocal())[0]?.visible).toBe(true)
    expect(await nativeLocal()).toHaveLength(1)
    await expect(root.getByRole('tab', { name: '分镜稿.md' })).toBeVisible()
    await expect(root.getByRole('tab', { name: '潮汐之间' })).toHaveAttribute('aria-selected', 'true')

    // Real tool executor and native view, with a deterministic completion event
    // in place of an upstream Codex server.
    await page.evaluate(() => {
      const w = window as any
      w.electronAPI.agent.sendToolResponse = (reply: unknown) => { w.previewReply = reply }
    })
    await electronApp.evaluate(({ BrowserWindow }, file) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.webContents.send('agent:tool-request', {
        toolName: 'present', threadId: 'browser-fixture', id: 'show-local',
        params: { files: [{ path: file, description: '潮汐之间 · 分镜提案' }], open: true },
      })
    }, path)
    await expect.poll(() => page.evaluate(() => (window as any).previewReply?.result?.display?.state),
      { timeout: 12000 }).toBe('displayed')
    const result = await page.evaluate(() => (window as any).previewReply.result)
    const router = new CodexNotificationRouter()
    const completion = router.route('item/completed', {
      threadId: 'browser-fixture', turnId: 'fixture-turn',
      item: {
        id: 'show-local', type: 'mcpToolCall', status: 'completed', server: 'catimation', tool: 'present',
        arguments: { files: [{ path }], open: true }, result: { structuredContent: result },
      },
    })
    expect(completion).toMatchObject({ type: 'item_completed', final: { presentation: result } })
    await electronApp.evaluate(({ BrowserWindow }, event) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.webContents.send('agent:event', event)
    }, completion)
    await expect.poll(async () => (await tabs()).some(t => t.title === '潮汐之间' && t.visible)).toBe(true)
    await expect(page.getByText('潮汐之间 · 分镜提案')).toBeVisible()
    await expect(page.getByText('已展示', { exact: true })).toBeVisible()
    await page.getByText('返回预览', { exact: true }).click()
    await expect.poll(async () => (await tabs()).filter(t => t.title === '潮汐之间').length).toBe(1)
    await expect(page.getByText(/交付快照/)).toBeVisible({ timeout: 10000 })
    await page.getByText(/交付快照/).click()
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.webContents.send('agent:event', { type: 'turn_completed', threadId: 'browser-fixture' })
    })
    await page.getByRole('button', { name: '标注', exact: true }).click()
    await expect(area).toBeVisible()
    await area.locator('img').evaluate((img: HTMLImageElement) => img.decode())
    const localBox = await area.boundingBox()
    if (!localBox) throw new Error('Missing preview')

    // Use keyboard selection too. The heading and its parent have distinct hit areas.
    await area.focus()
    await area.press('ArrowRight')
    await area.press('ArrowRight')
    await expect(page.getByText('单击选择 · 镜头 03 · 标题 · v1', { exact: true })).toBeVisible()
    await area.press('Enter')
    await expect(page.getByLabel('标注 1', { exact: true })).toBeFocused()
    await page.mouse.move(localBox.x - 4, localBox.y + 5)
    await page.getByLabel('标注 1', { exact: true }).fill('片名往左一点，保留海平线。')
    await expect(preview).toBeVisible()
    const exact = await preview.getAttribute('src')
    await page.getByRole('button', { name: '查看原尺寸预览' }).click()
    await expect(page.getByAltText('实际发送图片原尺寸')).toHaveAttribute('src', exact!)
    await page.getByText('返回标注').click()
    await page.screenshot({ path: test.info().outputPath('annotation.png') })
    await page.getByText('加入草稿 1').click()
    await page.getByText(/1 条网页标注 · 仅选区/).click()
    await expect(page.getByText('1 · 镜头 03 · 标题 · v1', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '手机宽度' }).click()
    const proposalPage = async () => (await tabs()).find(t => t.title === '潮汐之间')
    await expect.poll(async () => (await proposalPage())?.width).toBe(390)
    async function updateProposal(shots: string[], version = 'v1') {
      const markup = shots.map(id => '<section data-shot-id="' + id + '" data-shot-version="' + version + '"><h2 data-shot-field="title">潮汐之间</h2></section>').join('')
      await writeFile(path, '<!doctype html><meta charset="utf-8"><title>潮汐之间</title><style>body{margin:0;background:#f7f7f4;min-height:180vh}section{height:30vh;display:grid;place-items:center;background:#e1e9ed;color:#22465f}section:nth-child(even){background:#264857;color:#f7f7f4}h2{margin:0}</style>' + markup)
      await page.evaluate(() => { (window as any).previewReply = null })
      await electronApp.evaluate(({ BrowserWindow }, file) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
        host.webContents.send('agent:tool-request', {
          toolName: 'present', threadId: 'browser-fixture', id: 'update-local',
          params: { files: [{ path: file }], open: true },
        })
      }, path)
      await expect.poll(() => page.evaluate(() => (window as any).previewReply?.result?.display?.state),
        { timeout: 12000 }).toBe('displayed')
      expect((await tabs()).filter(t => t.title === '潮汐之间')).toHaveLength(1)
      expect((await proposalPage())?.width).toBe(390)
    }
    await updateProposal(['04', '03'])
    await expect(page.getByText(/已按镜头编号匹配/)).toBeVisible()
    await page.getByRole('button', { name: '定位 镜头 03 · 标题 · v1' }).click()
    await expect(page.getByText('已定位到标注 1')).toBeVisible()
    await page.getByRole('button', { name: '标注', exact: true }).click()
    await expect(area).toBeVisible()
    await area.locator('img').evaluate((img: HTMLImageElement) => img.decode())
    const reordered = await area.boundingBox()
    if (!reordered) throw new Error('Missing updated screenshot')
    const x = reordered.x + reordered.width / 2
    await page.mouse.move(x, reordered.y + reordered.height * 0.15)
    await expect(page.getByText('单击选择 · 镜头 04 · 标题 · v1', { exact: true })).toBeVisible()
    const y = reordered.y + reordered.height * 0.45
    await page.mouse.move(x, y)
    await expect(page.getByText('单击选择 · 镜头 03 · 标题 · v1', { exact: true })).toBeVisible()
    await expect(page.getByTestId('object-hover')).toContainText('镜头 03')
    await page.screenshot({ path: test.info().outputPath('hover.png') })
    await page.mouse.click(x, y)
    await page.mouse.click(x, y)
    await expect(page.getByLabel('标注 1', { exact: true })).toHaveCount(1)
    await expect(page.getByLabel('标注 2', { exact: true })).toHaveCount(0)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 28, y + 32, { steps: 4 })
    await page.mouse.up()
    await expect(page.getByText('自由选区', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByText('放弃修改', { exact: true }).click()
    const position = async (setY?: number) => electronApp.evaluate(async ({ BrowserWindow }, y) => {
      const view = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children)
        .find((v: any) => v.webContents?.getTitle() === '潮汐之间') as any
      if (y !== undefined) await view.webContents.executeJavaScript('window.scrollTo(0,' + Number(y) + ')')
      return view.webContents.executeJavaScript('window.scrollY')
    }, setY)
    await position(120)
    await expect.poll(() => position()).toBe(120)
    await updateProposal(['03', '04'], 'v2')
    await expect.poll(() => position()).toBe(120)
    await expect(page.getByText(/镜头版本已变化/)).toBeVisible()
    await expect(page.getByText('已定位到标注 1')).toHaveCount(0)
    await updateProposal(['04'])
    await expect(page.getByText(/找不到唯一目标/)).toBeVisible()
    await expect(page.getByRole('button', { name: /定位 镜头/ })).toHaveCount(0)
    await expect(page.getByRole('img', { name: '即将发送的标注图' })).toBeVisible()
    await page.getByRole('button', { name: 'Close 潮汐之间' }).click()
    await expect.poll(async () => (await tabs()).some(t => t.title === '潮汐之间')).toBe(false)
    await expect(page.getByText('未展示', { exact: true })).toBeVisible()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await page.evaluate(() => { (window as any).previewReply = null })
    await electronApp.evaluate(({ BrowserWindow }, url) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.webContents.send('agent:tool-request', {
        toolName: 'browser_open', threadId: 'browser-fixture', id: 'offline', params: { url },
      })
    }, url)
    await expect.poll(() => page.evaluate(() => (window as any).previewReply?.result?.display?.state),
      { timeout: 12000 }).toBe('failed')
    server.listen(address.port, '127.0.0.1')
    await once(server, 'listening')
    await page.getByRole('button', { name: '重新加载' }).click()
    await expect.poll(async () => (await live())?.visible, { timeout: 12000 }).toBe(true)

    // Resize the disposable test window below the standard desktop minimum.
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.setMinimumSize(320, 600)
      host.setContentSize(390, 820)
    })
    await expect(root.getByRole('button', { name: '返回对话' })).toBeVisible()
    await expect.poll(() => root.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await root.getByRole('button', { name: '全部标签' }).click()
    await expect(root.getByRole('listbox')).toBeVisible()
    await page.keyboard.press('Escape')
    await root.getByRole('button', { name: '返回对话' }).click()
    await expect.poll(async () => (await live())?.visible).toBe(false)
    await page.getByTestId('fx-collapsed-handle').click()
    await expect.poll(async () => (await live())?.visible).toBe(true)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('current page sharing defaults to full access, stays continuous and remains bound to the visible document', async ({ page, electronApp }) => {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<title>Shared fixture</title><style>body{margin:0}p{margin:0;height:12vh}</style>
      <p>Visible headline</p>
      <button aria-expanded="false" onclick="recordHit(this,event)">Details</button>
      <button aria-expanded="false" onclick="recordHit(this,event)">Details</button>
      <button onclick="hits.push('plain')">No change</button>
      <script>window.hits=[];function recordHit(el,event){
        hits.push([Array.from(document.querySelectorAll('button')).indexOf(el),event.isTrusted,event.clientX])
        el.setAttribute('aria-expanded',el.getAttribute('aria-expanded')==='false'?'true':'false')
      }</script><form>Form secret<input type="password" value="Never send"><button type="button">登录</button></form>
      <div contenteditable>Private draft</div><div hidden>Invisible</div><div style="opacity:0">Transparent</div>
      <div style="position:absolute;top:104vh">Next paragraph</div><div style="height:210vh"></div>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing loopback port')
    const url = 'http://127.0.0.1:' + address.port + '/'
    const skip = page.locator('#cat-startup-root .dsu-skip')
    if (await skip.isVisible()) await skip.click()
    else await page.keyboard.press('Escape')
    await expect(page.getByRole('main')).toBeVisible({ timeout: 15000 })
    await page.keyboard.press('Control+Shift+A')
    await page.evaluate(() => {
      const w = window as any
      w.electronAPI.agent.steer = async (args: unknown) => { w.sharedSteer = args; return {} }
      w.electronAPI.agent.sendMessage = async () => ({ threadId: 'share-fixture' })
      w.electronAPI.agent.cancel = async () => ({ success: true, data: 'stopping' })
      w.electronAPI.agent.sendToolResponse = (reply: unknown) => { w.sharedReply = reply }
    })
    const tool = async (toolName: string, params = {}, threadId = 'share-fixture') => {
      const id = crypto.randomUUID()
      await electronApp.evaluate(({ BrowserWindow }, request) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
        host.webContents.send('agent:tool-request', request)
      }, { id, toolName, params, threadId })
      await expect.poll(() => page.evaluate(() => (window as any).sharedReply?.id)).toBe(id)
      return page.evaluate(() => (window as any).sharedReply)
    }
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 8000 })
    const full = async (restart = false) => {
      // Re-enable only after an explicit stop. A slow auto-share must pass
      // on its own, without racing a disappearing button or masking a bug.
      if (restart) await click('共享当前页给 Agent')
      await expect(page.getByRole('button', { name: '停止共享', exact: true })).toBeVisible({ timeout: 12000 })
      if (await page.getByRole('button', { name: '交还 Agent · 全部权限', exact: true }).count()) {
        await click('交还 Agent · 全部权限')
      } else if (await page.getByRole('button', { name: '恢复共享 · 全部权限', exact: true }).count()) {
        await click('恢复共享 · 全部权限')
      } else if (await page.getByRole('button', { name: '全部权限', exact: true }).count()) {
        await click('全部权限')
      }
      await expect(page.getByText('Agent 全部权限')).toBeVisible()
    }
    const share = async (restart = false) => {
      await full(restart)
      if (await page.getByRole('button', { name: '改为只读', exact: true }).count()) await click('改为只读')
      await expect(page.getByText('Agent 只读')).toBeVisible()
    }
    await click('浏览器')
    const input = page.getByRole('textbox', { name: '网址' })
    await input.fill(url)
    await input.press('Enter')
    await share()
    await page.locator('[data-agent-composer]').fill('概括当前页面')
    await page.locator('.agent-composer button[type=submit]').last().click()
    await expect(page.locator('[data-agent-composer]')).toHaveValue('')
    await expect(page.getByText('Agent 只读')).toBeVisible()
    expect((await tool('browser_read', {}, 'other-chat')).ok).toBe(false)
    const read = await tool('browser_read')
    expect(read).toMatchObject({ ok: true, result: { untrustedText: 'Visible headline', access: 'read', atTop: true } })
    expect((await tool('browser_scroll', { viewId: read.result.viewId, direction: 'down' })).ok).toBe(false)
    expect((await tool('browser_snapshot', { viewId: read.result.viewId })).ok).toBe(false)
    await click('全部权限')
    await expect(page.getByText('Agent 全部权限')).toBeVisible()
    const guest = (script: string) => electronApp.evaluate(({ BrowserWindow }, code) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
      return view.webContents.executeJavaScript(code)
    }, script)
    const snapshot = async (target = 'e2') => {
      const reply = await tool('browser_read')
      expect(reply.ok, reply.error).toBe(true)
      const { viewId, access } = reply.result
      expect(access).toBe('full')
      const result = await tool('browser_snapshot', { viewId })
      expect(result.ok).toBe(true)
      expect(result.result.elements.map((b: any) => b.label)).toEqual(['Details', 'Details', 'No change', '登录', '多行文本框'])
      expect(JSON.stringify(result)).not.toMatch(/secret|Never send|Private draft/)
      return { viewId, snapshotId: result.result.snapshotId, target }
    }
    const preview = page.getByText(/Agent 即将点击/)
    const cursor = 'document.querySelector("html > aside[aria-label=智能体浏览器操作]")'
    const checked = async (args: Awaited<ReturnType<typeof snapshot>>, expected: string) => {
      const response = tool('browser_click', args)
      await expect(preview).toContainText(args.target)
      await expect(page.getByRole('button', { name: '仅点击一次' })).toHaveCount(0)
      await expect(page.getByText('独占', { exact: true })).toBeVisible()
      expect(await response).toMatchObject({ ok: true, result: { status: expected } })
      expect(await guest('!!' + cursor)).toBe(false)
    }
    // Force a native guest out of sync with the still-visible React slot.
    // Only the guest moves. No host resize, navigation or grant change should
    // be needed to bring it back, even with an unsaved edit on the page.
    const displace = async (detach = false) => electronApp.evaluate(({ BrowserWindow }, detach) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture')!
      const bounds = view.getBounds()
      if (detach) host.contentView.removeChildView(view)
      view.setBounds({ ...bounds, width: 91 })
      if (view.getBounds().width !== 91) throw new Error('Fixture failed to displace guest')
      return bounds
    }, detach)
    const beforeRecovery = (await tool('browser_read')).result.viewId
    await guest('window.retained = 123')
    const bounds = await displace()
    const recovered = await tool('browser_read')
    expect(recovered.ok, recovered.error).toBe(true)
    expect(recovered.result).toMatchObject({ viewId: beforeRecovery, untrustedText: 'Visible headline' })
    await expect.poll(() => guest('[document.hidden, innerWidth, window.retained]')).toEqual([false, bounds.width, 123])
    await displace(true)
    const controls = await tool('browser_snapshot', { viewId: beforeRecovery })
    expect(controls.ok, controls.error).toBe(true)
    expect(controls.result.elements[0].label).toBe('Details')
    // Simulate the Windows occlusion race deterministically. Until the native
    // paint scheduler wakes this guest, the document probe reports hidden.
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const guest = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
      const wc = guest.webContents
      const original = wc.executeJavaScriptInIsolatedWorld.bind(wc)
      wc.setBackgroundThrottling(true)
      wc.executeJavaScriptInIsolatedWorld = (id: number, scripts: Array<{code: string}>) => {
        if (id === 1043 && scripts[0].code.startsWith('document.visibilityState')) {
          if (wc.getBackgroundThrottling()) return Promise.resolve(false)
          wc.executeJavaScriptInIsolatedWorld = original
        }
        return original(id, scripts)
      }
    })
    const paintThrottled = () => electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
      return view.webContents.getBackgroundThrottling()
    })
    expect(await tool('browser_read')).toMatchObject({ ok: true, result: { viewId: beforeRecovery } })
    expect(await paintThrottled()).toBe(false)
    await expect.poll(() => guest('[document.hidden, window.retained]')).toEqual([false, 123])
    const old = await snapshot()
    expect((await tool('browser_click', old, 'other-chat')).ok).toBe(false)
    const paused = tool('browser_click', old)
    await expect(preview).toBeVisible()
    await click('暂停共享')
    expect(await paintThrottled()).toBe(true)
    expect((await paused).result.status).toBe('blocked')
    await click('恢复共享 · 全部权限')
    expect((await tool('browser_click', old)).ok).toBe(false)
    const replaced = await snapshot()
    await guest('document.querySelectorAll("button")[1].outerHTML=document.querySelectorAll("button")[1].outerHTML')
    expect((await tool('browser_click', replaced)).result.status).toBe('stale')
    const masked = tool('browser_click', await snapshot())
    await expect(preview).toBeVisible()
    await guest("document.body.insertAdjacentHTML('beforeend','<div id=mask style=position:fixed;inset:0;background:white></div>')")
    expect((await masked).result.status).toBe('stale')
    await guest('document.getElementById("mask").remove()')
    const interrupted = tool('browser_click', await snapshot())
    await expect(preview).toBeVisible()
    await click('接管')
    expect((await interrupted).result.status).toBe('blocked')
    await page.locator('[data-agent-composer]').fill('不要发送这段草稿')
    await click('交还并继续')
    await expect.poll(() => page.evaluate(() => (window as any).sharedSteer)).toMatchObject({
      threadId: 'share-fixture', content: '我已交还当前网页，请重新读取页面并继续之前的任务。', attachments: [], references: [],
    })
    await expect(page.locator('[data-agent-composer]')).toHaveValue('不要发送这段草稿')
    await page.locator('[data-agent-composer]').fill('')
    await expect(page.getByText('Agent 全部权限')).toBeVisible()
    expect(await guest('hits')).toEqual([])
    const viewportSize = () => page.getByTestId('browser-viewport').evaluate(el => [el.clientWidth, el.clientHeight])
    await expect.poll(() => guest('[innerWidth,innerHeight]')).toEqual(await viewportSize())
    const initialScale = await guest('window.devicePixelRatio')
    for (const zoom of [1, 1.25, 1.5]) {
      await electronApp.evaluate(({ BrowserWindow }, zoom) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
        const view = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
        view.webContents.setZoomFactor(zoom)
      }, zoom)
      await expect.poll(() => guest('window.devicePixelRatio')).toBeCloseTo(initialScale * zoom, 2)
      await expect.poll(() => guest('[innerWidth,innerHeight]')).toEqual((await viewportSize()).map(n => Math.round(n / zoom)))
      await guest('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
      const args = await snapshot()
      await checked(args, 'verified')
      await expect(page.getByText('Agent 操作中', { exact: true })).toBeVisible()
      expect((await tool('browser_click', args)).result.status).toBe('stale')
    }
    const clicks = await guest('hits')
    expect(clicks).toHaveLength(3)
    for (const [idx, trusted, x] of clicks) {
      expect(idx).toBe(1)
      expect(trusted).toBe(true)
      expect(x).toBeGreaterThan(0)
    }
    await checked(await snapshot('e3'), 'unverified')
    expect(await guest('hits.length')).toBe(4)
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
      view.webContents.setZoomFactor(1)
    })
    await expect.poll(() => guest('window.devicePixelRatio')).toBeCloseTo(initialScale, 2)
    // Stop in the visible desktop composer. The backend acknowledges only
    // "stopping", so the preview must disappear before any terminal event.
    const stopped = tool('browser_click', await snapshot())
    await expect(preview).toBeVisible()
    await page.getByTitle('停止当前回复', { exact: true }).click()
    await expect(preview).toHaveCount(0)
    expect((await stopped).result.status).toBe('blocked')
    expect(await guest('hits.length')).toBe(4)
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.webContents.send('agent:event', { type: 'cancelled', threadId: 'share-fixture' })
    })
    await expect(page.getByTitle('停止当前回复', { exact: true })).toHaveCount(0)
    await page.locator('[data-agent-composer]').fill('继续查看网页')
    await page.locator('.agent-composer button[type=submit]').last().click()
    await expect(page.getByTitle('停止当前回复', { exact: true })).toBeVisible()

    // Agent opens the editor. Human input and a second batch coexist without
    // another grant or any side effect on the live guest.
    await full()
    const live = (await tool('browser_read')).result
    // Annotation is a foreground interaction even after a detached lock.
    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!.focus()
    })
    const selected = await tool('browser_select', { viewId: live.viewId })
    expect(selected, selected.error).toMatchObject({ ok: true, result: { mode: 'annotation', remaining: 9 } })
    expect(selected.result.objects[0]).toMatchObject({ ref: 'a1', label: expect.stringContaining('Visible headline') })
    expect(JSON.stringify(selected)).not.toMatch(/data:image|onclick|<button|secret|Never send|Private draft/)
    const selectionId = selected.result.selectionId
    const region = { x: 0.1, y: 0.05, width: 0.25, height: 0.12 }
    expect((await tool('browser_read')).ok).toBe(false)
    expect((await tool('browser_annotate', { selectionId, marks: [{ target: 'a1' }] }, 'other-chat')).ok).toBe(false)
    expect(await tool('browser_annotate', { selectionId, marks: [{ target: 'a1' }] }))
      .toMatchObject({ ok: true, result: { added: 1, sent: false } })
    const comment = (n: number) => page.getByRole('textbox', { name: '标注 ' + n, exact: true })
    await comment(1).fill('我来写意见')
    const editor = page.getByTestId('region-surface')
    await editor.press('ArrowRight')
    await editor.press('ArrowRight')
    await editor.press('Enter')
    await comment(2).fill('保留我的修改')
    expect((await tool('browser_annotate', { selectionId, marks: [{ region, comment: 'Agent 框选' }] })).ok).toBe(true)
    await expect(comment(1)).toHaveValue('我来写意见')
    await expect(comment(2)).toBeFocused()
    await expect(comment(2)).toHaveValue('保留我的修改')
    await expect(comment(3)).toHaveValue('Agent 框选')
    expect((await tool('browser_select')).result.remaining).toBe(6)
    await page.locator('[data-browser-editor]').getByRole('button', { name: '取消', exact: true }).click()
    await click('放弃修改')
    expect(await guest('hits.length')).toBe(4)
    expect((await tool('browser_annotate', { selectionId, marks: [{ region }] })).ok).toBe(false)
    await full()
    const userTarget = await snapshot()
    const beforePress = await viewportSize()
    const competing = tool('browser_click', userTarget)
    await expect(preview).toBeVisible()
    const userPress = (type: 'mouseDown' | 'mouseUp') => electronApp.evaluate(({ BrowserWindow }, type) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
      view.webContents.focus()
      view.webContents.sendInputEvent({ type, button: 'left', x: 22, y: Math.round(view.getBounds().height * .12) + 10, clickCount: 1 })
    }, type)
    await userPress('mouseDown')
    await expect(page.getByText('独占', { exact: true })).toBeVisible()
    await expect(page.getByText('你已接管')).toHaveCount(0)
    expect(await viewportSize()).toEqual(beforePress)
    await userPress('mouseUp')
    expect((await competing).result.status).toBe('verified')
    await expect.poll(() => guest('hits.length')).toBe(5)
    expect((await guest('hits'))[4].slice(0, 2)).toEqual([1, true])
    await click('标注')
    await expect(page.getByRole('button', { name: '停止协作' })).toBeVisible()
    await expect.poll(async () => (await tool('browser_select')).ok).toBe(true)
    await page.locator('[data-browser-editor]').getByRole('button', { name: '取消', exact: true }).click()
    await share()
    await click('允许翻页')
    const scrolling = (await tool('browser_read')).result
    expect(scrolling.access).toBe('scroll')
    const scroll = { viewId: scrolling.viewId, direction: 'down' }
    expect(await tool('browser_scroll', scroll)).toMatchObject({ ok: true, result: { moved: true } })
    expect((await tool('browser_read')).result.untrustedText).toBe('Next paragraph')
    await click('暂停共享')
    expect((await tool('browser_read')).ok).toBe(false)
    await click('恢复共享 · 可翻页')
    expect((await tool('browser_scroll', scroll)).ok).toBe(false)
    await click('接管')
    await expect(page.getByText('你已接管')).toBeVisible()
    expect((await tool('browser_open', { url })).result.opened).toBe(true)
    await click('交还 Agent · 可翻页')
    const { viewId } = (await tool('browser_read')).result
    expect((await tool('browser_handoff', { viewId })).result).toEqual({ handedOff: true })
    await expect(page.getByText('等待你操作')).toBeVisible()
    expect((await tool('browser_read')).ok).toBe(false)
    for (const input of ['key', 'click', 'wheel']) {
      if (await page.getByRole('button', { name: '交还 Agent · 可翻页', exact: true }).count()) {
        await click('交还 Agent · 可翻页')
      }
      await electronApp.evaluate(({ BrowserWindow }, kind) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
        const guest = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
        const wc = guest.webContents
        wc.focus()
        if (kind === 'key') {
          wc.sendInputEvent({ type: 'keyDown', keyCode: 'Space' })
          wc.sendInputEvent({ type: 'keyUp', keyCode: 'Space' })
        } else if (kind === 'click') {
          wc.sendInputEvent({ type: 'mouseDown', button: 'left', x: 12, y: 12, clickCount: 1 })
          wc.sendInputEvent({ type: 'mouseUp', button: 'left', x: 12, y: 12, clickCount: 1 })
        } else wc.sendInputEvent({ type: 'mouseWheel', x: 12, y: 12, deltaX: 0, deltaY: 100 })
      }, input)
      await expect(page.getByText('Agent 可翻页')).toBeVisible()
      await expect(page.getByText('你已接管')).toHaveCount(0)
      expect((await tool('browser_read')).ok).toBe(true)
    }
    await click('停止共享')
    expect((await tool('browser_read')).ok).toBe(false)
    await share(true)
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const guest = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture') as any
      await guest.webContents.executeJavaScript("history.pushState({}, '', '#section')")
    })
    await expect(page.getByText('Agent 只读')).toBeVisible()
    await expect.poll(async () => (await tool('browser_read')).ok).toBe(true)
    await click('刷新页面')
    await expect(page.getByText('Agent 只读')).toBeVisible()
    await expect.poll(async () => (await tool('browser_read')).ok).toBe(true)
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.setMinimumSize(320, 600)
      host.setContentSize(390, 820)
    })
    await share()
    const bar = page.getByRole('group', { name: '网页共享控制' })
    const viewport = page.getByTestId('browser-viewport')
    const height = await viewport.evaluate(el => el.clientHeight)
    expect((await tool('browser_read')).ok).toBe(true)
    await expect.poll(() => viewport.evaluate(el => el.clientHeight)).toBe(height)
    await expect(page.getByRole('button', { name: '停止共享' })).toContainText('停止')
    for (const el of [bar, page.getByTestId('browser-toolbar')]) {
      await expect.poll(() => el.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
    }
    await click('快速打开')
    await page.getByRole('option', { name: '浏览器', exact: true }).click()
    await page.getByRole('tab', { name: 'Shared fixture' }).click()
    // Switching away and back is only a visibility change. The same full grant
    // must still be available without another confirmation or share request.
    await expect(bar).toBeVisible()
    expect((await tool('browser_read')).ok).toBe(true)
    // Reload above resets the fixture counters but Chromium restores the scroll offset.
    await guest('window.scrollTo(0, 0)')
    await expect.poll(() => guest('window.scrollY')).toBe(0)
    const countBeforeAnnotation = await guest('hits.length')
    await click('全部权限')
    // Compact mode shows the browser instead of the chat. Its own stop
    // control must remain reachable without closing the page.
    const revoked = tool('browser_click', await snapshot())
    await expect(preview).toBeVisible()
    await expect.poll(() => bar.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
    await click('停止共享')
    await expect(preview).toHaveCount(0)
    expect((await revoked).result.status).toBe('blocked')
    expect(await guest('hits.length')).toBe(countBeforeAnnotation)
    await share(true)
    const ratio = await viewport.evaluate(el => el.clientWidth / el.clientHeight)
    await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'Shared fixture')!
      return view.getBounds().width / view.getBounds().height
    })).toBeCloseTo(ratio, 2)
    await click('点选元素')
    await expect(page.getByTestId('region-surface')).toBeVisible()
    const image = page.getByRole('img', { name: '正在标注的可见页面' })
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth / el.naturalHeight)).toBeCloseTo(ratio, 2)
    expect((await tool('browser_read')).ok).toBe(false)
    const surface = page.getByTestId('region-surface')
    await expect(surface).toBeFocused()
    await expect(page.getByTestId('object-hover')).toContainText('Visible headline')
    await surface.press('ArrowRight')
    await expect(page.getByTestId('object-hover')).toContainText('Details')
    await surface.press('Enter')
    await expect(page.getByRole('checkbox', { name: '附带结构摘要' })).toHaveCount(0)
    await expect(page.locator('[data-browser-editor] pre')).toContainText('DOM Path: button')
    await expect(page.locator('[data-browser-editor] pre')).toContainText('HTML Element: <button>Details</button>')
    await expect(page.locator('[data-browser-editor] pre')).not.toContainText('onclick')
    await comment(1).fill('用户先选')
    expect((await tool('browser_select')).ok).toBe(false)
    await click('允许 Agent 标注')
    const manual = (await tool('browser_select')).result
    expect(manual.objects[1].selected).toBe(true)
    expect(JSON.stringify(manual)).not.toContain('用户先选')
    const extra = { selectionId: manual.selectionId, marks: [{ target: 'a1', comment: '标题' }, { region }] }
    expect((await tool('browser_annotate', extra)).result.added).toBe(2)
    await expect(comment(1)).toHaveValue('用户先选')
    await expect(comment(2)).toHaveValue('标题')
    await expect(comment(3)).toHaveValue('')
    await click('停止协作')
    expect((await tool('browser_annotate', { selectionId: manual.selectionId, marks: [{ region }] })).ok).toBe(false)
    // The native form and all of its visible controls stay addressable in the
    // frozen picker, including password inputs and submit buttons, while their
    // values and arbitrary attributes remain outside the structure summary.
    const formControlPoint = async (selector: string) => {
      const [x, y] = await guest(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
        return [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight]
      })()`)
      const box = await surface.boundingBox()
      if (!box) throw new Error('Missing frozen screenshot bounds')
      return { x: box.x + box.width * x, y: box.y + box.height * y }
    }
    const passwordPoint = await formControlPoint('form input')
    await page.mouse.move(passwordPoint.x, passwordPoint.y)
    await expect(page.getByTestId('object-hover')).toContainText('<input> · 密码输入框')
    await page.mouse.click(passwordPoint.x, passwordPoint.y)
    const inputSummary = page.locator('[data-browser-editor] pre', { hasText: 'HTML Element: <input>' })
    await expect(inputSummary).toHaveCount(1)
    await expect(inputSummary).toContainText('DOM Path: form > input')
    await expect(inputSummary).not.toContainText('Never send')
    const formButtonPoint = await formControlPoint('form button')
    await page.mouse.move(formButtonPoint.x, formButtonPoint.y)
    await expect(page.getByTestId('object-hover')).toContainText('<button> · 登录')
    await page.mouse.click(formButtonPoint.x, formButtonPoint.y)
    const buttonSummary = page.locator('[data-browser-editor] pre', { hasText: 'HTML Element: <button>登录</button>' })
    await expect(buttonSummary).toHaveCount(1)
    await expect(buttonSummary).toContainText('DOM Path: form > button')
    expect(await guest('hits.length')).toBe(countBeforeAnnotation)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('workspace tabs expose a draggable scrollbar only when overflowing', async ({ page }) => {
  const skip = page.locator('#cat-startup-root .dsu-skip')
  if (await skip.isVisible()) await skip.click()
  else await page.keyboard.press('Escape')
  await expect(page.getByRole('main')).toBeVisible({ timeout: 15000 })
  await page.keyboard.press('Control+Shift+A')
  await page.getByRole('button', { name: '浏览器', exact: true }).click()
  const root = page.getByRole('region', { name: 'File Explorer' })
  const strip = root.getByRole('tablist', { name: '工作区标签' })
  const plus = root.getByRole('button', { name: '快速打开' })
  const metrics = () => strip.evaluate(el => ({
    left: el.scrollLeft, max: el.scrollWidth - el.clientWidth,
    gutter: el.offsetHeight - el.clientHeight, visible: el.clientWidth, total: el.scrollWidth,
  }))
  expect((await metrics()).gutter).toBe(0)
  const fixed = await plus.boundingBox()
  await plus.click()
  await root.getByRole('option', { name: '浏览器', exact: true }).click()
  for (let i = 0; i < 8; i++) await page.keyboard.press('Control+t')
  await expect(strip.getByRole('tab')).toHaveCount(10)
  await expect.poll(async () => (await metrics()).gutter).toBe(8)
  await expect.poll(async () => { const m = await metrics(); return m.max - m.left }).toBeLessThan(2)
  const rect = await strip.boundingBox()
  if (!rect) throw new Error('Missing workspace tab list')
  const m = await metrics()
  const thumb = Math.max(32, m.visible * m.visible / m.total)
  const y = rect.y + rect.height - m.gutter / 2
  await page.mouse.move(rect.x + rect.width - thumb / 2, y)
  await page.mouse.down()
  await page.mouse.move(rect.x + 1, y, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await metrics()).left).toBeLessThan(2)
  await page.mouse.move(rect.x + 50, rect.y + 12)
  await page.mouse.wheel(0, 100)
  await expect.poll(async () => (await metrics()).left).toBeGreaterThan(0)
  expect(await plus.boundingBox()).toEqual(fixed)
  await expect(strip.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true')
  await strip.getByRole('tab').first().click({ button: 'right' })
  await root.getByRole('menuitem', { name: '关闭右侧标签' }).click()
  await expect(strip.getByRole('tab')).toHaveCount(1)
  await expect.poll(async () => (await metrics()).gutter).toBe(0)
})

test('video links open inside the workspace and return to their still-shared opener', async ({ page, electronApp }) => {
  let holdReload = false
  let finishReload: (() => void) | undefined
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (holdReload && req.url === '/') {
      holdReload = false
      res.write('<title>Reloading</title><body>Loading')
      finishReload = () => res.end('<script>document.title="List"</script><a href="/three">第三条</a>')
      return
    }
    if (req.url === '/long') return res.end('<title>Long</title><body style="margin:0"><div style="height:2200px">Top</div><div style="height:120px;background:red">Bottom</div></body>')
    if (req.url !== '/') return res.end('<title>Player</title><p>Now playing ' + req.url + '</p>')
    res.end('<title>List</title><script>history.replaceState({}, "", location.href)</script><div style="width:108px"><a target="_blank" href="/one">第一条会换行的视频标题</a></div>' +
      '<button onclick="window.open(\'/two\')">第二条</button>' +
      '<a href="/three">第三条</a><a target="_blank" href="/manual">手动</a>' +
      '<button style="position:fixed;bottom:11px;left:calc(50% + 36px);width:48px" aria-pressed="false" onclick="this.setAttribute(\'aria-pressed\',\'true\')">底部</button>' +
      '<p><span style="cursor:pointer" onclick="document.querySelector(\'#fields\').hidden=false">短信登录</span></p>' +
      '<section id="fields" hidden><input placeholder="普通输入"><textarea placeholder="多行"></textarea>' +
      '<div contenteditable="true" style="min-height:36px" aria-placeholder="编辑器"></div></section>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    const url = 'http://127.0.0.1:' + address.port + '/'
    const skip = page.locator('#cat-startup-root .dsu-skip')
    if (await skip.isVisible()) await skip.click()
    else await page.keyboard.press('Escape')
    await expect(page.getByRole('main')).toBeVisible({ timeout: 15000 })
    await page.keyboard.press('Control+Shift+A')
    await page.evaluate(() => {
      const w = window as any
      w.electronAPI.agent.sendMessage = async () => ({ threadId: 'video-fixture' })
      w.electronAPI.agent.sendToolResponse = (reply: unknown) => { w.videoReply = reply }
    })
    await page.locator('[data-agent-composer]').fill('打开视频')
    await page.locator('.agent-composer button[type=submit]').last().click()
    await expect(page.locator('[data-agent-composer]')).toHaveValue('')
    const tool = async (toolName: string, params = {}) => {
      const id = crypto.randomUUID()
      await electronApp.evaluate(({ BrowserWindow }, request) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
        host.webContents.send('agent:tool-request', request)
      }, { id, toolName, params, threadId: 'video-fixture' })
      await expect.poll(() => page.evaluate(() => (window as any).videoReply?.id), { timeout: 15000 }).toBe(id)
      const reply = await page.evaluate(() => (window as any).videoReply)
      expect(reply.ok, reply.error).toBe(true)
      return reply.result
    }
    if (process.env.CATIMATION_CHECK_BILIBILI === '1') {
      await tool('browser_open', { url: 'https://passport.bilibili.com/login' })
      for (let step = 0; step < 4; step++) {
        const current = await tool('browser_read')
        if (current.untrustedText.includes('短信登录') || current.atRight) break
        expect((await tool('browser_scroll', { viewId: current.viewId, direction: 'right' })).moved).toBe(true)
      }
      await expect.poll(async () => (await tool('browser_read')).untrustedText).toContain('短信登录')
      const { viewId } = await tool('browser_read')
      const { snapshotId, elements } = await tool('browser_snapshot', { viewId })
      const tab = elements.find((e: any) => e.label === '短信登录')
      expect(tab).toBeDefined()
      const result = await tool('browser_click', { viewId, snapshotId, target: tab.ref })
      console.log('Tab result', result.status, result.observedState)
      expect(result.status).toBe('verified')
      const sms = await tool('browser_snapshot', { viewId: (await tool('browser_read')).viewId })
      expect(sms.elements.some((e: any) => e.role === 'textbox' && /手机|电话|号码/.test(e.label))).toBe(true)
      expect(sms.elements.some((e: any) => e.role === 'textbox' && /验证码/.test(e.label))).toBe(false)
      await tool('browser_handoff', { viewId: sms.viewId })
      return
    }
    expect((await tool('browser_open', { url })).display.state).toBe('displayed')
    // A full-access snapshot in a running turn starts exclusive control,
    // even if the model did not call browser_lock itself.
    const original = await tool('browser_read')
    const shot = await tool('browser_snapshot', { viewId: original.viewId, take_screenshot_afterwards: true })
    expect(shot.screenshotJpeg?.startsWith('/9j/')).toBe(true)
    expect(shot).toMatchObject({ locked: true, acquiredLock: true })
    await page.evaluate(() => {
      const cover = document.createElement('dialog')
      cover.id = 'transient-cover'
      document.body.append(cover)
      cover.showModal()
      window.dispatchEvent(new Event('workspace:overlay'))
    })
    const isVisible = () => electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      return host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'List')?.getVisible()
    })
    await expect.poll(isVisible).toBeFalsy()
    const pending = tool('browser_snapshot', { viewId: original.viewId })
    await page.waitForTimeout(250)
    await page.evaluate(() => document.getElementById('transient-cover')?.remove())
    expect((await pending).elements.some((e: any) => e.label.startsWith('第一条'))).toBe(true)
    const lock = (viewId: string, action = 'lock') => tool('browser_lock', { action, viewId })
    const tabs = (action: string, tabId?: string) => tool('browser_tabs', { action, tabId })
    expect(await lock(original.viewId)).toMatchObject({ locked: true })
    await expect(page.getByText('独占', { exact: true })).toBeVisible()
    const overlay = () => electronApp.evaluate(async ({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const view = host.contentView.children.at(-1) as Electron.WebContentsView | undefined
      const wc = view?.webContents
      if (!wc || !view?.getVisible() || wc.getTitle() !== 'CATIMATION Browser Control') return null
      return await wc.executeJavaScript('!!document.querySelector("aside[aria-label=智能体浏览器操作]")') ? wc.id : null
    })
    await expect.poll(overlay).toBeTruthy()
    const overlayId = await overlay()
    const first = (await tabs('list')).tabs.find((t: any) => t.active)
    expect(first.origin).toBe(url.slice(0, -1))
    await page.evaluate(() => {
      const cover = document.createElement('dialog')
      cover.id = 'busy-cover'
      document.body.append(cover)
      cover.showModal()
      window.dispatchEvent(new Event('workspace:overlay'))
    })
    await expect.poll(isVisible).toBeFalsy()
    expect((await tool('browser_read')).viewId).toBe(original.viewId)
    await page.evaluate(() => document.getElementById('busy-cover')?.remove())
    await expect.poll(isVisible).toBe(true)
    const extra = await tool('browser_tabs', { action: 'new', url: url + 'long' })
    const long = await tool('browser_read')
    await expect.poll(overlay).toBe(overlayId)
    expect(long.untrustedText).toContain('Top')
    const checkInput = async (title: string, viewId: string) => {
      const inspect = (action: string) => electronApp.evaluate(async ({ webContents }, { title, action }) => {
        const wc = webContents.getAllWebContents().find(w => w.getTitle() === title)!
        const width = await wc.executeJavaScript('innerWidth')
        const x = width - 4
        if (action === 'interfere') {
          wc.sendInputEvent({ type: 'mouseDown', x, y: 28, button: 'left', clickCount: 1 })
          wc.sendInputEvent({ type: 'mouseMove', x, y: 190, modifiers: ['leftButtonDown'] })
          wc.sendInputEvent({ type: 'mouseUp', x, y: 190, button: 'left', clickCount: 1 })
          wc.sendInputEvent({ type: 'keyDown', keyCode: 'PageDown' })
          wc.sendInputEvent({ type: 'keyUp', keyCode: 'PageDown' })
        }
        if (action === 'interfere' || action === 'wheel') {
          wc.sendInputEvent({ type: 'mouseWheel', x: 75, y: 110, deltaY: -145, deltaX: 0 })
        }
        if (action === 'edge' || action === 'away') {
          wc.sendInputEvent({ type: 'mouseMove', x: action === 'edge' ? width - 13 : 80, y: 80 })
        }
        return wc.executeJavaScript(`({
          alpha: getComputedStyle(document.documentElement).getPropertyValue('--cat-thumb-opacity'),
          top: scrollY, locked: document.documentElement.hasAttribute('data-cat-scroll-lock'),
          width: document.documentElement.clientWidth, bar: getComputedStyle(document.documentElement,'::-webkit-scrollbar').width,
          thumb: getComputedStyle(document.documentElement,'::-webkit-scrollbar-thumb').backgroundColor
        })`)
      }, { title, action })
      await expect.poll(async () => (await inspect('state')).locked).toBe(true)
      const init = await inspect('interfere')
      expect(init.bar).toBe('8px')
      await page.waitForTimeout(310)
      expect(await inspect('state')).toMatchObject({ top: 0, alpha: '0' })
      expect(await tool('browser_scroll', { direction: 'down', viewId })).toMatchObject({ moved: true })
      expect((await inspect('state')).top).toBeGreaterThan(100)
      await tool('browser_scroll', { direction: 'up', viewId })
      expect(await lock(viewId, 'unlock')).toMatchObject({ locked: false })
      await expect.poll(async () => (await inspect('state')).locked).toBe(false)
      await inspect('edge')
      await expect.poll(async () => (await inspect('state')).thumb).toBe('rgba(128, 128, 128, 0.68)')
      await inspect('away')
      await expect.poll(async () => (await inspect('state')).alpha).toBe('0')
      expect((await inspect('state')).thumb).toMatch(/, 0\)$/)
      expect((await inspect('state')).width).toBe(init.width)
      await inspect('wheel')
      await expect.poll(async () => (await inspect('state')).top).toBeGreaterThan(0)
    }
    const full = await tool('browser_take_screenshot', { viewId: long.viewId, fullPage: true })
    expect(full.screenshotJpeg).toBeTruthy()
    const jpeg = sharp(Buffer.from(full.screenshotJpeg, 'base64'))
    const { width, height } = await jpeg.metadata()
    expect(height).toBeGreaterThan(2000)
    const pixel = await jpeg.extract({ top: height! - 20, left: Math.floor(width! / 2), width: 1, height: 1 }).raw().toBuffer()
    expect(pixel[0]).toBeGreaterThan(220)
    expect(pixel[1]).toBeLessThan(30)
    expect((await tool('browser_read')).atTop).toBe(true)
    expect((await tabs('list')).tabs).toHaveLength(2)
    expect((await tabs('select', first.tabId)).selected).toBe(true)
    expect((await tool('browser_read')).viewId).toBe(original.viewId)
    expect((await tabs('close', extra.tabId)).closed).toBe(true)
    expect((await tabs('list')).tabs).toHaveLength(1)
    // A real non-agent mouse event must not click through a lease.
    await electronApp.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find(w => w.getTitle() === 'List')!
      const point = await wc.executeJavaScript('(()=>{const b=document.querySelector("a").getBoundingClientRect();return {x:Math.round(b.x+4),y:Math.round(b.y+6)}})()')
      for (const type of ['mouseDown', 'mouseUp'] as const) wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    })
    await page.waitForTimeout(250)
    expect((await tabs('list')).tabs).toHaveLength(1)
    const minimize = (value: boolean) => electronApp.evaluate(({ BrowserWindow }, value) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      if (value) host.minimize()
      else host.restore()
    }, value)
    for (const [name, path, mode] of [['第一条', 'one', 'newTab'], ['第二条', 'two', 'newTab'], ['第三条', 'three', 'sameTab']]) {
      if (path === 'one') {
        await minimize(true)
        await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
          .some(w => w.isMinimized()))).toBe(true)
      }
      const { viewId, access } = await tool('browser_read')
      expect(access).toBe('full')
      const { snapshotId, elements } = await tool('browser_snapshot', { viewId })
      const control = elements.find((e: any) => e.label.startsWith(name))
      expect(control, JSON.stringify(elements)).toBeDefined()
      // Sample rendered pixels in the native overlay while the actual tool runs.
      const frames = path === 'three' ? electronApp.evaluate(async ({ webContents }, id) => {
        const wc = webContents.fromId(id!)!
        const pictures = []
        for (let index = 0; index < 12; index++) {
          pictures.push((await wc.capturePage()).toPNG().toString('base64'))
          await new Promise(resolve => setTimeout(resolve, 48))
        }
        return pictures
      }, overlayId) : undefined
      const click = tool('browser_click', { viewId, snapshotId, target: control.ref })
      if (path !== 'one') await expect(page.getByText(/Agent 即将点击/)).toBeVisible()
      expect(await click).toEqual({ status: 'navigated', navigation: mode })
      if (frames) {
        const points = []
        for (const frame of await frames) {
          const png = Buffer.from(frame, 'base64')
          const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
          const { width, height } = info
          // Topmost fully inked pixel, excluding the bottom stop control.
          let point
          for (let i = 0; i < width * (height - 60) * 4; i += 4) {
            if (data[i + 3] > 205 && data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) {
              point = [i / 4 % width, Math.floor(i / 4 / width)]
              break
            }
          }
          if (process.env.CATIMATION_MOTION_DIR) await writeFile(join(process.env.CATIMATION_MOTION_DIR, 'frame-' + points.length + '.png'), png)
          points.push(point)
        }
        console.log('Pointer frames', JSON.stringify(points))
        const reduced = await electronApp.evaluate(({ webContents }, id) =>
          webContents.fromId(id!)!.executeJavaScript('matchMedia("(prefers-reduced-motion: reduce)").matches'), overlayId)
        if (!reduced) {
          const horizontal = points.filter(p => p != null).map(p => p[0])
          const left = Math.min(...horizontal), right = Math.max(...horizontal)
          expect(right - left).toBeGreaterThan(24)
          expect(horizontal.some(x => x > left + 4 && x < right - 4)).toBe(true)
        }
      }
      await expect(page.getByRole('textbox', { name: '网址' })).toHaveValue(url + path)
      const player = await tool('browser_read')
      expect(player.untrustedText).toContain('Now playing /' + path)
      if (path === 'one') {
        const capture = await tool('browser_snapshot', { viewId: player.viewId, take_screenshot_afterwards: true })
        expect(capture.screenshotJpeg?.startsWith('/9j/')).toBe(true)
        expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
          .some(w => w.isMinimized()))).toBe(true)
        await minimize(false)
        await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
          .some(w => w.isMinimized()))).toBe(false)
        expect((await tool('browser_read')).viewId).toBe(player.viewId)
      }
      await expect.poll(overlay).toBe(overlayId)
      expect(player.viewId).not.toBe(viewId)
      expect(player.access).toBe('full')
      expect(player.locked).toBe(true)
      expect(await tool('browser_back', { viewId: player.viewId })).toMatchObject({ status: 'navigated' })
      await expect(page.getByRole('textbox', { name: '网址' })).toHaveValue(url)
      expect((await tool('browser_read')).untrustedText).toContain('第一条')
    }
    const beforeReload = await tool('browser_read')
    await electronApp.evaluate(async ({ webContents }, id) => {
      await webContents.fromId(id!)!.executeJavaScript('globalThis.firstSurface = document.querySelector("aside"), true')
    }, overlayId)
    holdReload = true
    const reload = () => electronApp.evaluate(({ webContents }) => {
      webContents.getAllWebContents().find(w => w.getTitle() === 'List')!.reload()
    })
    await reload()
    try {
      await expect.poll(() => !!finishReload).toBe(true)
      await expect.poll(() => electronApp.evaluate(({ webContents }) =>
        webContents.getAllWebContents().some(w => w.getTitle() === 'Reloading' && w.isLoadingMainFrame()))).toBe(true)
      await expect(page.getByText('独占', { exact: true })).toBeVisible()
      await expect(page.getByText('Agent 操作中', { exact: true })).toBeVisible()
      expect(await overlay()).toBe(overlayId)
    } finally { finishReload?.() }
    await expect.poll(() => electronApp.evaluate(({ webContents }) =>
      webContents.getAllWebContents().some(w => w.getTitle() === 'List' && !w.isLoadingMainFrame()))).toBe(true)
    expect(await overlay()).toBe(overlayId)
    expect(await electronApp.evaluate(({ webContents }, id) =>
      webContents.fromId(id!)!.executeJavaScript('globalThis.firstSurface?.isConnected'), overlayId)).toBe(true)
    expect((await tool('browser_read')).viewId).not.toBe(beforeReload.viewId)
    await reload()
    await expect.poll(async () => (await tool('browser_read')).untrustedText).toContain('第一条')
    const latest = await tool('browser_read')
    expect(latest.locked).toBe(true)
    expect(await lock(latest.viewId, 'unlock')).toMatchObject({ locked: false })
    await expect(page.getByText('独占', { exact: true })).toHaveCount(0)
    await expect.poll(overlay).toBeNull()
    await lock(latest.viewId)
    await expect.poll(overlay).toBeTruthy()
    await page.getByRole('button', { name: '接管', exact: true }).click()
    await expect(page.getByText('独占', { exact: true })).toHaveCount(0)
    await expect.poll(overlay).toBeNull()
    await page.getByRole('button', { name: /交还 Agent/ }).click()
    await lock((await tool('browser_read')).viewId)
    await expect.poll(overlay).toBeTruthy()
    await electronApp.evaluate(async ({ webContents }, id) => {
      const wc = webContents.fromId(id!)!
      const point = await wc.executeJavaScript('({ x: Math.round(innerWidth/2 + 60), y: innerHeight - 22 })')
      for (const type of ['mouseDown', 'mouseUp'] as const) wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    }, await overlay())
    await expect(page.getByText('你已接管')).toBeVisible()
    await expect.poll(overlay).toBeNull()
    await page.getByRole('button', { name: /交还 Agent/ }).click()
    await expect(page.getByRole('button', { name: '暂停共享' })).toBeVisible()
    expect((await tool('browser_read')).locked).toBeUndefined()
    const perform = async (label: string, text?: string) => {
      const { viewId } = await tool('browser_read')
      const { snapshotId, elements } = await tool('browser_snapshot', { viewId })
      const field = elements.find((e: any) => e.label === label)
      expect(field, JSON.stringify(elements)).toBeDefined()
      return tool(text ? 'browser_fill' : 'browser_click', { viewId, snapshotId, target: field.ref, ...(text && { text }) })
    }
    if (process.env.CATIMATION_BROWSER_PREVIEW) {
      await tool('browser_read')
      await page.waitForTimeout(400)
      const png = await electronApp.evaluate(async ({ BrowserWindow }) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
        const guest = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'List') as any
        return (await guest.webContents.capturePage()).toPNG().toString('base64')
      })
      await writeFile(process.env.CATIMATION_BROWSER_PREVIEW, Buffer.from(png, 'base64'))
    }
    // At this width the stop hit area overlaps this page control. The
    // status pill must move out of the way before native dispatch.
    expect(await perform('底部')).toMatchObject({ status: 'verified', observedState: 'aria-pressed=true' })
    expect(await perform('短信登录')).toMatchObject({ status: 'verified', observedState: 'fields=changed' })
    for (const [label, text] of [['普通输入', ' 中文  & café 🐱 '], ['多行', '一\n二'], ['编辑器', '三\n四']]) {
      expect(await perform(label, text)).toMatchObject({ status: 'verified', observedState: 'value=matched' })
    }
    // Exercise the non-exclusive, read-only activity indicator as well.
    await lock((await tool('browser_read')).viewId, 'unlock')
    await tool('browser_read')
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const guest = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'List') as any
      const wc = guest.webContents
      return wc.executeJavaScript('({ x: innerWidth/2 + 60, y: innerHeight - 22 })').then((point: any) => {
        for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({
          type, button: 'left', x: Math.round(point.x), y: Math.round(point.y), clickCount: 1,
        })
      })
    })
    await expect(page.getByText('你已接管')).toBeVisible()
    await page.getByRole('button', { name: '交还 Agent · 全部权限' }).click()
    // Exercise a native mouse click outside the Agent route.
    await page.getByRole('button', { name: '改为只读' }).click()
    await expect(page.getByText('Agent 只读')).toBeVisible()
    await electronApp.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      const guest = host.contentView.children.find((v: any) => v.webContents?.getTitle() === 'List') as any
      const wc = guest.webContents
      return wc.executeJavaScript('document.querySelector("body > a[target]").getBoundingClientRect().toJSON()').then((rect: any) => {
        for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({
          type, button: 'left', x: Math.round(rect.x + 8), y: Math.round(rect.y + 6), clickCount: 1,
        })
      })
    })
    await expect(page.getByRole('textbox', { name: '网址' })).toHaveValue(url + 'manual')
    expect(await tool('browser_read')).toMatchObject({ access: 'read', untrustedText: 'Now playing /manual' })
    await expect(page.getByText(/新窗口已拦截/)).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Player', exact: true })).toHaveCount(3)
    const web = await tool('browser_open', { url: url + 'long' })
    expect(web.display.state).toBe('displayed')
    const active = await tool('browser_read')
    await lock(active.viewId)
    await checkInput('Long', active.viewId)
    const dir = join(await electronApp.evaluate(({ app }) => app.getPath('userData')), 'agent', 'uploads')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'scroll-fixture.html')
    await writeFile(file, '<!doctype html><title>Scroll preview</title><button>Here</button><div style="height:2700px">Top</div>')
    expect((await tool('present', { files: [{ path: file }], open: true })).display.state).toBe('displayed')
    const html = await tool('browser_read')
    const snapshot = await tool('browser_snapshot', { viewId: html.viewId })
    expect(snapshot.acquiredLock).toBe(true)
    await checkInput('Scroll preview', html.viewId)
  } finally { server.close() }
})

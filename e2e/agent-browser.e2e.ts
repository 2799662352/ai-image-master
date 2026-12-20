import { test, expect } from './fixtures/electron'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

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
    const input = page.getByRole('textbox', { name: '网址' })
    await input.fill(url)
    await input.press('Enter')
    const tabs = () => electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().flatMap(w => w.contentView.children.map((view: any) =>
        ({ title: view.webContents?.getTitle(), width: view.getBounds().width, visible: view.getVisible() }))))
    const live = async () => (await tabs()).find(t => t.title === 'Preview fixture')
    await expect.poll(async () => (await live())?.visible, { timeout: 12000 }).toBe(true)
    await page.getByRole('button', { name: '全宽展示' }).click()
    await page.getByRole('button', { name: '手机宽度' }).click()
    await expect.poll(async () => (await live())?.width).toBe(390)
    await page.getByRole('button', { name: '返回分屏' }).click()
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

      await expect(page.getByLabel('标注 ' + (index + 1), { exact: true })).toBeVisible()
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
    await page.getByRole('button', { name: '新建浏览器标签' }).click()
    await expect.poll(async () => (await live())?.visible).toBe(false)
    await page.getByText('Preview fixture', { exact: true }).click()
    await expect.poll(async () => (await live())?.visible).toBe(true)
    await page.getByRole('button', { name: 'Close Preview fixture' }).click()
    await expect.poll(live).toBeUndefined()

    // Exercise the real isolated local scheme with a relative script and no model calls.
    const dir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const folder = join(dir, 'agent', 'uploads', 'browser-test')
    await mkdir(folder, { recursive: true })
    const path = join(folder, '提案.html')
    await writeFile(path, `<!doctype html><meta charset="utf-8"><title>Local</title>
      <style>body{margin:6%;font:16px system-ui;background:#f7f7f4;color:#26251e}
      header,footer{display:flex;align-items:center;justify-content:space-between;font-size:14px}
      article{margin:24px auto;position:relative;aspect-ratio:1.8;background:linear-gradient(#dde9ef,#eedbc2 54%,#718fa2 55%,#1b4556);overflow:hidden}
      h1{position:absolute;left:8%;bottom:5%;color:white;font:38px serif;letter-spacing:9px}
      i{position:absolute;top:22%;right:20%;width:14%;border-radius:50%;aspect-ratio:1;background:#fffae3}
      svg{width:100%;height:100%}</style>
      <header>浮光影像 <span>分镜提案　 /　 30 s</span></header>
      <article><i></i><svg viewBox="0 0 360 200" preserveAspectRatio="none">
      <path d="M0 55 L110 109 242 119 360 85 V200 H0Z" fill="#50828e"/>
      <path d="M0 91 Q100 116 225 129 L360 99 V200 H0Z" fill="#27596a"/>
      <path d="M0 114 L126 150 275 138 360 119 V200 H0Z" fill="#183f51"/>
      </svg><h1>潮汐之间</h1></article><footer>01　海平线 <span>00 – 06 s</span></footer>
      <script src="./app.js"></script>`)
    await writeFile(join(folder, 'app.js'), 'document.title = "潮汐之间"')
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
    await electronApp.evaluate(({ BrowserWindow }, presentation) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))!
      host.webContents.send('agent:event', {
        type: 'item_completed', itemType: 'activity', itemId: 'show-local', threadId: 'browser-fixture',
        final: { kind: 'mcpToolCall', label: 'mcp:catimation/present', status: 'success', presentation },
      })
    }, result)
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
    await page.mouse.move(localBox.x + localBox.width * 0.085, localBox.y + localBox.height * 0.37)
    await page.mouse.down()
    await page.mouse.move(localBox.x + localBox.width * 0.58, localBox.y + localBox.height * 0.55)
    await page.mouse.up()
    await page.getByLabel('标注 1', { exact: true }).fill('片名往左一点，保留海平线。')
    await expect(preview).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('annotation.png') })
    await page.getByText('加入草稿 1').click()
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
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

// Manual live acceptance. Run after build:vite via node scripts/dev/browser-ark-live.cjs.
// Opens a clean profile. Sign in normally and enable platform billing in
// this window. One real chat turn, billed by the selected provider.
const { _electron, expect } = require('@playwright/test')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const model = 'deepseek-v4-1-flash-261214'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'cat-ark-browser-'))
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + dir], timeout: 60000 })
  try {
    const page = await app.firstWindow({ timeout: 90000 })
    await expect(page.getByRole('main')).toBeVisible({ timeout: 60000 })
    const skip = page.locator('#cat-startup-root .dsu-skip')
    if (await skip.isVisible()) await skip.click()
    else await page.keyboard.press('Escape')
    await page.locator('#cat-startup-root').waitFor({ state: 'hidden', timeout: 60000 })
    await app.evaluate(({ BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))
      host?.setTitle('CATIMATION · 火山 DeepSeek 浏览器验收 · SYSTEM')
    })
    const available = () => page.evaluate(async id => {
      const { agent, auth } = window.electronAPI
      if (!(await auth.getState()).authenticated) return 'login'
      const { data } = await agent.getModelSettingsCatalog()
      return data?.models.some(m => m.id === id && m.availability.status === 'available' &&
        m.route.channelId.endsWith('-deepseek-miau')) ? 'ready' : 'model'
    }, model)
    let waiting
    while (!page.isClosed()) {
      const state = await available()
      if (state === 'ready') break
      if (state !== waiting) console.log('WAITING_FOR_' + state.toUpperCase(), model)
      waiting = state
      await sleep(3000)
    }
    if (page.isClosed()) return
    const composer = page.locator('[data-agent-composer]')
    if (!await composer.isVisible()) await page.keyboard.press('Control+Shift+A')
    await expect(composer).toBeVisible()
    await expect(composer).toHaveValue('')
    const picker = page.getByRole('button', { name: /^选择模型/ })
    const label = /DeepSeek.*Flash.*1214(?!.*经济).*火山/i
    if (!label.test(await picker.getAttribute('aria-label'))) {
      await picker.click()
      await page.locator('[data-submenu=model]').click()
      const option = page.getByRole('option').filter({ has: page.getByText(model, { exact: true }) })
      await expect(option).toHaveAttribute('aria-disabled', 'false')
      await option.click()
    }
    await expect(picker).toHaveAttribute('aria-label', label, { timeout: 15000 })
    console.log('SELECTED', await picker.getAttribute('aria-label'))
    await page.evaluate(() => {
      const { agent, agentBrowser } = window.electronAPI
      const probe = window.arkProbe = { tools: [], state: 'running', controlled: false, acquired: 0, released: 0 }
      agentBrowser.subscribe(status => {
        if (!status.visible || !status.share) return
        const next = status.share.locked === true
        if (next !== probe.controlled) {
          if (next) probe.acquired++
          else probe.released++
          probe.controlled = next
        }
      })
      agent.onToolRequest(({ toolName, params }) => {
        window.arkProbe.tools.push(toolName === 'browser_lock' ? toolName + '/' + params.action : toolName)
      })
      const skillReads = new Set()
      agent.onEvent(event => {
        // Record only a successful skill-file read, never shell output or arguments.
        if (event.itemType === 'shell' && event.type === 'item_started' &&
            /catimation-browser[\\/]SKILL\.md/i.test(event.payload.command || '')) skillReads.add(event.itemId)
        if (event.itemType === 'shell' && event.type === 'item_completed' &&
            skillReads.has(event.itemId) && event.final.exitCode === 0) window.arkProbe.skillRead = true
        if (event.type === 'item_completed' && event.itemType === 'activity' && event.final.browserSkillDelivered)
          window.arkProbe.guideDelivered = true
        if (event.type === 'notice' && event.notice.kind === 'modelRerouted') window.arkProbe.rerouted = true
        if (['turn_completed', 'cancelled'].includes(event.type) || (event.type === 'error' && !event.willRetry))
          window.arkProbe.state = event.type
      })
    })
    await composer.fill('只用 CATIMATION 内置浏览器工具，在 B 站搜索可灵4.5生成的视频，选两条不同的作品，分别点进去看至少5秒。核实播放进度，回复视频标题、链接和两次进度。无需登录、互动或下载。')
    await page.locator('.agent-composer button[type=submit]').last().click()
    await expect(composer).toHaveValue('')
    const ranges = new Map()
    let searched = false
    const deadline = Date.now() + 480000
    let probe
    let count = 0
    do {
      await sleep(750)
      probe = await page.evaluate(() => window.arkProbe)
      if (probe.tools.length > count) console.log('TOOLS', ...probe.tools.slice(count), { skillRead: !!probe.skillRead, guideDelivered: !!probe.guideDelivered })
      count = probe.tools.length
      // Observe only the displayed public result and video progress. Never
      // dispatch a tool request, click a link or interact with the player.
      const sample = await app.evaluate(async ({ BrowserWindow }) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'))
        const wc = host?.contentView.children.find(v => v.getVisible() && v.webContents?.getURL().startsWith('https://') &&
          ['www.bilibili.com', 'search.bilibili.com', 'player.bilibili.com'].includes(new URL(v.webContents.getURL()).hostname))?.webContents
        if (!wc) return
        const url = new URL(wc.getURL())
        if (url.hostname === 'search.bilibili.com') return { search: /可灵|kling/i.test(url.searchParams.get('keyword') || '') }
        const id = url.hostname === 'player.bilibili.com'
          ? url.searchParams.get('bvid')?.match(/^BV[a-zA-Z0-9]+$/)?.[0]
          : url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]+)/)?.[1]
        if (!id) return
        const seconds = await wc.executeJavaScriptInIsolatedWorld(1043, [{
          code: 'Array.from(document.querySelectorAll("video")).find(v => !v.paused && v.clientWidth > 120)?.currentTime',
        }]).catch(() => undefined)
        if (Number.isFinite(seconds) && wc.getURL() === url.href) return { id, seconds, title: wc.getTitle().slice(0, 100) }
      })
      if (sample?.search) searched = true
      if (sample?.id) {
        const previous = ranges.get(sample.id)
        const now = Date.now()
        const start = previous?.start ?? sample.seconds
        const consecutive = previous && now - previous.time < 2500 && sample.seconds > previous.end &&
          sample.seconds - previous.end <= (now - previous.time) / 1000 * 2 + 0.5
        const watched = (previous?.watched ?? 0) + (consecutive ? sample.seconds - previous.end : 0)
        ranges.set(sample.id, { start, end: sample.seconds, watched, time: now, title: sample.title })
      }
    } while (probe.state === 'running' && Date.now() < deadline)
    if (probe.state === 'turn_completed') {
      await expect.poll(() => page.evaluate(() => window.arkProbe.controlled)).toBe(false)
      probe = await page.evaluate(() => window.arkProbe)
    }
    console.log('RESULT', probe.state, { searched, rerouted: !!probe.rerouted, skillRead: !!probe.skillRead,
      guideDelivered: !!probe.guideDelivered, acquired: probe.acquired, released: probe.released }, Object.fromEntries(ranges))
    expect(probe.rerouted).toBeFalsy()
    expect(probe.state).toBe('turn_completed')
    // Explicit locks and automatic acquisition share the same actual UI lifecycle.
    expect(probe.acquired).toBe(1)
    expect(probe.released).toBe(1)
    expect(probe.tools).toContain('browser_click')
    expect(probe.tools).toContain('browser_read')
    expect(searched).toBe(true)
    expect([...ranges.values()].filter(v => v.watched >= 5).length).toBeGreaterThanOrEqual(2)
    expect(probe.guideDelivered, 'No browser guide in the completed MCP result').toBe(true)
    console.log('PASS')
  } catch (error) {
    console.error(error.message.slice(0, 450))
    process.exitCode = 1
  } finally {
    // Keep the interactive acceptance window available for inspection.
    console.log('Close the test window manually when finished.')
    if (app.process().exitCode === null && !app.process().signalCode)
      await new Promise(resolve => app.once('close', resolve))
  }
}

main().catch(error => {
  console.error(error.message.slice(0, 450))
  process.exitCode = 1
})
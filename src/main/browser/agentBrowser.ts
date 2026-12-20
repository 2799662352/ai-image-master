import { randomUUID } from 'node:crypto'
import { ipcMain, session, WebContentsView, type BrowserWindow, type Session } from 'electron'
import { webAddress, type PageCommand, type PageBounds, type PageStatus, type PreviewTarget } from '../../shared/agentBrowser'
import { localPreview } from './localPreview'
import { guardPreviewPartition } from '../file-explorer/protocolHandler'

type Page = {
  id: string
  owner: string
  view: WebContentsView
  target: PreviewTarget
  revision: number
  local?: Awaited<ReturnType<typeof localPreview>>
  error?: string
}

function partition(local: boolean) {
  const ses = session.fromPartition('preview-' + randomUUID(), { cache: false })
  ses.setPermissionRequestHandler((_wc, _permission, respond) => respond(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.on('will-download', event => event.preventDefault())
  if (local) guardPreviewPartition(ses)
  return ses
}

export function contentBounds(rect: PageBounds, zoom: number, size: number[]): PageBounds {
  const [w, h] = size
  // Round both edges consistently. An odd parent width can center 390px at x.5.
  const x = Math.max(0, Math.round(rect.x * zoom))
  const y = Math.max(0, Math.round(rect.y * zoom))
  const width = Math.min(w, Math.round((rect.x + rect.width) * zoom)) - x
  const height = Math.min(h, Math.round((rect.y + rect.height) * zoom)) - y
  if (![x, y, width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0) {
    throw new Error('预览区域不可见')
  }
  return { x, y, width, height }
}

/** One owner window. Pages never share its session, preload or IPC privileges. */
export function attachAgentBrowser(win: BrowserWindow): void {
  const host = win.webContents
  const pages = new Map<string, Page>()
  const sessions = new Map<string, Session>()
  let visible: Page | undefined
  let serial = 0
  let revision = 0

  function emit(page: Page) {
    const wc = page.view.webContents
    if (host.isDestroyed() || wc.isDestroyed() || pages.get(page.id) !== page) return
    const { id, owner, error } = page
    const status: PageStatus = {
      id, owner, error, revision: page.revision,
      title: wc.getTitle().slice(0, 256), url: page.local ? '' : wc.getURL(),
      back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoadingMainFrame(), mtime: page.local?.mtime,
    }
    host.send('agent-browser:status', status)
  }

  function hide(page: Page) {
    if (visible !== page) return
    visible = undefined
    page.view.setVisible(false)
    page.view.webContents.setAudioMuted(true)
  }

  function close(page: Page) {
    hide(page)
    pages.delete(page.id)
    if (!win.isDestroyed()) win.contentView.removeChildView(page.view)
    const wc = page.view.webContents
    if (!wc.isDestroyed()) {
      if (page.local) wc.session.protocol.unhandle('cat-preview')
      wc.close({ waitForBeforeUnload: false })
    }
    if (![...pages.values()].some(p => p.owner === page.owner && !p.local)) sessions.delete(page.owner)
  }

  function create(cmd: Extract<PageCommand, { action: 'show' }>, local?: Page['local']) {
    const { id, target, owner } = cmd
    const ses = local ? partition(true) : sessions.get(owner) ?? partition(false)
    if (!local) sessions.set(owner, ses)
    const view = new WebContentsView({ webPreferences: {
      session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true,
      webSecurity: true, webviewTag: false, disableDialogs: true, devTools: false,
    } })
    const page: Page = { id, owner, target, view, local, revision: ++revision }
    if (local) ses.protocol.handle('cat-preview', req => page.local!.read(req))
    const wc = view.webContents
    const allowed = (url: string) => local
      ? url.split('#')[0] === local.url
      : /^https?:\/\//i.test(url) && webAddress(url) !== null
    wc.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault() })
    wc.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault() })
    wc.setWindowOpenHandler(() => {
      page.error = '新窗口已拦截，请用系统浏览器打开。'
      emit(page)
      return { action: 'deny' }
    })
    wc.on('did-start-navigation', (_event, _url, _inPlace, main) => {
      if (!main) return
      page.error = undefined
      page.revision = ++revision
      emit(page)
    })
    wc.on('did-navigate', () => emit(page))
    wc.on('did-navigate-in-page', () => emit(page))
    wc.on('page-title-updated', () => emit(page))
    wc.on('did-stop-loading', () => emit(page))
    wc.on('did-fail-load', (_event, code, reason, _url, main) => {
      if (main && code !== -3) { page.error = '无法加载页面 · ' + reason; emit(page) }
    })
    wc.on('render-process-gone', () => {
      page.error = '页面意外关闭，请刷新。'
      emit(page)
    })
    pages.set(id, page)
    view.setVisible(false)
    win.contentView.addChildView(view)
    return page
  }

  function navigate(page: Page, url: string) {
    const wc = page.view.webContents
    page.error = undefined
    void wc.loadURL(url).catch(error => {
      if (error.code === 'ERR_ABORTED' || wc.isDestroyed()) return
      page.error = '无法加载页面，请检查网址或本地服务。'
      emit(page)
    })
  }

  // Navigation runs asynchronously. A late local file read cannot resurface
  // a view after the user switched tabs, hid the panel or closed the window.
  let requested: string | undefined
  ipcMain.handle('agent-browser:request', async (event, cmd: PageCommand) => {
    if (event.sender !== host || event.senderFrame !== host.mainFrame ||
      !cmd || typeof cmd.id !== 'string' || !cmd.id || typeof cmd.owner !== 'string' || !cmd.owner) {
      throw new Error('无效的浏览器请求')
    }
    let page = pages.get(cmd.id)
    if (page && page.owner !== cmd.owner) throw new Error('页面属于其他会话')
    if (cmd.action === 'hide' || cmd.action === 'close') {
      if (requested === cmd.id) { requested = undefined; serial++ }
      if (page) cmd.action === 'close' ? close(page) : hide(page)
      return
    }
    if (cmd.action === 'show') {
      const token = ++serial
      requested = cmd.id
      if (visible && visible !== page) hide(visible)
      const rect = contentBounds(cmd.bounds, host.getZoomFactor(), win.getContentSize())
      if (!page) {
        if (pages.size >= 12) throw new Error('预览标签已达 12 个，请关闭不用的标签。')
        const dest = cmd.target
        const local = dest.kind === 'html' ? await localPreview(dest.path, dest.mtime) : undefined
        if (token !== serial || win.isDestroyed()) return
        const url = dest.kind === 'web' ? webAddress(dest.url) : local?.url
        if (!url) throw new Error('请输入有效的网页地址')
        page = create(cmd, local)
        navigate(page, url)
      }
      visible = page
      page.view.setBounds(rect)
      page.view.setVisible(true)
      page.view.webContents.setAudioMuted(false)
      emit(page)
      return
    }
    if (!page || visible !== page) throw new Error('请先切回这个网页')
    const wc = page.view.webContents
    switch (cmd.action) {
      case 'navigate': {
        const url = webAddress(cmd.url)
        if (!url || page.local) throw new Error('无效的导航目标')
        navigate(page, url)
        break
      }
      case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break
      case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break
      case 'reload': {
        if (page.target.kind === 'html') {
          const updated = await localPreview(page.target.path)
          if (visible !== page) return
          page.local = updated
          navigate(page, updated.url)
        } else wc.reload()
        break
      }
      case 'thumbnail':
      case 'capture': {
        if (cmd.action === 'thumbnail' && !page.local) throw new Error('仅支持本地 HTML 快照')
        if (page.revision !== cmd.revision || wc.isLoadingMainFrame()) throw new Error('页面正在变化，请稍后重试')
        const image = await wc.capturePage()
        if (visible !== page || page.revision !== cmd.revision || image.isEmpty()) throw new Error('页面已变化，请重新框选')
        if (cmd.action === 'thumbnail') {
          const size = image.getSize()
          const width = Math.min(640, size.width, Math.max(1, Math.floor(size.width * 520 / size.height)))
          return 'data:image/jpeg;base64,' + image.resize({ width }).toJPEG(78).toString('base64')
        }
        return image.toDataURL()
      }
    }
  })
  const reset = () => {
    serial++
    requested = undefined
    for (const p of pages.values()) close(p)
  }
  host.on('did-start-navigation', (_e, _url, inPlace, main) => { if (main && !inPlace) reset() })
  host.on('render-process-gone', reset)
  win.on('closed', () => {
    ipcMain.removeHandler('agent-browser:request')
    reset()
  })
}

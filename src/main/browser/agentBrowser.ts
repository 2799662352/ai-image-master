import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { ipcMain, session, WebContentsView, type BrowserWindow, type Session } from 'electron'
import { MAX_LIVE_PAGES, webAddress, type PageCommand, type PageBounds, type PageStatus, type PreviewTarget } from '../../shared/agentBrowser'
import { PageActions } from './pageActions'
import { webMap } from './webElements'
import { PageHandoff } from './pageHandoff'
import { sharedViewport } from './sharedViewport'
import { proposalMap } from './shotTargets'
import { localPreview } from './localPreview'
import { filePreview } from './filePreview'
import { guardPreviewPartition } from '../file-explorer/protocolHandler'

function openLocal(target: Exclude<PreviewTarget, { kind: 'web' }>, expected?: number) {
  return target.kind === 'html' ? localPreview(target.path, expected) : filePreview(target.path, expected)
}

type Page = {
  id: string
  owner: string
  view: WebContentsView
  handoff: PageHandoff
  actions: PageActions
  target: PreviewTarget
  revision: number
  requestId: string
  ready: boolean
  latestUrl: string
  shotRefs?: PageStatus['shotRefs']
  navigation: number
  starting?: boolean
  local?: Awaited<ReturnType<typeof localPreview>>
  error?: string
}

function partition(local: boolean, pdf = false) {
  const ses = session.fromPartition('preview-' + randomUUID(), { cache: false })
  ses.setPermissionRequestHandler((_wc, _permission, respond) => respond(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.on('will-download', event => event.preventDefault())
  if (local) guardPreviewPartition(ses, pdf)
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

  function isVisible(page: Page) {
    return visible === page && page.view.getVisible() && win.isVisible() && !win.isMinimized()
  }

  function emit(page: Page) {
    const wc = page.view.webContents
    if (host.isDestroyed() || wc.isDestroyed() || pages.get(page.id) !== page) return
    const { id, owner, error } = page
    // Visibility is checked again for every read/click. Temporarily hiding a
    // page (another tab, another conversation, a dialog or window minimize)
    // suspends access without throwing away the user's grant. Errors, a new
    // request, capture, explicit stop or closing the page still revoke.
    if (error) page.handoff.revoke()
    const share = page.handoff.state
    if (!share || share.access !== 'full' || share.control !== 'active') page.actions.invalidate()
    const status: PageStatus = {
      id, owner, error, revision: page.revision, requestId: page.requestId,
      ready: page.ready && !page.error && !wc.isCrashed(),
      visible: isVisible(page), share,
      title: wc.getTitle().slice(0, 256), url: page.local ? '' : wc.getURL(),
      back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoadingMainFrame(), mtime: page.local?.mtime, shotRefs: page.shotRefs,
    }
    host.send('agent-browser:status', status)
  }

  async function freezeSelection(page: Page, current: () => boolean) {
    const wc = page.view.webContents
    // The first select can arrive as the share bar resizes the native view.
    // Let that resize settle before comparing the two maps around the bitmap.
    await wait(80)
    if (!current()) throw new Error('页面已变化，请重新框选')
    const map = page.target.kind === 'web' ? webMap : proposalMap
    const before = page.target.kind === 'file' ? undefined : await map(wc)
    if (!current()) throw new Error('页面已变化，请重新框选')
    const image = await wc.capturePage()
    const after = before ? await map(wc) : undefined
    if (!current() || image.isEmpty()) throw new Error('页面已变化，请重新框选')
    const targets = before && JSON.stringify(before) === JSON.stringify(after) ? before : undefined
    return { selection: { image: image.toDataURL(), ...image.getSize(), targets } }
  }

  function hide(page: Page) {
    if (visible !== page) return
    visible = undefined
    page.view.setVisible(false)
    page.view.webContents.setAudioMuted(true)
    emit(page)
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
    const pdf = target.kind === 'file' && /\.pdf$/i.test(target.path)
    const ses = local ? partition(true, pdf) : sessions.get(owner) ?? partition(false)
    if (!local) sessions.set(owner, ses)
    const view = new WebContentsView({ webPreferences: {
      session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true,
      ...(pdf ? { plugins: true } : {}),
      webSecurity: true, webviewTag: false, disableDialogs: true, devTools: false,
    } })
    const page: Page = {
      id, owner, target, view, local, actions: new PageActions(view.webContents), handoff: new PageHandoff(), revision: 0, requestId: cmd.requestId,
      ready: false, latestUrl: '', navigation: 0,
    }
    if (local) ses.protocol.handle('cat-preview', req => page.local!.read(req))
    const wc = view.webContents
    // A real user gesture always wins the current race. It cancels only an
    // overlapping Agent action and keeps the page's default full grant intact,
    // so ordinary browsing never flips the sharing state or asks for consent.
    const interrupt = () => {
      if (!page.handoff.interrupt()) return
      page.actions.invalidate()
      emit(page)
    }
    wc.on('before-input-event', (_event, input) => { if (input.type === 'keyDown') interrupt() })
    wc.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseWheel' || (mouse.type === 'mouseDown' && !page.actions.ownPress(mouse))) interrupt()
    })
    wc.on('input-event', (_event, input) => {
      if (['mouseWheel', 'gestureScrollBegin', 'touchStart', 'pointerDown'].includes(input.type)) interrupt()
    })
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
    wc.on('did-start-navigation', details => {
      if (!details.isMainFrame) return
      if (!details.isSameDocument) {
        page.error = undefined
        page.ready = false
        page.shotRefs = undefined
        page.latestUrl = details.url
      }
      if (!page.starting) {
        page.revision = ++revision
        page.handoff.carry(page.revision, page.requestId)
      }
      page.starting = false
      emit(page)
    })
    wc.on('did-navigate', (_event, url, code) => {
      page.latestUrl = url
      if (code >= 400) page.error = '页面返回 HTTP ' + code
      emit(page)
    })
    wc.on('did-navigate-in-page', (_event, url, main) => {
      if (main) {
        page.latestUrl = url
        page.handoff.carry(page.revision, page.requestId)
      }
      emit(page)
    })
    wc.on('did-finish-load', () => {
      page.ready = !!wc.getURL() && wc.getURL() !== 'about:blank' && !page.error
      emit(page)
      if (page.ready && page.target.kind === 'html') {
        const revision = page.revision
        void proposalMap(wc).then(map => {
          if (page.revision !== revision || !page.ready || !map || map.clipped) return
          page.shotRefs = map.refs
          emit(page)
        })
      }
    })
    wc.on('page-title-updated', () => emit(page))
    wc.on('did-stop-loading', () => emit(page))
    wc.on('did-fail-load', (_event, code, reason, url, main) => {
      if (!main || code === -3 || (url && url !== page.latestUrl)) return
      page.ready = false
      page.error = code === -102 ? '连接被拒绝，请确认服务已启动。' : '无法加载页面 · ' + reason
      emit(page)
    })
    wc.on('render-process-gone', () => {
      page.ready = false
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
    const navigation = ++page.navigation
    // loadURL may emit the show receipt before did-start-navigation. Reserve
    // one revision here, including on a reused view, and consume it exactly once.
    page.revision = ++revision
    page.starting = true
    page.handoff.carry(page.revision, page.requestId)
    page.shotRefs = undefined
    page.error = undefined
    page.ready = false
    page.latestUrl = url
    void wc.loadURL(url).catch(error => {
      if (error.code === 'ERR_ABORTED' || wc.isDestroyed() || page.navigation !== navigation || page.latestUrl !== url) return
      page.starting = false
      page.error ??= '无法加载页面，请检查网址或本地服务。'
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
      if (typeof cmd.requestId !== 'string' || !cmd.requestId) throw new Error('缺少展示请求标识')
      const token = ++serial
      requested = cmd.id
      if (visible && visible !== page) hide(visible)
      const rect = contentBounds(cmd.bounds, host.getZoomFactor(), win.getContentSize())
      let destination: string | undefined
      if (!page) {
        if (pages.size >= MAX_LIVE_PAGES) throw new Error('预览标签已达 12 个，请关闭不用的标签。')
        const dest = cmd.target
        const local = dest.kind !== 'web' ? await openLocal(dest, dest.mtime) : undefined
        if (token !== serial || win.isDestroyed()) return
        const url = dest.kind === 'web' ? webAddress(dest.url) : local?.url
        if (!url) throw new Error('请输入有效的网页地址')
        page = create(cmd, local)
        destination = url
      }
      const update = cmd.target.kind !== 'web' && page.target.kind === cmd.target.kind
        && cmd.target.path === page.target.path && cmd.target.mtime !== undefined
        && cmd.target.mtime !== page.local?.mtime && cmd.target.mtime !== page.target.mtime
      if (update || cmd.requestId !== page.requestId) page.handoff.revoke()
      if (update && cmd.target.kind !== 'web') {
        const previous = page
        const wc = page.view.webContents
        const scroll = await wc.executeJavaScriptInIsolatedWorld(1042, [{
          code: '({x: window.scrollX, y: window.scrollY})',
        }]).catch(() => null)
        const updated = await openLocal(cmd.target, cmd.target.mtime)
        if (token !== serial || win.isDestroyed() || pages.get(cmd.id) !== previous) return
        page.local = updated
        page.target = cmd.target
        destination = updated.url
        if (scroll && Number.isFinite(scroll.x) && Number.isFinite(scroll.y)) {
          wc.once('did-finish-load', () => {
            if (previous.local !== updated || previous.error || wc.isDestroyed()) return
            void wc.executeJavaScriptInIsolatedWorld(1042, [{
              code: 'window.scrollTo(' + Number(scroll.x) + ',' + Number(scroll.y) + ')',
            }]).catch(() => {})
          })
        }
      }
      page.requestId = cmd.requestId
      visible = page
      page.view.setBounds(rect)
      page.view.setVisible(true)
      page.view.webContents.setAudioMuted(false)
      if (destination) navigate(page, destination)
      emit(page)
      return
    }
    if (!page || visible !== page) throw new Error('请先切回这个网页')
    const wc = page.view.webContents
    if (cmd.action === 'share' || cmd.action === 'assist') {
      const current = () => pages.get(cmd.id) === page && isVisible(page) && !wc.isDestroyed() &&
        page.ready && !page.error && !wc.isCrashed() && !wc.isLoadingMainFrame() &&
        page.requestId === cmd.requestId && page.revision === cmd.revision
      if (cmd.action === 'share') {
        if (!current() && cmd.change !== 'stop') throw new Error('页面已变化，请重新读取当前页面。')
        if (['allowFull', 'startFull'].includes(cmd.change) && page.target.kind === 'file') throw new Error('仅网页及 HTML 支持点击。')
        page.handoff.change(cmd)
        emit(page)
        if (cmd.change === 'resume') return page.handoff.state?.viewId
        return
      }
      const native = page
      const { handoff, actions } = native
      try {
        return await handoff.run(cmd, () => current() && win.isFocused(), active => {
          if (cmd.operation === 'snapshot') return actions.snapshot(cmd.viewId, active)
          if (cmd.operation === 'click') {
            return actions.click(cmd, active, target => handoff.previewClick(target, () => emit(native)))
          }
          if (cmd.operation === 'select') {
            actions.invalidate()
            return freezeSelection(native, active)
          }
          if (cmd.operation !== 'read') actions.invalidate()
          return sharedViewport(wc, cmd.operation)
        })
      } finally {
        emit(page)
      }
    }
    const grant = page.handoff.state
    const collaborate = cmd.action === 'capture' && grant?.access === 'full' && grant.control === 'active' &&
      cmd.viewId === grant.viewId && page.revision === cmd.revision && page.requestId === cmd.requestId
    if (cmd.action === 'capture' && grant) {
      page.handoff.revoke()
      emit(page)
    }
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
        if (page.target.kind !== 'web') {
          const updated = await openLocal(page.target)
          if (visible !== page) return
          page.local = updated
          navigate(page, updated.url)
        } else if (page.error && page.latestUrl) navigate(page, page.latestUrl)
        else wc.reload()
        break
      }
      case 'locate': {
        if (!page.local || !page.ready || page.requestId !== cmd.requestId || page.revision !== cmd.revision ||
          !page.shotRefs?.some(t => t.shot === cmd.ref?.shot && t.field === cmd.ref.field && t.version === cmd.ref.version)) {
          throw new Error('目标已变化，请重新选择')
        }
        const match = await proposalMap(wc, cmd.ref)
        if (!match?.refs.length || visible !== page || page.requestId !== cmd.requestId || page.revision !== cmd.revision) {
          throw new Error('无法定位，请重新标注')
        }
        return
      }
      case 'thumbnail':
      case 'capture': {
        if (cmd.action === 'thumbnail' && !page.local) throw new Error('仅支持本地 HTML 快照')
        const current = () => visible === page && !wc.isDestroyed() && page.ready && !page.error
          && page.revision === cmd.revision && page.requestId === cmd.requestId && !wc.isLoadingMainFrame()
        if (!current()) throw new Error('页面正在变化，请稍后重试')
        if (cmd.action === 'thumbnail') {
          const image = await wc.capturePage()
          if (!current() || image.isEmpty()) throw new Error('页面已变化，请重新框选')
          const size = image.getSize()
          const width = Math.min(640, size.width, Math.max(1, Math.floor(size.width * 520 / size.height)))
          return 'data:image/jpeg;base64,' + image.resize({ width }).toJPEG(78).toString('base64')
        }
        const { selection } = await freezeSelection(page, current)
        const { targets } = selection
        if (page.target.kind === 'html' && targets && !targets.clipped) {
          page.shotRefs = targets.refs
          emit(page)
        }
        return collaborate ? { ...selection, sessionId: randomUUID() } : selection
      }
    }
  })
  const reset = () => {
    serial++
    requested = undefined
    for (const p of pages.values()) close(p)
  }
  const updateVisibility = () => { if (visible) emit(visible) }
  win.on('blur', () => {
    if (visible?.handoff.state?.clicking && visible.handoff.interrupt()) {
      visible.actions.invalidate()
      emit(visible)
    }
  })
  win.on('show', updateVisibility)
  win.on('hide', updateVisibility)
  win.on('minimize', updateVisibility)
  win.on('restore', updateVisibility)
  host.on('did-start-navigation', (_e, _url, inPlace, main) => { if (main && !inPlace) reset() })
  host.on('render-process-gone', reset)
  win.on('closed', () => {
    ipcMain.removeHandler('agent-browser:request')
    reset()
  })
}

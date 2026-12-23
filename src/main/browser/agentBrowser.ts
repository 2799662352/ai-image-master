import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { BaseWindow, ipcMain, session, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { MAX_LIVE_PAGES, webAddress, type BrowserTabEvent, type PageCommand, type PageBounds, type PageStatus, type PreviewTarget } from '../../shared/agentBrowser'
import { ensureVisibleGuest, sameBounds } from './visibleGuest'
import { BrowserRuntime } from './browserRuntime'
import { GuestScroll } from './guestScroll'
import { LockSurface } from './lockSurface'
import { BrowserActivity } from './browserActivity'
import { PageActions } from './pageActions'
import { visualCheck } from './visualCheck'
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
  bounds?: PageBounds
  view: WebContentsView
  handoff: PageHandoff
  actions: PageActions
  activity: BrowserActivity
  scroll?: GuestScroll
  target: PreviewTarget
  revision: number
  documentRevision?: number
  requestId: string
  ready: boolean
  latestUrl: string
  shotRefs?: PageStatus['shotRefs']
  openerId?: string
  navigation: number
  preparing?: boolean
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
  const runtime = new BrowserRuntime<Page>(owner => endTurn(owner))
  const pages = runtime.pages
  let visible: Page | undefined
  let surface: LockSurface | undefined
  let serial = 0
  let revision = 0

  // Ownership is the selected native tab. Switching Windows applications
  // does not change which tab a running conversation is driving.
  function foreground(page: Page) {
    if (runtime.detached(page)) return !win.isDestroyed() && runtime.locked(page)
    return visible === page && requested === page.id && !win.isDestroyed() &&
      (win.isMinimized() ? page.target.kind !== 'file' : win.isVisible())
  }

  // Windows collapses a minimized HWND to 0x0. New WebContentsViews
  // under that HWND never receive a viewport, even with throttling off.
  // Keep the same guest, session and navigation in a non-focusable host.
  let backing: BaseWindow | undefined
  function releaseBacking() {
    const window = backing
    backing = undefined
    if (!window || window.isDestroyed()) return
    for (const view of window.contentView.children) {
      window.contentView.removeChildView(view)
      if (!win.isDestroyed()) win.contentView.addChildView(view)
    }
    window.destroy()
  }

  function isVisible(page: Page) {
    if (runtime.detached(page)) return foreground(page) && page.view.getVisible()
    return foreground(page) && page.view.getVisible() &&
      (win.contentView.children.includes(page.view) || !!backing?.contentView.children.includes(page.view))
  }

  function syncSurface() {
    const page = visible
    const locked = page && runtime.locked(page)
    if (surface && (!runtime.hasLease(surface.owner) || (page && surface.owner !== page.owner))) {
      surface.close()
      surface = undefined
    }
    if (!page || !locked || !isVisible(page) || win.isMinimized()) {
      surface?.detach()
      return
    }
    if (!surface) {
      const overlay = new LockSurface(win, page.owner, () => {
        const current = visible
        if (surface !== overlay || !current || !runtime.locked(current) || !isVisible(current)) return
        if (current.handoff.takeOver()) {
          runtime.unlock(current.owner)
          current.actions.invalidate()
          emit(current)
        }
      })
      surface = overlay
    }
    surface.attach(page.view)
  }

  function layoutSize(): number[] {
    if (!win.isMinimized()) {
      const size = win.getContentSize()
      if (size[0] && size[1]) hostSize = size
    }
    return hostSize
  }
  let hostSize = win.getContentSize()
  function mount(page: Page, refresh = false) {
    if (runtime.detached(page) || !foreground(page) || !page.bounds) return
    const { view } = page
    const minimized = win.isMinimized() && page.target.kind !== 'file'
    if (!minimized) {
      releaseBacking()
    } else if (!backing) {
      backing = new BaseWindow({ width: hostSize[0], height: hostSize[1], show: false,
        frame: false, focusable: false, skipTaskbar: true })
    }
    const parent = backing?.contentView ?? win.contentView
    const rect = contentBounds(page.bounds, host.getZoomFactor(), layoutSize())
    if (refresh) {
      view.setVisible(false)
      if (parent.children.includes(view)) parent.removeChildView(view)
    }
    if (!parent.children.includes(view)) {
      if (win.contentView.children.includes(view)) win.contentView.removeChildView(view)
      parent.addChildView(view)
    }
    if (!sameBounds(view.getBounds(), rect)) view.setBounds(rect)
    if (!view.getVisible()) view.setVisible(true)
    syncSurface()
    if (refresh) view.webContents.invalidate()
  }

  // Windows can throttle an attached guest as occluded even though its
  // BrowserWindow and the workspace slot are in the foreground. Only opt
  // that guest out, only after detecting this mismatch, and release the
  // override on stop, tab changes, navigation or close.
  function releasePaint(page: Page) {
    const wc = page.view.webContents
    if (!wc.isDestroyed() && !wc.getBackgroundThrottling()) wc.setBackgroundThrottling(true)
  }

  async function syncGuest(page: Page, current: () => boolean) {
    const { view } = page
    const wc = view.webContents
    if (page.target.kind !== 'file' && (!win.isFocused() || win.isMinimized() || runtime.detached(page)) && current() &&
        wc.getBackgroundThrottling()) wc.setBackgroundThrottling(false)
    const expected = () => runtime.detached(page) ? view.getBounds() : contentBounds(page.bounds!, host.getZoomFactor(), layoutSize())
    await ensureVisibleGuest({
      current,
      attached: () => isVisible(page) && sameBounds(view.getBounds(), expected()),
      mount: () => mount(page),
      refresh: () => {
        mount(page, true)
        if (current() && isVisible(page) && (page.target.kind !== 'file' || win.isFocused())) wc.setBackgroundThrottling(false)
      },
      measure: async () => {
        const size = expected()
        const zoom = wc.getZoomFactor()
        const probe = wc.executeJavaScriptInIsolatedWorld(1043, [{
          code: 'document.visibilityState === "visible" && !!document.body && [innerWidth,innerHeight]',
        }]).catch(() => false)
        const dims = await Promise.race([probe, wait(400, false)])
        return Array.isArray(dims) && Math.abs(dims[0] - size.width / zoom) <= 1 &&
          Math.abs(dims[1] - size.height / zoom) <= 1
      },
    })
  }

  function emit(page: Page) {
    const wc = page.view.webContents
    if (host.isDestroyed() || wc.isDestroyed() || pages.get(page.id) !== page) return
    const { id, owner, error } = page
    // A parked lock preserves the same renderer during temporary occlusion.
    // A hidden, unlocked page keeps its grant but cannot receive commands.
    if (error) {
      if (runtime.locked(page) && (visible === page || runtime.detached(page))) runtime.unlock(owner)
      page.handoff.revoke()
      if (runtime.detached(page)) runtime.release(owner)
    }
    const share = page.handoff.state
    if (share && runtime.locked(page)) share.locked = true
    page.scroll?.setLocked(!!share?.locked)
    if (!share || share.access !== 'full' || share.control !== 'active') page.actions.invalidate()
    if (share?.locked && isVisible(page) && wc.getBackgroundThrottling()) wc.setBackgroundThrottling(false)
    syncSurface()
    const inactive = share?.control !== 'active' || !isVisible(page) || !page.ready
    if (inactive && (!share?.locked || !isVisible(page))) releasePaint(page)
    if (inactive || share?.locked) page.activity.set(false)
    const status: PageStatus = {
      id, owner, error, preparing: page.preparing, revision: page.revision, documentRevision: page.documentRevision, requestId: page.requestId,
      ready: page.ready && !page.error && !wc.isCrashed(),
      visible: isVisible(page) && !runtime.detached(page) && !win.isMinimized(),
      retained: isVisible(page) && (runtime.detached(page) || win.isMinimized()), share,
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

  function unpark(owner: string, resume?: Page) {
    const page = runtime.release(owner)
    if (!page || page === resume || page.view.webContents.isDestroyed()) return
    releasePaint(page)
    if (!page.actions.hasDispatched()) page.handoff.interrupt()
    page.actions.invalidate()
    page.activity.set(false)
    page.view.setVisible(false)
    emit(page)
  }

  function endTurn(owner: string, thread?: string) {
    runtime.unlock(owner, thread)
    syncSurface()
    for (const p of pages.values()) {
      if (p.owner !== owner || (thread && p.handoff.activeThread !== thread)) continue
      if (runtime.detached(p)) unpark(owner)
      p.handoff.interrupt()
      p.actions.invalidate()
      p.activity.set(false)
      releasePaint(p)
      emit(p)
    }
  }

  function hide(page: Page, retain = false) {
    if (visible !== page) return
    if (retain && runtime.locked(page) && !page.view.webContents.isDestroyed()) {
      visible = undefined
      releaseBacking()
      if (win.contentView.children.includes(page.view)) win.contentView.removeChildView(page.view)
      runtime.park(page)
      emit(page)
      return
    }
    releasePaint(page)
    if (!page.actions.hasDispatched()) page.handoff.interrupt()
    visible = undefined
    page.activity.set(false)
    page.actions.invalidate()
    page.view.setVisible(false)
    releaseBacking()
    page.view.webContents.setAudioMuted(true)
    emit(page)
  }

  function close(page: Page) {
    hide(page)
    page.handoff.revoke()
    runtime.remove(page)
    syncSurface()
    if (!win.isDestroyed()) win.contentView.removeChildView(page.view)
    const wc = page.view.webContents
    if (!wc.isDestroyed()) {
      if (page.local) wc.session.protocol.unhandle('cat-preview')
      wc.close({ waitForBeforeUnload: false })
    }
  }

  function notifyTab(event: BrowserTabEvent) {
    if (!host.isDestroyed()) host.send('agent-browser:tab', event)
  }

  function create(cmd: Pick<Extract<PageCommand, { action: 'show' }>, 'id' | 'owner' | 'target' | 'requestId'>,
    local?: Page['local'], guest?: WebContents): Page {
    const { id, target, owner } = cmd
    const pdf = target.kind === 'file' && /\.pdf$/i.test(target.path)
    const ses = local ? partition(true, pdf) : runtime.session(owner, () => partition(false))
    const webPreferences = {
      session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true,
      ...(pdf ? { plugins: true } : {}),
      webSecurity: true, webviewTag: false, disableDialogs: true, devTools: false,
    }
    const view = new WebContentsView({ webPreferences, ...(guest && { webContents: guest }) })
    const page: Page = {
      id, owner, target, view, local, actions: new PageActions(view.webContents), handoff: new PageHandoff(), revision: 0, requestId: cmd.requestId,
      ready: false, latestUrl: '', navigation: 0,
      scroll: target.kind === 'file' ? undefined : new GuestScroll(view.webContents),
      activity: new BrowserActivity(view.webContents, () => {
        if (isVisible(page) && page.handoff.takeOver()) {
          runtime.unlock(page.owner)
          page.actions.invalidate()
          emit(page)
        }
      }),
    }
    if (local) ses.protocol.handle('cat-preview', req => page.local!.read(req))
    const wc = view.webContents
    // Unlocked gestures interrupt the pending action. During a lease, keep
    // Escape and the guest stop button available alongside the host controls.
    const interrupt = () => {
      if (!page.handoff.interrupt()) return
      page.actions.invalidate()
      emit(page)
    }
    wc.on('before-input-event', (event, input) => {
      if (runtime.locked(page)) {
        event.preventDefault()
        if (input.type === 'keyDown' && input.key === 'Escape' && page.handoff.takeOver()) {
          runtime.unlock(owner)
          emit(page)
        }
      } else if (input.type === 'keyDown') interrupt()
    })
    wc.on('before-mouse-event', (event, mouse) => {
      if (page.actions.ownInput(mouse)) return
      if (runtime.locked(page)) {
        event.preventDefault()
        if (mouse.type === 'mouseDown') page.activity.stopAt(mouse.x, mouse.y)
      } else if (mouse.type === 'mouseWheel' || mouse.type === 'mouseDown') interrupt()
    })
    wc.on('input-event', (_event, input) => {
      if (runtime.locked(page)) return
      if (['mouseWheel', 'gestureScrollBegin', 'touchStart', 'pointerDown'].includes(input.type)) interrupt()
    })
    const allowed = (url: string) => local
      ? url.split('#')[0] === local.url
      : /^https?:\/\//i.test(url) && webAddress(url) !== null
    wc.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault() })
    wc.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault() })
    wc.setWindowOpenHandler(({ url, disposition }) => {
      // Keep the Chromium-created guest. Replaying its URL would lose POST,
      // referrer, opener and window.open() followed by location assignment.
      if (local || pages.get(id) !== page || host.isDestroyed() || pages.size >= MAX_LIVE_PAGES ||
        (url !== 'about:blank' && !allowed(url))) return { action: 'deny' }
      return {
        action: 'allow', outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences },
        createWindow: options => {
          // Electron 45 supplies this at runtime but its public type omits it.
          const contents = (options as { webContents: WebContents }).webContents
          const child = create({ id: 'browser-' + randomUUID(), requestId: randomUUID(), owner,
            target: { kind: 'web', url } }, undefined, contents)
          child.openerId = id
          child.latestUrl = url
          child.documentRevision = child.revision = ++revision
          child.handoff.inherit(page.handoff, child.revision, child.requestId)
          contents.setAudioMuted(true)
          const background = disposition === 'background-tab' || !isVisible(page)
          page.actions.navigated(child.id)
          notifyTab({ action: 'opened', id: child.id, owner, requestId: child.requestId, url,
            openerId: id, openerRequestId: page.requestId, background, autoShare: !!child.handoff.state })
          return contents
        },
      }
    })
    wc.once('destroyed', () => {
      if (pages.get(id) !== page) return
      if (runtime.locked(page) && (visible === page || runtime.detached(page))) runtime.unlock(owner)
      if (visible === page) {
        visible = undefined
        backing?.contentView.removeChildView(view)
        releaseBacking()
      }
      page.handoff.revoke()
      runtime.remove(page)
      syncSurface()
      if (!win.isDestroyed()) win.contentView.removeChildView(view)
      notifyTab({ action: 'closed', id, owner, requestId: page.requestId })
    })
    wc.on('did-start-navigation', details => {
      if (!details.isMainFrame) return
      page.actions.navigated()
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
      // A history rewrite invalidates actions but does not replace the document being opened.
      if (!details.isSameDocument) page.documentRevision = page.revision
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
        page.actions.navigated()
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
    page.documentRevision = page.revision = ++revision
    page.starting = true
    page.handoff.carry(page.revision, page.requestId)
    page.shotRefs = undefined
    page.error = undefined
    page.ready = false
    page.latestUrl = url
    // Adapted from DeepSeek Harness ElectronWebViewImpl.loadPending (MIT,
    // LICENSE-DeepSeek-Harness.txt). A superseded guest cannot fail its successor.
    const documentRevision = page.documentRevision
    void wc.loadURL(url).catch((error: unknown) => {
      if (pages.get(page.id) !== page || wc.isDestroyed() || page.navigation !== navigation ||
        page.documentRevision !== documentRevision || page.latestUrl !== url) return
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_ABORTED') return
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
    if (cmd.action === 'endTurn') {
      if (cmd.threadId) endTurn(cmd.owner, cmd.threadId)
      return
    }
    if (cmd.action === 'prepare') {
      if (page) {
        if (page.requestId !== cmd.requestId) throw new Error('标签请求已变化')
        return
      }
      const url = cmd.target.kind === 'web' && webAddress(cmd.target.url)
      if (!url || !cmd.threadId || !cmd.requestId || pages.size >= MAX_LIVE_PAGES) throw new Error('无法创建网页标签，请检查地址或关闭不用的标签。')
      // Start loading in the runtime before a React slot exists. A later
      // show binds this exact guest and must not issue a second navigation.
      page = create(cmd)
      page.preparing = true
      page.view.webContents.setAudioMuted(true)
      navigate(page, url)
      page.handoff.change({ id: page.id, owner: page.owner, threadId: cmd.threadId, requestId: cmd.requestId,
        action: 'share', change: 'startFull', revision: page.revision })
      emit(page)
      return
    }
    if (cmd.action === 'hide' || cmd.action === 'close') {
      if (requested === cmd.id) { requested = undefined; serial++ }
      if (page) cmd.action === 'close' ? close(page) : hide(page, true)
      return
    }
    if (cmd.action === 'show') {
      if (typeof cmd.requestId !== 'string' || !cmd.requestId) throw new Error('缺少展示请求标识')
      const token = ++serial
      requested = cmd.id
      if (visible && visible !== page) hide(visible)
      contentBounds(cmd.bounds, host.getZoomFactor(), layoutSize())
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
      page.preparing = false
      unpark(page.owner, page)
      visible = page
      page.bounds = cmd.bounds
      mount(page)
      page.view.webContents.setAudioMuted(win.isMinimized())
      if (destination) navigate(page, destination)
      emit(page)
      return
    }
    if (!page || (visible !== page && !(runtime.detached(page) && (cmd.action === 'assist' || cmd.action === 'share')))) throw new Error('请先切回这个网页')
    const wc = page.view.webContents
    if (cmd.action === 'share' || cmd.action === 'assist') {
      const current = () => pages.get(cmd.id) === page && foreground(page) && !wc.isDestroyed() &&
        page.ready && !page.error && !wc.isCrashed() && !wc.isLoadingMainFrame() &&
        page.requestId === cmd.requestId && page.revision === cmd.revision
      if (cmd.action === 'share') {
        if (!current() && !['stop', 'takeOver', 'pause', 'interrupt'].includes(cmd.change)) throw new Error('页面已变化，请重新读取当前页面。')
        if (['allowFull', 'startFull'].includes(cmd.change) && page.target.kind === 'file') throw new Error('仅网页及 HTML 支持点击。')
        const locked = runtime.locked(page)
        page.handoff.change(cmd)
        if (locked && (!runtime.locked(page) || cmd.change === 'interrupt')) {
          runtime.unlock(page.owner)
          page.activity.set(false)
          releasePaint(page)
        }
        if (runtime.detached(page) && !runtime.locked(page)) unpark(page.owner)
        if (cmd.change === 'interrupt') {
          releasePaint(page)
          page.activity.set(false)
        }
        emit(page)
        if (cmd.change === 'resume') return page.handoff.state?.viewId
        return
      }
      const native = page
      const { handoff, actions } = native
      try {
        const needsFocus = native.target.kind === 'file' || cmd.operation === 'select'
        if (needsFocus && !win.isFocused()) throw new Error('请将 CATIMATION 窗口切到前台，再重新读取网页。')
        return await handoff.run(cmd, () => current() && (!needsFocus || win.isFocused()), async active => {
          if (runtime.detached(native) && !runtime.locked(native)) throw new Error('后台操作已结束')
          if (cmd.operation === 'lock' || cmd.operation === 'unlock') {
            if (cmd.operation === 'lock') runtime.renew(native)
            else {
              runtime.unlock(native.owner, cmd.threadId)
              releasePaint(native)
            }
            native.activity.set(false)
            return { locked: runtime.locked(native) }
          }
          const acquire = cmd.autoLock === true && !runtime.locked(native) && handoff.activeThread === cmd.threadId &&
            ['snapshot', 'click', 'fill', 'up', 'down', 'left', 'right', 'back'].includes(cmd.operation)
          if (acquire || runtime.locked(native)) runtime.renew(native)
          if (acquire) emit(native)
          const receipt = acquire ? { locked: true, acquiredLock: true } : {}
          await syncGuest(native, active)
          if (!active() || !isVisible(native)) throw new Error('页面已切换，操作已取消。')
          native.activity.set(!runtime.locked(native) && cmd.operation !== 'select' && cmd.operation !== 'back' && !native.local)
          if (cmd.operation === 'back') {
            if (native.local || !active()) throw new Error('当前页无法返回。')
            actions.invalidate()
            const opener = native.openerId && pages.get(native.openerId)
            if (opener && opener.owner === native.owner) return Promise.resolve({ returnToOpener: true })
            if (!wc.navigationHistory.canGoBack()) throw new Error('没有可返回的网页。')
            wc.navigationHistory.goBack()
            return Promise.resolve({ status: 'navigated' as const, navigation: 'sameTab' as const })
          }
          if (cmd.operation === 'screenshot' || cmd.operation === 'snapshot') {
            const controls = cmd.operation === 'snapshot' ? await actions.snapshot(cmd.viewId, active) : {}
            if (cmd.operation === 'snapshot' && !cmd.screenshot) return { ...controls, ...receipt }
            const fullPage = cmd.operation === 'screenshot' && cmd.fullPage === true
            const screenshotJpeg = !native.local && active()
              ? await Promise.race([visualCheck(wc, active, fullPage).catch(() => undefined), wait(fullPage ? 9000 : 3000, undefined)])
              : undefined
            return screenshotJpeg ? { ...controls, ...receipt, screenshotJpeg } : { ...controls, ...receipt, screenshotUnavailable: true }
          }
          if (cmd.operation === 'click' || cmd.operation === 'fill') {
            return actions.click(cmd, active, target => handoff.previewClick(target, () => emit(native)),
              runtime.locked(native) && visible === native ? surface : undefined)
          }
          if (cmd.operation === 'select') {
            actions.invalidate()
            return freezeSelection(native, active)
          }
          if (cmd.operation !== 'read') actions.invalidate()
          const result = await sharedViewport(wc, cmd.operation)
          if (result.moved && active() && visible === native && cmd.operation !== 'read') {
            if (runtime.locked(native)) surface?.scroll(cmd.operation)
            else native.activity.scroll(cmd.operation)
          }
          return { ...result, ...receipt }
        })
      } finally {
        if (handoff.state?.control !== 'active') runtime.unlock(native.owner, cmd.threadId)
        if (runtime.detached(native) && !runtime.locked(native)) unpark(native.owner)
        emit(page)
      }
    }
    if (cmd.action === 'capture') page.activity.set(false)
    const grant = page.handoff.state
    const collaborate = cmd.action === 'capture' && grant?.access === 'full' && grant.control === 'active' &&
      cmd.viewId === grant.viewId && page.revision === cmd.revision && page.requestId === cmd.requestId
    if (cmd.action === 'capture' && grant) {
      runtime.unlock(page.owner)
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
    surface?.close()
    surface = undefined
    for (const p of pages.values()) close(p)
    releaseBacking()
  }
  const updateVisibility = () => {
    const page = visible
    if (!page) return
    if (foreground(page)) {
      const wc = page.view.webContents
      wc.setAudioMuted(win.isMinimized())
      if (page.target.kind !== 'file' && !win.isFocused() && page.handoff.state?.control === 'active' &&
        (page.activity.isActive() || page.handoff.state.clicking)) wc.setBackgroundThrottling(false)
      try { mount(page) } catch { /* React will remeasure after the resize. */ }
    } else {
      page.handoff.interrupt()
      page.actions.invalidate()
    }
    emit(page)
  }
  win.on('focus', updateVisibility)
  win.on('unmaximize', updateVisibility)
  win.on('maximize', updateVisibility)
  win.on('blur', updateVisibility)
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

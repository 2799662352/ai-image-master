import { WebContentsView, type BrowserWindow } from 'electron'
import { BrowserActivity } from './browserActivity'
import { sameBounds } from './visibleGuest'

// A sibling of the guest. Navigating even across origins leaves the animation,
// stop button and pointer in the same document. The native layer intercepts
// user input only during exclusive control. Agent events target the guest.
export class LockSurface {
  private readonly view = new WebContentsView({ webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
    partition: 'cat-browser-ui', backgroundThrottling: false,
  } })
  private readonly activity: BrowserActivity
  private ready = false
  private pending?: () => void

  constructor(private host: BrowserWindow, readonly owner: string, takeOver: () => void) {
    const wc = this.view.webContents
    this.view.setBackgroundColor('#00000000')
    this.activity = new BrowserActivity(wc, takeOver)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', event => event.preventDefault())
    wc.on('before-mouse-event', (event, mouse) => {
      if (mouse.type === 'mouseWheel') event.preventDefault()
    })
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        takeOver()
      }
    })
    const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>CATIMATION Browser Control</title><style>html,body{overflow:hidden;overscroll-behavior:none;touch-action:none}</style><body></body>`
    void wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).then(() => {
      this.ready = true
      if (!wc.isDestroyed() && !host.isDestroyed() && host.contentView.children.includes(this.view)) {
        this.activity.set(true)
        this.pending?.()
      }
      this.pending = undefined
    }).catch(() => { if (!wc.isDestroyed()) takeOver() })
    wc.on('render-process-gone', () => takeOver())
  }

  attach(guest: WebContentsView) {
    const root = this.host.contentView
    const bounds = guest.getBounds()
    if (!sameBounds(this.view.getBounds(), bounds)) this.view.setBounds(bounds)
    if (root.children.at(-1) !== this.view) root.addChildView(this.view)
    if (this.ready) this.activity.set(true)
  }

  detach() {
    this.pending = undefined
    if (!this.host.isDestroyed() && this.host.contentView.children.includes(this.view)) {
      this.host.contentView.removeChildView(this.view)
    }
  }

  move(point: { x: number; y: number }, zoom: number, label: string) {
    if (!this.ready) {
      this.pending = () => this.move(point, zoom, label)
      return
    }
    if (this.view.webContents.isDestroyed()) return
    const scale = zoom / this.view.webContents.getZoomFactor()
    this.activity.move(point.x * scale, point.y * scale, label)
  }

  scroll(direction: string) {
    if (this.ready) this.activity.scroll(direction)
    else this.pending = () => this.activity.scroll(direction)
  }

  press() {
    this.pending = undefined
    this.activity.press()
  }

  close() {
    this.detach()
    const wc = this.view.webContents
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false })
  }
}

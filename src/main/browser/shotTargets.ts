import type { WebContents } from 'electron'
import type { HitArea, ShotRef, TargetMap } from '../../shared/agentBrowser'

/** Standalone function, run only inside an isolated world on cat-preview HTML.
 * Deliberately no text content, input values, selectors supplied by the page,
 * arbitrary metadata or HTML crosses the boundary. Positions are viewport fractions.
 */
export function inspectProposal(locate?: ShotRef): TargetMap {
  const areas: HitArea[] = []
  const refs: ShotRef[] = []
  const width = window.innerWidth
  const height = window.innerHeight
  const selector = '[data-shot-id]'
  const elements = document.querySelectorAll('[data-shot-field], h1, h2, h3, h4, p, figcaption, img, video, [data-shot-id]')
  const clipped = elements.length > 1200
  if (clipped || !width || !height) return { areas, refs, clipped }
  const clean = (s: string | null) => s && /^[a-zA-Z0-9_-]{1,48}$/.test(s) ? s : undefined
  const fieldOf = (el: Element): ShotRef['field'] | undefined => {
    const field = el.getAttribute('data-shot-field')
    if (field !== null) {
      if (field === 'title' || field === 'description' || field === 'image' || field === 'caption') return field
      return
    }
    if (/^H[1-4]$/.test(el.tagName)) return 'title'
    if (el.tagName === 'P') return 'description'
    if (el.tagName === 'FIGCAPTION') return 'caption'
    if (el.tagName === 'IMG' || el.tagName === 'VIDEO') return 'image'
    if (el.matches(selector)) return 'shot'
  }
  const shotCounts = new Map<string, number>()
  const fieldCounts = new Map<string, number>()
  const list: { el: Element; field: ShotRef['field']; shot?: string; version?: string }[] = []
  for (const el of Array.from(elements)) {
    const container = el.closest(selector)
    const shot = clean(container?.getAttribute('data-shot-id') ?? null)
    if (shot && el === container) shotCounts.set(shot, (shotCounts.get(shot) ?? 0) + 1)
    const field = fieldOf(el)
    if (!field || el.matches('input,textarea,select,iframe,canvas,[contenteditable]') ||
      el.closest('[hidden],[aria-hidden=true],form,[contenteditable]')) continue
    // A declared wrapper owns the field, including its image or heading.
    const parent = el.parentElement?.closest('[data-shot-field]')
    if (parent && parent.closest(selector) === container && !el.hasAttribute('data-shot-field')) continue
    if (shot) {
      const key = shot + '/' + field
      fieldCounts.set(key, (fieldCounts.get(key) ?? 0) + 1)
    }
    const version = clean(container?.getAttribute('data-shot-version') ?? null)
    list.push({ el, field, shot, version })
  }
  for (const { el, field, shot, version } of list) {
    const unique = shot && shotCounts.get(shot) === 1 && fieldCounts.get(shot + '/' + field) === 1
    const ref = unique ? { shot, field, ...(version ? { version } : {}) } : undefined
    const style = getComputedStyle(el)
    if (style.visibility !== 'visible' || style.opacity === '0' || style.display === 'none') continue
    if (!el.getClientRects().length || (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) continue
    if (ref && !locate) refs.push(ref)
    if (locate) {
      if (ref && ref.shot === locate.shot && ref.field === locate.field && ref.version === locate.version) {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        if (typeof el.animate === 'function') {
          const outline = '3px solid rgb(14,165,233)'
          el.animate([{ outline, outlineOffset: '2px' }, { outline, outlineOffset: '2px' }], { duration: 1800 })
        }
        refs.push(ref)
        break
      }
      continue
    }
    const b = el.getBoundingClientRect()
    const l = Math.max(0, b.left), t = Math.max(0, b.top)
    const w = Math.min(width, b.right) - l, h = Math.min(height, b.bottom) - t
    if (w < 5 || h < 5 || (w * h > width * height * 0.85 && field === 'shot')) continue
    const top = document.elementFromPoint(l + w / 2, t + h / 2)
    if (!top || !el.contains(top) || top.closest('iframe,canvas,form,input,textarea,select,[contenteditable]')) continue
    areas.push({ field, ref, ambiguous: !!shot && !ref, x: l / width, y: t / height, width: w / width, height: h / height })
  }
  return { areas, refs, clipped }
}

export async function proposalMap(wc: WebContents, locate?: ShotRef): Promise<TargetMap | undefined> {
  if (wc.isDestroyed() || !wc.getURL().startsWith('cat-preview://document/')) return
  try {
    const argument = locate ? JSON.stringify({ shot: locate.shot, field: locate.field, version: locate.version }) : ''
    const result: TargetMap = await wc.executeJavaScriptInIsolatedWorld(1042, [
      { code: '(' + inspectProposal.toString() + ')(' + argument + ')' },
    ])
    if (Array.isArray(result?.areas) && Array.isArray(result?.refs)) return result
  } catch { /* a navigating/destroyed view can always fall back to a plain capture */ }
}

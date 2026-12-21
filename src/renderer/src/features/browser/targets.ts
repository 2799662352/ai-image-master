import type { HitArea, ShotRef } from '../../../../shared/agentBrowser'
import type { Point, Selection } from './selectionImage'

const labels: Record<ShotRef['field'], string> = {
  title: '标题', caption: '图注', description: '说明', image: '画面', shot: '整镜',
}

export function targetName(t: HitArea) {
  if (t.element) return '<' + t.element.tag + '>' + (t.element.name ? ' · ' + t.element.name : '')
  if (!t.ref) return labels[t.field] + (t.ambiguous ? ' · 编号重复，仅用截图' : '')
  return '镜头 ' + t.ref.shot + ' · ' + labels[t.field] + (t.ref.version ? ' · ' + t.ref.version : '')
}

export function elementSummary(t: HitArea) {
  if (!t.element) return ''
  const { path, position: { x, y, width, height }, html } = t.element
  return ['DOM Path: ' + path, 'Position: top=' + y + 'px, left=' + x + 'px, width=' + width + 'px, height=' + height + 'px',
    'HTML Element: ' + html].join('\n')
}

export function hitTarget(areas: HitArea[], point: Point) {
  let best: HitArea | undefined
  for (const t of areas) {
    if (point.x < t.x || point.x > t.x + t.width || point.y < t.y || point.y > t.y + t.height) continue
    if (!best || t.width * t.height < best.width * best.height) best = t
  }
  return best
}

export function sameRef(a: ShotRef, b: ShotRef) {
  return a.shot === b.shot && a.field === b.field
}

export function targetSelection(target: HitArea): Selection {
  return {
    id: crypto.randomUUID(), comment: '', target,
    a: { x: target.x, y: target.y },
    b: { x: target.x + target.width, y: target.y + target.height },
  }
}

export function resolveRef(ref: ShotRef, refs?: ShotRef[]) {
  if (!refs) return 'unknown'
  const matches = refs.filter(candidate => sameRef(ref, candidate))
  if (matches.length !== 1) return 'missing'
  return ref.version === matches[0].version ? 'matched' : 'changed'
}

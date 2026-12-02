// 输出封装(mov)在卡片规格里的整条链:normalize → pick / equals → 看板 IR → 工程文件。
//
// 规则只有一条:**只记非缺省的 mov**。mp4 = 不带字段 = 缺省,这样「显式选了 mp4」与「没选」不会被当成两种规格,
// 也不会让旧版本读到一个它不认识的字段。

import { beforeEach, describe, expect, it } from 'vitest'
import type { VideoWorkbenchBoard, VideoWorkbenchProject } from '../../../../../types/videoWorkbench'
import { buildCard, normalizeSpec, pickSpec, specEquals } from '../cardSpec'
import { buildProjectFile, parseProjectFile, planImport } from '../projectFile'
import { ACTIVE_BOARD_KEY, resetWorkbenchStoreForTest, useVideoWorkbenchStore } from '../store'
import { resetWorkbenchDbForTest } from '../WorkbenchDb'

const S = () => useVideoWorkbenchStore.getState()

const MODEL = 'dreamina-seedance-2-5' as const

beforeEach(() => {
  localStorage.removeItem(ACTIVE_BOARD_KEY)
  resetWorkbenchStoreForTest()
  resetWorkbenchDbForTest()
  delete (window as any).electronAPI
})

describe('normalizeSpec / pickSpec / specEquals', () => {
  // 🧬 变异点:去掉 coerceVideoOutputFormat 的收窄(任何字符串都记),脏值那几条必红。
  it('只留 mov;mp4 / 缺省 / null / 脏值都是「没有这个字段」', () => {
    expect(normalizeSpec({ prompt: 'x', model: MODEL, outputFormat: 'mov' }).outputFormat).toBe('mov')
    for (const outputFormat of ['mp4', undefined, null, '', 'avi', 1, {}] as const) {
      const spec = normalizeSpec({ prompt: 'x', model: MODEL, outputFormat: outputFormat as never })
      expect(spec, String(outputFormat)).not.toHaveProperty('outputFormat')
    }
    // 大小写 / 首尾空白宽容(与其它 coerce 一致),收成规范的 mov
    expect(normalizeSpec({ prompt: 'x', model: MODEL, outputFormat: ' MOV ' as never }).outputFormat).toBe('mov')
  })

  it('pickSpec 带上 mov、不带 mp4;specEquals 把 mov 与缺省当成不同的规格', () => {
    const mov = normalizeSpec({ prompt: 'x', model: MODEL, outputFormat: 'mov' })
    const mp4 = normalizeSpec({ prompt: 'x', model: MODEL, outputFormat: 'mp4' })
    const none = normalizeSpec({ prompt: 'x', model: MODEL })
    expect(pickSpec(mov).outputFormat).toBe('mov')
    expect(pickSpec(mp4)).not.toHaveProperty('outputFormat')
    expect(specEquals(mov, none)).toBe(false)
    expect(specEquals(mp4, none)).toBe(true)
    expect(specEquals(mov, normalizeSpec({ prompt: 'x', model: MODEL, outputFormat: 'mov' }))).toBe(true)
  })

  it('buildCard 沿用规格里的 mov', () => {
    expect(buildCard({ prompt: 'x', model: MODEL, outputFormat: 'mov' }, 0, 'b1').outputFormat).toBe('mov')
    expect(buildCard({ prompt: 'x', model: MODEL }, 0, 'b1')).not.toHaveProperty('outputFormat')
  })
})

describe('看板 IR(agent 读写)', () => {
  it('exportIR 带 mov、不带 mp4', () => {
    S().addCards([
      { prompt: 'A', model: MODEL, outputFormat: 'mov' },
      { prompt: 'B', model: MODEL },
    ])
    const [a, b] = S().exportIR().boards[0].cards
    expect(a.outputFormat).toBe('mov')
    expect(b).not.toHaveProperty('outputFormat')
  })

  // 🧬 变异点:`irCardToInput` 不传 outputFormat(或把 IR_CARD_CONTENT_KEYS 里的 'outputFormat' 去掉),这条必红。
  it('applyIR:agent 把 mp4 改成 mov、再改回 —— 都落进卡片;声明式:没写 = 清掉', async () => {
    const [id] = S().addCards([{ prompt: 'A', model: MODEL }])
    const toMov = await S().applyIR({
      ...S().exportIR(),
      boards: [{ ...S().exportIR().boards[0], cards: S().exportIR().boards[0].cards.map((c) => ({ ...c, outputFormat: 'mov' as const })) }],
    })
    expect(toMov.ok).toBe(true)
    expect(S().cards.find((c) => c.id === id)!.outputFormat).toBe('mov')

    const ir = S().exportIR()
    const back = await S().applyIR({
      ...ir,
      boards: [{ ...ir.boards[0], cards: ir.boards[0].cards.map(({ outputFormat: _drop, ...rest }) => rest) }],
    })
    expect(back.ok).toBe(true)
    expect(S().cards.find((c) => c.id === id)!.outputFormat).toBeUndefined()
  })
})

describe('工程文件 *.catwb.json 往返', () => {
  const project: VideoWorkbenchProject = { id: 'p1', name: '剧', order: 0, createdAt: 1, updatedAt: 2 }
  const boards: VideoWorkbenchBoard[] = [{ id: 'b1', projectId: 'p1', name: '一段', order: 0, createdAt: 1 }]
  const app = { name: 'CATIMATION-Cyberpunk Master', version: '4.9.49' }

  function roundTrip(cards: ReturnType<typeof buildCard>[]) {
    const built = buildProjectFile({ project, boards, cards, app, now: Date.UTC(2026, 11, 2), resolve: () => null })
    expect(built.ok).toBe(true)
    if (!built.ok) throw new Error('build failed')
    const parsed = parseProjectFile(JSON.stringify(built.file))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('parse failed')
    return { file: built.file, plan: planImport(parsed.file) }
  }

  // 🧬 变异点:buildProjectFile / parseCard / planImport 三处任何一处漏掉 outputFormat,这条必红。
  it('mov 往返不丢;mp4(缺省)的卡文件里一个字都没有', () => {
    const { file, plan } = roundTrip([
      buildCard({ prompt: 'A', model: MODEL, outputFormat: 'mov' }, 0, 'b1'),
      buildCard({ prompt: 'B', model: MODEL }, 1, 'b1'),
    ])
    const [a, b] = file.boards[0].cards
    expect(a.outputFormat).toBe('mov')
    expect(b).not.toHaveProperty('outputFormat')
    const [pa, pb] = plan.boards[0].cards
    expect(pa.input.outputFormat).toBe('mov')
    expect(pb.input).not.toHaveProperty('outputFormat')
  })

  it('脏值(手改过的文件)被丢掉,不会原样带进卡片', () => {
    const built = buildProjectFile({
      project,
      boards,
      cards: [buildCard({ prompt: 'A', model: MODEL }, 0, 'b1')],
      app,
      now: Date.UTC(2026, 11, 2),
      resolve: () => null,
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const tampered = JSON.parse(JSON.stringify(built.file))
    tampered.boards[0].cards[0].outputFormat = 'avi'
    const parsed = parseProjectFile(JSON.stringify(tampered))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.boards[0].cards[0]).not.toHaveProperty('outputFormat')
  })
})

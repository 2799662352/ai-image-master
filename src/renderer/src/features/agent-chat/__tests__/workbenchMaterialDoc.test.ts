import { describe, it, expect } from 'vitest'
import {
  buildWorkbenchMaterialDoc,
  workbenchMaterialDocName,
} from '../workbenchMaterialDoc'
import type { WorkbenchMaterialDragItem } from '../../file-explorer/dragHelpers'

function makeItem(patch: Partial<WorkbenchMaterialDragItem> = {}): WorkbenchMaterialDragItem {
  return {
    cardId: 'card-0123456789',
    cardNumber: 1,
    projectId: 'proj-cyber',
    projectName: '未命名剧 25',
    boardId: 'board-seg-1',
    boardName: '分段 1',
    kind: 'image',
    slotLabel: '参考图',
    index1: 2,
    totalCount: 5,
    name: '赛博雨巷角色.png',
    src: 'D:\\assets\\赛博雨巷角色.png',
    localPath: 'D:\\assets\\赛博雨巷角色.png',
    uploadedUrl: 'https://assets.catimation.com/image-history/2026/12/10/role.png',
    cardStatus: 'succeeded',
    cardPromptHead: '00:11.0-00:15.0（4.0秒 | 与重甲骑士角力）',
    ...patch,
  }
}

describe('workbenchMaterialDoc', () => {
  it('formats a compact, safe attachment filename with card prefix, kind, and 1-based index', () => {
    expect(workbenchMaterialDocName(makeItem())).toBe('workbench-ref-card-012-image2.md')
    expect(workbenchMaterialDocName(makeItem({ cardId: 'a/b\n`c', kind: 'video', index1: 3 }))).toBe(
      'workbench-ref-a_b__c-video3.md',
    )
  })

  it('includes full origin hierarchy, slot token, source paths/URLs, and tool hint', () => {
    const doc = buildWorkbenchMaterialDoc(makeItem())

    expect(doc).toContain('# 视频工作台参考素材索引')
    expect(doc).toContain('未命名剧 25 (`proj-cyber`)')
    expect(doc).toContain('分段 1 (`board-seg-1`)')
    expect(doc).toContain('#01 · `card-0123456789`（状态:succeeded）')
    expect(doc).toContain('所在槽位:参考图')
    expect(doc).toContain('第 2 / 5 个（卡片内引用标记 @Image2）')
    expect(doc).toContain('素材名称:赛博雨巷角色.png')
    expect(doc).toContain('本地路径:`D:\\assets\\赛博雨巷角色.png`')
    expect(doc).toContain('云端原图地址:https://assets.catimation.com/image-history/2026/12/10/role.png')
    expect(doc).toContain('video_workbench_export({ cardIds: ["card-0123456789"] })')
  })

  it('records portrait library assetId and strips COS thumbnail query from cloud URL', () => {
    const doc = buildWorkbenchMaterialDoc(
      makeItem({
        localPath: undefined,
        uploadedUrl: undefined,
        src: 'asset://asset-hero-99',
        resolvedSourceUrl:
          'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/hero.png?imageMogr2/thumbnail/512x512%3E',
      }),
    )

    expect(doc).toContain('人像库资产 id:`asset-hero-99`')
    expect(doc).toContain(
      '云端原图地址:https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/hero.png',
    )
    expect(doc).not.toContain('imageMogr2')
  })

  it('never leaks data: base64 bytes into the index markdown', () => {
    const doc = buildWorkbenchMaterialDoc(
      makeItem({
        localPath: undefined,
        uploadedUrl: undefined,
        resolvedSourceUrl: undefined,
        previewUrl: undefined,
        src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      }),
    )

    expect(doc).not.toContain('data:image')
    expect(doc).not.toContain('iVBORw0KGgo')
    expect(doc).toContain('内联图片数据')
  })

  it('sanitizes untrusted newlines and backticks from DataTransfer fields', () => {
    const doc = buildWorkbenchMaterialDoc(
      makeItem({
        cardId: 'card\n# injected`id',
        projectName: '剧名\n## 伪造标题',
        name: '图\r\n伪造.png',
      }),
    )

    expect(doc).not.toContain('\n# injected')
    expect(doc).not.toContain('\n## 伪造标题')
    expect(doc).not.toContain('图\r\n伪造.png')
  })
})

import { describe, expect, it } from 'vitest'

import {
  SEEDANCE_MODEL_CAPABILITIES,
  VIDEO_MODEL_CHANNELS,
  WORKBENCH_VIDEO_MODEL_ALIASES,
  capabilitiesFor,
  coerceVideoOutputFormat,
  draftFinalResolutionsFor,
  seedanceDraftBillingAllowed,
  supportsSeedanceDraft,
  validateSeedanceRequest,
  videoModelChannelLabel,
  type VideoModelAlias,
} from '../../../../types/seedance'

/**
 * 能力表是「9/3/3」「4-15」这类硬编码的唯一去处 —— 它们此前散在 videoTools /
 * videoWorkbenchTools / modes / cardSpec 至少五处,加一个模型就要改五处。
 *
 * 数字全部出自 vvdance 开发文档(版本 2026-08-08)第 2.2.1 / 2.3 / 4.9 节。
 */
describe('SEEDANCE_MODEL_CAPABILITIES', () => {
  it('2.5 放宽到 30 秒、30/10/10 素材,并支持 edit/extend', () => {
    const caps = capabilitiesFor('2.5')
    expect(caps.duration).toEqual({ min: 4, max: 30 })
    expect(caps.maxImages).toBe(30)
    expect(caps.maxVideos).toBe(10)
    expect(caps.maxAudios).toBe(10)
    expect(caps.maxMaterialsTotal).toBe(50)
    expect(caps.taskModes).toEqual(['edit', 'extend'])
    expect(caps.audioOnlyReference).toBe(true)
  })

  it('2.5 不支持 4k —— 只有 2.0 标准档支持(文档 2.2.1)', () => {
    expect(capabilitiesFor('2.5').resolutions).toEqual(['480p', '720p'])
    expect(capabilitiesFor('2.0').resolutions).toContain('4k')
    expect(capabilitiesFor('2.0-fast').resolutions).not.toContain('4k')
    expect(capabilitiesFor('2.0-mini').resolutions).not.toContain('4k')
  })

  it('1080p 也只有 2.0 —— 收编 videoTools 原有的实战规则，不因建表而放宽', () => {
    expect(capabilitiesFor('2.0').resolutions).toContain('1080p')
    for (const alias of ['2.0-fast', '2.0-mini', '2.5'] as const) {
      expect(capabilitiesFor(alias).resolutions).not.toContain('1080p')
    }
  })

  it('擦除字幕只有 2.0 与 2.0-fast 支持(文档 2.4)', () => {
    expect(capabilitiesFor('2.0').subtitleErase).toBe(true)
    expect(capabilitiesFor('2.0-fast').subtitleErase).toBe(true)
    expect(capabilitiesFor('2.0-mini').subtitleErase).toBe(false)
    expect(capabilitiesFor('2.5').subtitleErase).toBe(false)
  })

  it('2.0 家族维持 4-15 与 9/3/3,不被 2.5 带偏', () => {
    for (const alias of ['2.0', '2.0-fast', '2.0-mini'] as const) {
      const caps = capabilitiesFor(alias)
      expect(caps.duration).toEqual({ min: 4, max: 15 })
      expect([caps.maxImages, caps.maxVideos, caps.maxAudios]).toEqual([9, 3, 3])
      expect(caps.taskModes).toEqual([])
    }
  })

  it.each([
    ['2.6', 30, 10, 10],
    ['2.6-flash', 10, 5, 5],
  ] as const)('%s 支持多模态和编辑，限制素材数量、时长与分辨率', (model, images, videos, audios) => {
    const caps = capabilitiesFor(model)
    expect(caps).toMatchObject({
      channel: 'volcengine', assetRefs: 'library', audioOnlyReference: true, webSearch: true,
      maxMaterialsTotal: images + videos + audios, taskModes: ['edit', 'extend'], draft: false,
      outputFormats: ['mp4', 'mov'], subtitleErase: false,
    })
    expect(validateSeedanceRequest(model, { duration: 30, images, videos, audios })).toEqual([])
    for (const bad of [{ images: images + 1 }, { videos: videos + 1 }, { audios: audios + 1 }, { duration: 3 }, { duration: 31 }]) {
      expect(validateSeedanceRequest(model, bad)).not.toEqual([])
    }
    expect(validateSeedanceRequest(model, { taskMode: 'edit', videos: 1, duration: -1 })).toEqual([])
    expect(validateSeedanceRequest(model, { taskMode: 'extend', duration: 4 })[0]).toContain('视频')
    for (const billing of ['platform', 'own-key'] as const) {
      const accepted = (resolution: string) => !validateSeedanceRequest(model, { billing, resolution }).length
      expect(['480p', '720p', '1080p', '2k', '4k'].filter(accepted)).toEqual(
        model === '2.6' ? ['720p', '1080p', '4k'] : ['720p', '1080p'],
      )
    }
  })

  it('每个别名都在表里(新增模型时漏填会在这里红)', () => {
    expect(Object.keys(SEEDANCE_MODEL_CAPABILITIES).sort()).toEqual([
      '2.0',
      '2.0-fast',
      '2.0-mini',
      '2.5',
      '2.5-flash',
      '2.6',
      '2.6-flash',
      'bd-happywan',
      'bd-happywan-prime',
      'bd-kling-3.0-turbo',
      'bd-kling-4.0',
      'bd-kling-4.0-flash',
      'bd-magi-2',
      'bd-minimax-h3',
      'bd-minimax-h3-max',
      'bd-seedance-2.0',
      'bd-seedance-2.0-fast',
      'bd-seedance-2.0-mini',
      'bd-seedance-2.5',
      'bd-seedance-2.5-flash',
      'bd-wan3.0-video',
      'bd-wan3.0-video-prime',
      'cn-seedance-2.0',
      'cn-seedance-2.0-fast',
      'cn-seedance-2.0-mini',
      'cn-seedance-2.5',
      'depth',
      'dreamina-seedance-2-0',
      'dreamina-seedance-2-0-fast',
      'dreamina-seedance-2-0-mini',
      'dreamina-seedance-2-5',
      'dreamina-seedance-2-5-flash',
      'happywan',
      'happywan-prime',
      'kling4',
      'kling4-omni',
      'kling45',
      'seed-audio-1.5',
      'wan3',
      'wan3-prime',
    ])
  })

  it('happywan 正式版能力:归阿里万相,无灰测标记,2–45s/-1,21:9+adaptive,50/10/10,无文档槽/seed', () => {
    const caps = capabilitiesFor('happywan')
    expect(caps.channel).toBe('wan')
    expect(caps.grayTest).toBeUndefined()
    expect(caps.duration).toEqual({ min: 2, max: 45 })
    expect(caps.smartDuration).toBe(true)
    expect(caps.ratios).toContain('adaptive')
    expect(caps.ratios).toContain('21:9')
    expect([caps.maxImages, caps.maxVideos, caps.maxAudios, caps.maxMaterialsTotal]).toEqual([50, 10, 10, 70])
    expect(caps.documentSlot).toBe(false)
    expect(caps.seedMax).toBe(0)
    expect(caps.webSearch).toBe(false)
    expect(caps.draft).toBe(false)
    expect(caps.modes).toEqual([
      'text2video',
      'first_frame',
      'first_last_frame',
      'multimodal_ref',
      'edit_video',
      'extend_video',
    ])
    expect(caps.taskModes).toEqual(['edit', 'extend'])
    expect(capabilitiesFor('happywan-prime').taskModes).toEqual(['edit', 'extend'])
    // HappyWan taskMode 校验：edit 需视频且时长 -1；extend 仅限视频（拒图/音频）
    expect(validateSeedanceRequest('happywan', { taskMode: 'edit', duration: -1, videos: 1, images: 1, audios: 1 })).toEqual([])
    expect(validateSeedanceRequest('happywan', { taskMode: 'edit', duration: 8, videos: 1 })[0]).toMatch(/-1/)
    expect(validateSeedanceRequest('happywan', { taskMode: 'edit', duration: -1, videos: 0 })[0]).toMatch(/视频/)
    expect(validateSeedanceRequest('happywan', { taskMode: 'extend', duration: 15, videos: 1 })).toEqual([])
    expect(validateSeedanceRequest('happywan', { taskMode: 'extend', duration: 15, videos: 1, images: 1 })[0]).toMatch(/仅支持参考视频/)
    expect(validateSeedanceRequest('happywan-prime', { taskMode: 'extend', duration: 15, videos: 1, audios: 1 })[0]).toMatch(/仅支持参考视频/)
    // wan3 / wan3-prime 仍不支持 edit / extend
    expect(validateSeedanceRequest('wan3', { taskMode: 'edit', duration: -1, videos: 1 })[0]).toMatch(/不支持 taskMode/)
    expect(validateSeedanceRequest('wan3-prime', { taskMode: 'extend', duration: 10, videos: 1 })[0]).toMatch(/不支持 taskMode/)
  })

  it('画幅按模型分:万相有 adaptive 没有 21:9,Seedance 反过来', () => {
    // 这两个数字曾经写死在 WorkbenchCard 的一个数组里,于是万相卡片上摆着一个
    // 提交必被拒的 21:9,却没有它官方的默认值 adaptive。
    const wan3 = capabilitiesFor('wan3').ratios
    expect(wan3).toContain('adaptive')
    expect(wan3).not.toContain('21:9')

    const seedance = capabilitiesFor('2.0').ratios
    expect(seedance).toContain('21:9')
    expect(seedance).not.toContain('adaptive')
  })

  it('seed 上限按模型分 —— 万相只到 2147483647', () => {
    // 官方写明 [0, 2147483647],比 Seedance 的 uint32 小一半。差这一位的后果是
    // 界面收下了用户填的大数,上游拒了。
    expect(capabilitiesFor('wan3').seedMax).toBe(2_147_483_647)
    expect(capabilitiesFor('2.0').seedMax).toBe(4_294_967_295)
  })

  it('每个模型都声明了 provider 与可用模式', () => {
    for (const alias of Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]) {
      const caps = capabilitiesFor(alias)
      expect(['vvdance', 'miau']).toContain(caps.provider)
      // 「源视频变换」型(深度捕捉)不是生成模型,没有工作台模式 —— 见下面它自己的 describe。
      if (caps.sourceVideoTransform) {
        expect(caps.modes).toEqual([])
        continue
      }
      expect(caps.modes.length).toBeGreaterThan(0)
      // 文生视频是视频模型的最低保证。音频渠道用自己的模式，不出文生视频。
      if (caps.channel === 'audio') continue
      expect(caps.modes).toContain('text2video')
    }
  })

  it('只有深度捕捉是「源视频变换」型,其余全是生成模型', () => {
    for (const alias of Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]) {
      expect(capabilitiesFor(alias).sourceVideoTransform).toBe(alias === 'depth')
    }
  })

  // 回归:第一版把 UI 模式 `edit_video/extend_video` 与上游参数 `taskModes` 当成
  // 了一回事,于是把 2.0 家族的这两个模式砍掉了。实际上它们 Seedance 全家都有 ——
  // 2.5 之前只是素材组合预设(edit 带图+视频+音频、extend 只带视频),发出去是一次
  // 普通生成,`taskModeForCard` 不会为它们派生 taskMode。
  it('Seedance 全家都有编辑/延长视频模式,taskMode 才是 2.5 独有', () => {
    for (const alias of ['2.0', '2.0-fast', '2.0-mini', '2.5'] as const) {
      const caps = capabilitiesFor(alias)
      expect(caps.modes).toContain('edit_video')
      expect(caps.modes).toContain('extend_video')
    }
    expect(capabilitiesFor('2.0').taskModes).toEqual([])
    expect(capabilitiesFor('2.5').taskModes).toEqual(['edit', 'extend'])
  })

  it('被模式白名单收窄的是万相 3.0 与可灵', () => {
    for (const alias of ['2.0', '2.0-fast', '2.0-mini', '2.5'] as const) {
      expect(capabilitiesFor(alias).modes).toHaveLength(7)
    }
    expect(capabilitiesFor('wan3').modes).toHaveLength(4)
    expect(capabilitiesFor('kling4').modes).toHaveLength(3)
    expect(capabilitiesFor('kling4-omni').modes).toHaveLength(4)
  })

  // 这几个字段取代了散在 WorkbenchCard / cardSpec 里的「provider === 'miau'」「ratios 含
  // adaptive」之类推断 —— 可灵也是 miau,但没有文档槽、没有联网搜索、默认比例是 16:9。
  it('联网搜索只有 Seedance;文档槽只有万相', () => {
    for (const alias of ['2.0', '2.0-fast', '2.0-mini', '2.5'] as const) {
      expect(capabilitiesFor(alias).webSearch).toBe(true)
    }
    for (const alias of ['wan3', 'wan3-prime', 'kling4', 'kling4-omni', 'depth'] as const) {
      expect(capabilitiesFor(alias).webSearch).toBe(false)
    }
    for (const alias of Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]) {
      expect(capabilitiesFor(alias).documentSlot).toBe(
        ['wan3', 'wan3-prime', 'bd-wan3.0-video', 'bd-wan3.0-video-prime'].includes(alias),
      )
    }
  })

  it('智能时长(-1)只有 Seedance 与万相收', () => {
    for (const alias of ['2.0', '2.0-fast', '2.0-mini', '2.5', 'wan3', 'wan3-prime'] as const) {
      expect(capabilitiesFor(alias).smartDuration).toBe(true)
    }
    expect(capabilitiesFor('kling4').smartDuration).toBe(false)
    expect(capabilitiesFor('kling4-omni').smartDuration).toBe(false)
  })
})

/**
 * 可灵 4.0(`kling-v4-vod`)/ 4.0 Omni(`kling-v4-omni-vod`)—— 腾讯云 VOD AIGC,经 Miau
 * 网关(渠道类型 76)。数字出自 new-api #183 / #184 与 sora-ui #294–#296。
 */
describe('可灵 4.0 能力', () => {
  it('走 miau,3–30 秒,四档分辨率,没有 480p', () => {
    for (const alias of ['kling4', 'kling4-omni'] as const) {
      const caps = capabilitiesFor(alias)
      expect(caps.provider).toBe('miau')
      expect(caps.duration).toEqual({ min: 3, max: 30 })
      expect(caps.resolutions).toEqual(['720p', '1080p', '2k', '4k'])
      expect(caps.ratios).toEqual(['16:9', '9:16', '1:1', '21:9', 'adaptive'])
      expect(caps.defaultRatio).toBe('16:9')
      expect(caps.seedMax).toBe(0)
      expect(caps.publicUrlMediaOnly).toBe(true)
    }
  })

  it('4.0 只有文生 / 首帧 / 首尾帧,没有任何参考素材;Omni 加全能参考', () => {
    const k4 = capabilitiesFor('kling4')
    expect(k4.modes).toEqual(['text2video', 'first_frame', 'first_last_frame'])
    expect([k4.maxImages, k4.maxVideos, k4.maxAudios]).toEqual([2, 0, 0])

    const omni = capabilitiesFor('kling4-omni')
    expect(omni.modes).toEqual(['text2video', 'first_frame', 'first_last_frame', 'multimodal_ref'])
    expect([omni.maxImages, omni.maxVideos, omni.maxAudios]).toEqual([10, 5, 0])
    expect(omni.maxMaterialsTotal).toBe(15)
  })

  it('时长 -1 被拦,并说清是「没有智能时长」', () => {
    const errors = validateSeedanceRequest('kling4', { duration: -1 })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/不支持智能时长/)
    expect(validateSeedanceRequest('kling4', { duration: 2 })[0]).toMatch(/3-30/)
    expect(validateSeedanceRequest('kling4', { duration: 31 })[0]).toMatch(/3-30/)
    expect(validateSeedanceRequest('kling4-omni', { duration: 3 })).toEqual([])
    expect(validateSeedanceRequest('kling4-omni', { duration: 30 })).toEqual([])
  })

  it('分辨率:2k / 4k 放行,480p 拦下', () => {
    expect(validateSeedanceRequest('kling4', { resolution: '2k' })).toEqual([])
    expect(validateSeedanceRequest('kling4', { resolution: '4k' })).toEqual([])
    expect(validateSeedanceRequest('kling4', { resolution: '480p' })[0]).toMatch(/480p/)
  })

  it('素材:4.0 不接参考视频 / 音频(说「不接受」,不说「最多 0 个」)', () => {
    const video = validateSeedanceRequest('kling4', { videos: 1 })
    expect(video).toHaveLength(1)
    expect(video[0]).toMatch(/不接受参考视频.*Omni/)
    expect(video[0]).not.toMatch(/最多 0/)
    expect(validateSeedanceRequest('kling4', { audios: 1 })[0]).toMatch(/不接受参考音频/)
    expect(validateSeedanceRequest('kling4', { images: 3 })[0]).toMatch(/2/)
    expect(validateSeedanceRequest('kling4', { images: 2 })).toEqual([])
  })

  it('素材:Omni 图 10 / 视频 5 / 合计 15,音频一律不接', () => {
    expect(validateSeedanceRequest('kling4-omni', { images: 10, videos: 5 })).toEqual([])
    expect(validateSeedanceRequest('kling4-omni', { images: 11 })[0]).toMatch(/10/)
    expect(validateSeedanceRequest('kling4-omni', { videos: 6 })[0]).toMatch(/5/)
    expect(validateSeedanceRequest('kling4-omni', { audios: 1 })[0]).toMatch(/不接受参考音频/)
  })

  it('不带 taskMode / 擦字幕:可灵没有这两样', () => {
    expect(validateSeedanceRequest('kling4', { taskMode: 'edit', videos: 1, duration: -1 })[0]).toMatch(
      /不支持 taskMode/,
    )
    expect(validateSeedanceRequest('kling4', { subtitleErase: true })[0]).toMatch(/不支持擦除字幕/)
  })

  it('分镜:只有可灵两个模型声明支持', () => {
    for (const alias of Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]) {
      expect(capabilitiesFor(alias).multiShot, alias).toBe(alias === 'kling4' || alias === 'kling4-omni')
    }
  })

  it('可灵 4.5 是文生 / 首尾帧 / 参考图,3–45 秒,480p 样片→1080p 正片(14 天,两钱包),画幅含 4:3/3:4', () => {
    const caps = capabilitiesFor('kling45')
    expect(caps.channel).toBe('kling')
    expect(caps.duration).toEqual({ min: 3, max: 45 })
    expect(caps.resolutions).toEqual(['480p', '1080p'])
    expect(caps.ratios).toEqual(['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'])
    expect(caps.ratios).not.toContain('adaptive')
    expect(caps.modes).toEqual(['text2video', 'first_frame', 'first_last_frame', 'reference_images'])
    expect([caps.maxImages, caps.maxVideos, caps.maxAudios]).toEqual([9, 0, 0])
    expect(caps.multiShot).toBe(false)
    expect(caps.draft).toBe(true)
    expect(caps.draftBillings).toEqual(['platform', 'own-key'])
    expect(draftFinalResolutionsFor('kling45')).toEqual(['1080p'])
    expect(caps.draftTtlDays).toBe(14)
    expect(caps.webSearch).toBe(false)
    expect(caps.smartDuration).toBe(false)
    expect(validateSeedanceRequest('kling45', { duration: 3, resolution: '480p' })).toEqual([])
    expect(validateSeedanceRequest('kling45', { duration: 45, resolution: '1080p' })).toEqual([])
    expect(validateSeedanceRequest('kling45', { duration: -1 })[0]).toMatch(/不支持智能时长/)
    expect(validateSeedanceRequest('kling45', { duration: 2 })[0]).toMatch(/3/)
    expect(validateSeedanceRequest('kling45', { duration: 46 })[0]).toMatch(/45/)
    expect(validateSeedanceRequest('kling45', { resolution: '720p' })[0]).toMatch(/720p/)
  })

  it('分镜校验:镜头时长之和必须等于总时长;对上了就放行', () => {
    const shots = [
      { prompt: '雨夜街头', duration: 2 },
      { prompt: '雨滴特写', duration: 3 },
    ]
    const multiShot = { type: 'customize' as const, shots }
    expect(validateSeedanceRequest('kling4', { duration: 5, multiShot })).toEqual([])
    expect(validateSeedanceRequest('kling4-omni', { duration: 8, multiShot })[0]).toMatch(/各镜头时长之和需等于视频总时长/)
  })

  it('智能分镜需要总提示词;自定义分镜不需要', () => {
    expect(validateSeedanceRequest('kling4', { duration: 5, multiShot: { type: 'intelligence' }, prompt: '  ' })[0]).toMatch(
      /智能分镜需要填写提示词/,
    )
    expect(validateSeedanceRequest('kling4', { duration: 5, multiShot: { type: 'intelligence' }, prompt: '雨夜' })).toEqual([])
    const customize = { type: 'customize' as const, shots: [{ prompt: '雨夜', duration: 5 }] }
    expect(validateSeedanceRequest('kling4', { duration: 5, multiShot: customize, prompt: '' })).toEqual([])
  })

  it('镜头数 / 描述长度上限:1–6 个镜头,每镜 ≤512 字', () => {
    const seven = { type: 'customize' as const, shots: Array.from({ length: 7 }, () => ({ prompt: 'a', duration: 1 })) }
    expect(validateSeedanceRequest('kling4', { duration: 7, multiShot: seven })).not.toEqual([])
    const long = { type: 'customize' as const, shots: [{ prompt: 'x'.repeat(513), duration: 5 }] }
    expect(validateSeedanceRequest('kling4', { duration: 5, multiShot: long })[0]).toMatch(/512/)
  })

  it('其它模型带分镜:明说不支持,而不是悄悄忽略', () => {
    const multiShot = { type: 'customize' as const, shots: [{ prompt: 'a', duration: 5 }] }
    expect(validateSeedanceRequest('2.0', { duration: 5, multiShot })[0]).toMatch(/不支持分镜/)
    expect(validateSeedanceRequest('wan3', { duration: 5, multiShot })[0]).toMatch(/不支持分镜/)
  })
})

describe('万相 3.0 能力', () => {
  it('多模态上限 10/5/5、时长 2-30、三档分辨率', () => {
    const caps = capabilitiesFor('wan3')
    expect([caps.maxImages, caps.maxVideos, caps.maxAudios]).toEqual([10, 5, 5])
    expect(caps.duration).toEqual({ min: 2, max: 30 })
    expect(caps.resolutions).toEqual(['480p', '720p', '1080p'])
  })

  it('走 miau,允许纯音频参考,没有擦字幕', () => {
    const caps = capabilitiesFor('wan3')
    expect(caps.provider).toBe('miau')
    expect(caps.audioOnlyReference).toBe(true)
    expect(caps.subtitleErase).toBe(false)
  })

  it('只开四种模式 —— 不含参考图与编辑/延长', () => {
    expect(capabilitiesFor('wan3').modes).toEqual([
      'text2video',
      'first_frame',
      'first_last_frame',
      'multimodal_ref',
    ])
  })

  it('时长接受 -1(智能时长)与 2 秒下限', () => {
    expect(validateSeedanceRequest('wan3', { duration: -1 })).toEqual([])
    expect(validateSeedanceRequest('wan3', { duration: 2 })).toEqual([])
    expect(validateSeedanceRequest('wan3', { duration: 1 })).not.toEqual([])
    expect(validateSeedanceRequest('wan3', { duration: 31 })).not.toEqual([])
  })

  it('分辨率按内部小写口径校验(大写转换留给上行组包)', () => {
    expect(validateSeedanceRequest('wan3', { resolution: '1080p' })).toEqual([])
    expect(validateSeedanceRequest('wan3', { resolution: '4k' })).not.toEqual([])
  })
})

/**
 * 深度捕捉(`depth`)—— 把一段视频变成灰度深度视频(近亮远暗)的**变体**,经 Miau 网关
 * 的腾讯云点播深度估计渠道(`rh-video-depth-<分辨率>`,三档产物一致),按次计费。
 *
 * 它和生成模型的本质区别:没有提示词、没有画幅/时长/seed,输入恰好一段源视频,输出时长随源。
 * 上游限制(必须公网 URL;时长 / 体积上限腾讯没公布)见 `depth/model.ts`。
 */
describe('深度捕捉 depth 能力', () => {
  it('走 miau、三档分辨率、画幅只有 adaptive', () => {
    const caps = capabilitiesFor('depth')
    expect(caps.provider).toBe('miau')
    expect(caps.resolutions).toEqual(['480p', '720p', '1080p'])
    expect(caps.ratios).toEqual(['adaptive'])
  })

  it('只收一段视频,不收图 / 音频,没有 edit / extend / 擦字幕', () => {
    const caps = capabilitiesFor('depth')
    expect([caps.maxImages, caps.maxVideos, caps.maxAudios]).toEqual([0, 1, 0])
    expect(caps.maxMaterialsTotal).toBe(1)
    expect(caps.taskModes).toEqual([])
    expect(caps.subtitleErase).toBe(false)
    expect(caps.audioOnlyReference).toBe(false)
  })

  it('没有工作台模式 —— 它是 agent / MCP 的变体,不进「生成视频」工作台', () => {
    expect(capabilitiesFor('depth').modes).toEqual([])
  })

  it('恰好一段源视频才放行', () => {
    expect(validateSeedanceRequest('depth', { resolution: '480p', videos: 1 })).toEqual([])
    expect(validateSeedanceRequest('depth', { resolution: '1080p', videos: 1 })).toEqual([])
    expect(validateSeedanceRequest('depth', { videos: 0 })[0]).toMatch(/一段源视频/)
    expect(validateSeedanceRequest('depth', { videos: 2 })[0]).toMatch(/一段源视频/)
    expect(validateSeedanceRequest('depth', {})[0]).toMatch(/一段源视频/)
  })

  it('带图 / 音频给出针对性的话,而不是「参考图最多 0 张」', () => {
    const imageErrors = validateSeedanceRequest('depth', { videos: 1, images: 1 })
    expect(imageErrors.join('；')).toMatch(/只接受一段源视频/)
    expect(imageErrors.join('；')).not.toMatch(/最多 0/)
    expect(validateSeedanceRequest('depth', { videos: 1, audios: 1 }).join('；')).toMatch(
      /只接受一段源视频/,
    )
  })

  it('时长不是它的参数:任何值都不拦(输出时长随源视频),分辨率照常校验', () => {
    expect(validateSeedanceRequest('depth', { videos: 1, duration: 5 })).toEqual([])
    expect(validateSeedanceRequest('depth', { videos: 1, duration: -1 })).toEqual([])
    expect(validateSeedanceRequest('depth', { videos: 1, resolution: '4k' })[0]).toMatch(/4k/)
  })

  it('不让别的模型沾上这条规则:2.0 不带视频照样放行', () => {
    expect(validateSeedanceRequest('2.0', { videos: 0 })).toEqual([])
    expect(validateSeedanceRequest('wan3', { videos: 0 })).toEqual([])
  })
})

/**
 * Roneyun-cn 渠道(`cn-seedance-*`)—— Seedance 的第二条线路,经 Miau 网关(2026-11-17)。
 *
 * 起点是用户的话:「这个渠道所有能力和我们自己的火山渠道一样」;素材这一件刻意不同:
 * 「不需要管人像库…只发公网 url」。网关(new-api #203)曾在预扣前拒掉样片与联网搜索
 * (2026-11-17 用真 key 对生产各发一次,都是 400),2026-11-18 起放开(#205 / #207 / #209),
 * 样片 / 联网这两项于是回到「与火山同名行一致」。所以这里钉的是**关系**而不是一组数字 ——
 * 「与火山同名模型逐字段相同,只差渠道 / 素材策略 / 只发公网链接三项」。以后火山那行改了而这行
 * 没跟上、或者有人顺手把这条渠道的某个字段改了,这里会点名是哪一个模型的哪一个字段。
 */
describe('Roneyun-cn 渠道(cn-seedance-*)', () => {
  const PAIRS = [
    ['cn-seedance-2.0', '2.0'],
    ['cn-seedance-2.0-fast', '2.0-fast'],
    ['cn-seedance-2.0-mini', '2.0-mini'],
    ['cn-seedance-2.5', '2.5'],
  ] as const

  /** 两条渠道之间**有意不同**的字段。 */
  const DIFFERING = ['channel', 'assetRefs', 'publicUrlMediaOnly'] as const
  const withoutDiffering = (caps: ReturnType<typeof capabilitiesFor>) => {
    const copy: Record<string, unknown> = { ...caps }
    for (const key of DIFFERING) delete copy[key]
    return copy
  }

  it('逐字段等于火山同名模型(含样片 / 联网),只差渠道 / 素材策略 / 只发公网链接三项', () => {
    for (const [cn, volc] of PAIRS) {
      expect(withoutDiffering(capabilitiesFor(cn)), `${cn} 应与 ${volc} 逐字段相同`).toEqual(
        withoutDiffering(capabilitiesFor(volc)),
      )
      const caps = capabilitiesFor(cn)
      expect([caps.channel, caps.assetRefs, caps.publicUrlMediaOnly], cn).toEqual(['roneyun-cn', 'public-url', true])
      expect(capabilitiesFor(volc).channel, volc).toBe('volcengine')
      expect(capabilitiesFor(volc).assetRefs, volc).toBe('library')
      expect(capabilitiesFor(volc).publicUrlMediaOnly, volc).toBe(false)
    }
  })

  /**
   * 🧬 变异点:把 `cn-seedance-2.0` / `-2.0-fast` / `-2.0-mini` 任一个的 `draft` 改成 true,或把
   * `cn-seedance-2.5` 的改回 false,这条必红。
   * 样片是 2.5 独有的:2.0-mini 带 draft 上游回 400「draft is not supported」(2026-11-18 实测),
   * 界面开着样片开关,用户点下去换来的是一个失败;反过来 cn-2.5 关掉样片就是把已修好的链路藏起来。
   */
  it('样片只有火山、Roneyun-cn、apihk、百度的 2.5 以及可灵 4.5 Preview 支持，不含 Flash', () => {
    const withDraft = (Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]).filter((alias) =>
      supportsSeedanceDraft(alias),
    )
    // apihk / 百度 / Roneyun / 火山 2.5 与可灵 4.5 Preview 开放样片；Flash / 2.0 三档与可灵 4.0 不开。
    expect(withDraft).toEqual(['2.5', 'cn-seedance-2.5', 'dreamina-seedance-2-5', 'kling45', 'bd-seedance-2.5'])
    expect(supportsSeedanceDraft('cn-seedance-2.0-mini')).toBe(false)
    expect(supportsSeedanceDraft('kling4')).toBe(false)
    expect(supportsSeedanceDraft(undefined)).toBe(false)
  })

  /**
   * 🧬 变异点:把任一 `cn-seedance-*` 的 `webSearch` 改回 false,这条必红。
   * 2026-11-18 起网关原样透传 `metadata.tools`;关着就是把一个能用的开关藏起来,
   * 而且卡片 / agent 的联网搜索默认值会被这行静默丢掉。
   */
  it('联网搜索:Roneyun-cn 四个模型都有(网关 2026-11-18 起放开 tools)', () => {
    for (const [cn] of PAIRS) expect(capabilitiesFor(cn).webSearch, cn).toBe(true)
  })

  it('素材策略:走人像库的只有火山方舟，Roneyun-cn、apihk 与百度换公网地址', () => {
    for (const alias of Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]) {
      const caps = capabilitiesFor(alias)
      const expected =
        caps.channel === 'volcengine'
          ? 'library'
          : caps.channel === 'roneyun-cn' || caps.channel === 'apihk' || caps.channel === 'baidu'
            ? 'public-url'
            : 'none'
      expect(caps.assetRefs, alias).toBe(expected)
    }
  })

  it('请求校验跟着能力表走:2.5 的 30 秒 / 30 图 / edit,2.0 的 15 秒 / 9 图 / 不认 taskMode', () => {
    expect(validateSeedanceRequest('cn-seedance-2.5', { duration: 30, images: 30, resolution: '720p' })).toEqual([])
    expect(validateSeedanceRequest('cn-seedance-2.5', { taskMode: 'edit', duration: -1, videos: 1 })).toEqual([])
    expect(validateSeedanceRequest('cn-seedance-2.5', { duration: 31 })[0]).toMatch(/4-30/)
    expect(validateSeedanceRequest('cn-seedance-2.0', { duration: 15, images: 9, resolution: '1080p' })).toEqual([])
    expect(validateSeedanceRequest('cn-seedance-2.0', { duration: 16 })[0]).toMatch(/4-15/)
    expect(validateSeedanceRequest('cn-seedance-2.0', { images: 10 })[0]).toMatch(/9/)
    expect(validateSeedanceRequest('cn-seedance-2.0', { taskMode: 'edit', duration: -1, videos: 1 })[0]).toMatch(
      /cn-seedance-2\.5/,
    )
    expect(validateSeedanceRequest('cn-seedance-2.0-fast', { resolution: '1080p' })[0]).toMatch(/1080p/)
  })

  it('cn-seedance-2.5 的 1080p / 4k 与火山 2.5 同规则:平台余额放行,自填 Key 拦下', () => {
    expect(validateSeedanceRequest('cn-seedance-2.5', { resolution: '1080p', billing: 'platform' })).toEqual([])
    expect(validateSeedanceRequest('cn-seedance-2.5', { resolution: '1080p', billing: 'own-key' })[0]).toMatch(/1080p/)
  })
})

/**
 * apihk 渠道(`dreamina-seedance-*`)—— Seedance 的第三条线路,经 Miau 网关的 doubao 任务插件(2026-12-01)。
 *
 * 用户要求:「模型名字和 api 官网保持不变」「apihk 为一级命名」「审核已经比较宽松」。所以这里钉三件事:
 *  1. 别名就是 apihk 官网上的名字,五个一个不多一个不少;
 *  2. 与同名火山行**逐字段相同**,只差 DIFFERING 里列的几项 —— 以后火山那行改了而这行没跟上,这里点名;
 *  3. 样片 / 联网搜索关着(没有证据 apihk 收),素材只发公网链接。
 */
describe('apihk 渠道(dreamina-seedance-*)', () => {
  const PAIRS = [
    ['dreamina-seedance-2-0', '2.0'],
    ['dreamina-seedance-2-0-fast', '2.0-fast'],
    ['dreamina-seedance-2-0-mini', '2.0-mini'],
    ['dreamina-seedance-2-5', '2.5'],
    ['dreamina-seedance-2-5-flash', '2.5-flash'],
  ] as const

  /**
   * 两条渠道之间**有意不同**的字段:渠道 / 素材策略 / 只发公网链接 / 样片 / 联网搜索 / 两张分辨率表
   * (apihk 的分辨率按插件能力表收窄、不分钱包,见下一条)。
   */
  const DIFFERING = [
    'channel',
    'assetRefs',
    'publicUrlMediaOnly',
    'draft',
    'webSearch',
    'resolutions',
    'platformResolutions',
    // 官方文档里 apihk 比别的渠道多出来的东西:画幅多 adaptive、2.5 的样片钱包 / 成片档位、
    // omni_reference_task_type、output_format(别的渠道的行里没有这几个键)。
    'ratios',
    'draftBillings',
    'draftFinalResolutions',
    'omniTaskType',
    'outputFormats',
  ] as const
  const withoutDiffering = (caps: ReturnType<typeof capabilitiesFor>) => {
    const copy: Record<string, unknown> = { ...caps }
    for (const key of DIFFERING) delete copy[key]
    return copy
  }

  it('别名就是 apihk 官网上的名字:五个,一个不多一个不少', () => {
    const apihk = (Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]).filter(
      (alias) => capabilitiesFor(alias).channel === 'apihk',
    )
    expect(apihk.sort()).toEqual(PAIRS.map(([name]) => name).sort())
    // 名字里不能混进别的写法(2.0 / cn- / 大写),用户要的是「和官网一字不差」。
    for (const alias of apihk) expect(alias, alias).toMatch(/^dreamina-seedance-2-[05](-fast|-mini|-flash)?$/)
  })

  it('逐字段等于火山同名模型,只差渠道 / 素材策略 / 样片 / 联网 / 分辨率表', () => {
    for (const [name, volc] of PAIRS) {
      expect(withoutDiffering(capabilitiesFor(name)), `${name} 应与 ${volc} 逐字段相同`).toEqual(
        withoutDiffering(capabilitiesFor(volc)),
      )
      const caps = capabilitiesFor(name)
      expect([caps.channel, caps.assetRefs, caps.publicUrlMediaOnly], name).toEqual(['apihk', 'public-url', true])
    }
  })

  /**
   * 🧬 变异点:把任一行的 `resolutions` 改动一项、或给 2.5 加回 `platformResolutions`,这条必红。
   * 分辨率来自网关插件的能力表(2.0 到 4k、2.5 到 1080p、Fast / Mini / Flash 只到 720p);
   * apihk 不分钱包,所以平台余额与自填 Key 看到同一套(火山 2.5 才有「平台额外多开 1080p / 4k」)。
   */
  it('分辨率:按插件能力表,两个钱包同一套', () => {
    expect(capabilitiesFor('dreamina-seedance-2-0').resolutions).toEqual(['480p', '720p', '1080p', '4k'])
    expect(capabilitiesFor('dreamina-seedance-2-0-fast').resolutions).toEqual(['480p', '720p'])
    expect(capabilitiesFor('dreamina-seedance-2-0-mini').resolutions).toEqual(['480p', '720p'])
    expect(capabilitiesFor('dreamina-seedance-2-5').resolutions).toEqual(['480p', '720p', '1080p'])
    expect(capabilitiesFor('dreamina-seedance-2-5-flash').resolutions).toEqual(['480p', '720p'])
    for (const [name] of PAIRS) expect(capabilitiesFor(name).platformResolutions, name).toBeUndefined()
  })

  // 🧬 变异点:把 2.5 一行的 `draft` 改回 false,或给别的四行开 true,这条必红。
  it('联网搜索都不开;样片只有 2.5 一行开(文档:样片「仅适用于 Seedance 2.5」),其余四个没有', () => {
    for (const [name] of PAIRS) {
      expect(capabilitiesFor(name).webSearch, name).toBe(false)
      expect(supportsSeedanceDraft(name), name).toBe(name === 'dreamina-seedance-2-5')
    }
  })

  // 🧬 变异点:把 `draftBillings` 删掉(退回只有平台余额)、或把成片档位改回含 720p,这条必红。
  it('apihk 2.5 的样片两个钱包都行、成片是 1080p / 4k(不能出 720p);火山 2.5 仍只有平台余额、1080p / 4k', () => {
    expect(seedanceDraftBillingAllowed('dreamina-seedance-2-5', 'platform')).toBe(true)
    expect(seedanceDraftBillingAllowed('dreamina-seedance-2-5', 'own-key')).toBe(true)
    expect(seedanceDraftBillingAllowed('2.5', 'platform')).toBe(true)
    expect(seedanceDraftBillingAllowed('2.5', 'own-key')).toBe(false)
    expect(seedanceDraftBillingAllowed('cn-seedance-2.5', 'own-key')).toBe(false)
    expect(seedanceDraftBillingAllowed(undefined, 'platform')).toBe(false)
    expect(seedanceDraftBillingAllowed('2.5', undefined)).toBe(false)
    expect(draftFinalResolutionsFor('dreamina-seedance-2-5')).toEqual(['1080p', '4k'])
    expect(draftFinalResolutionsFor('2.5')).toEqual(['1080p', '4k'])
    expect(draftFinalResolutionsFor('cn-seedance-2.5')).toEqual(['1080p', '4k'])
    expect(draftFinalResolutionsFor(undefined)).toEqual(['1080p', '4k'])
  })

  // 🧬 变异点:把任一 apihk 行的画幅改回不含 adaptive,或给火山行加上 adaptive,这条必红。
  it('画幅:官方文档比别的渠道多一个 adaptive;火山 / Roneyun-cn 不动', () => {
    for (const [name, volc] of PAIRS) {
      expect(capabilitiesFor(name).ratios, name).toEqual([...capabilitiesFor(volc).ratios, 'adaptive'])
      expect(capabilitiesFor(volc).ratios, volc).not.toContain('adaptive')
    }
    for (const alias of ['cn-seedance-2.5', '2.5'] as const) {
      expect(capabilitiesFor(alias).ratios, alias).not.toContain('adaptive')
    }
  })

  it('omni_reference_task_type 仅 apihk 2.5，MOV 还支持火山 2.6 系列', () => {
    const withOmni = (Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]).filter(
      (alias) => capabilitiesFor(alias).omniTaskType === true,
    )
    const withFormats = (Object.keys(SEEDANCE_MODEL_CAPABILITIES) as VideoModelAlias[]).filter(
      (alias) => capabilitiesFor(alias).outputFormats !== undefined,
    )
    expect(withOmni).toEqual(['dreamina-seedance-2-5'])
    expect(withFormats).toEqual(['2.6', '2.6-flash', 'dreamina-seedance-2-5'])
    expect(capabilitiesFor('dreamina-seedance-2-5').outputFormats).toEqual(['mp4', 'mov'])
  })

  it('输出封装的收窄:只认 mp4 / mov(大小写 / 空白容错),其余 undefined', () => {
    expect(coerceVideoOutputFormat('mov')).toBe('mov')
    expect(coerceVideoOutputFormat(' MP4 ')).toBe('mp4')
    for (const bad of [undefined, null, '', 'avi', 'mov;rm', 1, {}]) {
      expect(coerceVideoOutputFormat(bad), String(bad)).toBeUndefined()
    }
  })

  it('五个都能进工作台,并归到名叫 apihk 的一级', () => {
    for (const [name] of PAIRS) {
      expect(WORKBENCH_VIDEO_MODEL_ALIASES, name).toContain(name)
      expect(videoModelChannelLabel(name), name).toBe('apihk')
    }
  })

  it('请求校验跟着能力表走:2.5 的 1080p / 30 秒 / edit 放行,Flash 与 2.0 家族该拦的拦', () => {
    // 2.5 在 apihk 上 1080p 两个钱包都放行(火山 2.5 的自填 Key 会被拦)
    expect(validateSeedanceRequest('dreamina-seedance-2-5', { resolution: '1080p', billing: 'own-key' })).toEqual([])
    expect(validateSeedanceRequest('dreamina-seedance-2-5', { resolution: '1080p', billing: 'platform' })).toEqual([])
    expect(validateSeedanceRequest('dreamina-seedance-2-5', { resolution: '4k', billing: 'platform' })[0]).toMatch(/4k/)
    expect(validateSeedanceRequest('dreamina-seedance-2-5', { duration: 30, images: 30 })).toEqual([])
    expect(validateSeedanceRequest('dreamina-seedance-2-5', { duration: 31 })[0]).toMatch(/4-30/)
    expect(validateSeedanceRequest('dreamina-seedance-2-5', { taskMode: 'edit', duration: -1, videos: 1 })).toEqual([])
    // Flash:只到 720p、素材 10 张
    expect(validateSeedanceRequest('dreamina-seedance-2-5-flash', { resolution: '1080p' })[0]).toMatch(/1080p/)
    expect(validateSeedanceRequest('dreamina-seedance-2-5-flash', { images: 11 })[0]).toMatch(/10/)
    // 2.0 家族:15 秒、9 张、不认 taskMode;只有标准档到 4k
    expect(validateSeedanceRequest('dreamina-seedance-2-0', { duration: 15, images: 9, resolution: '4k' })).toEqual([])
    expect(validateSeedanceRequest('dreamina-seedance-2-0', { duration: 16 })[0]).toMatch(/4-15/)
    expect(validateSeedanceRequest('dreamina-seedance-2-0', { taskMode: 'edit', duration: -1, videos: 1 })[0]).toMatch(
      /2\.5/,
    )
    expect(validateSeedanceRequest('dreamina-seedance-2-0-fast', { resolution: '1080p' })[0]).toMatch(/1080p/)
    expect(validateSeedanceRequest('dreamina-seedance-2-0-mini', { resolution: '1080p' })[0]).toMatch(/1080p/)
  })
})

describe('视频渠道(模型选择器的一级)', () => {
  it('能进工作台的模型都归到了一个有名字的渠道', () => {
    const named = new Set(VIDEO_MODEL_CHANNELS.map((channel) => channel.id))
    for (const alias of WORKBENCH_VIDEO_MODEL_ALIASES) {
      expect(named.has(capabilitiesFor(alias).channel), `${alias} 的渠道没有在 VIDEO_MODEL_CHANNELS 里`).toBe(true)
    }
  })

  it('渠道顺序与名字:火山方舟在前,Roneyun-cn、apihk 紧随其后', () => {
    expect(VIDEO_MODEL_CHANNELS.map((channel) => [channel.id, channel.label])).toEqual([
      ['volcengine', '火山方舟'],
      ['roneyun-cn', 'Roneyun-cn'],
      ['apihk', 'apihk'],
      ['baidu', '百度智能云'],
      ['wan', '阿里万相'],
      ['kling', '可灵'],
      ['audio', '音频'],
    ])
    // 没有空渠道:每个列出来的渠道至少有一个能进工作台的模型。
    for (const channel of VIDEO_MODEL_CHANNELS) {
      const members = WORKBENCH_VIDEO_MODEL_ALIASES.filter((alias) => capabilitiesFor(alias).channel === channel.id)
      expect(members.length, channel.id).toBeGreaterThan(0)
    }
  })

  it('渠道名:列出来的回名字,没列的(深度捕捉)与没给模型回 null', () => {
    expect(videoModelChannelLabel('cn-seedance-2.5')).toBe('Roneyun-cn')
    expect(videoModelChannelLabel('dreamina-seedance-2-5')).toBe('apihk')
    expect(videoModelChannelLabel('2.0')).toBe('火山方舟')
    expect(videoModelChannelLabel('depth')).toBeNull()
    expect(videoModelChannelLabel(undefined)).toBeNull()
  })
})

describe('validateSeedanceRequest', () => {
  it('放行一次普通的 2.5 请求', () => {
    expect(
      validateSeedanceRequest('2.5', { duration: 30, resolution: '720p' }),
    ).toEqual([])
  })

  it('自填 Key 挡下 2.5 的 4k —— 不然要等上游 400 才知道(平台余额放行,见 seedanceResolutions.test)', () => {
    const errors = validateSeedanceRequest('2.5', { duration: 5, resolution: '4k', billing: 'own-key' })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/4k/)
  })

  it('挡下超出该模型时长上限的值,-1 永远放行', () => {
    expect(validateSeedanceRequest('2.0', { duration: 30 })[0]).toMatch(/4-15/)
    expect(validateSeedanceRequest('2.5', { duration: 31 })[0]).toMatch(/4-30/)
    expect(validateSeedanceRequest('2.0', { duration: -1 })).toEqual([])
    expect(validateSeedanceRequest('2.5', { duration: -1 })).toEqual([])
  })

  it('edit / extend 必须带视频参考(文档 4.9)', () => {
    expect(
      validateSeedanceRequest('2.5', { taskMode: 'edit', duration: -1, videos: 0 })[0],
    ).toMatch(/视频/)
    expect(
      validateSeedanceRequest('2.5', { taskMode: 'extend', duration: 10, videos: 1 }),
    ).toEqual([])
  })

  it('edit 锁死 -1 时长', () => {
    expect(
      validateSeedanceRequest('2.5', { taskMode: 'edit', duration: 10, videos: 1 })[0],
    ).toMatch(/-1/)
    expect(
      validateSeedanceRequest('2.5', { taskMode: 'edit', duration: -1, videos: 1 }),
    ).toEqual([])
  })

  it('2.0 家族不认 taskMode', () => {
    expect(
      validateSeedanceRequest('2.0', { taskMode: 'edit', duration: -1, videos: 1 })[0],
    ).toMatch(/2\.5/)
  })

  it('按模型上限挡素材超量', () => {
    expect(validateSeedanceRequest('2.0', { images: 10 })[0]).toMatch(/9/)
    expect(validateSeedanceRequest('2.5', { images: 10 })).toEqual([])
    expect(validateSeedanceRequest('2.5', { images: 31 })[0]).toMatch(/30/)
    expect(validateSeedanceRequest('2.5', { videos: 11 })[0]).toMatch(/10/)
    // 满配正好是 30+10+10=50,即文档给的总数上限 —— 单类不超就一定不超总数。
    expect(validateSeedanceRequest('2.5', { images: 30, videos: 10, audios: 10 })).toEqual([])
  })
})

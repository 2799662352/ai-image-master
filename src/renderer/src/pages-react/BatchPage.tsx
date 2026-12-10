import { useCallback, useEffect, useMemo, useState } from 'react'
import { useModelStore, useToastStore, useBatchStore } from '../stores'
import { ImageLightbox } from '../components/shared/ImageLightbox'
import ImageEditActions, { type ImageEditorType } from '../components/shared/image-editors/ImageEditActions'
import ImageEditorModal from '../components/shared/image-editors/ImageEditorModal'
import {
  addImageUrlToReferences,
  toUpstreamFetchableImage,
} from '../components/shared/image-editors/referenceTargets'
import '../components/shared/image-editors/image-editors.css'
import type { BatchItem } from '../stores/useBatchStore'
import { useApi } from '../hooks/useService'
import BatchShell from './batch/BatchShell'
import BatchHeader from './batch/BatchHeader'
import BatchModeSwitcher from './batch/BatchModeSwitcher'
import BatchPromptCard from './batch/BatchPromptCard'
import BatchPromptMulti from './batch/BatchPromptMulti'
import BatchConfigGrid from './batch/BatchConfigGrid'
import { getModelParamSpecs, type ImageParamModelConfig } from '../services/api/imageParamControls'
import { ModelParamsPanel } from '../react-app/components/ModelParamsPanel'
import { MaskImageControl } from '../react-app/components/MaskImageControl'
import { Nb3WorkflowBar, type Nb3ThinkingPill } from '../react-app/components/Nb3WorkflowBar'
import { MASK_INPAINT_MODELS } from '../services/api/ApiService'
import {
  deriveNb3WorkflowMode,
  getNb3AxisConstraints,
  getNb3ModeHints,
  isNb3Model,
  isNb3UpscaleActive,
  reconcileNb3UiSelection,
  type Nb3SelectionTrigger,
  type Nb3WorkflowMode,
} from '../services/api/nb3ModeRules'
import type { ModelParamValue } from '../../../shared/imageModelParams'
import BatchRefDrop from './batch/BatchRefDrop'
import BatchActionBar from './batch/BatchActionBar'
import BatchResultGrid from './batch/BatchResultGrid'
import BatchPromptHelperBar from './batch/BatchPromptHelperBar'
import type { MediaRef } from '../components/shared/media-tokens/types'
import { BatchBudgetReceipt } from './batch/BatchBudgetReceipt'
import { extractPriceFromModel } from '../utils/model-price'
import { TemplateInline } from '../react-app/components/TemplateInline'
import { useRefImageModelSync } from '../hooks/useRefImageModelSync'
import { revokeLater } from '../utils/imageResources'

type ModelConfigSnapshot = ImageParamModelConfig & {
  name?: string
  displayName?: string
  price?: number
  /** base64 inline 模型(大香蕉系列):参考图本地直传 base64,不走 COS。 */
  inlineRefImageAsBase64?: boolean
  /** 端点类型;gemini-native = base64 内联组(nano / 大香蕉全系)。 */
  apiType?: string
}

/**
 * BatchPage — 批量生成页(干净赛博朋克版,沿用 GeneratePage zinc + cyberpunk-yellow 风)
 * 全部业务逻辑由 useBatchStore 驱动;早期 P5 朋克拼贴版的 PunkXxx 组件已移交 batch-punk/
 * 目录归档,本页不再引用。
 */
export default function BatchPage() {
  const api = useApi()
  const currentModelKey = useModelStore((s) => s.currentModelKey)
  const models = useModelStore((s) => s.models)
  const addToast = useToastStore((s) => s.addToast)

  // ---- 配置 ----
  const mode = useBatchStore((s) => s.mode)
  const cardPrompt = useBatchStore((s) => s.cardPrompt)
  const cardCount = useBatchStore((s) => s.cardCount)
  const multiText = useBatchStore((s) => s.multiText)
  const ratio = useBatchStore((s) => s.ratio)
  const resolution = useBatchStore((s) => s.resolution)
  const quality = useBatchStore((s) => s.quality)
  const transparentBackground = useBatchStore((s) => s.transparentBackground)
  const maskImage = useBatchStore((s) => s.maskImage)
  const modelParams = useBatchStore((s) => s.modelParams)
  const perPromptCount = useBatchStore((s) => s.perPromptCount)
  const count = useBatchStore((s) => s.count)
  const concurrency = useBatchStore((s) => s.concurrency)
  const refImages = useBatchStore((s) => s.refImages)

  // ---- 队列 ----
  const items = useBatchStore((s) => s.items)
  const running = useBatchStore((s) => s.running)

  // ---- actions (引用稳定, getState 一次取出) ----
  const {
    setMode, setCardPrompt, setCardCount, setMultiText,
    setRatio, setResolution, setQuality, setTransparentBackground, setMaskImage, setModelParam, resetModelParams,
    setPerPromptCount, setCount, setConcurrency,
    addRefImage, removeRefImage, clearRefImages,
    addItem, removeItem, clearAll, runBatch, cancelBatch,
  } = useBatchStore.getState()

  // ---- 派生计数 ----
  const stats = useMemo(() => {
    const done = items.filter((i) => i.status === 'done').length
    const failed = items.filter((i) => i.status === 'error').length
    const runn = items.filter((i) => i.status === 'generating').length
    const pend = items.filter((i) => i.status === 'pending').length
    return { done, failed, running: runn, pending: pend, total: items.length }
  }, [items])

  const isNb3Upscale = isNb3UpscaleActive(currentModelKey, modelParams)

  // ---- 估算这次点 GENERATE 会新增多少任务 ----
  const willEnqueue = useMemo(() => {
    if (mode === 'card') {
      return cardPrompt.trim() || (isNb3Upscale && refImages.length > 0) ? cardCount : 0
    }
    return multiText.trim() || (isNb3Upscale && refImages.length > 0) ? perPromptCount : 0
  }, [mode, cardPrompt, cardCount, multiText, perPromptCount, isNb3Upscale, refImages.length])

  // ---- 预览 lightbox (结果区 + 参考图共用,支持 ←/→ 左右切换) ----
  // kind 区分来源: 结果图预览带 多角度/打光/全景/导演台/加为参考图 动作行
  // (原缩略图悬停工具栏移到这里); 参考图预览保持纯预览。
  const [lightbox, setLightbox] = useState<{ urls: string[]; index: number; kind: 'results' | 'refs' } | null>(null)

  // ---- 预览页里的图片编辑器(多角度/打光/全景/导演台) ----
  const [editorState, setEditorState] = useState<{ url: string; type: ImageEditorType } | null>(null)

  const injectPrompt = useCallback((p: string) => {
    const { mode: m, cardPrompt: cp, multiText: mt, setCardPrompt: scp, setMultiText: smt } = useBatchStore.getState()
    if (m === 'card') scp(cp + '\n' + p)
    else smt(mt + '\n' + p)
  }, [])

  // ImageEditorModal 的 zIndex(9999) 低于 ImageLightbox(70000), 所以打开
  // 编辑器前必须先关掉预览层, 否则编辑器会被压在预览下面看不见。
  const handleOpenEditor = useCallback((url: string, type: ImageEditorType) => {
    setLightbox(null)
    setEditorState({ url, type })
  }, [])

  /**
   * 拆图状态,与出图页同一套:点工具栏「图层分离」选中待拆的图(按钮显示按下),
   * 主按钮随之改名「拆图」,点主按钮才开跑。再点一次那个按钮取消。
   *
   * 状态只有一个 bit —— 拆哪张。不值一整行 UI,所以没有状态条、没有额外的
   * 确认/取消按钮,由那个工具栏按钮自己的按下态表达。
   */
  const [splitImageUrl, setSplitImageUrl] = useState<string | null>(null)

  const handleLayerSplit = useCallback(async (imageUrl: string) => {
    if (splitImageUrl) {
      setSplitImageUrl(null)
      return
    }
    // 参考图可能是 blob:(只在本渲染进程有效),直接发会被当成裸 base64 拼成垃圾 URL。
    // 在选中时就归一化,而不是等点主按钮 —— 那时再失败用户以为已就绪。
    setSplitImageUrl(await toUpstreamFetchableImage(imageUrl))
  }, [splitImageUrl])

  // ---- 当前 model 的 ratio / resolution 选项 ----
  // 纯从 model store 派生(与 GeneratePage 的 currentModel 同源),切换模型即同步更新。
  // 旧版从异步的 window.aiImageAPI.getCurrentModel()(= ApiService 单例)读,而 React
  // 选择器只更新 store、不回推单例,导致切完模型后 modelConfig 仍是旧值 —— 比例/分辨率/
  // 质量选项、单价、模型名全卡在上一个模型。现在 switchModel 已统一两端,这里直接吃 store。
  const modelConfig = useMemo<ModelConfigSnapshot | null>(
    () => (models[currentModelKey] as unknown as ModelConfigSnapshot | undefined) ?? null,
    [models, currentModelKey],
  )

  // 模型专属参数(悠船:原生 2K / 混沌 / 风格化 / 风格参考……)。没声明的渠道 specs 为空,面板不出现。
  const modelParamSpecs = useMemo(() => getModelParamSpecs(modelConfig), [modelConfig])
  // 入队时锁进 item 的那一份:只取当前模型声明过的键(切过模型留下的残留值不进队列),
  // 且**永远是对象**(空 = 明确「全部自动」)—— worker 用 `item.modelParams ?? 整批默认`,
  // 传 undefined 会让一批跑到一半改过的面板被首次点击时的旧值顶回去。
  const lockedModelParams = useMemo(() => {
    const keys = new Set(modelParamSpecs.map((s) => s.key))
    return Object.fromEntries(Object.entries(modelParams).filter(([k]) => keys.has(k)))
  }, [modelParamSpecs, modelParams])

  const applyNb3Reconcile = useCallback(
    (
      next: {
        modelKey?: string
        modelParams?: Record<string, ModelParamValue>
        resolution?: string
        transparentBackground?: boolean
        maskImage?: string | null
      },
      trigger: Nb3SelectionTrigger,
    ) => {
      const st = useBatchStore.getState()
      const res = reconcileNb3UiSelection(
        {
          modelKey: next.modelKey ?? currentModelKey,
          modelParams: next.modelParams ?? st.modelParams,
          resolution: next.resolution ?? st.resolution,
          transparentBackground: next.transparentBackground ?? st.transparentBackground,
          hasMaskImage: Boolean(next.maskImage !== undefined ? next.maskImage : st.maskImage),
        },
        trigger,
      )
      if (res.patch.resolution !== undefined) setResolution(res.patch.resolution)
      if (res.patch.transparentBackground !== undefined) setTransparentBackground(res.patch.transparentBackground)
      if (res.patch.clearNb3Task) setModelParam('nb3_task', undefined)
      if (res.patch.clearNb3MultiLayer) setModelParam('nb3_multi_layer', undefined)
      if (res.patch.clearMaskImage) setMaskImage(null)
      if (res.notices.length > 0) {
        addToast({ message: res.notices[0], type: 'info', duration: 3000 })
      }
    },
    [currentModelKey, setResolution, setTransparentBackground, setModelParam, setMaskImage, addToast],
  )

  useEffect(() => {
    if (maskImage && !MASK_INPAINT_MODELS.has(currentModelKey)) {
      setMaskImage(null)
    }
    applyNb3Reconcile({ modelKey: currentModelKey }, 'modelSwitch')
  }, [currentModelKey, maskImage, setMaskImage, applyNb3Reconcile])

  const handleModelParamChange = useCallback(
    (key: string, value: ModelParamValue | undefined, defaultValue?: ModelParamValue) => {
      setModelParam(key, value, defaultValue)
      if (key === 'nb3_task' || key === 'nb3_multi_layer') {
        applyNb3Reconcile({ modelParams: useBatchStore.getState().modelParams }, key)
      }
    },
    [setModelParam, applyNb3Reconcile],
  )

  const handleResolutionChange = useCallback(
    (r: string) => {
      setResolution(r)
      applyNb3Reconcile({ resolution: r }, 'resolution')
    },
    [setResolution, applyNb3Reconcile],
  )

  const handleTransparentChange = useCallback(
    (v: boolean) => {
      setTransparentBackground(v)
      applyNb3Reconcile({ transparentBackground: v }, 'transparentBackground')
    },
    [setTransparentBackground, applyNb3Reconcile],
  )

  const handleMaskChange = useCallback(
    (m: string | null) => {
      setMaskImage(m)
      if (m) setNb3MaskArmed(true)
      applyNb3Reconcile({ maskImage: m }, 'maskImage')
    },
    [setMaskImage, applyNb3Reconcile],
  )

  const isNb3 = isNb3Model(currentModelKey)
  const [nb3MaskArmed, setNb3MaskArmed] = useState(false)
  const [baseImageSize, setBaseImageSize] = useState<{ w: number; h: number } | null>(null)
  const firstRefBase64 = refImages[0]?.base64

  useEffect(() => {
    if (!isNb3UpscaleActive(currentModelKey, lockedModelParams) || !firstRefBase64) {
      setBaseImageSize(null)
      return
    }
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (alive) setBaseImageSize({ w: img.naturalWidth, h: img.naturalHeight })
    }
    img.onerror = () => {
      if (alive) setBaseImageSize(null)
    }
    img.src = firstRefBase64
    return () => {
      alive = false
    }
  }, [currentModelKey, lockedModelParams, firstRefBase64])

  const handleReplaceBaseImage = useCallback((baseDataUrl: string) => {
    useBatchStore.setState((s) => ({
      refImages:
        s.refImages.length > 0
          ? [{ ...s.refImages[0], base64: baseDataUrl }, ...s.refImages.slice(1)]
          : [
              {
                id: crypto.randomUUID(),
                base64: baseDataUrl,
                fileName: 'base-preprocessed.jpg',
                fileSize: baseDataUrl.length,
              },
            ],
    }))
  }, [])

  const nb3ActiveMode: Nb3WorkflowMode = useMemo(() => {
    if (!isNb3) return 'standard'
    if (
      nb3MaskArmed &&
      !maskImage &&
      !lockedModelParams.nb3_task &&
      lockedModelParams.nb3_multi_layer !== true &&
      !transparentBackground
    ) {
      return 'mask'
    }
    return deriveNb3WorkflowMode({
      modelParams: lockedModelParams,
      transparentBackground,
      hasMaskImage: Boolean(maskImage),
    })
  }, [isNb3, nb3MaskArmed, maskImage, lockedModelParams, transparentBackground])

  const nb3AxisConstraints = useMemo(
    () => (isNb3 ? getNb3AxisConstraints(nb3ActiveMode) : null),
    [isNb3, nb3ActiveMode],
  )

  const handleSelectNb3Workflow = useCallback(
    (wf: Nb3WorkflowMode) => {
      setNb3MaskArmed(wf === 'mask')
      if (wf === 'standard') {
        setModelParam('nb3_task', undefined)
        setModelParam('nb3_multi_layer', undefined)
        setTransparentBackground(false)
        setMaskImage(null)
        return
      }
      if (wf === 'transparent') {
        setModelParam('nb3_task', undefined)
        setModelParam('nb3_multi_layer', undefined)
        setMaskImage(null)
        setTransparentBackground(true)
        return
      }
      if (wf === 'upscale') {
        setTransparentBackground(false)
        setModelParam('nb3_multi_layer', undefined)
        setMaskImage(null)
        setModelParam('nb3_task', 'UPSCALE')
        applyNb3Reconcile({ modelParams: useBatchStore.getState().modelParams }, 'nb3_task')
        return
      }
      if (wf === 'multi_layer') {
        setTransparentBackground(false)
        setModelParam('nb3_task', undefined)
        setMaskImage(null)
        setModelParam('nb3_multi_layer', true)
        applyNb3Reconcile({ modelParams: useBatchStore.getState().modelParams }, 'nb3_multi_layer')
        return
      }
      if (wf === 'svg_layering') {
        setTransparentBackground(false)
        setModelParam('nb3_multi_layer', undefined)
        setMaskImage(null)
        setModelParam('nb3_task', 'SVG_LAYERING')
        applyNb3Reconcile({ modelParams: useBatchStore.getState().modelParams }, 'nb3_task')
        return
      }
      if (wf === 'mask') {
        setTransparentBackground(false)
        setModelParam('nb3_task', undefined)
        setModelParam('nb3_multi_layer', undefined)
      }
    },
    [setModelParam, setTransparentBackground, setMaskImage, applyNb3Reconcile],
  )

  const handleNb3ThinkingChange = useCallback(
    (level: Nb3ThinkingPill) => {
      setModelParam('nb3_thinking_level', level === 'medium' ? undefined : level)
    },
    [setModelParam],
  )

  const nb3Hints = useMemo(
    () =>
      getNb3ModeHints({
        modelKey: currentModelKey,
        modelParams: lockedModelParams,
        resolution,
        transparentBackground,
        hasMaskImage: Boolean(maskImage),
        refCount: refImages.length,
        baseImageSize,
      }),
    [currentModelKey, lockedModelParams, resolution, transparentBackground, maskImage, refImages.length, baseImageSize],
  )

  // gemini 原生端点 = base64 内联组:参考图以 inline_data 发送。
  // ⚠️ 必须从 model store **同步**派生(而非异步的 modelConfig),否则切换那一刻 flag
  // 是旧值,清洗会错过一拍 —— 这正是之前"批量页切两次才清理 + 卡顿"的根因。
  const wantsInlineBase64 = models[currentModelKey]?.apiType === 'gemini-native'

  // 切模型时双向清洗不兼容的参考图(与 GeneratePage 共用同一 hook,一改全改)。
  useRefImageModelSync({
    currentModelKey,
    wantsInlineBase64,
    syncRefs: useBatchStore.getState().syncRefImagesForModel,
    onRemoved: (removed, inlineBase64) => {
      addToast({
        message: inlineBase64
          ? `当前模型需内联图片,已清空 ${removed} 张云端 URL 参考图,请重新上传(会自动压缩)`
          : `当前模型需云端图片链接,已清空 ${removed} 张本地图片,请重新上传`,
        type: 'warning',
        duration: 3500,
      })
    },
  })

  // 比例/分辨率/清晰度的选项派生与自动归位全部下沉到共享的 ImageParamControls。

  // ---- 预算收据派生 ----
  const unitPrice = useMemo(() => extractPriceFromModel(modelConfig), [modelConfig])
  const receiptCount = mode === 'card' ? cardCount : perPromptCount
  const modelDisplayName = modelConfig?.name || currentModelKey || '未知模型'

  const batchMediaRefs = useMemo<MediaRef[]>(
    () => refImages.map((r, i) => ({
      index: i + 1,
      type: 'image' as const,
      url: r.base64,
      label: r.fileName || `图片${i + 1}`,
    })),
    [refImages],
  )

  // ---- handlers ----
  const handleClearResults = () => {
    // 仅清掉 done/error, 保留 pending/generating; 被清项若持有 blob:
    // resultUrl(base64 物化产物), 延迟 revoke 释放堆外 Blob。
    const keep: BatchItem[] = []
    for (const i of items) {
      if (i.status === 'pending' || i.status === 'generating') keep.push(i)
      else revokeLater(i.resultUrl)
    }
    useBatchStore.setState({ items: keep })
    addToast({ message: '已清除已完成结果', type: 'info' })
  }

  /**
   * 点击批量结果卡上的 ↺ EDIT: 用跟历史页 ↺ BATCH 完全一样的路径,
   * 把那条 item 生成时的 prompt + 比例 + 参考图 + 模型 全部回灌。
   *
   * 早期版本只灌 prompt, 用户反馈"图片没载入"。现在直接复用
   * useBatchStore.restoreForEdit + useModelStore.switchModel 这套
   * 历史页跑通的逻辑, 行为对齐。
   *
   * snapshot 在 worker 把 item flip 成 generating 时写入 (见
   * useBatchStore.runBatch → claimNextPending), pending 阶段为 undefined。
   * 没 snapshot 时退化为仅塞 prompt + 保留当前 ratio/refs。
   */
  // (p4) useCallback: BatchResultGrid → ResultCard 走 React.memo, 父侧
  // 回调必须引用稳定, 否则 200 张卡片 memo 全部 miss, 状态变化时整网格
  // 重新渲染。依赖 currentModelKey + addToast 即可。
  const handleEditItem = useCallback((item: BatchItem) => {
    const snap = item.snapshot
    useBatchStore.getState().restoreForEdit(
      snap
        ? {
            prompt: snap.prompt,
            ratio: snap.ratio,
            referenceImages: snap.referenceImages,
            // 快照里没有 = 当时全自动:回灌成空,别把现在面板上的值带进「重编辑」
            modelParams: snap.modelParams ?? {},
            mode: 'card',
          }
        : {
            prompt: item.prompt,
            mode: 'card',
          },
    )

    // model 校验跟 HistoryPage.handleEdit 保持一致: 不在 models 字典里
    // 就只 toast 不切, 避免点 GENERATE 时打到不存在的模型。
    if (snap?.modelKey && snap.modelKey !== currentModelKey) {
      const modelStore = useModelStore.getState()
      if (modelStore.models[snap.modelKey]) {
        modelStore.switchModel(snap.modelKey)
      } else {
        addToast({ type: 'warning', message: `模型 ${snap.modelKey} 不可用, 请手动选择` })
      }
    }

    addToast({
      message: snap
        ? '已回灌 prompt / 比例 / 参考图 / RESTORED'
        : 'Prompt 已加载 (无快照, 仅恢复文本) / RESTORED',
      type: 'success',
    })
  }, [currentModelKey, addToast])

  // (p4) 预览回调必须引用稳定(空依赖), 否则 ResultCard.memo 全部失效。
  // 点击时用 getState() 即时取集合, 让 ImageLightbox 能在该集合里左右切换。
  const handlePreviewResult = useCallback((url: string) => {
    const its = useBatchStore.getState().items
    const doneUrls = its
      .filter((i) => i.status === 'done')
      // cosUrl 优先(持久 + 不占内存), 与 BatchResultGrid.pickDisplayUrl 对齐;
      // 上传未完成/失败时回落 blob:/http 直出源。
      .map((i) => i.cosUrl ?? i.resultUrl)
      .filter((u): u is string => !!u)
    setLightbox({ urls: doneUrls, index: Math.max(0, doneUrls.indexOf(url)), kind: 'results' })
  }, [])
  const handlePreviewRef = useCallback((url: string) => {
    const refs = useBatchStore.getState().refImages.map((r) => r.base64)
    setLightbox({ urls: refs, index: Math.max(0, refs.indexOf(url)), kind: 'refs' })
  }, [])

  const handleClearAll = () => {
    if (running) {
      addToast({ message: '生成中, 请稍后再清空', type: 'warning' })
      return
    }
    clearAll()
    addToast({ message: '队列已清空', type: 'info' })
  }

  const handleCancel = () => {
    cancelBatch()
    addToast({ message: '批量生成已取消', type: 'warning' })
  }

  const handleGenerate = async () => {
    // 拆图状态下主按钮已改名「拆图」:入队那一张待拆的图。批次没在跑就顺手带起来;
    // **在跑就只入队,交给 live-claim worker 捡走** —— 不等当前批次、不打断它,
    // 所以可以连着点几次,互不阻塞。不看当前模型(渠道钉死 SD5 Pro)。
    //
    // 提示词照发:上游用它指定「要拆出什么」(如「女人抠出来」),空串才是自动全拆。
    // 状态**点完不掉** —— 换一句说法再点一次是常规用法,退出由工具栏那个按钮负责。
    if (splitImageUrl) {
      const splitPrompt = (mode === 'card' ? cardPrompt : multiText).trim()
      useBatchStore.getState().addLayerSplitItem(splitImageUrl, { prompt: splitPrompt })
      if (!useBatchStore.getState().running && currentModelKey) {
        // 闭包参数要给全:同一批 worker 也可能捡到队列里的普通卡,少给 ratio/resolution
        // 会让那些卡按 undefined 发出去(拆分项自带 model/resolution,不受影响)。
        void runBatch(api, currentModelKey, {
          ratio,
          resolution,
          concurrency,
          modelParams: lockedModelParams,
          referenceImages: refImages.map((r) => r.base64),
        })
      }
      return
    }
    if (!currentModelKey) {
      addToast({ message: '请先在顶部选择模型', type: 'warning' })
      return
    }

    // 1) 入队 — 即便 running=true 也允许追加，因为 useBatchStore 改造后的
    //    workers 走的是 live-claim 模型 (claimNextPending)，新入队的 item
    //    会被空闲 / 下一轮 worker 直接捡走，不再需要等本轮 batch 整体跑完。
    let enqueuedThisClick = 0
    // 入队时锁定当前 refs + ratio + model 到每个 item, 保证用户 mid-run 修改后
    // 追加的新 item 使用的是修改后的值(而非首次 runBatch 闭包里的旧值)。
    // model 尤其关键: 一批在跑时切了顶栏模型再点"加入队列", 新 item 必须用
    // 切换后的 currentModelKey, 否则会被在跑那批的闭包 modelKey 顶替(原 bug:
    // 切到 nano 后加的任务被当 gpt-image 发, 带着 nano 的 base64 refs → 失败)。
    const currentRefs = refImages.map((r) => r.base64)
    if (isNb3Upscale && currentRefs.length === 0) {
      addToast({ message: 'UPSCALE 直接放大模式请先上传 1 张参考原图', type: 'warning' })
      return
    }
    if (maskImage && currentRefs.length === 0) {
      addToast({ message: '蒙版编辑请先上传 1 张参考原图', type: 'warning' })
      return
    }
    const itemOpts = {
      referenceImages: currentRefs,
      ratio,
      model: currentModelKey,
      modelParams: lockedModelParams,
      ...(transparentBackground ? { transparentBackground: true } : {}),
      ...(maskImage ? { maskImage } : {}),
    }
    if (mode === 'card') {
      const p = cardPrompt.trim()
      if (!p && !isNb3Upscale && stats.pending === 0 && !running) {
        addToast({ message: '请输入提示词', type: 'warning' })
        return
      }
      if (p || isNb3Upscale) {
        for (let i = 0; i < cardCount; i++) {
          addItem(p, itemOpts)
          enqueuedThisClick += 1
        }
      }
    } else {
      const p = multiText.trim()
      if (!p && !isNb3Upscale && stats.pending === 0 && !running) {
        addToast({ message: '请输入提示词', type: 'warning' })
        return
      }
      if (p || isNb3Upscale) {
        for (let i = 0; i < perPromptCount; i++) {
          addItem(p, itemOpts)
          enqueuedThisClick += 1
        }
      }
    }

    // 2) 已经在跑 -> 工人会自动接管新加入的 items，本次调用只做加入通知
    //    然后返回，不要 await（也不要再发完成 toast，那一次会由最初点
    //    "开始生成" 的那次调用负责）。
    if (running) {
      if (enqueuedThisClick > 0) {
        addToast({
          message: `已加入运行队列 (+${enqueuedThisClick})`,
          type: 'info',
          duration: 2000,
        })
      }
      return
    }

    // 3) 没在跑 -> 启动 workers
    try {
      await runBatch(api, currentModelKey, {
        ratio, resolution, concurrency,
        transparentBackground,
        maskImage,
        modelParams: lockedModelParams,
        referenceImages: refImages.map((r) => r.base64),
      })
      const finalState = useBatchStore.getState()
      const ok = finalState.items.filter((i) => i.status === 'done').length
      const errItems = finalState.items.filter((i) => i.status === 'error')
      if (errItems.length === 0) {
        addToast({ message: `批量完成: 全部 ${ok} 张成功`, type: 'success' })
      } else {
        const firstErr = errItems[0]?.error || '生成失败'
        addToast({
          message: `批量完成: 成功 ${ok} / 失败 ${errItems.length} — ${firstErr}`,
          type: errItems.length > 0 && ok === 0 ? 'error' : 'warning',
          duration: 6000,
        })
      }
    } catch (e) {
      addToast({
        message: `批量执行异常: ${e instanceof Error ? e.message : String(e)}`,
        type: 'error',
      })
    }
  }

  return (
    <BatchShell>
      <BatchHeader
        total={stats.total}
        done={stats.done}
        failed={stats.failed}
        running={stats.running}
        pending={stats.pending}
        onClearAll={handleClearAll}
        onClearResults={handleClearResults}
      />

      {/* 双栏:左 = 输入, 右 = 配置 + 参考图 */}
      <div className="batch-page-grid grid gap-5" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', alignItems: 'start' }}>
        {/* ===== 左栏:模式 + 风格模板 + 视觉辅助 + 提示词输入 ===== */}
        <section className="space-y-3">
          <BatchModeSwitcher mode={mode} onChange={setMode} />
          <div>
            <TemplateInline context="batch" />
          </div>
          <BatchPromptHelperBar
            refImages={refImages}
            onInject={(text) => {
              const cur = useBatchStore.getState()
              const sep = (s: string) => (s && !s.endsWith('\n') ? '\n\n' : '')
              if (cur.mode === 'card') {
                cur.setCardPrompt(cur.cardPrompt + sep(cur.cardPrompt) + text)
              } else {
                cur.setMultiText(cur.multiText + sep(cur.multiText) + text)
              }
            }}
            onLayerSplit={handleLayerSplit}
            splitArmed={!!splitImageUrl}
          />
          {mode === 'card' ? (
            <BatchPromptCard
              prompt={cardPrompt}
              count={cardCount}
              onPromptChange={setCardPrompt}
              onCountChange={setCardCount}
              mediaRefs={batchMediaRefs}
            />
          ) : (
            <BatchPromptMulti
              text={multiText}
              onChange={setMultiText}
              perPromptCount={perPromptCount}
              onPerPromptCountChange={setPerPromptCount}
              mediaRefs={batchMediaRefs}
            />
          )}
        </section>

        {/* ===== 右栏:配置 + 参考图 ===== */}
        <section className="space-y-3">
          {isNb3 && (
            <Nb3WorkflowBar
              compact
              activeMode={nb3ActiveMode}
              onSelectMode={handleSelectNb3Workflow}
              thinkingLevel={
                typeof lockedModelParams.nb3_thinking_level === 'string'
                  ? lockedModelParams.nb3_thinking_level
                  : undefined
              }
              onThinkingLevelChange={handleNb3ThinkingChange}
              hints={nb3Hints}
              onApplyPromptStarter={(starter) => {
                if (mode === 'card') {
                  setCardPrompt(cardPrompt.trim() ? `${cardPrompt.trim()}\n${starter}` : starter)
                } else {
                  setMultiText(multiText.trim() ? `${multiText.trim()}\n${starter}` : starter)
                }
              }}
            />
          )}
          <BatchConfigGrid
            modelConfig={modelConfig}
            ratio={ratio}
            resolution={resolution}
            quality={quality}
            count={count}
            concurrency={concurrency}
            transparentBackground={transparentBackground}
            hideTransparentBackground={isNb3}
            ratioDisabledHint={nb3AxisConstraints?.ratioDisabledHint}
            resolutionDisabledHint={nb3AxisConstraints?.resolutionDisabledHint}
            allowedResolutions={nb3AxisConstraints?.allowedResolutions}
            onRatioChange={setRatio}
            onResolutionChange={handleResolutionChange}
            onQualityChange={setQuality}
            onCountChange={setCount}
            onConcurrencyChange={setConcurrency}
            onTransparentBackgroundChange={handleTransparentChange}
          />
          {/* 模型专属参数(悠船 / GPT 2.6……);NB3 已由上方 Nb3WorkflowBar 统一收拢 */}
          {modelParamSpecs.length > 0 && !isNb3 && (
            <ModelParamsPanel
              specs={modelParamSpecs}
              values={modelParams}
              onChange={handleModelParamChange}
              onReset={resetModelParams}
            />
          )}
          <BatchRefDrop
            images={refImages}
            onAdd={addRefImage}
            onRemove={removeRefImage}
            onClear={clearRefImages}
            onPreview={handlePreviewRef}
            preferBase64={wantsInlineBase64}
          />
          <MaskImageControl
            modelKey={currentModelKey}
            baseImageUrl={refImages[0]?.base64}
            maskImage={maskImage}
            onChange={handleMaskChange}
            onReplaceBaseImage={handleReplaceBaseImage}
            onNotify={(msg) => addToast({ message: msg, type: 'info', duration: 3500 })}
            onError={(msg) => addToast({ message: msg, type: 'warning' })}
            highlighted={isNb3 && nb3ActiveMode === 'mask'}
          />
        </section>
      </div>

      {/* ===== 全宽 ActionBar ===== */}
      <BatchActionBar
        total={stats.total}
        done={stats.done}
        failed={stats.failed}
        running={running}
        pendingCount={stats.pending}
        willEnqueue={willEnqueue}
        onGenerate={handleGenerate}
        onCancel={handleCancel}
        splitArmed={!!splitImageUrl}
        leftSlot={
          <BatchBudgetReceipt
            modelName={modelDisplayName}
            unitPrice={unitPrice}
            count={receiptCount}
            mode={mode}
          />
        }
      />

      {/* ===== 全宽结果网格 ===== */}
      <BatchResultGrid
        items={items}
        onRemove={removeItem}
        onPreview={handlePreviewResult}
        onEditItem={handleEditItem}
      />

      {/* ===== 共享预览 lightbox(←/→ 左右切换,结果区/参考图共用) ===== */}
      {lightbox && (
        <ImageLightbox
          urls={lightbox.urls}
          startIndex={lightbox.index}
          onClose={() => setLightbox(null)}
          renderActions={
            lightbox.kind === 'results'
              ? (currentUrl) => (
                  <ImageEditActions
                    theme="default"
                    imageUrl={currentUrl}
                    onOpenEditor={(type) => handleOpenEditor(currentUrl, type)}
                    onInjectPrompt={injectPrompt}
                    onAddReference={(url) => addImageUrlToReferences('batch', url)}
                  />
                )
              : undefined
          }
        />
      )}

      {/* ===== 预览页动作打开的图片编辑器(多角度/打光/全景/导演台) ===== */}
      {editorState && (
        <ImageEditorModal
          key={editorState.type}
          editorType={editorState.type}
          imageUrl={editorState.url}
          theme="default"
          directorEntry={editorState.type === 'director' ? 'panorama' : 'native'}
          onInjectPrompt={injectPrompt}
          onClose={() => setEditorState(null)}
        />
      )}

      {/* 响应式: 窄屏单栏 */}
      <style>{`
        @media (max-width: 880px) {
          .batch-page-grid {
            grid-template-columns: minmax(0, 1fr) !important;
          }
        }
      `}</style>
    </BatchShell>
  )
}

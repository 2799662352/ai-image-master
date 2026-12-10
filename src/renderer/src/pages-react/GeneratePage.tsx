import { useEffect, useRef, useMemo, useCallback, useState } from 'react'
import { ImagePlus, Sparkles } from 'lucide-react'
import { useModelStore, useToastStore, useGenerateStore } from '../stores'
import { parseExpectedSeconds } from '../components/shared/result-cards/useElapsedSeconds'
import { ImageLightbox } from '../components/shared/ImageLightbox'
import { useApi } from '../hooks/useService'
import type { GenerateSnapshot } from '../stores/useGenerateStore'
import type { BatchRefImage } from '../stores/useBatchStore'
import { useAutosizeTextarea } from '../hooks/useAutosizeTextarea'
import { BillingHintBar } from '../features/account/BillingHintBar'
import { ImageParamControls } from '../react-app/components/ImageParamControls'
import { ModelParamsPanel } from '../react-app/components/ModelParamsPanel'
import { MaskImageControl } from '../react-app/components/MaskImageControl'
import { Nb3WorkflowBar, type Nb3ThinkingPill } from '../react-app/components/Nb3WorkflowBar'
import { getModelParamSpecs } from '../services/api/imageParamControls'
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
import { TemplateInline } from '../react-app/components/TemplateInline'
import BatchRefDrop from './batch/BatchRefDrop'
import BatchPromptHelperBar from './batch/BatchPromptHelperBar'
import { ResultGrid } from './generate/ResultGrid'
import type { MediaRef } from '../components/shared/media-tokens/types'
import { useTokenAutocomplete, TokenAutocomplete, MentionChips } from '../components/shared/media-tokens'
import '../components/shared/media-tokens/media-tokens.css'
import { useRefImageModelSync } from '../hooks/useRefImageModelSync'
import { toUpstreamFetchableImage } from '../components/shared/image-editors/referenceTargets'

export default function GeneratePage() {
  const api = useApi()
  const currentModelKey = useModelStore((s) => s.currentModelKey)
  const models = useModelStore((s) => s.models)
  const addToast = useToastStore((s) => s.addToast)

  const prompt = useGenerateStore((s) => s.prompt)
  const ratio = useGenerateStore((s) => s.ratio)
  const resolution = useGenerateStore((s) => s.resolution)
  const quality = useGenerateStore((s) => s.quality)
  const transparentBackground = useGenerateStore((s) => s.transparentBackground)
  const maskImage = useGenerateStore((s) => s.maskImage)
  const modelParams = useGenerateStore((s) => s.modelParams)
  const count = useGenerateStore((s) => s.count)
  const generating = useGenerateStore((s) => s.generating)
  const inFlightCount = useGenerateStore((s) => s.inFlightCount)
  const resultUrls = useGenerateStore((s) => s.resultUrls)
  const resultMeta = useGenerateStore((s) => s.resultMeta)
  const runs = useGenerateStore((s) => s.runs)
  const referenceImages = useGenerateStore((s) => s.referenceImages)
  const splitDraft = useGenerateStore((s) => s.splitDraft)

  const {
    setPrompt,
    setRatio,
    setResolution,
    setQuality,
    setTransparentBackground,
    setMaskImage,
    setModelParam,
    resetModelParams,
    setCount,
    addReferenceImage,
    removeReferenceImage,
    clearReferenceImages,
    syncReferenceImagesForModel,
    clearResults,
    removeResult,
    dismissRun,
    retryRun,
    generate,
    restoreForEdit,
    enterSplitMode,
    exitSplitMode,
    runSplit,
  } = useGenerateStore.getState()

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const currentModel = models[currentModelKey]
  const modelParamSpecs = useMemo(() => getModelParamSpecs(currentModel), [currentModel])
  // 主按钮右侧「~20S」与 RUN 卡「/ ~20s」共用:模型目录里的 time 字段('20s')。
  const expectedSecondsFor = useCallback(
    (modelKey: string) => parseExpectedSeconds(models[modelKey]?.time as string | number | undefined),
    [models],
  )
  const modelLabelFor = useCallback((modelKey: string) => models[modelKey]?.name ?? modelKey, [models])
  const expectedLabel = currentModel?.time ? `~${String(currentModel.time).replace(/^~/, '').toUpperCase()}` : null
  const failedRunCount = runs.filter((r) => r.status === 'error').length
  // gemini 原生端点(nano / 大香蕉全系)= base64 内联组:参考图以 inline_data 发送。
  const wantsInlineBase64 = currentModel?.apiType === 'gemini-native'
  const isNb3 = isNb3Model(currentModelKey)
  const isNb3Upscale = isNb3UpscaleActive(currentModelKey, modelParams)
  const [nb3MaskArmed, setNb3MaskArmed] = useState(false)
  const [baseImageSize, setBaseImageSize] = useState<{ w: number; h: number } | null>(null)

  useEffect(() => {
    if (!isNb3Upscale || !referenceImages[0]) {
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
    img.src = referenceImages[0]
    return () => {
      alive = false
    }
  }, [isNb3Upscale, referenceImages])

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
      const st = useGenerateStore.getState()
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
        applyNb3Reconcile(
          { modelParams: useGenerateStore.getState().modelParams },
          key,
        )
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

  const handleReplaceBaseImage = useCallback((baseDataUrl: string) => {
    useGenerateStore.setState((s) => ({
      referenceImages:
        s.referenceImages.length > 0 ? [baseDataUrl, ...s.referenceImages.slice(1)] : [baseDataUrl],
    }))
  }, [])

  const nb3ActiveMode: Nb3WorkflowMode = useMemo(() => {
    if (!isNb3) return 'standard'
    if (nb3MaskArmed && !maskImage && !modelParams.nb3_task && modelParams.nb3_multi_layer !== true && !transparentBackground) {
      return 'mask'
    }
    return deriveNb3WorkflowMode({
      modelParams,
      transparentBackground,
      hasMaskImage: Boolean(maskImage),
    })
  }, [isNb3, nb3MaskArmed, maskImage, modelParams, transparentBackground])

  const nb3AxisConstraints = useMemo(
    () => (isNb3 ? getNb3AxisConstraints(nb3ActiveMode) : null),
    [isNb3, nb3ActiveMode],
  )

  const handleSelectNb3Workflow = useCallback(
    (mode: Nb3WorkflowMode) => {
      setNb3MaskArmed(mode === 'mask')
      if (mode === 'standard') {
        setModelParam('nb3_task', undefined)
        setModelParam('nb3_multi_layer', undefined)
        setTransparentBackground(false)
        setMaskImage(null)
        return
      }
      if (mode === 'transparent') {
        setModelParam('nb3_task', undefined)
        setModelParam('nb3_multi_layer', undefined)
        setMaskImage(null)
        setTransparentBackground(true)
        return
      }
      if (mode === 'upscale') {
        setTransparentBackground(false)
        setModelParam('nb3_multi_layer', undefined)
        setMaskImage(null)
        setModelParam('nb3_task', 'UPSCALE')
        applyNb3Reconcile({ modelParams: useGenerateStore.getState().modelParams }, 'nb3_task')
        return
      }
      if (mode === 'multi_layer') {
        setTransparentBackground(false)
        setModelParam('nb3_task', undefined)
        setMaskImage(null)
        setModelParam('nb3_multi_layer', true)
        applyNb3Reconcile({ modelParams: useGenerateStore.getState().modelParams }, 'nb3_multi_layer')
        return
      }
      if (mode === 'svg_layering') {
        setTransparentBackground(false)
        setModelParam('nb3_multi_layer', undefined)
        setMaskImage(null)
        setModelParam('nb3_task', 'SVG_LAYERING')
        applyNb3Reconcile({ modelParams: useGenerateStore.getState().modelParams }, 'nb3_task')
        return
      }
      if (mode === 'mask') {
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
        modelParams,
        resolution,
        transparentBackground,
        hasMaskImage: Boolean(maskImage),
        refCount: referenceImages.length,
        baseImageSize,
      }),
    [currentModelKey, modelParams, resolution, transparentBackground, maskImage, referenceImages.length, baseImageSize],
  )

  // 切模型时双向清洗不兼容的参考图(共用 hook,生成/批量一致,一改全改)。
  useRefImageModelSync({
    currentModelKey,
    wantsInlineBase64,
    syncRefs: syncReferenceImagesForModel,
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

  // ---- 预览 lightbox (结果区 + 参考图共用,支持 ←/→ 左右切换) ----
  const [lightbox, setLightbox] = useState<{ urls: string[]; index: number } | null>(null)

  const genMediaRefs = useMemo<MediaRef[]>(
    () => referenceImages.map((url, i) => ({
      index: i + 1,
      type: 'image' as const,
      url,
      label: `图片${i + 1}`,
    })),
    [referenceImages],
  )

  // 适配器:generate store 的 referenceImages 是 string[](沿用既有
  // 生成/COS/历史/快照管线,零改动),而共享组件 BatchRefDrop /
  // BatchPromptHelperBar 期望 BatchRefImage[]。这里用 index 作为稳定 id
  // 做一层薄映射,复用同一套压缩 + 预览 + [多角度][打光] 逻辑。
  const refImageObjs = useMemo<BatchRefImage[]>(
    () => referenceImages.map((url, i) => ({
      id: String(i),
      base64: url,
      fileName: `图片${i + 1}`,
      fileSize: 0,
    })),
    [referenceImages],
  )

  const ac = useTokenAutocomplete({
    mediaRefs: genMediaRefs,
    textareaRef,
    value: prompt,
    onValueChange: setPrompt,
  })
  useAutosizeTextarea(textareaRef, prompt, { minRows: 4, maxRows: 20 })

  // 提示按「这一次点击」来发,不按 error 字符串的变化来发:同一个原因连续
  // 失败两次时,依赖 [error] 的 effect 第二次不会重跑,那一次就悄无声息了。

  const handleGenerate = async () => {
    // 拆图状态下主按钮已改名「拆图」,走的是另一条路:模型钉死 SD5 Pro、不吃比例/张数。
    // prompt 照吃 —— 上游用它指定「要拆出什么」(如「女人抠出来」),空串才是自动全拆,
    // 所以下面那条「请输入提示词」的守卫不适用于这条路。
    // 在这里分流而不是让两套 UI 各自有按钮,是因为「一个主行动按钮」才说得清
    // 当下点下去会发生什么。
    if (splitDraft) {
      addToast({ message: '正在拆分图层…（按张计费，最多 17 张）', type: 'info' })
      const { added, error: failure } = await runSplit(api)
      if (failure) {
        addToast({ message: failure, type: 'error' })
        return
      }
      if (added > 0) addToast({ message: `图层分离完成（${added} 层）`, type: 'success' })
      return
    }
    if (!prompt.trim() && !isNb3Upscale) {
      addToast({ message: '请输入提示词', type: 'warning' })
      return
    }
    if (isNb3Upscale && referenceImages.length === 0) {
      addToast({ message: 'UPSCALE 直接放大模式请先上传 1 张参考原图', type: 'warning' })
      return
    }
    if (maskImage && referenceImages.length === 0) {
      addToast({ message: '蒙版编辑请先上传 1 张参考原图', type: 'warning' })
      return
    }
    if (!currentModelKey) {
      addToast({ message: '请先在顶部选择模型', type: 'warning' })
      return
    }
    // Non-blocking: each click fires a concurrent generation. We do NOT clear
    // results — completed images stream into the grid below. Use the "清空"
    // button next to the grid to reset.
    // 张数取自本次调用的回执,不是全局结果数之差 —— 并发点两次时,
    // 用差值会把另一次的图算进这一次。
    const { added, error: failure } = await generate(api, currentModelKey)
    if (failure) {
      addToast({ message: failure, type: 'error' })
      return
    }
    if (added > 0) {
      addToast({ message: `生成完成 (+${added} 张)`, type: 'success' })
    }
  }

  /**
   * 点「图层分离」:选中待拆的图,主按钮随之改名「拆图」。再点一次取消。
   *
   * 不当场发是因为拆分按张计费(一张复杂图能出 17 张)—— 一次误点就是一次扣费。
   * 状态只有一个 bit,由那个按钮自己的按下态表达,不另起 UI。
   */
  const handleLayerSplit = useCallback(async (imageUrl: string) => {
    if (useGenerateStore.getState().splitDraft) {
      exitSplitMode()
      return
    }
    // base64 直出模型(nano2 4K 等)的结果图是 blob:,只在本渲染进程内有效;
    // 直接发出去会被 normalizeImageSource 当成裸 base64 拼成垃圾 data URL。
    // 在选中时就归一化,而不是等点「拆图」—— 那时再失败就晚了(用户以为已就绪)。
    const source = await toUpstreamFetchableImage(imageUrl)
    enterSplitMode(source)
  }, [enterSplitMode, exitSplitMode])

  /**
   * 点 [重编辑] 按钮: 把对应结果的 snapshot 灌回表单。
   *
   * 用户已经在 generate 页, 不用切 tab。但要:
   * 1) 把 prompt/refs/ratio 写回表单, 并切换 model store
   * 2) 让 textarea 立刻看到新 prompt(setPrompt 已经走 store, autosize 自动跟随)
   * 3) toast 提示一下, 避免静默把表单刷掉用户看不到
   */
  const handleEditFromResult = useCallback((snapshot: GenerateSnapshot) => {
    restoreForEdit({
      prompt: snapshot.prompt,
      ratio: snapshot.ratio,
      referenceImages: snapshot.referenceImages,
    })
    if (snapshot.modelKey && models[snapshot.modelKey]) {
      useModelStore.getState().switchModel(snapshot.modelKey)
    }
    addToast({ type: 'success', message: '参数已恢复, 修改后再点生成 / RESTORED' })
  }, [restoreForEdit, models, addToast])

  // [多角度][打光] 注入:追加到当前 prompt 末尾(对齐 BatchPage.onInject)
  const handleInjectPrompt = useCallback((text: string) => {
    const cur = useGenerateStore.getState()
    const sep = cur.prompt && !cur.prompt.endsWith('\n') ? '\n\n' : ''
    cur.setPrompt(cur.prompt + sep + text)
  }, [])

  /** 失败卡「重试」:同参重发,结果走 toast 与主按钮一致。 */
  const handleRetryRun = useCallback(
    async (runId: string) => {
      const { added, error: failure } = await retryRun(api, runId)
      if (failure) addToast({ message: failure, type: 'error' })
      else if (added > 0) addToast({ message: `重试成功 (+${added} 张)`, type: 'success' })
    },
    [api, retryRun, addToast],
  )

  const canSubmit = splitDraft
    ? true
    : isNb3Upscale
      ? referenceImages.length > 0 && !!currentModelKey
      : !!prompt.trim() && !!currentModelKey

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      {/* 设计稿 M4 · 1:emoji → 黄方块线性图标;标题上加 mono 小标;模型名改描边 chip */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center bg-cyberpunk-yellow text-cyberpunk-black" aria-hidden>
            <ImagePlus size={17} strokeWidth={2.25} />
          </span>
          <div className="leading-none">
            <div className="font-mono text-[9px] uppercase tracking-[0.24em] text-zinc-500">// IMG_GEN</div>
            <h1 className="mt-1 font-orbitron text-[22px] font-bold leading-none text-cyberpunk-yellow">AI 图片生成</h1>
          </div>
        </div>
        {currentModel && (
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-500">当前模型</span>
            <span className="flex h-7 items-center gap-1.5 border border-cyberpunk-yellow/60 bg-cyberpunk-yellow/10 px-2.5 font-mono text-[12px] font-semibold text-cyberpunk-yellow">
              <Sparkles size={12} aria-hidden />
              {currentModel.name}
            </span>
          </div>
        )}
      </div>

      <TemplateInline context="generate" />

      {/* 视觉 prompt 辅助:[多角度][打光](复用 Batch 的共享组件,接 useGenerateStore) */}
      <BatchPromptHelperBar
        refImages={refImageObjs}
        onInject={handleInjectPrompt}
        onLayerSplit={handleLayerSplit}
        splitArmed={!!splitDraft}
      />

      {/* M4 · 4:输入框同尺寸同色,只加四角角标 + 右下 mono 计数 / 快捷键提示 */}
      <div className="relative">
        <span aria-hidden className="st-tick st-tick-tl">+</span>
        <span aria-hidden className="st-tick st-tick-tr">+</span>
        <span aria-hidden className="st-tick st-tick-bl">+</span>
        <span aria-hidden className="st-tick st-tick-br">+</span>
        <textarea
          ref={textareaRef}
          value={prompt}
          onChange={ac.handleChange}
          onKeyDown={(e) => {
            // 提示里写了 CTRL+ENTER,就得真能发。补全弹窗打开时让它先处理(它会 preventDefault)。
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !ac.visible) {
              e.preventDefault()
              if (canSubmit) void handleGenerate()
              return
            }
            ac.handleKeyDown(e)
          }}
          placeholder={
            isNb3Upscale
              ? 'UPSCALE 直接放大模式：可留空直接保真放大，或填写细节增强提示词...'
              : '描述你想要生成的图片... 输入 @ 引用参考图'
          }
          rows={4}
          className="w-full px-4 py-3 bg-zinc-800 border-2 border-zinc-700 text-white placeholder-zinc-500 focus:outline-none focus:border-cyberpunk-yellow resize-none transition-[height] duration-100"
        />
        <span className="pointer-events-none absolute bottom-3 right-4 font-mono text-[9px] uppercase tracking-[0.08em] text-zinc-600" data-testid="prompt-counter">
          {prompt.length} 字 · CTRL+ENTER
        </span>
        <TokenAutocomplete
          visible={ac.visible}
          suggestions={ac.suggestions}
          selectedIndex={ac.selectedIndex}
          position={ac.position}
          theme="default"
          onSelect={ac.selectToken}
          onClose={ac.handleClose}
          onHover={ac.handleHover}
        />
        <MentionChips value={prompt} mediaRefs={genMediaRefs} theme="default" onValueChange={setPrompt} />
      </div>

      {isNb3 && (
        <Nb3WorkflowBar
          activeMode={nb3ActiveMode}
          onSelectMode={handleSelectNb3Workflow}
          thinkingLevel={typeof modelParams.nb3_thinking_level === 'string' ? modelParams.nb3_thinking_level : undefined}
          onThinkingLevelChange={handleNb3ThinkingChange}
          hints={nb3Hints}
          onApplyPromptStarter={(starter) => {
            setPrompt(prompt.trim() ? `${prompt.trim()}\n${starter}` : starter)
          }}
        />
      )}

      <ImageParamControls
        variant="cyberpunk"
        modelConfig={currentModel}
        ratio={ratio}
        onRatioChange={setRatio}
        resolution={resolution}
        onResolutionChange={handleResolutionChange}
        quality={quality}
        onQualityChange={setQuality}
        count={count}
        onCountChange={setCount}
        transparentBackground={transparentBackground}
        onTransparentBackgroundChange={handleTransparentChange}
        hideTransparentBackground={isNb3}
        ratioDisabledHint={nb3AxisConstraints?.ratioDisabledHint}
        resolutionDisabledHint={nb3AxisConstraints?.resolutionDisabledHint}
        allowedResolutions={nb3AxisConstraints?.allowedResolutions}
      />

      {/* 模型专属参数(悠船 / GPT 2.6……);NB3 已由上方 Nb3WorkflowBar 统一收拢，不重复渲染 */}
      {modelParamSpecs.length > 0 && !isNb3 && (
        <ModelParamsPanel
          specs={modelParamSpecs}
          values={modelParams}
          onChange={handleModelParamChange}
          onReset={resetModelParams}
        />
      )}

      {/* 参考图:复用 Batch 的拖拽上传 + 自动压缩 + 点击预览 */}
      <BatchRefDrop
        images={refImageObjs}
        onAdd={(img) => addReferenceImage(img.base64)}
        onRemove={(id) => removeReferenceImage(Number(id))}
        onClear={clearReferenceImages}
        onPreview={(url) => setLightbox({ urls: referenceImages, index: Math.max(0, referenceImages.indexOf(url)) })}
        preferBase64={wantsInlineBase64}
      />

      {/* 局部重绘蒙版（仅 MASK_INPAINT_MODELS 出现，含 Nano Banana 3 与 GPT 2.5/2.6） */}
      <MaskImageControl
        modelKey={currentModelKey}
        baseImageUrl={referenceImages[0]}
        maskImage={maskImage}
        onChange={handleMaskChange}
        onReplaceBaseImage={handleReplaceBaseImage}
        onNotify={(msg) => addToast({ message: msg, type: 'info', duration: 3500 })}
        onError={(msg) => addToast({ message: msg, type: 'warning' })}
        highlighted={isNb3 && nb3ActiveMode === 'mask'}
      />

      {/* M4 · 7:主按钮同尺寸同色,加角标 + 右侧 mono 快捷键 / 预计耗时 */}
      <button
        onClick={handleGenerate}
        // 拆图状态不看 prompt(空 prompt = 自动全拆),也不看当前模型(渠道钉死 SD5 Pro)。
        disabled={!canSubmit}
        className={`relative w-full py-3 font-bold text-lg uppercase tracking-tight hover:opacity-90 transition-all disabled:opacity-50 ${
          splitDraft
            ? 'bg-amber-400 text-cyberpunk-black'
            : 'bg-cyberpunk-yellow text-cyberpunk-black'
        }`}
      >
        <span aria-hidden className="st-tick st-tick-tl text-black/45">+</span>
        <span aria-hidden className="st-tick st-tick-tr text-black/45">+</span>
        <span aria-hidden className="st-tick st-tick-bl text-black/45">+</span>
        <span aria-hidden className="st-tick st-tick-br text-black/45">+</span>
        {splitDraft
          ? '拆图 // 图层分离'
          : generating
            ? `加入队列 (运行中 × ${inFlightCount})`
            : '开始生成'}
        {!splitDraft && (
          <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-black/60">
            CTRL+ENTER{expectedLabel ? ` · ${expectedLabel}` : ''}
          </span>
        )}
      </button>

      {/* 按下去之前先说清这次花谁的钱。位置照 Cursor / Codex —— 两家都把用量放在
          输入框正下方而不是顶栏,因为决策就发生在按钮前面那一刻。头部胶囊解决
          「想看时看得到」,这一条解决「按下去之前知道会发生什么」。 */}
      <BillingHintBar />

      {(resultUrls.length > 0 || runs.length > 0) && (
        <div className="flex items-center justify-between border-t-2 border-zinc-800 pt-3">
          <span className="text-xs text-zinc-500 font-mono uppercase tracking-wider" data-testid="result-summary">
            结果 · {resultUrls.length} 张
            {generating ? ` · 还有 ${inFlightCount} 个在生成` : ''}
            {failedRunCount > 0 ? ` · ${failedRunCount} 个失败` : ''}
          </span>
          <button
            type="button"
            onClick={clearResults}
            className="px-3 py-1 text-xs uppercase tracking-wider text-zinc-400 border border-zinc-700 hover:border-cyberpunk-yellow hover:text-cyberpunk-yellow transition-colors"
          >
            清空
          </button>
        </div>
      )}

      {/* M5 · 状态卡族:RUN / ERR / OK 同一张卡,运行中 → 失败 → 完成(新在前) */}
      <ResultGrid
        urls={resultUrls}
        meta={resultMeta}
        runs={runs}
        onEditFromResult={handleEditFromResult}
        onPreview={(index) => setLightbox({ urls: resultUrls, index })}
        onLayerSplit={handleLayerSplit}
        onRemoveResult={removeResult}
        onRetryRun={(id) => void handleRetryRun(id)}
        onDismissRun={dismissRun}
        expectedSecondsFor={expectedSecondsFor}
        modelLabelFor={modelLabelFor}
      />

      {/* ===== 共享预览 lightbox(←/→ 左右切换,结果区/参考图共用) ===== */}
      {lightbox && (
        <ImageLightbox
          urls={lightbox.urls}
          startIndex={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  )
}

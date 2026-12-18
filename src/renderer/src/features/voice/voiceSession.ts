// src/renderer/src/features/voice/voiceSession.ts
/**
 * 把识别控制器、朗读、播放队列接到聊天上(对应 Shinsekai 聊天运行时里
 * `runtime_asr` + dialog media 那一段):
 *   - 中间结果写进输入框,最终结果直接发出去;
 *   - 默认单次听写，只有持续对话会在回复和朗读结束后恢复;
 *   - 朗读按句排进播放队列,口型经 voiceRoute 交给宠物。
 */

import type { AsrAdapter, TranscriptionCallback } from './asr/asrAdapter'
import { createAsrAdapter } from './asr/asrRegistry'
import { commitDelayFor } from './asr/endpointing'
import { StreamingAsrController, type AsrEvent, type AsrOperation } from './asr/streamingAsrController'
import { SoundPlayer } from './audio/soundPlayer'
import type { GeneratedSpeech, TtsAdapter } from './tts/ttsAdapter'
import { TtsManager } from './tts/ttsManager'
import { generateSpeechPieces } from './tts/ttsGeneration'
import { createTtsAdapter } from './tts/ttsRegistry'
import { speechTextFromReply } from './tts/speechText'
import { PET_VOICE_NAME, routeAvatarVoice } from './voiceRoute'
import { useVoiceStore, type VoiceSettings } from './voiceStore'

export interface VoiceChatBridge {
  getDraft(): string
  setDraft(text: string): void
  canSubmit(): boolean
  /** 把文本作为一条用户消息发出去;返回 false 表示没发出去。 */
  submit(text: string): Promise<boolean>
  isRunning(): boolean
  subscribeRunning(listener: (running: boolean) => void): () => void
  subscribeContextExit?(listener: () => void): () => void
  /** 当前线程;回合结束时线程已经换了就不念(那不是这一轮的回复)。 */
  threadKey(): string | undefined
  /** 最近一轮 assistant 的最终答复(纯文本或 markdown);没有就 null。 */
  latestReply(): string | null
}

export interface VoiceSessionDeps {
  createAsrAdapter?: (
    settings: VoiceSettings,
    callback: TranscriptionCallback,
    onFault: (error: Error) => void,
  ) => AsrAdapter | Promise<AsrAdapter>
  createTtsAdapter?: (settings: VoiceSettings) => TtsAdapter
  player?: SoundPlayer
  tts?: TtsManager
  resumeDelayMs?: number
  silenceSubmitMs?: number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function joinDraft(base: string, text: string): string {
  if (!base || /\s$/.test(base)) return `${base}${text}`
  if (!text) return base
  return /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(text) ? `${base} ${text}` : `${base}${text}`
}

const OPERATION_LABELS: Record<AsrOperation, string> = {
  load: '语音识别模型加载失败',
  start: '麦克风没能启动',
  stop: '语音识别没能正常停止',
  pause: '语音识别没能暂停',
  submit: '语音输入没能发出去',
  event: '语音输入状态更新失败',
  loading: '语音输入状态更新失败',
}

export class VoiceSession {
  private controller: StreamingAsrController
  private readonly makeAsr: NonNullable<VoiceSessionDeps['createAsrAdapter']>
  private readonly asrTiming: Pick<VoiceSessionDeps, 'resumeDelayMs' | 'silenceSubmitMs'>
  private readonly player: SoundPlayer
  private readonly tts: TtsManager
  private readonly makeTtsAdapter: (settings: VoiceSettings) => TtsAdapter
  private ttsAdapter: { key: string; adapter: TtsAdapter } | null = null
  private readonly unsubscribers: (() => void)[] = []
  /** 最近一次由语音写进输入框的文字;用户自己打的字不会被语音清空。 */
  private lastWrittenDraft = ''
  /** 本次打开麦克风前的草稿。取消还原它，停录保留当前可见文字。 */
  private draftBase: string | null = null
  /** 屏幕上正在被替换的那句识别假设。用户改字之后,只在这句后面续写。 */
  private shownHypothesis = ''
  /** 用户改过当前这句之后为 true,后续中间结果不能再整段覆盖。 */
  private editLocked = false
  private awaitingReply = false
  private turnThread: string | undefined
  private speakAbort: AbortController | null = null
  private playbackSeq = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly chat: VoiceChatBridge,
    deps: VoiceSessionDeps = {},
  ) {
    this.makeAsr =
      deps.createAsrAdapter ??
      ((settings, callback, onFault) =>
        createAsrAdapter(settings.asrProvider, settings.language, callback, { onFault }))
    this.asrTiming = { resumeDelayMs: deps.resumeDelayMs, silenceSubmitMs: deps.silenceSubmitMs }
    this.makeTtsAdapter =
      deps.createTtsAdapter ??
      ((settings) =>
        createTtsAdapter(settings.ttsProvider, { voicePrompt: settings.voicePrompt, voice: settings.ttsVoice }))
    this.player = deps.player ?? new SoundPlayer(undefined, routeAvatarVoice)
    this.tts = deps.tts ?? new TtsManager()
    this.controller = this.buildController()
    const onVisibility = () => {
      if (document.hidden) this.stopListening()
    }
    window.addEventListener('blur', this.stopListening)
    document.addEventListener('visibilitychange', onVisibility)
    if (chat.subscribeContextExit) this.unsubscribers.push(chat.subscribeContextExit(this.stopListening))
    this.unsubscribers.push(
      () => window.removeEventListener('blur', this.stopListening),
      () => document.removeEventListener('visibilitychange', onVisibility),
      this.chat.subscribeRunning((running) => (running ? this.handleTurnStarted() : this.handleTurnEnded())),
      this.player.subscribeLock((locked) => useVoiceStore.getState().setAudioLocked(locked)),
      useVoiceStore.subscribe((state, previous) => {
        const next = state.settings
        const prev = previous.settings
        if (prev.continuousListening && !next.continuousListening) this.stopListening()
        if (next.asrProvider !== prev.asrProvider || next.language !== prev.language) this.restartAsr()
      }),
    )
  }

  private buildController(): StreamingAsrController {
    return new StreamingAsrController({
      adapterFactory: (callback) =>
        this.makeAsr(useVoiceStore.getState().settings, callback, (error) =>
          this.reportError(`语音识别出错: ${error.message}`),
        ),
      emitEvent: (event) => this.handleAsrEvent(event),
      submitFinal: (text) => this.submitTranscript(text),
      onError: (operation, error) => this.reportError(`${OPERATION_LABELS[operation]}: ${errorMessage(error)}`),
      commitDelayMs: (text) => commitDelayFor(text, useVoiceStore.getState().settings.sendDelayMs),
      ...this.asrTiming,
    })
  }

  /** 控制器会把适配器留在热态复用,换引擎或语言时整个换掉;原来开着就接着听。 */
  private restartAsr(): void {
    const wasEnabled = useVoiceStore.getState().asr.enabled
    this.controller.close()
    this.controller = this.buildController()
    useVoiceStore.getState().setAsr({ enabled: false, loading: false, running: false })
    useVoiceStore.getState().setCommitPending(null)
    if (!wasEnabled) return
    this.controller.userResume()
    if (this.awaitingReply) this.controller.pauseForTurn()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  readonly stopListening = (): void => {
    this.clearIdleTimer()
    if (!this.controller.enabled) return
    this.controller.userPause()
    this.resetUtterance()
  }

  cancelDictation(): void {
    if (!this.controller.enabled) return
    const before = this.draftBase
    this.stopListening()
    if (before !== null && before !== this.chat.getDraft()) this.chat.setDraft(before)
  }

  toggleListening(): void {
    const { asr } = useVoiceStore.getState()
    useVoiceStore.getState().setError(null)
    if (asr.enabled) this.stopListening()
    else if (this.chat.canSubmit()) this.controller.userResume()
  }

  /** 按住说话开始;当前发不了消息时抛错,调用方据此取消。 */
  beginHold(): void {
    if (!this.chat.canSubmit()) throw new Error('当前无法开始语音输入。')
    useVoiceStore.getState().setError(null)
    this.controller.beginHold()
  }

  async finishHold(cancel: boolean): Promise<void> {
    try {
      if (cancel && this.controller.isHolding) this.cancelDictation()
      else await this.controller.finishHold({ cancel })
    } catch (error) {
      this.reportError(errorMessage(error))
    }
  }

  stopSpeaking(): void {
    this.speakAbort?.abort()
    this.speakAbort = null
    this.player.stopVoice()
  }

  unlockAudio(): Promise<void> {
    return this.player.unlock()
  }

  dispose(): void {
    this.clearIdleTimer()
    this.stopSpeaking()
    this.controller.close()
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe()
    this.player.dispose()
  }

  private handleAsrEvent(event: AsrEvent): void {
    if (event.type === 'asr.state') {
      const { enabled, loading, running } = event
      this.clearIdleTimer()
      // 只限制等第一句话的时间。已有文字时由原有的停顿/提交计时器接管。
      if (running && !this.controller.isHolding) {
        this.idleTimer = setTimeout(this.stopListening, 30_000)
      }
      useVoiceStore.getState().setAsr({ enabled, loading, running })
      if (!loading) useVoiceStore.getState().setModelProgress(null)
      return
    }
    if (event.type === 'asr.pending') {
      useVoiceStore
        .getState()
        .setCommitPending(event.delayMs === null ? null : { delayMs: event.delayMs, since: Date.now() })
      return
    }
    if (event.type === 'asr.partial') {
      // 控制器在一次听写开始（包括 F8 和持续对话恢复）时先发空假设。
      if (!event.text) {
        this.resetUtterance()
        this.draftBase = this.chat.getDraft()
        this.lastWrittenDraft = this.draftBase
        return
      }
      if (event.text.trim()) this.clearIdleTimer()
      this.writeDraft(event.text)
    }
  }

  private resetUtterance(): void {
    this.draftBase = null
    this.lastWrittenDraft = ''
    this.shownHypothesis = ''
    this.editLocked = false
  }

  private writeDraft(text: string): void {
    const draft = this.chat.getDraft()
    if (draft !== this.lastWrittenDraft) this.editLocked = true
    const next = this.editLocked
      ? this.extendEdited(draft, text)
      : joinDraft(this.draftBase ?? draft, text)
    const extended =
      !this.editLocked
      || !this.shownHypothesis
      || text.startsWith(this.shownHypothesis)
    if (extended) this.shownHypothesis = text
    this.lastWrittenDraft = next
    if (next !== draft) this.chat.setDraft(next)
  }

  /**
   * 用户改过字之后,识别引擎若只是把这句说长了,就接上多出来的尾巴;
   * 引擎整句改写时保留用户的字,不再覆盖,也不把整句再贴一次。
   */
  private extendEdited(draft: string, text: string): string {
    if (!text) return draft
    const shown = this.shownHypothesis
    if (!shown) return joinDraft(draft, text)
    if (text.startsWith(shown)) {
      const suffix = text.slice(shown.length)
      return suffix ? joinDraft(draft, suffix) : draft
    }
    return draft
  }

  private async submitTranscript(text: string): Promise<boolean> {
    this.writeDraft(text)
    const spoken = this.chat.getDraft()
    if (!useVoiceStore.getState().settings.continuousListening) this.stopListening()
    if (!useVoiceStore.getState().settings.autoSend) {
      this.resetUtterance()
      // 只填入时没有回复要等。单次模式已关闭，不会恢复。
      this.controller.replyFinished()
      return true
    }
    if (!spoken.trim() || !this.chat.canSubmit()) {
      // 用户删空了草稿或暂时不能发送时，绝不回退到原识别结果。
      this.resetUtterance()
      return false
    }
    this.resetUtterance()
    this.awaitingReply = true
    this.turnThread = this.chat.threadKey()
    const sent = await this.chat.submit(spoken)
    if (!sent) {
      this.awaitingReply = false
      return false
    }
    // 回合可能在 send 返回前就已结束(或被拦下没真正开跑),照常收尾。
    if (!this.chat.isRunning()) this.handleTurnEnded()
    return true
  }

  private handleTurnStarted(): void {
    this.awaitingReply = true
    this.turnThread = this.chat.threadKey()
    this.stopSpeaking()
    // 键盘发送也要取消待提交，并在单次模式释放麦克风。
    if (useVoiceStore.getState().settings.continuousListening) this.controller.pauseForTurn()
    else this.stopListening()
  }

  private handleTurnEnded(): void {
    if (!this.awaitingReply) return
    this.awaitingReply = false
    const settings = useVoiceStore.getState().settings
    const sameThread = this.chat.threadKey() === this.turnThread
    const reply = settings.ttsEnabled && sameThread ? this.chat.latestReply() : null
    const speech = reply ? speechTextFromReply(reply, settings.ttsMaxChars) : ''
    if (!speech) {
      this.controller.replyFinished()
      return
    }
    void this.speak(speech, settings).finally(() => this.controller.replyFinished())
  }

  private adapterFor(settings: VoiceSettings): TtsAdapter {
    const key = settings.ttsProvider
    if (this.ttsAdapter?.key !== key) {
      this.ttsAdapter = { key, adapter: this.makeTtsAdapter(settings) }
    }
    this.ttsAdapter.adapter.switchModel({ voicePrompt: settings.voicePrompt, voice: settings.ttsVoice })
    return this.ttsAdapter.adapter
  }

  private speak(text: string, settings: VoiceSettings): Promise<void> {
    this.stopSpeaking()
    const abort = new AbortController()
    this.speakAbort = abort
    const store = useVoiceStore.getState()
    try {
      this.tts.setAdapter(this.adapterFor(settings))
    } catch (error) {
      this.reportError(`朗读引擎不可用: ${errorMessage(error)}`)
      return Promise.resolve()
    }
    store.setSpeaking(true)

    return new Promise<void>((resolve) => {
      const pending = new Map<string, GeneratedSpeech>()
      let generationDone = false
      let settled = false
      const settle = () => {
        if (settled) return
        settled = true
        unsubscribe()
        for (const speech of pending.values()) speech.release?.()
        pending.clear()
        if (this.speakAbort === abort) this.speakAbort = null
        useVoiceStore.getState().setSpeaking(false)
        resolve()
      }
      const settleIfDrained = () => {
        if (generationDone && pending.size === 0) settle()
      }
      const unsubscribe = this.player.subscribeVoiceSignal((signal) => {
        const speech = pending.get(signal.playbackId)
        if (!speech || signal.state === 'started') return
        speech.release?.()
        pending.delete(signal.playbackId)
        if (signal.state === 'failed') console.warn('[voice] 朗读播放失败', signal.error)
        settleIfDrained()
      })
      abort.signal.addEventListener('abort', settle, { once: true })

      void (async () => {
        try {
          const pieces = generateSpeechPieces(this.tts, {
            text,
            splitEnabled: settings.ttsSplitEnabled,
            maxSentenceLength: settings.ttsMaxSentenceLength,
            signal: abort.signal,
          })
          for await (const speech of pieces) {
            if (abort.signal.aborted) {
              speech.release?.()
              break
            }
            const playbackId = `tts-${++this.playbackSeq}`
            pending.set(playbackId, speech)
            this.player.playVoice(playbackId, speech.url, 1, PET_VOICE_NAME)
          }
          if (!abort.signal.aborted && this.tts.lastError) {
            this.reportError(`朗读失败: ${this.tts.lastError}`)
          }
        } catch (error) {
          if (!abort.signal.aborted) this.reportError(`朗读失败: ${errorMessage(error)}`)
        } finally {
          generationDone = true
          settleIfDrained()
        }
      })()
    })
  }

  private reportError(message: string): void {
    useVoiceStore.getState().setError(message)
  }
}

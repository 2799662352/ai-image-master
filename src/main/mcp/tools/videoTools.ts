// Seedance 视频生成 MCP 工具（catimation generate_image 同款「阻塞到完成」模式）。
//
// 设计演进（2026-06-12 v2）：
// - v1 是「提交即回 + check_video_task 轮询」双工具模式 —— 实测 codex 经常在
//   渲染完成前就停止轮询（turn 结束/自行判断「已提交」），视频出来了用户却
//   没有拿到结果。
// - v2 对齐 catimation `generate_image` 策略：stdio 桥上长工具调用是安全的
//   （坑 1 只影响 streamable HTTP；codexLaunch 配了 tool_timeout_sec=25000），
//   所以 `generate_video` 内部轮询任务直到终态才返回 —— 「生成完才回归」，
//   模型零轮询负担、不可能提前弃坑。
// - `check_video_task` 是常规续轮询：首个阻塞窗口（~75s）烧完就交还 taskId，模型
//   接着用它每 ~25s 长轮询到终态；也用于 app 重启后追旧任务。
//
// 设计演进（2026-07-02 v3）：首窗从 10 分钟压到 ~75s（对齐 generate_image 的 60s
//   首窗）。原因：阻塞期间模型不推理，用户 turn/steer 插话会排队到工具返回才处理；
//   短首窗让模型每轮 check_video_task 之间冒头一次，插话响应从 ≤10min 降到 ≤~25s。
//   可靠性不降——成片由 SeedanceTaskListener 独立落聊天，banner 明确要求继续轮询。
//
// banner 约定与 imageTools 一致：短文本、完成信号前置、显式「勿重试 /
// 勿翻文件 / 勿自检」，结尾附 machine-readable JSON 行。

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ToolRouter } from '../ToolRouter'
import { defaultVideoResolution } from '../../services/seedance/modelIds'
import type {
  CreateVideoTaskInput,
  SeedanceModelAlias,
  SeedanceTaskState,
} from '../../services/seedance/types'
import {
  SEEDANCE_DRAFT_RESOLUTION,
  agentUhdRefusal,
  supportsSeedanceDraft,
  validateSeedanceRequest,
} from '../../services/seedance/types'
import {
  ALL_VIDEO_MODEL_ALIASES,
  ALL_VIDEO_RATIOS,
  ALL_VIDEO_RESOLUTIONS,
  capabilitiesFor,
  draftTtlDaysFor,
  isBaiduContentVideoModel,
  isBaiduVideoModel,
} from '../../../types/seedance'

/**
 * 枚举取全模型并集，逐模型收窄交给 `validateSeedanceRequest`。从能力表派生而不是
 * 手填 —— 手填的那份漏过 `2.5`，`wan3` 会以同样方式漏第二次。
 */
const zEnumOf = (values: readonly string[]) => z.enum(values as [string, ...string[]])
const draftModels = ALL_VIDEO_MODEL_ALIASES.filter(supportsSeedanceDraft)
import { BAIDU_VIDEO_DIRECTIVE, MATERIAL_ROLE_DIRECTIVE, PROMPT_BASE_DIRECTIVE, SEEDANCE_26_DIRECTIVE } from './promptBaseDirective'
import { missingRequiredAtMentions } from './requireAtMentions'
import { READ_ONLY_REMOTE, WRITE_ADDITIVE_REMOTE } from './annotations'
import { coerceKlingMultiShot } from '../../../types/klingMultiShot'
import { zMultiShot } from './klingMultiShotSchema'

/** check_video_task 服务端长轮询窗口（须 < codex 工具超时，留足余量）。 */
export const CHECK_LONG_POLL_MS = 25_000
/**
 * generate_video 首个阻塞窗口。渲染典型 1–3 分钟，但我们只阻塞 ~75s 就把 taskId
 * 交还模型走 check_video_task 兜底 —— 与 generate_image 的 60s 首窗同款(见
 * GENERATE_IMAGE_BLOCKING_BUDGET_MS)。
 *
 * 为什么短:阻塞期间模型不做推理,用户的 turn/steer 插话会一直排队到工具返回才被
 * 处理;首窗压到 ~75s 后,模型每轮 check_video_task(~25s 长轮询)之间都会冒头做一次
 * 推理步,插话响应从「最长 10 分钟」降到「≤~25s」。可靠性不降:成片由
 * SeedanceTaskListener 独立推进聊天,budget-exhausted banner 也明确要求继续轮询、
 * 不重复提交。(codex 工具超时是 2000s,余量充足。)
 */
export const GENERATE_BLOCKING_BUDGET_MS = 75_000
/**
 * succeeded 后等落盘（persistence）的额外预算 —— 成功语义由渲染决定，落盘只是
 * bookkeeping，「后台保存过慢绝不阻塞任务」（坑 3）。视频已在聊天里播放、状态已
 * 广播，这里只为「快落盘」抢回本地路径塞进回包；超过预算就带 persistencePending
 * 立即返回（banner 已说明仍在后台保存）。
 */
export const PERSISTENCE_GRACE_MS = 8_000
/** 落盘等待期的短轮询窗口：让慢落盘最多 ~PERSISTENCE_GRACE_MS 即返回，而非卡满 25s 长轮询。 */
export const PERSISTENCE_POLL_MS = 2_000

/** 与 imageTools.extractCodexThreadId 相同的 _meta 提取逻辑。 */
function extractCodexThreadId(ctx: unknown): string | undefined {
  const meta = (ctx as { mcpReq?: { _meta?: unknown } } | undefined)?.mcpReq?._meta as
    | { threadId?: unknown; ['x-codex-turn-metadata']?: { thread_id?: unknown; session_id?: unknown } }
    | undefined
  if (!meta) return undefined
  const direct = typeof meta.threadId === 'string' && meta.threadId.length > 0 ? meta.threadId : undefined
  const turn = meta['x-codex-turn-metadata']
  const fromTurn =
    typeof turn?.thread_id === 'string' && turn.thread_id.length > 0
      ? turn.thread_id
      : typeof turn?.session_id === 'string' && turn.session_id.length > 0
        ? turn.session_id
        : undefined
  return direct ?? fromTurn
}

function elapsedSeconds(task: SeedanceTaskState): number {
  return Math.max(0, Math.round((Date.now() - task.createdAt) / 1000))
}

function machineLine(task: SeedanceTaskState): string {
  return JSON.stringify({
    taskId: task.taskId,
    status: task.status,
    model: task.model,
    resolution: task.resolution,
    duration: task.duration,
    ...(task.localPath ? { localPath: task.localPath } : {}),
    ...(task.videoUrl ? { videoUrl: task.videoUrl } : {}),
    ...(task.error ? { error: task.error } : {}),
    persistence: task.persistence,
  })
}

/**
 * 任务有没有挂在某个对话上。渲染层只给**有归属**的任务开气泡(进度、成片、失败都在那个
 * 气泡里),所以 `threadId` 缺席 = 没有任何对话显示它 —— 发起调用的线程不属于任何对话时
 * 就是这样(见 `ToolRouter.call`)。
 *
 * 下面的回执处处在说「用户正看着它」;没有归属时那是假话,agent 照着回复,用户就会去聊天
 * 里找一段根本不在那儿的视频。所以讲「用户看到了什么」的句子各有一份不撒谎的版本。
 * 有归属时的文字一个字都没动。图片那边同一件事见 imageTools.ts。
 */
function shownInChat(task: SeedanceTaskState): boolean {
  return typeof task.threadId === 'string' && task.threadId.length > 0
}

const NO_CHAT_REASON = 'this task is not attached to any chat in the app'
const NOT_PLAYING_IN_CHAT = `NOT playing in any chat — ${NO_CHAT_REASON}`

/** 阻塞预算烧完仍未终态：把 taskId 交还模型走 check_video_task 兜底。 */
export function buildBudgetExhaustedBanner(task: SeedanceTaskState): string {
  return [
    `⏳ generate_video STILL RUNNING after ${elapsedSeconds(task)}s — taskId: ${task.taskId}.`,
    shownInChat(task)
      ? 'The render is taking unusually long but the task is alive; the user sees a live progress bubble in the chat.'
      : `The render is taking unusually long but the task is alive; no chat shows a progress bubble for it (${NO_CHAT_REASON}).`,
    'NEXT STEP (mandatory): tell the user in ONE short line that the render is in progress, then IMMEDIATELY call check_video_task with this taskId (it long-polls ~25s server-side) and KEEP calling until DONE or FAILED. Do NOT end your turn while the render is still running — ending early is why the finished video feels delayed to the user. Do NOT resubmit generate_video.',
    machineLine(task),
  ].join('\n')
}

export function buildRunningBanner(task: SeedanceTaskState): string {
  const label = task.status === 'queued' ? 'queued (waiting for a worker)' : 'running (rendering)'
  return [
    `⏳ check_video_task — still ${label}. Elapsed: ${elapsedSeconds(task)}s.`,
    'If you have NOT yet told the user the render is in progress, say so in one short line BEFORE polling again — never leave the user in silence across multiple polls.',
    'Call check_video_task again with the same taskId (it long-polls ~25s server-side, so just call it immediately).',
    shownInChat(task)
      ? 'Do NOT resubmit generate_video — the task is alive and the user sees its progress bubble.'
      : 'Do NOT resubmit generate_video — the task is alive (no chat shows its progress).',
    machineLine(task),
  ].join('\n')
}

/**
 * 「交付优先」硬指令 —— 治「视频早出来了 agent 还在闷头 QA」(2026-07-14 实录):
 * skill 的 QA 分级(抽帧九宫格/understand_video)本身合理,但模型倾向于拿到 DONE
 * 后先静默跑完全部质检再回话,turn 在用户看来就是卡死。banner 是模型每次必读的
 * 位置,在这里强制「先一句话交付 → 出声再 QA」,与 skill 的 QA 纪律互补不冲突。
 */
const DELIVER_FIRST_VIDEO =
  'FIRST, before anything else: send the user a one-line delivery message NOW (the video is already playing in the chat; cite the saved path). Only AFTER that message may you run QA/verification (frame grids, understand_video, etc.) — and announce it briefly (e.g. 「正在快速质检…」) before starting. NEVER run silent QA before replying; the user cannot see tool calls and will think you are stuck.'

/** `DELIVER_FIRST_VIDEO` 的无归属版本:没有气泡可指,只能如实说它在哪。 */
const DELIVER_DETACHED_VIDEO =
  'Do NOT say the video is playing in the chat. State plainly in your reply that it was generated but is not displayed in any chat, and cite the saved path (or the remote URL) given here. The generation itself is COMPLETE — do NOT retry or re-generate.'

export function buildDoneBanner(task: SeedanceTaskState): string {
  const shown = shownInChat(task)
  const deliver = shown ? DELIVER_FIRST_VIDEO : DELIVER_DETACHED_VIDEO
  if (task.localPath) {
    return [
      shown
        ? '✅ generate_video DONE — video generated, saved locally, and already playing in the chat.'
        : `✅ generate_video DONE — video generated and saved locally. ${NOT_PLAYING_IN_CHAT}.`,
      `📁 SAVED FILE: ${task.localPath}`,
      deliver,
      'This path is authoritative and the task is COMPLETE — do NOT call check_video_task again, do NOT search the filesystem, and do NOT re-generate.',
      machineLine(task),
    ].join('\n')
  }
  if (task.persistence === 'failed') {
    return [
      shown
        ? '✅ generate_video DONE — video generated and playing in the chat, but the local file save FAILED.'
        : `✅ generate_video DONE — video generated, but the local file save FAILED. ${NOT_PLAYING_IN_CHAT}.`,
      task.videoUrl ? `Remote video URL (validity window unknown): ${task.videoUrl}` : '',
      deliver,
      'The generation itself is COMPLETE — do NOT retry. Mention to the user that local save failed.',
      machineLine(task),
    ]
      .filter((l) => l.length > 0)
      .join('\n')
  }
  // persistence still running: success is decided by the render — never make
  // the agent wait on bookkeeping (pitfalls doc, lesson 3).
  return [
    shown
      ? '✅ generate_video DONE — video generated and already playing in the chat.'
      : `✅ generate_video DONE — video generated. ${NOT_PLAYING_IN_CHAT}.`,
    'Local file save is still finishing in the background (persistencePending) — treat this task as COMPLETE; do NOT retry.',
    deliver,
    shown
      ? 'If you genuinely need the saved path, call check_video_task ONCE more in ~10s; otherwise just confirm to the user.'
      : 'Call check_video_task ONCE more in ~10s to get the saved path — it is the only way to point at this video.',
    machineLine(task),
  ].join('\n')
}

export function buildFailedBanner(task: SeedanceTaskState): string {
  return [
    `❌ generate_video FAILED — ${task.error ?? 'upstream reported failure without a reason'}.`,
    shownInChat(task)
      ? 'The user sees the failure in the chat bubble. You may retry ONCE with an adjusted prompt if the error suggests a content/parameter problem; otherwise report the error to the user.'
      : `No chat shows this failure (${NO_CHAT_REASON}), so report the error in your reply. You may retry ONCE with an adjusted prompt if the error suggests a content/parameter problem.`,
    machineLine(task),
  ].join('\n')
}

export function buildUnknownTaskBanner(taskId: string): string {
  return [
    `❌ check_video_task — unknown taskId: ${taskId}.`,
    'Tasks live in memory and are dropped after app restart or ~30 minutes past completion.',
    'If the video never appeared in the chat, submit a NEW generate_video call; do not keep checking this id.',
    JSON.stringify({ taskId, status: 'unknown' }),
  ].join('\n')
}

function buildErrorBanner(tool: string, error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error)
  return [
    `❌ ${tool} failed: ${msg}`,
    JSON.stringify({ ok: false, error: msg }),
  ].join('\n')
}

function textResult(text: string): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text }] }
}

type ToolContent = Array<
  | { type: 'text'; text: string }
  | { type: 'resource_link'; uri: string; name: string; mimeType: string; description: string }
>

/** succeeded 任务的统一回包：DONE banner + 本地文件 resource_link。 */
/** 样片成功后提醒 agent 下一步是出成片,而不是从头再生成一次。 */
export const DRAFT_NEXT_STEP =
  'This is a 480p 样片 (draft). Show it to the user; if they are happy, call finalize_video_draft with this ' +
  'taskId to render the 1080p final (valid 7 days). To change the prompt/materials, make a NEW draft instead.'

/**
 * 成片必须发给样片所在的渠道(网关按「本人 + 同一上游 + 已成功」查样片):Roneyun-cn 的 2.5 样片
 * 要带上它的模型名,不然会按默认的 "2.5"(火山)去找而 `task_origin_not_exist`。
 */
function draftNextStep(task: SeedanceTaskState): string {
  const ttlDays = draftTtlDaysFor(task.model)
  const base = ttlDays === 7 ? DRAFT_NEXT_STEP : DRAFT_NEXT_STEP.replace('valid 7 days', `valid ${ttlDays} days`)
  if (task.model !== '2.5' && supportsSeedanceDraft(task.model)) {
    return `${base} Also pass model "${task.model}" to finalize_video_draft and use the same billing pool that made this draft.`
  }
  return base
}

function doneContent(task: SeedanceTaskState): { content: ToolContent } {
  const content: ToolContent = [
    { type: 'text', text: task.draft ? `${buildDoneBanner(task)}\n${draftNextStep(task)}` : buildDoneBanner(task) },
  ]
  if (task.localPath) {
    content.push({
      type: 'resource_link',
      uri: pathToFileURL(task.localPath).href,
      name: path.basename(task.localPath),
      mimeType: 'video/mp4',
      description: shownInChat(task)
        ? 'Generated video saved locally (also playing in app chat + history).'
        : 'Generated video saved locally (not playing in any chat).',
    })
  }
  return { content }
}

/**
 * 阻塞轮询任务直到终态（catimation「生成完才回归」策略）。
 * - 每轮复用 check_video_task 的服务端长轮询（≤25s，状态一变即醒）；
 * - succeeded 后再给落盘 PERSISTENCE_GRACE_MS 预算，烧完即返回
 *   （banner 自带 persistencePending 文案，绝不让模型等 bookkeeping）；
 * - 总预算 GENERATE_BLOCKING_BUDGET_MS 烧完返回当前快照，由调用方给
 *   handoff banner 转 check_video_task 兜底。
 */
async function waitForTerminal(
  router: ToolRouter,
  taskId: string,
  codexThreadId: string | undefined,
): Promise<SeedanceTaskState | null> {
  const startedAt = Date.now()
  let persistenceWaitStart: number | null = null
  while (true) {
    // 落盘等待期用短轮询（PERSISTENCE_POLL_MS），渲染期用默认长轮询：慢落盘最多
    // 等 ~PERSISTENCE_GRACE_MS 就带 persistencePending 返回，绝不卡满 25s。
    const callParams =
      persistenceWaitStart !== null ? { taskId, pollMs: PERSISTENCE_POLL_MS } : { taskId }
    const res = (await router.call('check_video_task', callParams, codexThreadId)) as {
      found: boolean
      task?: SeedanceTaskState
    }
    if (!res.found || !res.task) return null
    const task = res.task
    if (task.status === 'failed') return task
    if (task.status === 'succeeded') {
      if (task.persistence !== 'running') return task
      persistenceWaitStart ??= Date.now()
      if (Date.now() - persistenceWaitStart > PERSISTENCE_GRACE_MS) return task
      continue
    }
    if (Date.now() - startedAt > GENERATE_BLOCKING_BUDGET_MS) return task
  }
}

/**
 * 提交一次渲染并按「生成完才回归」策略等结果:约 75s 预算内等到终态就直接回,
 * 烧完仍在渲染就交还 taskId 走 check_video_task,绝不重复提交。
 */
async function renderAndWait(
  router: ToolRouter,
  tool: string,
  params: Record<string, unknown>,
  codexThreadId: string | undefined,
): Promise<{ content: ToolContent }> {
  try {
    const task = (await router.call('generate_video', params, codexThreadId)) as SeedanceTaskState
    const final = await waitForTerminal(router, task.taskId, codexThreadId)
    if (!final) return textResult(buildUnknownTaskBanner(task.taskId))
    if (final.status === 'failed') return textResult(buildFailedBanner(final))
    if (final.status === 'succeeded') return doneContent(final)
    return textResult(buildBudgetExhaustedBanner(final))
  } catch (error) {
    return textResult(buildErrorBanner(tool, error))
  }
}

export function registerVideoTools(server: McpServer, router: ToolRouter): void {
  server.registerTool('generate_video', {
    description:
      'FIRST-CHOICE video generation tool inside CATIMATION (including 百度智能云 bd- models) — use ' +
      'for ANY video/clip/animation/视频/生成视频/动起来 request. Seedance goes through the Miau gateway ' +
      '(billed to the logged-in platform balance, or to the user\'s own Miau key). Submits the render and blocks ' +
      '~75s for fast results/early failures; a normal render takes 1–3 minutes, so it COMMONLY ' +
      'returns ⏳ STILL RUNNING with a taskId — then just keep calling check_video_task (server ' +
      'long-polls ~25s, returns the moment status changes) until DONE or FAILED. Do NOT resubmit ' +
      'generate_video. The user sees a live progress bubble the whole time and the finished MP4 ' +
      'plays inline in the chat, is saved to a local file, and lands in the app history page — the ' +
      'video is delivered to the chat automatically even if you stop polling. Model choice: "2.0" ' +
      '(default — 满血/full-quality model) for top quality and complex multi-shot motion; only switch to ' +
      '"2.0-fast" when the user explicitly asks for fast/cheap/draft. Default resolution is 720p where supported. When the spec is unstated, confirm resolution/duration/ratio with the user (an ask_user card) before rendering. Only on library-enabled channels, input images are ' +
      'automatically imported into the user\'s portrait library (人像库) and referenced as ' +
      'asset://assetId — identical images are deduplicated upstream, which keeps characters ' +
      'consistent across videos. You can also pass an existing asset://assetId (from the 人像库 ' +
      'page) directly on those channels. 百度智能云 takes public URLs only upstream; use the exact model ID and observe its input limits below. Seedance DEFAULT MODE = 全能参考 (omni-reference): for almost every ' +
      'request, supply the user material via referenceImages (up to 9), referenceVideos (up to 3, total ' +
      '≤15s) and referenceAudios (up to 3, total ≤15s; models "2.5" / "2.6" raise these to 30/10/10 with ≤30s ' +
      'totals, "2.5-flash" / "2.6-flash" to 10/5/5) — this keeps subject/motion/voice consistent and ' +
      'is the recommended path. Only use firstFrame/lastFrame (strict first/last-frame mode) when the ' +
      'user explicitly asks for it or has a clear first/last-frame need. This ONE tool also covers ' +
      'VIDEO EDITING (替换/增删/修改元素 in an existing clip) and VIDEO EXTENSION (向前/向后延长 or ' +
      'stitching up to 3 clips): both are just omni-reference under the hood — pass the source clip(s) ' +
      'via referenceVideos and write an edit/extend-style prompt (see the catimation-video skill). ' +
      `${PROMPT_BASE_DIRECTIVE} ${MATERIAL_ROLE_DIRECTIVE} In ` +
      'the prompt, refer to materials as "@Image1 / @Video1 / @Audio1" with a space on each side, never by ' +
      'assetId. Every attached reference MUST be named that way or the call is rejected. ' +
      'The prompt is sent VERBATIM: the runtime does not rewrite, reflow, or strip the @ (an old chip 【@图片1】 is converted to ' +
      '@Image1). @图片N / <图片1> / bare 图片1 do not count. Note: real ' +
      'human faces cannot be used as references directly — use a 人像库 asset:// (virtual avatar) or a ' +
      'previously Seedance-generated clip. ' +
      'SPECIAL VARIANT: model "depth" (深度捕捉) is not a generator — it converts ONE existing video into a ' +
      'grayscale depth video (see the model parameter); every other input rule above does not apply to it. ' +
      'Depth is SLOW and scales with the source length (measured: 5 s clip ~1.5 min, 60 s clip ~22 min, a 180 s clip ' +
      'had not finished after 34 min) — trim the source to what is needed (usually <=60 s) first; the app polls a depth ' +
      'task for up to 50 minutes.',
    annotations: WRITE_ADDITIVE_REMOTE,
    inputSchema: z.object({
      prompt: z.string().min(1).describe(
        'Video description. Supports shot language (运镜/景别), dialogue lines, and -- style ' +
        'parameters appended at the end. If referenceImages / referenceVideos / referenceAudios are set, ' +
        'the prompt MUST name each one as @Image1 / @Video1 / @Audio1 with a space on each side. Omitting @ is rejected.',
      ),
      model: zEnumOf(ALL_VIDEO_MODEL_ALIASES.filter((alias) => alias !== 'seed-audio-1.5')).optional().describe(
        'Default "2.0" (full quality, complex motion, 1080p). "2.0-fast" for explicitly requested fast/cheap; "2.0-mini" cheapest (both 480p/720p). ' +
        '"2.5": up to 30s, 30/10/10 materials, edit/extend, audio-only refs, no subtitle erase; 720p cap with own key, 1080p on platform balance. ' +
        '"2.5-flash": cheaper 2.5, same duration and modes but 480p/720p only, 10/5/5 materials, no draft. ' +
        SEEDANCE_26_DIRECTIVE +
        '"cn-seedance-2.0" / "cn-seedance-2.0-fast" / "cn-seedance-2.0-mini" / "cn-seedance-2.5": Roneyun-cn equivalents; only use when requested or already in use. ' +
        'PUBLIC URLs only (asset:// resolved to public URLs or rejected; no portrait registration); draft only on "cn-seedance-2.5". ' +
        '"dreamina-seedance-2-0" / "dreamina-seedance-2-0-fast" / "dreamina-seedance-2-0-mini" / "dreamina-seedance-2-5" / "dreamina-seedance-2-5-flash": apihk equivalents, PUBLIC URLs only, NO web search. ' +
        'Only "dreamina-seedance-2-5" supports draft on apihk; it accepts 1080p on either wallet and forces adaptive ratio for frames/edit/extend. Use apihk only on request or after asking the user. ' +
        '"wan3" = 阿里万相 3.0: 2–30s or -1, 10/5/5 materials, 480p/720p/1080p (¥0.3/0.6/1.2 per second), one document/web link, adaptive by default, no 21:9, edit/extend, subtitle erase or portrait library. ' +
        '"wan3-prime": identical capabilities, higher tier (¥0.4/0.8/1.6 per second). ' +
        '"happywan": 2–45s or -1, 50/10/10 materials, 480p/720p/1080p (¥0.3/0.6/1.2 per second), adaptive default, 21:9, audio-only refs and edit/extend (extend = videos only); no documentOrLink/seed/webSearch/portrait library. ' +
        '"happywan-prime": faster, identical capabilities (¥0.45/0.9/1.8 per second). ' +
        '"kling4" = 可灵 4.0: 3–30s fixed, 720p/1080p/2k, 16:9/9:16/1:1/21:9/adaptive, text / firstFrame / firstFrame+lastFrame ONLY. No reference images, videos, audio, seed, web search or asset://. ' +
        'Local files and https URLs relayed to public URLs; platform balance ¥1.2/s at 720p, ×1.5 at 1080p, ×1.8 at 2k. "kling4-omni": same plus 10 images + 5 videos (≤30s combined); video input adds to billed seconds. ' +
        '"kling45" = 可灵 4.5 Preview (TokenHub): only when requested, text, frames or 1–9 referenceImages (never both; cite them @Image1…), 3–45s fixed, ONLY 480p/1080p (¥0.40/1.50 per second), 16:9/9:16/1:1/21:9/4:3/3:4 (first/last frame ignores ratio); supports draft (480p->1080p, 14d, either wallet); no reference video/audio, multiShot, web search or asset://. Avoid large Kling batches (~5 concurrent tasks). ' +
        `${BAIDU_VIDEO_DIRECTIVE} ` +
        '"seed-audio-1.5" is workbench-only; skill seed-audio-1-5-pe only rewrites text. ' +
        '"depth" = 深度捕捉: converts ONE source video to grayscale depth (near bright, far dark) for motion/structure reference. Pass exactly one referenceVideos item (local ≤100 MB or https; compress with ffmpeg-win first if needed); ' +
        'no images, audio, frames or taskMode. All resolutions give the same output and flat fee (¥0.5 via balance or Miau key); duration, ratio, generateAudio and prompt ignored. Use "深度捕捉" as required prompt.',
      ),
      resolution: zEnumOf(ALL_VIDEO_RESOLUTIONS).optional().describe(
        'Default 720p (bd-minimax-* 768p, bd-magi-2 1080p; explicitly choose 480p or 1080p for kling45). 2k only for kling4, kling4-omni or bd-minimax-h3. Do NOT pass "4k": this tool refuses it. The USER must confirm twice in the video workbench UI.',
      ),
      ratio: zEnumOf(ALL_VIDEO_RATIOS).optional().describe(
        'Default 16:9 (bd-wan3.0-video* / bd-happywan* default adaptive). 21:9 not for wan3 or bd-kling-3.0-turbo. 4:3/3:4 supported by kling45 and bd-kling-4.0* but not kling4/kling4-omni. taskMode forces adaptive.',
      ),
      // 朴素整数区间而非 union:后者转成 JSON Schema 是 anyOf，客户端校验器对它支持参差，
      // 实测有客户端拿它校验 -1 直接判失败，按模型收窄交给 validateSeedanceRequest。
      duration: z.number().int().min(-1).max(45).optional().describe(
        'Seconds, default 5. Seedance 2.0: 4–15; 2.5/2.6 incl. Flash: 4–30; wan3: 2–30; HappyWan: 2–45. These also allow -1 (smart). Kling 4.0: 3–30, kling45: 3–45; for bd- fixed durations see model.',
      ),
      taskMode: z.enum(['edit', 'extend']).optional().describe(
        'Seedance 2.5 or 2.6 (including Flash) and HappyWan only, including available bd- aliases. "edit" rewrites a video, "extend" continues it (HappyWan extend takes videos only). Both require ≥1 referenceVideos and force adaptive ratio; "edit" forces duration -1.',
      ),
      generateAudio: z.boolean().optional().describe('Generate soundtrack/voice audio. Default true; ignored by bd-magi-2.'),
      firstFrame: z.string().optional().describe('STRICT first/last-frame mode only — use ONLY when the user explicitly wants a fixed first frame. First-frame image: local file path, data: URL, https URL, or asset://assetId (portrait library). No client-side size cap — large local files are relayed automatically; if a file exceeds what upstream accepts, upstream says so.'),
      lastFrame: z.string().optional().describe('Last-frame image (requires firstFrame except on bd-minimax-*). Same formats as firstFrame.'),
      referenceImages: z.array(z.string()).max(50).optional().describe(
        '全能参考 (DEFAULT mode): up to 9 reference images (30 with "2.5" / "2.6", 10 with "2.5-flash" / "2.6-flash" / wan3, 50 with "happywan") for subject/style consistency (人物/角色一致性). ' +
        'Prefer this over firstFrame for almost every request. If the user attached image paths in the ' +
        'prompt, pass them here. asset://assetId from the portrait library also works. ' +
        'LOOK BEFORE YOU WRITE: view_image ONE representative reference first, then write the prompt from ' +
        'what you actually see (subject, framing, palette, wardrobe). A prompt inferred from the filename ' +
        'contradicts the picture, and the model follows the picture. This does NOT conflict with the rule ' +
        'against batch-opening generated OUTPUTS — those the user is already looking at; this is your INPUT, ' +
        'and one look is what makes the prompt match it.',
      ),
      // 上限取全模型并集（2.5 的 10），逐模型收窄交给下面的 validateSeedanceRequest。
      // 写死 3 的话，2.5 的第 4 段视频在 zod 就被拒了，压根走不到那个能给出
      // 「模型 X 最多 N 段」这种可执行报错的地方。
      referenceVideos: z.array(z.string()).max(10).optional().describe(
        '全能参考: up to 3 reference videos (motion/style), local path / URL / asset://assetId. Each 4–15s, ' +
        'COMBINED total duration ≤15s — models "2.5" / "2.6" raise this to 10 videos combined ≤30s ("2.5-flash" / "2.6-flash": 5). ' +
        'No client-side size cap (large local files are relayed automatically). ' +
        'For model "depth" this is the ONE source video to convert (exactly 1 item; local files over 100 MB are rejected up front; asset:// is not accepted).',
      ),
      referenceAudios: z.array(z.string()).max(10).optional().describe(
        '全能参考: up to 3 reference audios (lip-sync/voice), local path / URL / asset://assetId. Each 4–15s, ' +
        'COMBINED total duration ≤15s — models "2.5" / "2.6" raise this to 10 audios combined ≤30s ("2.5-flash" / "2.6-flash": 5), and ' +
        '2.5 and 2.6 (including Flash) accept audio-only references. No client-side size cap (large local files are relayed automatically).',
      ),
      referenceVideo: z.string().optional().describe('Deprecated single alias for referenceVideos — prefer referenceVideos.'),
      referenceAudio: z.string().optional().describe('Deprecated single alias for referenceAudios — prefer referenceAudios.'),
      documentOrLink: z.string().optional().describe(
        'wan3 / wan3-prime and bd-wan3.0-video / bd-wan3.0-video-prime ONLY. One document or web-page URL used as reference (upstream allows exactly one, and it '
        + 'cannot be combined with a first/last frame). Pass a plain http(s) URL — document vs web page is '
        + 'decided by the path extension (pdf/doc/docx/xls/xlsx/ppt/pptx/txt/md/key/pages/numbers = document). '
        + 'Ignored by Seedance models.',
      ),
      outputFormat: z.enum(['mp4', 'mov']).optional().describe(
        '"2.6", "2.6-flash" or "dreamina-seedance-2-5" ONLY: output container "mp4" (default) or "mov" (post-production; some players cannot open it). Ignored by other models and by draft.',
      ),
      draft: z.boolean().optional().describe(
        'Seedance "2.5" / "cn-seedance-2.5" (platform balance ONLY), or "dreamina-seedance-2-5" / "bd-seedance-2.5" / "kling45" (either wallet). true = render a 480p 样片 (draft preview, billed as normal '
        + '480p) to check composition/motion first. Resolution is forced to 480p. If the user likes it, call '
        + 'finalize_video_draft with the SAME model, taskId and wallet to get the 1080p final (7d; kling45 14d) — do NOT regenerate from '
        + 'scratch. Use it when the user wants to preview cheaply, or for expensive long takes. '
        + '(Seedance 2.5 users can instead upgrade a draft to 4K via "生成 4K 成片" in the workbench and confirming twice; kling45 is 1080p only.)',
      ),
      multiShot: zMultiShot(),
    }),
  }, async (params, ctx?: unknown) => {
    // 提交前按模型能力自查（4k/1080p 归属、时长区间、taskMode 前提、素材上限）。
    // 这些上游都会 400，但那时用户已经等过一次往返、看到的是一张失败卡片。
    const p = params as Omit<CreateVideoTaskInput, 'multiShot'> & { multiShot?: unknown }
    if (p.draft && !supportsSeedanceDraft(p.model)) {
      return textResult(buildErrorBanner('generate_video', new Error(`draft (样片) is unavailable for ${p.model ?? '2.0'}. Supported models: ${draftModels.join(' / ')}.`)))
    }
    // 分镜:{type:'off'} / 没带 shots 的 customize 都归一成「没有」,以后各层只认归一后的形状。
    // 但 customize 却没给镜头是明确的误用,不能悄悄退成单镜头(用户会拿到一条没分镜的片子)。
    const multiShot = coerceKlingMultiShot(p.multiShot)
    const rawType = (p.multiShot as { type?: unknown } | undefined)?.type
    if (rawType === 'customize' && !multiShot) {
      return textResult(buildErrorBanner('generate_video', new Error('multiShot.type "customize" needs a non-empty `shots` array.')))
    }
    const model = p.model ?? '2.0'
    const caps = capabilitiesFor(model)
    const resolution = p.draft ? SEEDANCE_DRAFT_RESOLUTION : p.resolution ?? defaultVideoResolution(model)
    // 与 runtime.buildContent 一致：首尾帧计入图片数量，旧单数字段追加在数组末尾。
    const frames = Number(!!p.firstFrame) + Number(!!p.lastFrame)
    const videos = [...(p.referenceVideos ?? []), ...(p.referenceVideo ? [p.referenceVideo] : [])]
    const audios = [...(p.referenceAudios ?? []), ...(p.referenceAudio ? [p.referenceAudio] : [])]
    const errors = validateSeedanceRequest(model, {
      resolution,
      // 分镜要和总时长对账:没传时长时运行时按 5 秒(taskManager.shapeDefaults),这里同口径,
      // 否则自定义分镜会被说成「需要先确定视频总时长」。没有分镜时保持原样(undefined 不校验)。
      duration: p.duration ?? (multiShot ? 5 : undefined),
      taskMode: p.taskMode,
      images: (p.referenceImages?.length ?? 0) + frames,
      videos: videos.length,
      audios: audios.length,
      multiShot,
      prompt: p.prompt,
    })
    if (isBaiduVideoModel(model)) {
      if (p.ratio && !p.taskMode && !caps.ratios.includes(p.ratio) && !(isBaiduContentVideoModel(model) && p.ratio === 'adaptive')) {
        errors.push(`${model} 仅支持 ${caps.ratios.join(' / ')} 画幅`)
      }
      if (p.documentOrLink && (!caps.documentSlot || frames)) {
        errors.push(`${model} 仅万相 3.0 非首尾帧模式支持文档 / 网页链接`)
      }
      if (isBaiduContentVideoModel(model)) {
        if (p.referenceImages?.length && !caps.modes.includes('reference_images')) {
          errors.push(`${model} 不支持参考图${caps.maxImages ? '，请用 firstFrame / lastFrame' : ''}`)
        }
        if (frames && p.referenceImages?.length) errors.push(`${model} 首尾帧与参考图不能混用`)
        if (model.startsWith('bd-kling-') && p.lastFrame && !p.firstFrame) {
          errors.push(`${model} 设置尾帧时必须同时提供首帧`)
        }
      }
    }
    if (errors.length > 0) {
      return textResult(buildErrorBanner('generate_video', new Error(errors.join('；'))))
    }
    // 4K 只有用户本人能在工作台里二次确认 —— AI 的调用到这里就挡下,什么都不提交。
    // 放在能力校验之后:模型本来就不支持 4K 时(如深度捕捉)要说真正的原因,别说成「要用户确认」。
    // (主进程 `generate_video` 入口还有同一道闸;这里是为了让模型第一时间拿到清楚的回执。)
    const uhdRefusal = agentUhdRefusal(p)
    if (uhdRefusal) {
      return textResult(buildErrorBanner('generate_video', new Error(uhdRefusal)))
    }
    const atMention = missingRequiredAtMentions({ ...p, referenceVideos: videos, referenceAudios: audios })
    if (atMention) {
      return textResult(buildErrorBanner('generate_video', new Error(atMention)))
    }
    // 把归一后的分镜写回去(没有就删掉这个键),主进程那一层不必再认 'off'。
    const { multiShot: _raw, ...rest } = params as Record<string, unknown>
    if (isBaiduVideoModel(model)) {
      rest.resolution = resolution
      rest.ratio = p.ratio ?? caps.defaultRatio
    }
    return renderAndWait(router, 'generate_video', multiShot ? { ...rest, multiShot } : rest, extractCodexThreadId(ctx))
  })

  server.registerTool('finalize_video_draft', {
    description:
      'Turn a finished 样片 (a 480p draft made with generate_video draft:true) into the 1080p FINAL ' +
      'video. Pass ONLY the draft\'s taskId and original model: upstream reuses the draft\'s prompt, references, duration, ratio, ' +
      'seed and audio setting — they cannot be changed or resent (to change anything, make a new draft). ' +
      'Valid 7 days (14 days for kling45); platform balance only for 2.5 / cn-seedance-2.5 ("dreamina-seedance-2-5", "bd-seedance-2.5" and "kling45" work on either wallet), same billing pool ' +
      'that made the draft. Always 1080p: a 4K final (Seedance 2.5 only; kling45 is 1080p only) needs the USER to click "生成 4K 成片" in the workbench and ' +
      'confirm twice — there is no parameter for it and you cannot confirm on their behalf. Blocks and reports like generate_video.',
    annotations: WRITE_ADDITIVE_REMOTE,
    inputSchema: z.object({
      taskId: z.string().trim().min(1).describe('taskId of the SUCCEEDED draft — the task_… id generate_video returned.'),
      model: zEnumOf(draftModels).optional().describe(
        'Same model as the draft. Default "2.5"; use "cn-seedance-2.5", "dreamina-seedance-2-5", "bd-seedance-2.5", or "kling45".',
      ),
    }),
  }, async (params, ctx?: unknown) => {
    const { taskId, model } = params as { taskId: string; model?: SeedanceModelAlias }
    return renderAndWait(
      router,
      'finalize_video_draft',
      // 走 generate_video 同一条主进程链路;成片的组包在传输层按 fromDraftTaskId 换成 draft_task。
      // 只转发有样片能力的模型，沿用缺省 "2.5"。不从入参接收成片分辨率。
      {
        prompt: '由样片生成成片',
        model: supportsSeedanceDraft(model) ? model : '2.5',
        fromDraftTaskId: taskId.trim(),
      },
      extractCodexThreadId(ctx),
    )
  })

  server.registerTool('check_video_task', {
    description:
      'FALLBACK poller for a generate_video task — normally NOT needed because generate_video ' +
      'blocks until the video is done. Use it ONLY when generate_video returned a STILL RUNNING ' +
      'handoff (with a taskId), or to re-check a task after an unexpected interruption. Long-polls ' +
      'server-side for up to ~25s and returns AS SOON AS the status changes; keep calling until ' +
      'DONE or FAILED. Returns queued/running progress, the final saved MP4 path on success, or ' +
      'the upstream error on failure.',
    annotations: READ_ONLY_REMOTE,
    inputSchema: z.object({
      taskId: z.string().min(1).describe('Task id returned by generate_video.'),
    }),
  }, async (params, ctx?: unknown) => {
    const codexThreadId = extractCodexThreadId(ctx)
    try {
      const result = (await router.call('check_video_task', params, codexThreadId)) as {
        found: boolean
        task?: SeedanceTaskState
      }
      if (!result.found || !result.task) {
        return textResult(buildUnknownTaskBanner(String((params as { taskId?: unknown }).taskId ?? '')))
      }
      const task = result.task
      if (task.status === 'failed') return textResult(buildFailedBanner(task))
      if (task.status === 'succeeded') return doneContent(task)
      return textResult(buildRunningBanner(task))
    } catch (error) {
      return textResult(buildErrorBanner('check_video_task', error))
    }
  })
}

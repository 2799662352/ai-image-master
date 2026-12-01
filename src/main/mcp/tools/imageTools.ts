import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ToolRouter } from '../ToolRouter'
import { imageTaskManager, type ImageTaskManager, type ImageTaskState } from './imageTaskRegistry'
import { IMAGE_CHANNEL_IDS } from '../../../shared/imageChannels'
import { IMAGE_PROMPT_BASE_DIRECTIVE } from './promptBaseDirective'
import { READ_ONLY_REMOTE, WRITE_ADDITIVE_REMOTE } from './annotations'
import { buildChannelModelParamsSchema } from './modelParamsSchema'

/** generate_images 批量任务的结果形状(存进 registry,check_image_task 据此重建 banner)。 */
interface BatchTaskResult {
  successes: unknown[]
  failures: Array<{ index: number; error: string }>
  savedPaths: string[]
}

/**
 * generate_image 阻塞预算 —— 「短阻塞 + handoff 轮询」混合模型。
 *
 * 背景:裸阻塞到终态(实测一张图 ~6 分钟)会让 agent 整段静默,体验差;而早期 45s 又偏
 * 短、且会暴露「codex 拿到 STILL RUNNING 就结束 turn / 自判已提交而不轮询」的弃坑风险。
 * 折中:阻塞 1 分钟 —— 足够接住快渲染直接返回 ✅ DONE,又不会把 agent 闷死太久。超过 1
 * 分钟仍在渲染就把 taskId 交还(⏳ STILL RUNNING),agent 立刻回话(「已提交,正在生成」)
 * 并由 check_image_task 兜底长轮询到完成。
 *
 * 兜底能真正触发的两个保证:① firstPartySkills 明确要求收到 STILL RUNNING 后用
 * check_image_task 轮询到 DONE/FAILED;② check_image_task 服务端长轮询(见下),状态一变
 * 立即返回,使「再调一次」即可拿到结果,降低弃坑概率。期间用户在 app 聊天里始终看到
 * 「生成中」气泡(渲染层独立链路),图最终一定会出现,与 agent 是否轮询无关。
 */
export const GENERATE_IMAGE_BLOCKING_BUDGET_MS = 60_000
/** check_image_task 服务端长轮询窗口(须 < codex 工具超时,留足余量)。 */
export const CHECK_IMAGE_LONG_POLL_MS = 25_000
/** One MCP batch may contain up to 20 prompts; renderer executes them through a bounded worker pool. */
export const GENERATE_IMAGES_MAX_PROMPTS = 20

export interface ImageToolsOptions {
  /** 注入图片任务管理器(测试用);默认进程级单例。 */
  manager?: ImageTaskManager
  /** 注入阻塞预算(测试用)。 */
  blockingBudgetMs?: number
  /** 注入长轮询窗口(测试用)。 */
  checkLongPollMs?: number
}

type ImageToolContent = Array<
  | { type: 'text'; text: string }
  | { type: 'resource_link'; uri: string; name: string; mimeType: string; description: string }
>

function elapsedSeconds(task: ImageTaskState): number {
  return Math.max(0, Math.round((Date.now() - task.createdAt) / 1000))
}

/** Windows is the production target, but CI may interpret saved paths on Linux. */
function basenameFromSavedPath(filePath: string): string {
  return path.win32.basename(filePath)
}

/** Best-effort image mime from a saved filename, for the resource_link block. */
function mimeFromPath(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.svg':
      return 'image/svg+xml'
    default:
      return 'image/png'
  }
}

/**
 * Pull the Codex thread UUID out of an MCP tool-call context. Codex puts it on
 * the raw request's `_meta` (NOT under `params._meta`): both as a top-level
 * `_meta.threadId` and inside `_meta["x-codex-turn-metadata"].thread_id`. We
 * read both for resilience across codex versions. Returns `undefined` when the
 * metadata isn't present (older codex / manual calls) so the caller falls back.
 */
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

/** Extract the saved local file paths from the renderer's generate result. */
function collectPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((p): p is string => typeof p === 'string' && p.length > 0)
}

/**
 * 「交付优先」硬指令 —— 治「图早出来了 agent 还在闷头 QA」(2026-07-14 实录):
 * skill 的四项验收自检本身合理,但模型倾向于拿到 DONE 后先静默跑完全部质检再回话,
 * turn 在用户看来就是卡死。banner 是模型每次必读的位置,在这里强制「先一句话交付 →
 * 出声再 QA」;与下方「勿批量 view_image」的上下文保护条款配合(QA 需要看图时,
 * 出声后最多看 1 张代表图)。
 */
const DELIVER_FIRST_IMAGE =
  'FIRST, before anything else: send the user a one-line delivery message NOW (the image is already visible in the chat; cite the saved path). Only AFTER that message may you run any QA/self-review — and announce it briefly (e.g. 「正在快速质检…」) before starting. NEVER run silent QA before replying; the user cannot see tool calls and will think you are stuck.'

/**
 * 没有对话认领这次调用时(`ImageTaskState.detached`)换上的说法。
 *
 * 这个文件里的回执处处在说「用户已经看到图了」—— 对有归属的调用是真话:渲染层在发起它的
 * 对话里开了气泡。没有归属时图照常生成、照常保存,但**不在任何对话里显示**;agent 照原话
 * 回复,用户就会去聊天里找一张根本不在那儿的图。所以凡是讲「用户看到了什么」的句子都有
 * 一份不撒谎的版本;其余(路径、别重试、别批量 view_image)照旧。
 *
 * 有归属时的文字一个字都没动 —— 那是每天几千次调用读到的话,不该因为这个分支而漂移。
 */
const NO_OWNER_REASON = 'this call came from a thread that belongs to no chat in the app'
const NOT_SHOWN_IN_CHAT = `NOT shown in any chat — ${NO_OWNER_REASON}`
const DELIVER_DETACHED_IMAGE =
  'Do NOT say the image is visible in the chat. State plainly in your reply that it was generated but is not displayed in any chat, and say where it is: the saved path(s) when listed here, otherwise the app history page. The generation itself is COMPLETE — do NOT retry or re-generate.'
const NO_BATCH_VIEW_DETACHED =
  'Do NOT batch-open these files with view_image — viewing them injects multi-MB base64 into context that can kill the thread (request_too_large). If a visual check is genuinely required (or the user asks), view at most ONE representative image.'

/**
 * Build the plain-text result the agent actually reads. Kept deliberately short
 * (well under Codex's ~10 KiB / 256-line tool-result cap, openai/codex#6544) and
 * front-loaded with the completion signal + exact location so the agent treats
 * the call as DONE and never re-hunts for the file via `query_history` or a
 * filesystem search. A trailing compact JSON line preserves the machine-readable
 * `{ ok, count, model, historyId, paths, dir }` contract (plus
 * `shownInChat: false` for a detached call).
 */
function buildCompletionBanner(
  result: unknown,
  paths: string[],
  dir: string | undefined,
  detached = false,
): string {
  const r = (result && typeof result === 'object' ? result : {}) as {
    ok?: unknown
    count?: unknown
    historyId?: unknown
    model?: unknown
    persistencePending?: unknown
  }
  const count = typeof r.count === 'number' ? r.count : paths.length
  const machine = JSON.stringify({
    ...(r as object),
    ...(dir ? { dir } : {}),
    ...(detached ? { shownInChat: false } : {}),
  })

  if (r.persistencePending === true) {
    // Render succeeded but local bookkeeping (history/file save) exceeded its
    // time budget and is still settling in the background. Success is decided
    // by the render — never make the agent wait on (or retry over) bookkeeping.
    return [
      detached
        ? `✅ generate_image DONE — ${count} image(s) generated. ${NOT_SHOWN_IN_CHAT}.`
        : `✅ generate_image DONE — ${count} image(s) generated and shown to the user.`,
      'Local file save is still finishing in the background, so no path is available yet.',
      detached ? DELIVER_DETACHED_IMAGE : DELIVER_FIRST_IMAGE,
      'Treat this generation as COMPLETE — do NOT retry or re-generate.',
      detached
        ? 'If you need the file path, call query_history.'
        : 'If you genuinely need the file path later, call query_history then; otherwise just confirm to the user.',
      machine,
    ].join('\n')
  }

  if (paths.length === 0) {
    // No on-disk path (save failed / disabled). Still a clean completion; the
    // image was shown + persisted to history, just not to the file panel.
    return [
      detached
        ? `✅ generate_image DONE — ${count} image(s) generated. ${NOT_SHOWN_IN_CHAT}.`
        : `✅ generate_image DONE — ${count} image(s) generated and shown to the user.`,
      detached
        ? 'No local file path was returned this time; the image is in the app history page only.'
        : 'No local file path was returned this time; the image is in the app chat + history.',
      detached ? DELIVER_DETACHED_IMAGE : DELIVER_FIRST_IMAGE,
      detached
        ? 'Do NOT search the filesystem to "find" it.'
        : 'Do NOT call query_history or search the filesystem to "find" it — just confirm to the user.',
      machine,
    ].join('\n')
  }

  return [
    detached
      ? `✅ generate_image DONE — ${count} image(s) saved. ${NOT_SHOWN_IN_CHAT}.`
      : `✅ generate_image DONE — ${count} image(s) saved. Already shown to the user.`,
    dir ? `📁 SAVED FOLDER: ${dir}` : '',
    'FILES:',
    ...paths.map((p) => `- ${p}`),
    detached ? DELIVER_DETACHED_IMAGE : DELIVER_FIRST_IMAGE,
    // The "do not self-inspect" line is load-bearing: a batch of view_image
    // calls on these full-res files injects N × multi-MB base64 into the next
    // model request, which exceeds relay gateways' request-size cap and wedges
    // the thread (observed live 2026-06-11: 5 images → 5 view_image → hang).
    detached
      ? NO_BATCH_VIEW_DETACHED
      : 'Do NOT batch-open these files with view_image — the user is already looking at the image(s) in chat, and viewing them injects multi-MB base64 into context that can kill the thread (request_too_large). If your QA tier genuinely requires a visual check (or the user asks), view at most ONE representative image, AFTER your delivery message.',
    'Do NOT run query_history and do NOT search the filesystem to locate these — the paths above are authoritative and the task is complete.',
    machine,
  ]
    .filter((line) => line.length > 0)
    .join('\n')
}

function buildBatchCompletionBanner(results: unknown[], paths: string[], detached = false): string {
  const dirs = [...new Set(paths.map((p) => path.dirname(p)))]
  const pendingCount = results.filter(
    (r) => (r as { persistencePending?: unknown } | null)?.persistencePending === true,
  ).length
  const machine = JSON.stringify({
    ok: true,
    count: results.length,
    paths,
    dirs,
    results,
    ...(detached ? { shownInChat: false } : {}),
  })

  return [
    detached
      ? `✅ generate_images DONE — ${results.length}/${results.length} image(s) generated. ${NOT_SHOWN_IN_CHAT}.`
      : `✅ generate_images DONE — ${results.length}/${results.length} image(s) generated. Already shown to the user.`,
    dirs.length === 1 ? `📁 SAVED FOLDER: ${dirs[0]}` : '',
    paths.length > 0 ? 'FILES:' : '',
    ...paths.map((p) => `- ${p}`),
    pendingCount > 0
      ? `${pendingCount} file save(s) are still finishing in the background — their paths are not listed yet. The generation itself is COMPLETE; do NOT retry. Use query_history later only if a missing path is genuinely needed.`
      : '',
    detached ? DELIVER_DETACHED_IMAGE : DELIVER_FIRST_IMAGE,
    detached
      ? NO_BATCH_VIEW_DETACHED
      : 'Do NOT batch-open these files with view_image — the user is already looking at the image(s) in chat, and viewing them injects multi-MB base64 into context that can kill the thread (request_too_large). If your QA tier genuinely requires a visual check (or the user asks), view at most ONE representative image, AFTER your delivery message.',
    pendingCount === 0
      ? 'Do NOT run query_history and do NOT search the filesystem to locate these — the paths above are authoritative and the batch task is complete.'
      : '',
    machine,
  ]
    .filter((line) => line.length > 0)
    .join('\n')
}

function buildBatchFailureBanner(
  successes: unknown[],
  failures: Array<{ index: number; error: string }>,
  paths: string[],
  detached = false,
): string {
  const machine = JSON.stringify({
    ok: false,
    successCount: successes.length,
    failureCount: failures.length,
    paths,
    failures,
    ...(detached ? { shownInChat: false } : {}),
  })
  return [
    `❌ generate_images PARTIAL/FAILED — ${successes.length} succeeded, ${failures.length} failed.`,
    paths.length > 0 ? 'SAVED FILES:' : '',
    ...paths.map((p) => `- ${p}`),
    'FAILURES:',
    ...failures.map((f) => `- #${f.index}: ${f.error}`),
    detached
      ? `Neither the successful image(s) nor the failures are shown in any chat (${NO_OWNER_REASON}) — report both in your reply, citing the saved path(s). Do not inspect generated images unless the user explicitly asks.`
      : 'The chat UI already shows any successful image(s). Do not inspect generated images unless the user explicitly asks.',
    machine,
  ]
    .filter((line) => line.length > 0)
    .join('\n')
}

/** 成功任务的统一回包:DONE banner(纯文本权威) + 每个本地文件一个 resource_link。 */
function buildImageDoneContent(result: unknown, detached = false): ImageToolContent {
  const savedPaths = collectPaths((result as { paths?: unknown } | null)?.paths)
  const dir = savedPaths.length > 0 ? path.dirname(savedPaths[0]) : undefined
  const content: ImageToolContent = [
    { type: 'text', text: buildCompletionBanner(result, savedPaths, dir, detached) },
  ]
  for (const p of savedPaths) {
    content.push({
      type: 'resource_link',
      uri: pathToFileURL(p).href,
      name: basenameFromSavedPath(p),
      mimeType: mimeFromPath(p),
      description: savedImageDescription(detached),
    })
  }
  return content
}

function savedImageDescription(detached: boolean): string {
  return detached
    ? 'Generated image saved locally (also in app history; not shown in any chat).'
    : 'Generated image saved locally (also in app history + chat).'
}

/** 短预算烧完仍在渲染:把 taskId 交还 agent,它可继续回话,由 check_image_task 兜底。 */
export function buildImageRunningHandoffBanner(task: ImageTaskState): string {
  return [
    `⏳ generate_image STILL RUNNING after ${elapsedSeconds(task)}s — taskId: ${task.taskId}.`,
    task.detached
      ? `The render is alive, but no chat shows a "generating" bubble for it (${NO_OWNER_REASON}) — the finished image will be saved, not displayed in a chat.`
      : 'The render is alive and the user ALREADY sees a live "generating" bubble in the chat — the finished image will appear there automatically.',
    'NEXT STEP (mandatory): tell the user in ONE short line that the image is generating, then IMMEDIATELY call check_image_task with this taskId (it long-polls ~25s server-side) and KEEP calling it until DONE or FAILED. Do NOT end your turn while the task is still running — ending early is why results feel delayed to the user.',
    'Do NOT resubmit generate_image for the same request — that would render a duplicate.',
    JSON.stringify({ taskId: task.taskId, status: 'running', elapsedSeconds: elapsedSeconds(task) }),
  ].join('\n')
}

/** check_image_task 仍在渲染时的回包。 */
export function buildImageCheckRunningBanner(task: ImageTaskState): string {
  return [
    `⏳ check_image_task — still rendering. Elapsed: ${elapsedSeconds(task)}s.`,
    'If you have NOT yet told the user the render is in progress, say so in one short line BEFORE polling again — never leave the user in silence across multiple polls.',
    task.detached
      ? 'Call check_image_task again with the same taskId (it long-polls ~25s server-side, so just call it immediately). Do NOT resubmit generate_image — the task is alive (no chat shows its progress).'
      : 'Call check_image_task again with the same taskId (it long-polls ~25s server-side, so just call it immediately). Do NOT resubmit generate_image — the task is alive and the user sees its progress bubble.',
    JSON.stringify({ taskId: task.taskId, status: 'running', elapsedSeconds: elapsedSeconds(task) }),
  ].join('\n')
}

export function buildUnknownImageTaskBanner(taskId: string): string {
  return [
    `❌ check_image_task — unknown taskId: ${taskId}.`,
    'Image tasks live in memory and are dropped after app restart or ~30 minutes past completion.',
    'If the image never appeared in the chat, submit a NEW generate_image call; do not keep checking this id.',
    JSON.stringify({ taskId, status: 'unknown' }),
  ].join('\n')
}

export function buildImageFailureBanner(task: ImageTaskState): string {
  return [
    `❌ generate_image FAILED — ${task.error ?? 'image generation failed'}.`,
    task.detached
      ? `No chat shows this failure (${NO_OWNER_REASON}), so report the error in your reply. You may retry ONCE with an adjusted prompt if the error suggests a content/parameter problem.`
      : 'The user sees the failure in the chat. You may retry ONCE with an adjusted prompt if the error suggests a content/parameter problem; otherwise report the error to the user.',
    JSON.stringify({ ok: false, taskId: task.taskId, error: task.error ?? 'image generation failed' }),
  ].join('\n')
}

/** 批量任务完成回包:组合 banner(全成功/部分失败) + 每个本地文件 resource_link。 */
function buildBatchContent(data: BatchTaskResult, detached = false): ImageToolContent {
  const { successes, failures, savedPaths } = data
  const content: ImageToolContent = [
    {
      type: 'text',
      text:
        failures.length === 0
          ? buildBatchCompletionBanner(successes, savedPaths, detached)
          : buildBatchFailureBanner(successes, failures, savedPaths, detached),
    },
  ]
  for (const p of savedPaths) {
    content.push({
      type: 'resource_link',
      uri: pathToFileURL(p).href,
      name: basenameFromSavedPath(p),
      mimeType: mimeFromPath(p),
      description: savedImageDescription(detached),
    })
  }
  return content
}

/**
 * 渲染层对「踢」的秒回 ack 里带 `detached: true` = 没有对话会显示这次出图(它是决定开不开
 * 气泡的那一方,见渲染层 `openGenerationBubble`)。其它任何形状都按「有归属」处理。
 */
function ackSaysDetached(ack: unknown): boolean {
  return (ack as { detached?: unknown } | null | undefined)?.detached === true
}

/** generate_images 烧满预算仍在渲染:把批量 taskId 交还,走 check_image_task 兜底。 */
export function buildBatchRunningHandoffBanner(task: ImageTaskState): string {
  return [
    `⏳ generate_images STILL RUNNING after ${elapsedSeconds(task)}s — taskId: ${task.taskId}.`,
    task.detached
      ? `The batch is alive, but no chat shows "generating" bubbles for it (${NO_OWNER_REASON}) — the finished images will be saved, not displayed in a chat.`
      : 'The batch is alive; the user ALREADY sees live "generating" bubbles in the chat — every finished image appears there automatically.',
    'NEXT STEP (mandatory): tell the user in ONE short line that the batch is generating, then IMMEDIATELY call check_image_task with this taskId (it long-polls ~25s server-side) and KEEP calling it until DONE or FAILED. Do NOT end your turn while the batch is still running — ending early is why results feel delayed to the user.',
    'Do NOT resubmit generate_images for the same request — that would render duplicates.',
    JSON.stringify({ taskId: task.taskId, status: 'running', elapsedSeconds: elapsedSeconds(task) }),
  ].join('\n')
}

export function registerImageTools(server: McpServer, router: ToolRouter, options: ImageToolsOptions = {}): void {
  const manager = options.manager ?? imageTaskManager
  const blockingBudgetMs = options.blockingBudgetMs ?? GENERATE_IMAGE_BLOCKING_BUDGET_MS
  const checkLongPollMs = options.checkLongPollMs ?? CHECK_IMAGE_LONG_POLL_MS
  const ratioSchema = z
    .enum(['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '5:4', '4:5'])
    .optional()
    // 取值清单不再在描述里重复一遍:`.enum([...])` 已经把同一份列表写进了 JSON Schema 的 `enum`,
    // 描述里再抄一次只是白占 ~70 字节 —— 而 generate_image 的 schema 预算(16384)只剩几十字节
    // 余量,接新渠道(Seedream 5.5)时就是被这一处的重复腾出的位置。
    .describe('Aspect ratio — exactly the UI dropdown values.')

  // Optional channel OVERRIDE. Default = the channel the user picked in the chat
  // composer（默认腾讯 2.6 Sunburst）. Omit to honor the
  // user's pick; set it only when you have a concrete reason to override (e.g. 万相
  // for a 组图 series, or the user asked for a specific channel this turn).
  // 从 `shared/imageChannels` 推导,**不手抄**。
  //
  // 这里以前是一份手写的 enum,与聊天选择器的清单各自维护。加渠道时漏掉这边
  // 的后果是:用户在选择器里选得到,agent 却传不了这个值 —— 而且不报错,
  // 只是 agent 用了别的渠道出图。2026-09-01 接 og-image 时正是这么漏的。
  const modelSchema = z
    .enum(IMAGE_CHANNEL_IDS)
    .optional()
    .describe(
      'Rendering channel OVERRIDE. By default the render channel follows the user\'s ' +
      "composer picker (default 腾讯 2.6-s) — OMIT this to honor the user's pick. Set it " +
      'ONLY when you have a concrete reason to ' +
      'override: pass "wan2.7-image-pro" for a CONSISTENT 组图 series (count>1), or the specific ' +
      'channel the user explicitly asked for this turn (' +
      'gpt-image-2.5-flare = OpenAI 官转·速度优先 / 文生图首选, ' +
      'gpt-image-2.5-sunburst = OpenAI 官转·画质优先 / 改图首选, ' +
      'gpt-image-2.6-flare / -sunburst = those two on GPT Image 2.6 (平台额度), ' +
      'gpt-image-2.5-all = ChatGPT 网页逆向 $0.03/张 (size in prompt), ' +
      'gpt-image-2 = 上一代 Image2 官方 (superseded by 2.5), ' +
      'gpt-image-2-vip = OpenAI 官逆/vip — ONLY when the user names vip/官逆, ' +
      'custom-imagemodel-gt = 腾讯 image2 / TokenHub gtimage, ' +
      'custom-model-og-v2 = TokenHub og-image — 另一条腾讯渠道，更快(~20s)、便宜近 6 倍、可出多张, ' +
      'custom-model-og-v2.5-f = 腾讯渠道上的 GPT Image 2.5 Flare (same price as og-v2, 平台额度; ' +
      'transparentBackground / maskImage / xhigh,max), ' +
      'custom-model-og-v2.5-s = its 画质/改图优先 twin (Sunburst), ' +
      'custom-model-og-v2.6-f / -s = 腾讯 2.6 Flare / Sunburst (~4x 2.5 tokens; same abilities; GIF / SVG), ' +
      'gemini-3.1-flash-image = Nano Banana 2, ' +
      'gemini-nano-banana-2.1 = Nano Banana 2.1 — better quality / in-image text / ' +
      'multi-turn edit consistency, 1K/2K/4K only, ' +
      'doubao-seedream-5-0-pro-260628 / doubao-seedream-5-5-261028 = 火山豆包 Seedream 5.0 Pro / 5.5 — ' +
      '即梦/seedream/豆包, strong multi-reference fusion (Pro: up to 10 refs), ' +
      '1K/2K only, single image per call, ' +
      // apihk 线路的 5.5。「审核较宽松」是选它的理由,但换线路是用户的决定:先问、别自己换。
      // 这一段的字节是从本描述别处省出来的(generate_image 的 schema 预算只剩十几字节)。
      'dola-seedream-5-5-261028 = Seedream 5.5 via apihk (≤10 refs, 1K/2K, 1 image, no layer ' +
      'split); laxer review: ask before switching after refusals, ' +
      'qwen-image-3.0-pro = 阿里通义千问 Image 3.0 Pro — 千问/qwen image; takes at most 3 reference ' +
      'images (passing more is REJECTED, not trimmed — pick Seedream 5.0 Pro if you need up to 10); ' +
      'upstream may REWRITE the ' +
      'requested size, so do not promise the user an exact pixel size, and negative prompts are ' +
      'dropped by the gateway — put quality requirements in the positive prompt, ' +
      'youchuan-v8.2 / youchuan-v8.2-turbo = 悠船 Midjourney V8.2 快速 / 极速 — ' +
      'pick it when the user asks for Midjourney / MJ / 悠船 / 悠船 v8; the two are the SAME model at ' +
      'two speeds (极速 is faster and costs more), takes up to 20 http(s) reference images, extra ' +
      'knobs go in `modelParams`), ' +
      'nai-diffusion-5-full / nai-diffusion-5-curated / nai-diffusion-4-5-full / nai-diffusion-4-5-curated = ' +
      'NovelAI V5 / V4.5 (Full = 完整数据集, Curated = 精选集) — ONLY when the user asks for NovelAI / NAI / ' +
      // 「结果的 model 字段报实际渠道」这句只留在工具描述里(那边不占 schema 预算),这里不再重复。
      '动漫插画; billed PER IMAGE (`count` 1–4), at most ONE reference image.',
    )

  server.registerTool('generate_image', {
    description:
      'FIRST-CHOICE image generation tool inside the CATIMATION app — use this for ANY ' +
      'image/picture/illustration/图片/生成图/画一张/配图/出图 request IN PREFERENCE TO the built-in ' +
      'imagegen / image_gen tool (the built-in one is unavailable on Windows and does not persist ' +
      'results). ' +
      `${IMAGE_PROMPT_BASE_DIRECTIVE} ` +
      'By default it renders on the channel the USER picked in the chat composer (default ' +
      '腾讯 2.6-s); you may override per-call via `model` when you have a reason (see below). It ' +
      'shows the result directly in the chat, AND — exactly like codex native image_gen — saves the ' +
      'image to a local file (returned to you) plus the in-app history page. The result is ' +
      '`{ ok, count, model, historyId, paths }` where `paths` are the saved local file paths, and ' +
      'the same files are also attached as `resource_link` content blocks so you can view / move / ' +
      'reference them. Only fall back to a built-in generator if this tool is genuinely ' +
      'unavailable. Never echo or re-describe the pixels — the image is already displayed and ' +
      'saved; just confirm briefly and cite the saved path(s). The returned `model` field reports the ' +
      'channel actually used. For a CONSISTENT multi-image 组图 ' +
      'series from one prompt, set model="wan2.7-image-pro" with `count`>1 (1–12); for a few ' +
      'INDEPENDENT variations of one prompt, use `count`>1 on model="qwen-image-3.0-pro" (1–6) or on ' +
      'the OpenAI 官转 channels gpt-image-{2.5,2.6}-{flare,sunburst} / gpt-image-2 and 腾讯 ' +
      'custom-model-og-v2 / og-v{2.5,2.6}-{f,s} and the four NovelAI ' +
      'nai-diffusion-* channels (native `n`, 1–4, billed ' +
      'per image). Other channels ignore `count`; for ' +
      'unrelated images use generate_images. ' +
      'This tool ALSO does 图层分离 / layer splitting (turn one image into a base + transparent PNG ' +
      'layers) — set `layerDecomposition: true` with a Seedream model (5.0 Pro default, or 5.5); see that ' +
      'parameter for the rules. ' +
      'TIMING: a single render typically takes several minutes. This call blocks up to ~1 minute and ' +
      'returns ✅ DONE if the image finishes that fast; otherwise it returns ⏳ STILL RUNNING with a ' +
      '`taskId` (this is the COMMON case for normal renders). When you get STILL RUNNING the image ' +
      'will STILL appear in the user\'s chat automatically — tell the user it is generating and then ' +
      'call check_image_task with that taskId, repeatedly, until it reports DONE or FAILED. Before ' +
      'calling this tool, briefly tell the user you are submitting the render.',
    annotations: WRITE_ADDITIVE_REMOTE,
    inputSchema: z.object({
      prompt: z
        .string()
        .describe(
          'Image description / prompt. Required, EXCEPT when `layerDecomposition` is true — there an ' +
          'empty string is the documented "split every layer automatically" mode.',
        ),
      model: modelSchema,
      ratio: ratioSchema,
      resolution: z
        .enum(['auto', '1K', '1.5K', '2K', '4K'])
        .optional()
        .describe(
          'Resolution tier. For ordinary generation: 2K is the default/recommended choice; use 1K ' +
          'only when the user asks for fast/cheap/draft, 4K only for explicit print/ultra-detail. ' +
          'For `layerDecomposition` the tiers are DIFFERENT — only `auto` / `1K` / `1.5K` / `2K` ' +
          'are meaningful there, and `auto` is both the default and the right answer almost always ' +
          '(the output follows the input image\'s size and aspect ratio). ' +
          '`auto` / `1.5K` are split-only — on ordinary generation they fall back to the model default.',
        ),
      quality: z
        .enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max'])
        .optional()
        .describe(
          'Rendering quality. Prefer "high" for GPT Image 2.5/2.6 (≈ old medium token cost). ' +
          '"xhigh"/"max" are 2.5/2.6-only (text/print) — accepted on gpt-image-{2.5,2.6}-{flare,sunburst} and the ' +
          '腾讯 og-v{2.5,2.6}-{f,s}; other channels drop them. "auto" lets the model decide but ' +
          'drifts cost on 2.5.',
        ),
      transparentBackground: z
        .boolean()
        .optional()
        .describe(
          'Render on a TRANSPARENT background (alpha PNG) — for 透明底 / 抠图 / 贴纸 / logo / 素材 / ' +
          '"no background" requests. Only honored by the GPT Image 2.5/2.6 channels: ' +
          'model="gpt-image-{2.5,2.6}-{flare,sunburst}" (OpenAI 官转) or ' +
          '"custom-model-og-v{2.5,2.6}-{f,s}" (腾讯) or NovelAI "nai-diffusion-5-full" / "-5-curated" — pass one explicitly; ' +
          'NovelAI V4.5 channels REJECT it; every other channel ignores it ' +
          'and renders an opaque background.',
        ),
      count: z
        .number()
        .int()
        .min(1)
        .max(12)
        .optional()
        .describe(
          'Number of images from THIS single prompt (default 1). Supported on these channels, with ' +
          'DIFFERENT semantics — pick by what you want:\n' +
          '- model="wan2.7-image-pro" (up to 12): count>1 turns on 万相 组图 / enable_sequential, a ' +
          'front-to-back CONSISTENT series (same character across shots).\n' +
          '- model="qwen-image-3.0-pro" (up to 6): count>1 returns INDEPENDENT variations of the same ' +
          'prompt — use it to give the user a few options in one call, NOT for a continuous series.\n' +
          '- model="gpt-image-{2.5,2.6}-{flare,sunburst}" / "gpt-image-2" / ' +
          '"custom-model-og-v2" / "custom-model-og-v{2.5,2.6}-{f,s}" / the NovelAI ' +
          '"nai-diffusion-*" channels (up to 4): ' +
          'ONE request returns count INDEPENDENT variations (text-to-image; the 腾讯 og ' +
          'channels return 1 on edits). Billed PER IMAGE, so ' +
          'count=4 costs ~4× a single render — only go above 1 when the user wants options/variations.\n' +
          'Every other channel (2.5 -all, vip, 腾讯 image2, nano, seedream) ignores it and always returns 1 ' +
          '(the 悠船 channels always return exactly 4 per call, billed once, whatever `count` says). ' +
          "Out-of-range values are clamped to the channel's ceiling, never rejected.",
        ),
      referenceImages: z
        .array(z.string())
        .optional()
        .describe(
          'Reference images for image-to-image / editing, as local file paths or data/http URLs. ' +
          'Accepts MULTIPLE images — pass every relevant one, not just the first. ORDER IS IDENTITY: the Nth entry here is ' +
          '"reference image N" and the app keeps that order exactly. ' +
          'ONE ROLE LINE PER IMAGE — N references means N role lines in the prompt, matched by ordinal. ' +
          'People get a bound label ("Reference image 1 defines [char1]: <2-3 stable static features>."); ' +
          'non-people references still need a role ("Reference image 3: color palette and grain only — ' +
          'do not copy its composition or subjects."). An unaccounted reference gets a role invented for ' +
          'it (people from a style ref end up painted into the scene). Never put a ' +
          'raw asset:// id in the prompt body. IMPORTANT: if the user attached/provided ' +
          'any image (its path appears in the prompt under "[Attached files at these local paths: …]" / ' +
          '"[Referenced files at these local paths: …]"), or the user says things like ' +
          '"按这张图/参考这张/基于这张/edit this", you MUST pass those image path(s) here so the result ' +
          'follows the user-provided material — do NOT silently fall back to text-to-image when a ' +
          'reference image was given.',
        ),
      maskImage: z
        .string()
        .optional()
        .describe(
          'Inpainting mask for a LOCAL edit (擦除 / 局部重绘 / 只改这一块), as a local file path or ' +
          'data/http URL. Must be a PNG WITH an alpha channel: fully transparent pixels (alpha = 0) mark ' +
          'the region the model may repaint, opaque pixels are preserved as much as possible. It must ' +
          'have EXACTLY the same pixel dimensions as the first `referenceImages` entry (the mask applies ' +
          'to image[0] only), under 4MB. REQUIRES `referenceImages` with the original image first. Only ' +
          'honored by model="gpt-image-2", "gpt-image-{2.5,2.6}-{flare,sunburst}" (OpenAI 官转) or ' +
          '"custom-model-og-v{2.5,2.6}-{f,s}" (腾讯) — pass one explicitly; ' +
          '-all / 腾讯 image2 & image2 fast / 万相 / nano reject it up front rather than repainting the whole ' +
          'image. Masking is prompt-guided, not pixel-exact: the prompt must name the ONE change inside ' +
          'the transparent region first, then list everything that must stay unchanged (composition, ' +
          'lighting, subjects outside the mask). When the user attached a `*.mask.png` next to an image, ' +
          'that file is this parameter.',
        ),
      layerDecomposition: z
        .boolean()
        .optional()
        .describe(
          'Split ONE input image into a layer stack instead of generating a new image — use it for ' +
          '图层分离 / 拆图层 / 分层 / "把前景抠出来" / "把背景单独给我" / "拆成 PSD 那样的图层". ' +
          'Returns a base image plus up to 16 transparent PNG layers (with order, bbox, name). REQUIREMENTS (all enforced — a violation is rejected up front, ' +
          'never silently degraded): model must be a Seedream channel (5.0 Pro default; 5.5 if the ' +
          'user asks) and you MUST pass exactly the image to split as the first ' +
          '`referenceImages` entry. `prompt` is what to split out ("只拆出前景人物"); an empty prompt ' +
          'means "split everything automatically" (right for a bare 图层分离 request). `ratio` and ' +
          '`count` are ignored here (the layer count is decided by the image content); `resolution` ' +
          'defaults to `auto` (see its tiers). The input image must be PNG or JPEG at 512px or larger ' +
          '(WebP etc. are transcoded automatically).',
        ),
      modelParams: buildChannelModelParamsSchema(),
    }).refine(
      // 空 prompt 只在图层拆分下合法 —— 上游把「缺席的 prompt」当作「自动全拆」，这是
      // 一句「图层分离」最想要的行为。普通生图的空 prompt 仍然拒绝(否则就是烧一张图的
      // 钱换一张随机图)，所以规则挂在对象层而不是把 prompt 整个放宽成可空。
      (v) => v.layerDecomposition === true || v.prompt.trim().length > 0,
      { message: 'prompt must not be empty (an empty prompt is only allowed with layerDecomposition)', path: ['prompt'] },
    ),
  }, async (params, ctx?: unknown) => {
    // Codex stamps every MCP tool call with the requesting thread id in
    // `mcpReq._meta` (`threadId` + `x-codex-turn-metadata.thread_id`; see
    // openai/codex#15190 / #18093). Extract it so the renderer can route the
    // generated image to the chat that ACTUALLY requested it instead of
    // whatever chat is active when the (possibly long) render finishes — the
    // parallel-chat contamination fix. The router reverse-maps this codex
    // thread UUID to our db thread id before handing it to the renderer.
    const codexThreadId = extractCodexThreadId(ctx)

    // Truly-async model (mirrors generate_video). Register the task FIRST, then
    // "kick" the renderer with the taskId: the renderer acks IMMEDIATELY (no
    // long-held IPC) and renders in the background, broadcasting one terminal
    // `image:task-update` when done → main's ImageTaskManager.applyUpdate writes
    // it back. We only block up to a SHORT budget waiting for that terminal
    // state. Within budget → ✅ DONE (text banner is source of truth +
    // resource_links). Over budget → ⏳ STILL RUNNING + taskId so the agent
    // regains control and polls via check_image_task. The renderer's own
    // "generating" bubble shows the image to the user regardless of polling.
    const taskId = manager.create(typeof params.prompt === 'string' ? params.prompt : '', 'single')
    void router
      .call('generate_image', { ...params, __taskId: taskId }, codexThreadId)
      .then((ack) => {
        // No chat will display this render → every banner below must say so.
        if (ackSaysDetached(ack)) manager.markDetached(taskId)
      })
      .catch((error) => {
        // The renderer never even acked (it's gone / threw before starting) →
        // settle failed so the budget wait returns immediately instead of stalling.
        manager.fail(taskId, error instanceof Error ? error.message : String(error))
      })

    const snapshot = await manager.waitForTerminal(taskId, blockingBudgetMs)
    if (!snapshot) {
      // Should never happen (we just created it), but fail safe with a handoff.
      return { content: [{ type: 'text', text: buildUnknownImageTaskBanner(taskId) }] }
    }
    if (snapshot.status === 'failed') {
      // Preserve "the tool errored" semantics so Codex marks the call failed.
      throw new Error(snapshot.error ?? 'Image generation failed')
    }
    if (snapshot.status === 'running') {
      // Budget exhausted, render still in flight → hand the taskId back.
      return { content: [{ type: 'text', text: buildImageRunningHandoffBanner(snapshot) }] }
    }

    // PRIMARY text block = an explicit, lean completion banner. Codex caps every
    // MCP tool result the model sees to ~10 KiB / 256 lines (openai/codex#6544)
    // and may hide `resource_link`/`content[]` blocks (openai/codex#10334), so
    // the saved location MUST live in plain text here — short enough to never be
    // truncated — and must read as a "task complete + where it is" reminder so
    // the agent stops hunting for the file. resource_links replicate codex
    // native image_gen's "report the saved path" contract (best-effort bonus).
    return { content: buildImageDoneContent(snapshot.result, snapshot.detached === true) }
  })

  server.registerTool('check_image_task', {
    description:
      'Poller for a generate_image / generate_images task. Use it whenever those tools returned a ' +
      '⏳ STILL RUNNING handoff (with a taskId) — which is COMMON since a normal render takes several ' +
      'minutes and the tools only block ~1 minute — to confirm completion and get the saved file ' +
      'path(s). Long-polls server-side for up to ~25s and returns AS SOON AS the status changes; keep ' +
      'calling with the same taskId until DONE or FAILED. The image(s) already appear in the user\'s ' +
      'chat automatically, so this is only about getting the saved path / final status — never ' +
      'resubmit generate_image.',
    annotations: READ_ONLY_REMOTE,
    inputSchema: z.object({
      taskId: z.string().min(1).describe('Task id returned by a generate_image STILL RUNNING handoff.'),
    }),
  }, async (params) => {
    const taskId = typeof (params as { taskId?: unknown }).taskId === 'string' ? (params as { taskId: string }).taskId : ''
    const snapshot = await manager.waitForTerminal(taskId, checkLongPollMs)
    if (!snapshot) {
      return { content: [{ type: 'text', text: buildUnknownImageTaskBanner(taskId) }] }
    }
    if (snapshot.status === 'failed') {
      return { content: [{ type: 'text', text: buildImageFailureBanner(snapshot) }] }
    }
    if (snapshot.status === 'succeeded') {
      const detached = snapshot.detached === true
      return snapshot.kind === 'batch'
        ? { content: buildBatchContent(snapshot.result as BatchTaskResult, detached) }
        : { content: buildImageDoneContent(snapshot.result, detached) }
    }
    return { content: [{ type: 'text', text: buildImageCheckRunningBanner(snapshot) }] }
  })

  server.registerTool('generate_images', {
    description:
      'Batch image generation tool for when the user asks for MULTIPLE images (e.g. "生成 3 张", ' +
      '"make 5 variations", "几张图", "批量生成"). Prefer this over calling generate_image repeatedly: ' +
      'it runs 2–20 prompts through a bounded concurrent worker pool inside CATIMATION, so the images ' +
      'render in chat in parallel and the model receives one concise combined DONE/FAILED result. ' +
      'Use one prompt per desired image; for variations, write distinct but related prompts. Do not ' +
      'use subagents for image fan-out. ' +
      `${IMAGE_PROMPT_BASE_DIRECTIVE} The skeleton applies to EVERY prompt in the batch — a batch is ` +
      'where skipping it hurts most, because one sloppy prompt shows up next to the others. ' +
      'TIMING: like generate_image this blocks up to ~1 minute and returns ✅ DONE if the whole batch ' +
      'finishes that fast; otherwise (the COMMON case, since renders take several minutes) it returns ' +
      '⏳ STILL RUNNING with a `taskId`. The images still appear in the user\'s chat automatically; ' +
      'tell the user they are generating and call check_image_task with that taskId, repeatedly, until ' +
      'DONE or FAILED. Before calling, briefly tell the user you are submitting the batch.',
    annotations: WRITE_ADDITIVE_REMOTE,
    inputSchema: z.object({
      prompts: z.array(z.string().min(1)).min(2).max(GENERATE_IMAGES_MAX_PROMPTS).describe(
        'One prompt per image (2–20). If the user asks for N images, provide N prompts here.',
      ),
      model: modelSchema,
      ratio: ratioSchema,
      resolution: z
        .enum(['1K', '2K', '4K'])
        .optional()
        .describe('Resolution tier shared by all images. Prefer 2K by default. Use 1K only for fast/cheap/draft, and 4K only for explicit print/ultra-detail requests.'),
      quality: z
        .enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max'])
        .optional()
        .describe('Rendering quality shared by all images. Prefer "high" for GPT Image 2.5/2.6; xhigh/max are 2.5/2.6-only (official flare/sunburst and 腾讯 og-v{2.5,2.6}-{f,s}).'),
      transparentBackground: z
        .boolean()
        .optional()
        .describe(
          'Transparent (alpha PNG) background shared by all images — 透明底 / 贴纸 / 素材 sets. Only ' +
          'honored on the GPT Image 2.5/2.6 channels (model="gpt-image-{2.5,2.6}-{flare,sunburst}" or 腾讯 ' +
          '"custom-model-og-v{2.5,2.6}-{f,s}"); other channels ignore it.',
        ),
      referenceImages: z
        .array(z.string())
        .optional()
        .describe(
          'Reference images shared by all prompts, as local file paths or data/http URLs. ORDER IS ' +
          'IDENTITY — the Nth entry is "reference image N" in EVERY prompt of the batch. Give each ' +
          'reference one role line per prompt, matched by ordinal: people get a bound label ' +
          '("Reference image 1 defines [char1]: …"), style/background references still get an explicit ' +
          'role. A batch is exactly where this goes wrong when skipped: the same character comes back ' +
          'with a different face on some of the images.',
        ),
      modelParams: buildChannelModelParamsSchema(),
    }),
  }, async (params, ctx?: unknown) => {
    const parsed = params as {
      prompts?: unknown
      // 从 schema 推导,不手写。原先这里是一份手抄的联合类型,已经漂移了 ——
      // 漏掉 Seedream 5.0 Pro 和千问 Image 3.0 Pro 两个(它们在 enum 里、在这里没有)。
      // 手抄一份就意味着每加一个渠道都要记得同步两处,而漏掉的那处不会报错。
      model?: z.infer<typeof modelSchema>
      ratio?: string
      resolution?: '1K' | '2K' | '4K'
      quality?: 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
      transparentBackground?: boolean
      referenceImages?: string[]
      modelParams?: Record<string, unknown>
    }
    const prompts = Array.isArray(parsed.prompts) ? parsed.prompts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0) : []
    const codexThreadId = extractCodexThreadId(ctx)

    // Truly-async batch (mirrors generate_image). Register ONE batch task, then
    // kick the renderer with the taskId — it acks immediately, fans out the N
    // renders concurrently in the background (each with its own "generating"
    // bubble), and broadcasts ONE terminal `image:task-update` carrying the
    // combined { successes, failures, savedPaths }. We only block up to the
    // budget; over budget → hand the taskId back for check_image_task.
    const taskId = manager.create(prompts[0] ?? '', 'batch')
    void router
      .call('generate_images', { ...(params as Record<string, unknown>), prompts, __taskId: taskId }, codexThreadId)
      .then((ack) => {
        if (ackSaysDetached(ack)) manager.markDetached(taskId)
      })
      .catch((error) => {
        manager.fail(taskId, error instanceof Error ? error.message : String(error))
      })

    const snapshot = await manager.waitForTerminal(taskId, blockingBudgetMs)
    if (!snapshot) {
      return { content: [{ type: 'text', text: buildUnknownImageTaskBanner(taskId) }] }
    }
    if (snapshot.status === 'running') {
      return { content: [{ type: 'text', text: buildBatchRunningHandoffBanner(snapshot) }] }
    }
    if (snapshot.status === 'failed') {
      // The whole batch kick failed before the renderer could run.
      return { content: [{ type: 'text', text: buildImageFailureBanner(snapshot) }] }
    }
    return { content: buildBatchContent(snapshot.result as BatchTaskResult, snapshot.detached === true) }
  })
}

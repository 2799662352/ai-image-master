// 「生成视频」工作台 MCP 工具 —— AI 与用户操作同一个工作台页面(人机协同)。
//
// 路由模式:这些工具**不注册 main handler**,router.call 走 renderer 回退
// (agent:tool-request → AgentToolExecutor → useVideoWorkbenchStore),
// 与 canvas_* / navigate_page 同款。卡片状态的单一真相源在渲染端 store,
// 用户在页面上看到的、和这里读写的,是同一份数据。
//
// 生成本身仍复用主进程 SeedanceTaskManager(video-workbench:submit IPC)。
//
// 不阻塞纪律:video_workbench_start 立刻返回,绝不等渲染(甚至不等提交)——
// 工具调用在飞的时候模型不推理、用户排队的 turn/steer 也进不来,用户视角就是
// 「启动后卡住,没法说话」。批次跑完由渲染端 batchCompletion watcher 主动推一条
// 摘要给发起线程(turn 在跑就 steer 插话,闲着就随下一条用户消息带走),所以
// 这些工具的描述里一律不许再出现「poll until…」那类指令。
//
// 结构化输出(MCP 规范 2025-11-25):bundled @modelcontextprotocol/server
// (2.0.0-alpha.2)的 registerTool 原生支持 outputSchema + structuredContent,
// 这里全量接入 —— 每个工具声明 outputSchema,成功结果同时回
// structuredContent(权威)与 text JSON(兜底);执行错误回 isError: true +
// content 报错(SDK 对 isError 结果豁免 outputSchema 校验)。
// 快照体积纪律(Codex prompting 指南 + openai/codex #5544/#6426):prompt
// 截 120 字、素材只列名字(截 40 字),绝不把 URL/base64 全文倒进上下文。

import { z } from 'zod'
import type { VideoWorkbenchMode } from '../../../types/videoWorkbench'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ToolRouter } from '../ToolRouter'
import {
  WORKBENCH_MAX_TASKS_PER_CALL,
  WORKBENCH_APPLY_MAX_CONTENT_CARDS,
  WORKBENCH_BOARD_SUMMARY_MAX,
  WORKBENCH_CARD_SUMMARY_MAX,
  WORKBENCH_PROJECT_SUMMARY_MAX,
  WORKBENCH_STATUS_MAX_INDEX_ENTRIES,
  WORKBENCH_STATUS_MAX_PAGE_SIZE,
  WORKBENCH_STATUS_PAGE_SIZE,
} from '../../../types/videoWorkbench'
import { MATERIAL_ROLE_DIRECTIVE, PROMPT_BASE_DIRECTIVE } from './promptBaseDirective'
import { missingRequiredAtMentions, type AtMentionInput } from './requireAtMentions'
import { zMultiShot } from './klingMultiShotSchema'
import { DESTRUCTIVE, READ_ONLY, WRITE_ADDITIVE, WRITE_ADDITIVE_REMOTE, WRITE_IDEMPOTENT } from './annotations'
import {
  ALL_VIDEO_RATIOS,
  ALL_VIDEO_RESOLUTIONS,
  WORKBENCH_VIDEO_MODEL_ALIASES,
} from '../../../types/seedance'

/**
 * 枚举取**全模型并集**，逐模型收窄交给 `validateSeedanceRequest`。
 *
 * 从能力表派生而不是手填 —— 手填那版漏过 `2.5`，导致「导出含 2.5 卡片的板子再
 * apply 被 zod 当场拒掉」，往返整条断而卡片本身完全合法。`wan3` 会以同样方式漏
 * 第二次。工厂函数是因为 zod schema 对象不能跨字段复用（同一个实例被多处引用时
 * 报 `_zod` 未定义，本文件下方有那次事故的注释）。
 */
const zEnumOf = (values: readonly string[]) => z.enum(values as [string, ...string[]])
// 工作台只收有工作台模式的模型 —— 深度捕捉(`depth`)没有卡片字段,走 generate_video。
const zModelAlias = () => zEnumOf(WORKBENCH_VIDEO_MODEL_ALIASES)
const zResolution = () => zEnumOf(ALL_VIDEO_RESOLUTIONS)
const zRatio = () => zEnumOf(ALL_VIDEO_RATIOS)

/**
 * 万相的「文档 / 网页链接」槽。
 *
 * 收的是**一个 http(s) 地址**，不是 `{type,url}` 对象：file 还是 link 由后缀判定
 * （`shared/wan3Document`），让调用方自己声明类型只会多一处可能与实际不符的输入。
 * 空串 = 清除。非 http(s) 会在组包时被拒。
 */
const zDocumentOrLink = () =>
  z.string().optional().describe(
    'wan3 ONLY. One document or web-page URL used as reference (upstream allows exactly one, '
    + 'and it cannot be combined with first_frame / first_last_frame). Pass a plain http(s) URL — '
    + 'whether it counts as a document or a link is decided by the path extension '
    + '(pdf/doc/docx/xls/xlsx/ppt/pptx/txt/md/key/pages/numbers = document, anything else = web page). '
    + 'Pass "" to clear. Ignored by Seedance models.',
  )

const cardInputSchema = z.object({
  prompt: z.string().optional().describe(
    'Video description (shot language / dialogue / -- style params). If this call also sets referenceImages / '
    + 'referenceVideos / referenceAudios, the prompt MUST name each one as @Image1 / @Video1 / @Audio1 with a '
    + 'space on each side. Omitting @ is rejected. audio_dub sends no prompt.',
  ),
  model: zModelAlias().optional().describe(
    'Video model. Default "2.0" (full quality); "2.5" for长镜头 up to 30s, 30/10/10 materials and edit/extend '
    + '(but caps at 720p); "2.5-flash" = 2.5 Flash, same 4–30s and edit/extend as "2.5" but ONLY 480p/720p, '
    + 'NO draft, 10/5/5 materials, cheaper; "2.0-fast" cheaper draft; "2.0-mini" cheapest (480p/720p only). '
    + '"cn-seedance-2.0" / "cn-seedance-2.0-fast" / "cn-seedance-2.0-mini" / "cn-seedance-2.5" = the same four '
    + 'Seedance models on a second channel (Roneyun-cn); modes, durations, resolutions, materials and edit/extend '
    + 'follow "2.0" / "2.0-fast" / "2.0-mini" / "2.5" respectively. Differences: the channel takes PUBLIC URLs only '
    + '(nothing goes into the portrait library; an asset:// reference is replaced by that asset\'s public URL at '
    + 'submit, and the card fails without submitting if it has none); draft (样片) exists only on "cn-seedance-2.5", '
    + 'exactly as on "2.5". Pick them ONLY when the user asks for the Roneyun-cn / "cn" channel '
    + 'or the board already uses it. '
    + '"dreamina-seedance-2-0" / "-2-0-fast" / "-2-0-mini" / "-2-5" / "-2-5-flash" = the same five models on a third '
    + 'channel (apihk, names exactly as on apihk); limits follow "2.0" / "2.0-fast" / "2.0-mini" / "2.5" / "2.5-flash", '
    + 'except "dreamina-seedance-2-5" reaches 1080p on either wallet; PUBLIC URLs only (asset:// handled as on Roneyun-cn), '
    + 'NO web search; draft (样片) exists only on "dreamina-seedance-2-5" (either wallet, final 1080p/4K); on that model first/last-frame, '
    + 'edit and extend cards are sent with an adaptive ratio automatically and outputFormat mp4/mov is available. Its content review is comparatively lenient — you may suggest it (ask first) when a '
    + 'prompt keeps being moderated on the other channels; otherwise only when the user asks for apihk / dreamina. '
    + '"wan3" = 阿里万相 3.0 (All-in-One): 2–30s or smart duration, 10/5/5 materials, 480P/720P/1080P, '
    + 'accepts one document or web link as reference, billed per second (¥) instead of per token. '
    + 'wan3 has NO 21:9 and NO edit/extend; its default ratio is "adaptive". '
    + '"wan3-prime" = 万相 3.0 Prime: IDENTICAL to "wan3" in every capability and input field; the only '
    + 'differences are the upstream model name and the price (≈1.33× wan3). Same modes, materials, '
    + 'durations, resolutions, document slot and restrictions — treat it exactly like "wan3". '
    + '"happywan" = 万相 HappyWan: 2–45s or smart duration (-1), 50/10/10 materials, '
    + '480P/720P/1080P, adds 21:9 (default "adaptive"), NO documentOrLink / seed / webSearch / edit / extend, '
    + 'billed per second (¥0.3/0.6/1.2). "happywan-prime" = faster tier, identical capabilities, 1.5× price (¥0.45/0.9/1.8/s). '
    + '"kling4" = 可灵 4.0: 3–30s (NO smart duration), 720p/1080p/2k/4k, modes text2video / first_frame / '
    + 'first_last_frame ONLY (no reference images/videos, no multimodal_ref), no seed, no web search, '
    + 'billed per second (¥, ×1/1.5/1.8/3 by resolution). "kling4-omni" = 可灵 4.0 Omni: same, plus mode '
    + 'multimodal_ref with up to 10 images + 5 videos (≤15 total, videos combined ≤30s, NO audio refs). '
    + 'Kling takes local files / https URLs (uploaded to a public link automatically) but NOT asset:// portrait '
    + 'references. For reference images/videos use "kling4-omni". '
    + '"kling45" = 可灵 4.5 Preview (TokenHub, NOT kling4): text2video / first_frame / first_last_frame ONLY, '
    + '3–45 whole seconds, resolutions ONLY 480p and 1080p (no 720p/2k/4k), text ratios 16:9/9:16/1:1/21:9 '
    + '(image-to-video ignores ratio; no adaptive), NO reference images/videos/audio, NO multiShot, NO draft, '
    + 'NO web search, NO asset://; billed per second ¥0.40 at 480p and ¥1.50 at 1080p. '
    + '"seed-audio-1.5" is the 音频 channel (Seed Audio 1.5), not a Seedance task. '
    + 'audio_video / audio_av / audio_dub return a finished video with a new soundtrack; '
    + 'audio_text / audio_ref / audio_image / audio_separate return audio only. '
    + 'audio_dub needs no prompt. The skill seed-audio-1-5-pe only rewrites text and must not generate audio.',
  ),
  resolution: zResolution().optional().describe(
    'Default 720p. 1080p requires model "2.0" / "dreamina-seedance-2-0" / "dreamina-seedance-2-5", "wan3" / "wan3-prime" / "happywan", kling, or "2.5" on platform balance ("2.5-flash" is 480p/720p only); "2k" is kling-only '
    + '(480p is NOT kling 4.0; kling45 is ONLY 480p and 1080p, no 720p/2k/4k). "4k" cards can be filled in but are NEVER started by you: 4K is far more expensive, so '
    + 'autoStart / video_workbench_start HOLD them (skipped, code UHD_CONFIRM_REQUIRED) until the USER clicks 「生成」 '
    + 'on the card and confirms twice in a dialog — you cannot confirm for them. Tell the user instead of retrying.',
  ),
  ratio: zRatio().optional().describe(
    'Aspect ratio. Default 16:9 (wan3/happywan default "adaptive"). "21:9" is Seedance/kling/"happywan"; "4:3"/"3:4" are not kling; '
    + '"adaptive" is wan3/happywan/kling 4.0 (kling 4.0: follows the first frame; kling45 has no adaptive). '
    + 'Ignored for edit_video / extend_video on "2.5" / "2.5-flash" / "happywan" / "happywan-prime" (forced adaptive).',
  ),
  // 刻意用**朴素整数区间**而不是 union([literal(-1), int().min(4)])。
  //
  // 那个 union 转成 JSON Schema 是 `anyOf: [{enum:[-1]}, {type:integer, minimum:4}]`,
  // 而客户端侧的校验器对 anyOf 的支持参差不齐 —— 实测有客户端拿它校验 `duration: -1`
  // 直接判失败，请求根本没发出来:我们这边的 zod 明明接受 -1，服务器日志里却什么都
  // 没有，只有对话里一片红。工具 schema 是给别人的校验器吃的，越朴素越可移植。
  //
  // 代价是 0–3 这段在 schema 层放行了，由 validateSeedanceRequest 拦（它本来就要按
  // 模型分档校验 4–15 / 4–30 / 2–45，schema 这层从来就管不全）。
  duration: z.number().int().min(-1).max(45).optional().describe(
    'Seconds — 4-15 for the 2.0 family, 4-30 for "2.5" / "2.5-flash" (cn- / dreamina- names follow their namesakes), 2-30 for wan3/wan3-prime, 2-45 for "happywan", 3-30 for kling 4.0, 3-45 for kling45 — or -1 = smart duration (model decides; '
    + 'NOT accepted by kling). '
    + 'Default 5. (0-3 are not valid; they are rejected downstream with a model-aware message.) '
    + 'FORCED to -1 on mode edit_video: upstream taskMode="edit" accepts smart duration only, so the '
    + 'workbench COERCES instead of rejecting — the card reads -1 whatever you send, and the output '
    + 'length follows the video being edited. extend_video is NOT affected; its seconds are real.',
  ),
  generateAudio: z.boolean().optional().describe('Generate soundtrack. Default true.'),
  webSearch: z.boolean().optional().describe('Enable web search for the render. Default true. Seedance only (ignored by wan3 / happywan / kling / dreamina-seedance-*).'),
  outputFormat: z.enum(['mp4', 'mov']).optional().describe(
    'Output container, "dreamina-seedance-2-5" ONLY: "mp4" (default) or "mov" (for post-production; some players cannot open it). Ignored by every other model and by 样片 cards.',
  ),
  draft: z.boolean().optional().describe(
    '样片 mode — model "2.5", "cn-seedance-2.5" (platform balance only) or "dreamina-seedance-2-5" (either wallet; NOT "2.5-flash", NOT the other cn-seedance-* / dreamina-*). true = the card renders a cheap 480p draft (billed as '
    + '480p) instead of the full render; once it succeeds, call video_workbench_finalize_draft to turn it into '
    + 'the 1080p final (valid 7 days, reuses the draft\'s prompt/materials/duration/ratio/seed/audio). Default false.',
  ),
  referenceImages: z.array(z.string()).max(50).optional().describe(
    'Up to 9 reference images (30 with model "2.5", 10 with "2.5-flash"/wan3, 50 with "happywan"): local path / https URL / asset://assetId (portrait library) / data: URL / wbref://<cardId>/referenceImages/<0-based-index> (reuse an image already on another card on this page). '
    + 'LOOK BEFORE YOU WRITE: view_image ONE representative reference first and write the prompt from what '
    + 'you actually see (subject, framing, palette, wardrobe) — a prompt inferred from the filename '
    + 'contradicts the picture, and the model follows the picture. This does NOT conflict with the rule '
    + 'against batch-opening generated OUTPUTS: those the user is already looking at, this is your INPUT.',
  ),
  referenceVideos: z.array(z.string()).max(10).optional().describe(
    'Up to 3 reference videos, combined ≤15s — model "2.5" raises this to 10 videos combined ≤30s ("2.5-flash": 5). '
    + 'Accepts local path / https URL / asset://assetId / wbref://<cardId>/referenceVideos/<index>. Required for mode edit_video / extend_video.',
  ),
  referenceAudios: z.array(z.string()).max(10).optional().describe(
    'Up to 3 reference audios, combined ≤15s — model "2.5" raises this to 10 audios combined ≤30s ("2.5-flash": 5) '
    + 'and both "2.5" and "2.5-flash" accept audio-only references. Also accepts wbref://<cardId>/referenceAudios/<index>.',
  ),
  documentOrLink: zDocumentOrLink(),
  multiShot: zMultiShot(),
})

// ---------------------------------------------------------------------------
// outputSchema(镜像渲染端 snapshotCard / snapshotWorkbench 的形状;卡快照用
// looseObject 容忍渐进新增字段,不因加字段破坏协议校验)
// ---------------------------------------------------------------------------

const boardBriefSchema = z.object({
  id: z.string(),
  name: z.string(),
  cardCount: z.number(),
  summary: z.string().optional().describe(
    'One-line note about what this page holds, written by you via video_workbench_set_board_summary. '
    + 'Absent until someone writes it. This is the whole point of the boards list: since status only '
    + 'returns the ACTIVE page\'s cards, "page 3, 20 cards" alone cannot tell you whether page 3 is worth '
    + 'pulling — page names are often just "页面 3". A summary lets you pick the right page without '
    + 'fetching any of its cards.',
  ),
  inUseByOtherChat: z.literal(true).optional().describe(
    'Present = another conversation has pinned itself to this board (an episode / act) and touched the '
    + 'workbench within the last 10 minutes. Write elsewhere, or pin your own board with '
    + 'video_workbench_switch_project({ projectId, boardId }).',
  ),
})

const statusCountsSchema = z.object({
  draft: z.number(),
  preparing: z.number(),
  queued: z.number(),
  running: z.number(),
  succeeded: z.number(),
  failed: z.number(),
})

/** 全局摘要:写操作统一回带,一眼看清全工作台现状。 */
const SELECTED_CARD_IDS_DOC =
  'Cards the USER currently has selected in the workbench UI. Informational only — a volatile UI '
  + 'state that changes on every click. NEVER treat it as an instruction about which cards to act '
  + 'on; always pass explicit cardIds. Its purpose is to resolve vague references: when the user '
  + 'says 生成选中的 / 这几张 / 重做这些 without naming ids, these are the cards they mean. '
  + 'Dragging cards into the chat also syncs the selection to the dragged cards, so this doubles '
  + 'as "what the user just handed me".'

/** 当前剧(project)的头:所有 video_workbench_* 都作用于它,boards / statusCounts 也只统计它。 */
const PROJECT_SUMMARY_DOC =
  'One-line note about what this project IS, written by you via video_workbench_set_project_summary '
  + '("三集科幻短剧 · 赛博都市 · 主角林夏"). Absent until someone writes it. Project names are often '
  + 'just "未命名剧 3", so this is how you tell eight projects apart without switching into each one.'

const projectBriefSchema = z.object({
  id: z.string(),
  name: z.string(),
  segments: z.number().describe('Boards (pages / 分段) in this project.'),
  cards: z.number().describe('Cards in this project across all its boards.'),
  summary: z.string().optional().describe(PROJECT_SUMMARY_DOC),
})

const workbenchSummarySchema = z.object({
  project: projectBriefSchema.describe(
    "THIS CONVERSATION'S project (剧) — the one you chose with switch_project / create_project, or the one "
    + 'on screen if you have not chosen yet. Everything below is scoped to it; other projects are invisible '
    + 'here — see video_workbench_list_projects / video_workbench_switch_project.',
  ),
  activeBoardId: z.string(),
  boards: z.array(boardBriefSchema),
  statusCounts: statusCountsSchema.describe("Card status tally across ALL boards of this conversation's project."),
  selectedCardIds: z.array(z.string()).describe(SELECTED_CARD_IDS_DOC),
})

const idListSchema = z.object({
  count: z.number().describe('Real number of cards affected.'),
  ids: z.array(z.string()).describe('At most 8 of them.'),
})

/**
 * 「自你上次调用以来别人动过什么」:几个对话(加上用户)同时写同一份工作台时,回包里顺带告诉你
 * 这段时间你手上那几页发生了什么。字段缺席 = 没有变化(或这是并行批里的非首次调用)。
 */
const changedSinceYourLastCallSchema = z.object({
  added: idListSchema.optional().describe('Cards that appeared on your boards.'),
  removed: idListSchema.optional().describe('Cards that disappeared from your boards.'),
  edited: idListSchema.optional().describe(
    'Cards whose CONTENT (prompt / spec / materials) changed. Render progress and background updates do not count.',
  ),
  reordered: z.array(z.string()).optional().describe('Board ids whose card order changed.'),
}).describe(
  'Something other than your own previous calls changed your boards since your last call (the user, '
  + 'another conversation, or a background process — the cause is not known). Reported ONCE. If you are '
  + 'about to write to the cards listed here, re-read them first (video_workbench_status) instead of '
  + 'writing from memory. Absent = nothing changed.',
)

const changedSinceField = { changedSinceYourLastCall: changedSinceYourLastCallSchema.optional() }

const projectListItemSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  segments: z.number(),
  cards: z.number(),
  active: z.number().describe('Cards preparing/queued/running.'),
  failed: z.number(),
  done: z.number(),
  doneSeconds: z.number().describe('Sum of spec durations of succeeded cards.'),
  summary: z.string().optional().describe(PROJECT_SUMMARY_DOC),
  legacy: z.boolean().optional().describe('The project that absorbed pre-upgrade pages; user has not renamed/dismissed it yet.'),
  inUseByOtherChat: z.boolean().optional().describe(
    'true = another conversation of the user is working on this project right now (it touched the workbench '
    + 'within the last 10 minutes). Leave it alone unless the user asked you to take it over.',
  ),
})

const listProjectsOutputSchema = z.looseObject({
  activeProjectId: z.string().describe('The project the USER is looking at on screen — not necessarily yours.'),
  yourProjectId: z.string().optional().describe(
    'The project THIS conversation is bound to (what every other video_workbench_* call acts on). '
    + 'Absent when you have not chosen one.',
  ),
  yourProjectChosen: z.boolean().optional().describe(
    'false = you never chose a project; reads follow the screen and writes may be refused while another '
    + 'conversation is busy — call switch_project / create_project first.',
  ),
  yourBoardId: z.string().optional().describe(
    'The board (episode / act) THIS conversation is pinned to. Absent = not pinned: implicit writes land on '
    + 'the project\'s current page.',
  ),
  projects: z.array(projectListItemSchema),
})

const switchProjectOutputSchema = z.looseObject({
  activeProjectId: z.string().describe('The project on the USER\'s screen after this call (may differ from yourProjectId).'),
  yourProjectId: z.string().optional().describe('The project this conversation is now bound to.'),
  yourBoardId: z.string().optional().describe(
    'The board you pinned (only when you passed boardId or it was already pinned). Implicit writes from this '
    + 'conversation land there regardless of which page the user has open.',
  ),
  onScreen: z.boolean().optional().describe('false = you work on it in the background; the user\'s screen did not move.'),
  note: z.string().optional(),
  project: z.object({ id: z.string(), name: z.string() }),
  boards: z.array(boardBriefSchema),
})

const createProjectOutputSchema = z.looseObject({
  yourProjectId: z.string().optional(),
  onScreen: z.boolean().optional().describe('false = created in the background; the user\'s screen did not move.'),
  note: z.string().optional(),
  projectId: z.string(),
  boardId: z.string().describe('The one segment the new project starts with — add cards into it.'),
  name: z.string(),
})

/** 素材紧凑清单条目:只有截断后的展示名,无 URL 全文。 */
const materialBriefSchema = z.object({ name: z.string() })

const cardSnapshotSchema = z.looseObject({
  cardId: z.string(),
  boardId: z.string().optional().describe('Owning board id; board name lives in the top-level boards list.'),
  rev: z.number().optional().describe(
    'Version of this card\'s content/spec. Pass it back as `expectedRev` on video_workbench_update_task '
    + '(or in `expectedRevs` on set_spec) to say "I edited the version I saw": if the card changed since, '
    + 'the write is refused and the current card comes back instead. It can also rise on background events '
    + '(e.g. a material finishing upload) with no content change — then the retry with the new rev just works.',
  ),
  clientRef: z.string().optional().describe(
    'Your own stable key for this card (e.g. "ep2-shot-07"), if you gave one on add_tasks. Lets you find the '
    + 'card again after losing context, and makes add_tasks safe to repeat.',
  ),
  order: z.number(),
  summary: z.string().optional().describe(
    'The one-line note for this card, present only while it still matches the current prompt.',
  ),
  summaryStale: z.boolean().optional().describe(
    'A summary exists but the prompt changed since it was written, so it is withheld. Rewrite it with '
    + 'video_workbench_set_card_summary if you want the index back.',
  ),
  prompt: z.string().describe('Truncated to 120 chars.'),
  model: z.string(),
  resolution: z.string(),
  ratio: z.string(),
  duration: z.number(),
  generateAudio: z.boolean(),
  mode: z.string(),
  seed: z.number().optional(),
  webSearch: z.boolean(),
  draft: z.boolean().optional().describe('样片 mode switch is on for this card.'),
  outputFormat: z.literal('mov').optional().describe('Output container, present only when set to mov (default mp4).'),
  multiShot: z.looseObject({
    type: z.string(),
    shots: z.array(z.object({ prompt: z.string(), duration: z.number() })).optional(),
  }).optional().describe('Kling multi-shot setting, present only when set. Shot prompts are truncated to 120 chars.'),
  draftRun: z.boolean().optional().describe(
    'The current result is a SUCCEEDED 480p 样片 — call video_workbench_finalize_draft for the 1080p final '
    + 'instead of regenerating.',
  ),
  fromDraftTaskId: z.string().optional().describe('The current result is the 1080p final made from this draft task.'),
  referenceCounts: z.object({ images: z.number(), videos: z.number(), audios: z.number() }),
  references: z.object({
    images: z.array(materialBriefSchema),
    videos: z.array(materialBriefSchema),
    audios: z.array(materialBriefSchema),
  }).describe('Compact material lists: display names only (≤40 chars, asset:// gets @assetId suffix).'),
  status: z.string().describe('draft/preparing/queued/running/succeeded/failed'),
  taskId: z.string().optional().describe(
    'Task id issued by the gateway; only meaningful between this app and the gateway.',
  ),
  upstreamTaskId: z.string().optional().describe(
    "The provider's own task id one hop behind the gateway (Volcengine Ark `cgt-…` / DashScope uuid). "
    + 'This is the id the provider recognises when the user asks them to look into a task — quote THIS '
    + 'one, not taskId. Absent until the first status poll has learned it.',
  ),
  error: z.string().optional(),
  localPath: z.string().optional(),
  remoteUrl: z.string().optional(),
  versions: z.array(z.object({
    seq: z.number(),
    localPath: z.string().optional(),
    remoteUrl: z.string().optional(),
    prompt: z.string(),
  })).optional().describe(
    'Successful renders of this card, oldest first. Regenerating no longer discards the previous '
    + 'video — each entry keeps the prompt that produced it, so you can tell the versions apart. '
    + 'Refer to them as v1/v2, never as "<card number>-<n>": card numbers are positions and shift '
    + 'whenever a card is inserted, deleted or dragged.',
  ),
})

/**
 * status 回包里的卡:`fields:'concise'` 时只有 id/位置/状态/摘要/截短提示词/error,
 * 规格与素材字段整块缺席。用一个 object 把两档都装下(spec 字段 optional),而不是
 * union —— anyOf 在客户端校验器里不可靠(见 toolAnnotations.test 的说明),对 output
 * 同样成立。update_task 等永远 detailed 的回包仍用严格的 cardSnapshotSchema。
 */
const statusCardSchema = cardSnapshotSchema.partial({
  model: true,
  resolution: true,
  ratio: true,
  duration: true,
  generateAudio: true,
  mode: true,
  webSearch: true,
  referenceCounts: true,
  references: true,
}).describe(
  'With fields:"detailed" (default) every field below is present. With fields:"concise" only cardId/'
  + 'boardId/order/summary/summaryStale/prompt (60 chars)/status/error come back — no spec, no '
  + 'materials, no taskId/paths/versions.',
)

const startResultShape = {
  started: z.array(z.string()),
  skipped: z.array(z.object({
    cardId: z.string(),
    reason: z.string(),
    code: z.string().optional().describe(
      'UHD_CONFIRM_REQUIRED = 4K 卡,只能由用户本人在工作台里点「生成」并确认两次,你不能代为确认,也不要重试。',
    ),
  })),
  blocked: z.boolean().optional().describe(
    'true = 用户在工作台关闭了「允许 AI 自动生成」,整批一张都没提交。不要重试,'
    + '请用户自己点「全部生成」或让他打开那个开关。',
  ),
  hint: z.string().optional().describe('blocked 时给用户的原话。'),
  skippedSucceeded: z.number().optional().describe(
    'Whole-board start only: how many already-rendered cards (unchanged since their render) were left alone '
    + 'so they are not paid for twice. To redo them anyway pass their ids in cardIds, or includeSucceeded:true.',
  ),
  note: z.string().optional(),
}

/**
 * 「整批被总闸拦下」的横幅。
 *
 * 单独提出来是因为这句话必须按**结果**说,不能按请求参数说 —— add_tasks 以前是
 * 看 `params.autoStart` 写横幅的,于是开关关着时它照旧宣布「Rendering started」
 * 并承诺完成推送,模型转头就告诉用户在渲染了,然后等一条永远不来的推送。
 */
const AUTO_START_BLOCKED_BANNER =
  '🚫 没有启动任何渲染:用户在视频工作台关闭了「允许 AI 自动生成」。卡片已经填好了。'
  + '不要重试、不要改用别的工具绕过 —— 请告诉用户去工作台点「全部生成」,'
  + '或者让他把「允许 AI 自动生成」打开后你再启动。'

/** 渲染端 start 结果里「被总闸拦下」的判定(两个工具共用一份口径)。 */
function isAutoStartBlocked(result: unknown): boolean {
  return (result as { blocked?: unknown } | null | undefined)?.blocked === true
}

const addTasksOutputSchema = z.looseObject({
  cardIds: z.array(z.string()).describe(
    'Ids of the cards CREATED by this call, in input order. Cards skipped as duplicates (clientRef) are not here.',
  ),
  total: z.number().describe('Card count across all boards.'),
  placed: z.object({
    boardId: z.string(),
    firstIndex: z.number(),
    lastIndex: z.number(),
  }).optional().describe(
    'Where the new cards landed: board + first/last position (0-based, same as move_task.toIndex). Absent when '
    + 'nothing was created.',
  ),
  duplicates: z.array(z.object({
    clientRef: z.string(),
    cardId: z.string().optional(),
    status: z.string().optional(),
    rev: z.number().optional(),
    samePrompt: z.boolean(),
  })).optional().describe(
    'Tasks NOT created because a card with the same clientRef already exists on that board. Nothing was '
    + 'overwritten; samePrompt:false means the existing card has different text than you just sent.',
  ),
  hint: z.string().optional(),
  start: z.object(startResultShape).optional(),
  workbench: workbenchSummarySchema,
  ...changedSinceField,
})

const updateTaskOutputSchema = z.looseObject({
  ok: z.boolean().describe('false = refused because expectedRev is stale; see `conflict` and `card`.'),
  card: cardSnapshotSchema.describe('The card as it is NOW (after the write, or the current state on a conflict).'),
  conflict: z.object({ expectedRev: z.number(), currentRev: z.number() }).optional(),
  hint: z.string().optional(),
  workbench: workbenchSummarySchema.optional(),
  ...changedSinceField,
})

/**
 * 贴注解类工具的回包:只回那张卡。不带 workbench 摘要 —— 写一行摘要不改卡数、
 * 不改状态计数,那份摘要与调用前逐字节相同,回带只是把同一坨复制进上下文。
 */
const cardOnlyOutputSchema = z.looseObject({
  ok: z.boolean(),
  card: cardSnapshotSchema,
})

const startOutputSchema = z.looseObject({
  ...startResultShape,
  workbench: workbenchSummarySchema,
  ...changedSinceField,
})

const statusOutputSchema = z.looseObject({
  ...changedSinceField,
  fields: z.enum(['concise', 'detailed']).describe('Echo of the requested detail level.'),
  project: projectBriefSchema.describe("This conversation's project, which this snapshot is scoped to."),
  total: z.number().describe('Total cards matching the current scope + cardIds filter, across ALL pages.'),
  scope: z.looseObject({
    boardId: z.string().optional(),
    allBoards: z.boolean().optional(),
  }).describe(
    'What this call actually looked at. Without it, "12 cards" is ambiguous between "this page has 12" '
    + 'and "the whole workbench has 12". Cross-check against `boards[].cardCount` to decide whether '
    + 'another page is worth pulling.',
  ),
  activeBoardId: z.string(),
  boards: z.array(boardBriefSchema),
  // 读工具不带 workbench 包装,选中态在这一层平铺(写工具在 workbench.selectedCardIds)。
  selectedCardIds: z.array(z.string()).describe(SELECTED_CARD_IDS_DOC),
  cards: z.array(statusCardSchema).describe('Cards on THIS page only — see page/totalPages/hasMore.'),
  pageIndex: z.array(z.object({
    page: z.number(),
    cardIds: z.array(z.string()),
    digest: z.string(),
  })).describe(
    'One line per page covering the WHOLE scope, so you can jump straight to the page you need instead '
    + 'of walking every page. Each entry holds the page number, its card ids, and the opening ~24 chars of '
    + 'each prompt (plus status when it is not draft). Read this first, pick the page, then fetch it. '
    + `Capped at ${WORKBENCH_STATUS_MAX_INDEX_ENTRIES} entries — beyond that, page numbers still work.`,
  ),
  page: z.number().describe('1-based page number of `cards`.'),
  pageSize: z.number(),
  totalPages: z.number(),
  hasMore: z.boolean().describe('More cards exist beyond this page; fetch them with page:N+1.'),
})

const removeTasksOutputSchema = z.looseObject({
  removed: z.array(z.string()),
  total: z.number(),
  workbench: workbenchSummarySchema,
})

// ---------------------------------------------------------------------------
// 看板 JSON IR(export / apply)—— 声明式整体重排
// ---------------------------------------------------------------------------

const irMaterialSchema = z.looseObject({
  name: z.string().describe('Display name only; has no effect on what gets submitted.'),
  src: z.string().describe(
    'local path / https URL / asset://assetId / data: URL, or a wbref://<cardId>/<kind>/<index> '
    + 'placeholder standing for an embedded material already on a card. Copy a wbref:// verbatim to '
    + 'keep or reuse that material — never invent one.',
  ),
})

/** 规格字段全部可选:IR 是声明式快照,省略即回默认值(不是 patch)。 */
const irCardSchema = z.looseObject({
  id: z.string().optional().describe('Existing card id. Omit to CREATE a new card. Unknown id = error.'),
  rev: z.number().optional().describe(
    "This card's spec version from export. Echo it back verbatim. If the user edited THIS card meanwhile, "
    + 'only this card is skipped (reported in `skipped`) — the rest of your apply still lands.',
  ),
  prompt: z.string().optional(),
  // 枚举与区间都取**全模型并集**，逐模型收窄交给 validateSeedanceRequest。
  // 漏掉 '2.5' 不只是「设不了 2.5」：export 一块含 2.5 卡片的板子再 apply，
  // 会被 zod 当场拒掉 —— 往返路径整条断，而卡片本身完全合法。
  model: zModelAlias().optional(),
  resolution: zResolution().optional(),
  ratio: zRatio().optional(),
  documentOrLink: zDocumentOrLink(),
  // 分镜(可灵)。IR 是声明式快照:省略 = 单镜头;导出的 IR 里有它就原样带回来。
  multiShot: zMultiShot(),
  // 同上:避开 anyOf
  duration: z.number().int().min(-1).max(45).optional().describe(
    'Seconds, or -1 = smart duration. Coerced to -1 when mode is edit_video (upstream takes nothing '
    + 'else) — so a round-trip of an edit card reads -1 even if you wrote seconds.',
  ),
  generateAudio: z.boolean().optional(),
  mode: z.enum([
    'text2video', 'first_frame', 'first_last_frame', 'reference_images',
    'multimodal_ref', 'edit_video', 'extend_video',
    'audio_video', 'audio_av', 'audio_dub', 'audio_text', 'audio_ref', 'audio_image', 'audio_separate',
  ]).optional().describe(
    'edit_video / extend_video need model "2.5", "2.5-flash", "cn-seedance-2.5", "dreamina-seedance-2-5(-flash)" or "happywan(-prime)" plus at least one reference video, and force '
    + 'ratio adaptive; edit_video additionally forces duration -1. Model "kling4" only has '
    + 'text2video / first_frame / first_last_frame; "kling4-omni" adds multimodal_ref. "kling45" has the same three modes as "kling4" and nothing else.',
  ),
  seed: z.number().int().min(0).max(4294967295).optional(),
  webSearch: z.boolean().optional(),
  draft: z.boolean().optional(),
  outputFormat: z.enum(['mp4', 'mov']).optional(),
  // 上限取全模型最宽（happywan 的 50/10/10）；按模型收窄由渲染端 canStart 与主进程
  // validateSeedanceRequest 负责 —— schema 写死 9/3/3 会让高上限模型的卡片直接被拒。
  referenceImages: z.array(irMaterialSchema).max(50).optional(),
  referenceVideos: z.array(irMaterialSchema).max(10).optional(),
  referenceAudios: z.array(irMaterialSchema).max(10).optional(),
  result: z.looseObject({
    status: z.string(),
    taskId: z.string().optional(),
    upstreamTaskId: z.string().optional(),
    error: z.string().optional(),
    localPath: z.string().optional(),
    remoteUrl: z.string().optional(),
  }).optional().describe('READ-ONLY annotation from export; ignored on apply.'),
})

const irBoardSchema = z.looseObject({
  id: z.string().optional().describe('Existing board id. Omit to CREATE a new board. Unknown id = error.'),
  name: z.string().min(1),
  cards: z.array(irCardSchema).describe('Array order IS the in-board order.'),
})

const irSchema = z.looseObject({
  irVersion: z.number().describe('Must match the version returned by video_workbench_export.'),
  structureRevision: z.number().describe(
    'Structure token from export (card set / positions / boards). The WHOLE apply is rejected if cards were '
    + 'added, deleted or reordered meanwhile, because positions here are expressed as array order. '
    + 'Per-card spec edits do NOT invalidate this — see each card\'s `rev`.',
  ),
  activeBoardId: z.string().optional(),
  boards: z.array(irBoardSchema).min(1).describe('Array order IS the board (tab) order.'),
})

const applyOutputSchema = z.looseObject({
  ok: z.boolean(),
  conflict: z.union([
    z.object({ expected: z.number(), actual: z.number() }),
    z.object({ reason: z.literal('project-mismatch'), expected: z.string(), actual: z.string() }),
  ]).optional().describe(
    'Set when the STRUCTURE token was stale (cards added/deleted/reordered) — NOTHING was written. '
    + 'Re-export, redo your edits, apply again. Single-card conflicts never land here; they appear in '
    + '`skipped` while everything else is applied. reason="project-mismatch" means the IR was exported '
    + 'under another project (the user switched) — also nothing written; re-export.',
  ),
  boards: z.object({
    created: z.array(z.string()),
    renamed: z.array(z.string()),
    removed: z.array(z.string()),
  }),
  cards: z.object({
    created: z.array(z.string()),
    updated: z.array(z.string()),
    moved: z.array(z.string()),
    removed: z.array(z.string()),
  }),
  skipped: z.array(z.object({
    cardId: z.string().optional(),
    boardId: z.string().optional(),
    reason: z.string(),
    current: z.object({
      prompt: z.string(),
      model: z.string(),
      resolution: z.string(),
      ratio: z.string(),
      duration: z.number(),
      rev: z.number(),
    }).optional().describe(
      "Present when the skip was a per-card version conflict: this is the card AS IT IS NOW, so you do "
      + 'NOT need another export just to see what the user changed. Decide from it — if only duration/model '
      + 'moved, rewrite your version against the new value and send again; if the prompt itself was '
      + 'replaced, ask the user rather than overwriting what they just wrote. To overwrite deliberately, '
      + "copy `current.rev` into that card's `rev` and re-apply.",
    ),
  })).describe(
    'Per-item rejections (a card the user edited meanwhile, rendering cards whose spec is frozen, unknown '
    + 'ids, unresolvable wbref, …). Everything not listed here was applied. A per-card conflict is NOT a '
    + 'failure of the whole call — the other cards landed.',
  ),
  structureRevision: z.number().describe('New structure token; carry it into the next apply.'),
})

// ---------------------------------------------------------------------------
// 渐进式披露的三个数
//
// codex 把**每次工具调用**的输出截到 10_000 token,而且是**静默**截断(只插一句
// `…N tokens truncated…`),模型可能拿着半截数据照样行动。那个上限是我们自己在
// codexLaunch 用 `-c tool_output_token_limit=10000` 钉死的,不能靠调大它绕过 ——
// 钉死的理由是防止用户级 config.toml 把它放大到 64K 撑爆网关字节上限。
//
// 所以工具这一侧必须自己守住体积。仓库里已有的家规见
// `docs/2026-06-12-mcp-stdio-bridge-pitfalls.md`「工具返回列表？→ 必须分页 +
// hasMore」,参考实现是 `portraitTools.ts` 的 list_portrait_library。
// ---------------------------------------------------------------------------

/**
 * 单次工具结果的字符预算。
 *
 * 10_000 token 换算成字符要看内容:纯 ASCII 约 4 字符/token,但 id / 路径 / URL
 * 接近 3,中文提示词接近 1.3。按最坏情况取 2.5 折算约 25_000,再留一点给 banner
 * 与结构开销。**宁可紧一点** —— 超了是静默丢数据,紧了只是多一次调用。
 */
const RESULT_CHAR_BUDGET = 20_000

type WorkbenchToolResult = {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/**
 * 成功:structuredContent 为权威结构化结果,text 同时带 banner + JSON 兜底。
 *
 * **这份重复序列化是规范要求的,不要为了省体积删掉。** MCP SEP-2106 的向后兼容
 * 矩阵要求声明了 outputSchema 的服务端同时给一个序列化 JSON 的 TextContent 块,
 * 官方 tools.mdx 的示例也是这个形状 —— 不确定 codex 客户端读不读 structuredContent
 * 的前提下删掉它,就是七个工具集体只剩一行 banner。省体积的正确做法是**把数据本身
 * 变小**(分页 / 收窄默认范围 / 输入上限),那样两份副本一起变小。
 */
function okResult(bannerLines: string[], structured: unknown): WorkbenchToolResult {
  return {
    content: [{ type: 'text', text: [...bannerLines, JSON.stringify(structured)].join('\n') }],
    structuredContent: structured as Record<string, unknown>,
  }
}

/**
 * 结果超预算时**响亮地失败**,而不是交给 codex 静默截断。
 *
 * 对 `export` 尤其要命:`apply` 是声明式不是 patch(省略字段 = 恢复默认),所以
 * agent 拿到一份被截断的 IR 再回写,被截掉的卡片字段会被清成默认值 —— 那是数据
 * 丢失,不是性能问题。报错至少让 agent 知道要缩小范围。
 */
/** 一张卡剥成「只占位」——保留身份与并发令牌,丢掉内容(不是删除,是本次没带回)。 */
function toPositionOnly(card: Record<string, unknown>): Record<string, unknown> {
  return {
    id: card.id,
    ...(typeof card.rev === 'number' ? { rev: card.rev } : {}),
  }
}

/**
 * 把整板导出压进预算:从 `from` 开始按顺序保留整卡内容,装不下的剥成占位。
 *
 * 为什么是降级而不是报错 —— 报错再重试要花两个模型回合,而调用方并没做错什么,
 * 只是这块看板大。回前缀 + 续取参数,能用的部分立刻可用。
 *
 * 为什么剥成占位而不是**删掉**那些卡:IR 是声明式的,少列一张卡在 merge 模式下
 * 会把它挤到后面去(placeExisting)。占位条目让这份残缺的导出**依然可以直接回写** ——
 * 顺序不乱、没带回来的卡内容原样保留。这是「截断」和「安全的截断」之间的区别。
 */
function degradeExportToBudget(
  structured: unknown,
  from: number,
): { ir: unknown; kept: number; total: number; truncated: boolean } {
  const ir = structured as { boards?: Array<{ cards?: Array<Record<string, unknown>> }> } | null
  const boards = Array.isArray(ir?.boards) ? ir!.boards : []
  const total = boards.reduce((n, b) => n + (Array.isArray(b?.cards) ? b.cards.length : 0), 0)
  if (JSON.stringify(structured).length <= RESULT_CHAR_BUDGET && from === 0) {
    return { ir: structured, kept: total, total, truncated: false }
  }

  // 先全剥成占位量出底价(占位是不可省的:少一张就会乱序),再从 from 开始逐张
  // 换回整卡,直到装不下。
  let used = JSON.stringify({
    ...(structured as object),
    boards: boards.map((b) => ({ ...b, cards: (b.cards ?? []).map(toPositionOnly) })),
  }).length
  const keep = new Set<number>()
  let seen = 0
  for (const board of boards) {
    for (const card of board.cards ?? []) {
      const i = seen++
      if (i < from) continue
      const cost = JSON.stringify(card).length - JSON.stringify(toPositionOnly(card)).length
      if (used + cost > RESULT_CHAR_BUDGET) continue
      used += cost
      keep.add(i)
    }
  }

  let idx = 0
  const out = {
    ...(structured as object),
    boards: boards.map((b) => ({
      ...b,
      cards: (b.cards ?? []).map((c) => (keep.has(idx++) ? c : toPositionOnly(c))),
    })),
  }
  return { ir: out, kept: keep.size, total, truncated: keep.size < total }
}

function guardResultSize(tool: string, structured: unknown, howToNarrow: string): WorkbenchToolResult | null {
  const chars = JSON.stringify(structured)?.length ?? 0
  if (chars <= RESULT_CHAR_BUDGET) return null
  return {
    content: [{
      type: 'text',
      text:
        `❌ ${tool} failed: result is ~${chars} characters, over this tool's ${RESULT_CHAR_BUDGET} budget. `
        + 'Returning it would let the client silently truncate mid-JSON, and acting on half a payload is '
        + `worse than not getting one. ${howToNarrow}`,
    }],
    isError: true,
  }
}

/** 执行错误:isError: true + content 报错(MCP 规范的工具执行错误通道)。 */
function errorResult(tool: string, error: unknown): WorkbenchToolResult {
  const msg = error instanceof Error ? error.message : String(error)
  return {
    content: [{ type: 'text', text: `❌ ${tool} failed: ${msg}` }],
    isError: true,
  }
}

/** 与 videoTools.extractCodexThreadId 相同的 _meta 提取逻辑。 */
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

export function registerVideoWorkbenchTools(server: McpServer, router: ToolRouter): void {
  server.registerTool('video_workbench_add_tasks', {
    description:
      'Batch output surface of the catimation-video skill — load that skill first, grade the request ' +
      '(快速/标准/专业/制片) and write the prompt with the same discipline as generate_video. ' +
      `${PROMPT_BASE_DIRECTIVE} ${MATERIAL_ROLE_DIRECTIVE} ` +
      'Per card the material caps are identical too: referenceImages ≤9, referenceVideos ≤3 and ' +
      'referenceAudios ≤3, each type ≤15s in total — model "2.5" raises all three to 30/10/10 with ' +
      '≤30s in total ("2.5-flash": 10/5/5). ' +
      'Add one or more video task cards to the 「生成视频」 workbench page (the scroll-style concurrent ' +
      'video workbench the user sees). Cards land in THIS CONVERSATION\'S project (the one you chose with ' +
      'video_workbench_switch_project / video_workbench_create_project — several conversations can fill ' +
      'different projects at the same time, so choose yours first), on its board named by boardId, else the ' +
      'board the user has open in that project (the workbench has multiple boards/pages — see ' +
      'video_workbench_status). Each card carries a prompt + Seedance spec ' +
      '(model/resolution/ratio/duration) + reference materials. By default this only FILLS the cards ' +
      '(user reviews and clicks generate); pass autoStart:true to start rendering immediately — but the ' +
      'user can switch off 「允许 AI 自动生成」 in the workbench, and then autoStart is REFUSED (the result ' +
      'says blocked; ask them to click 「全部生成」 themselves instead of retrying). The app ' +
      'auto-navigates to the workbench tab so the user watches the cards appear. The result includes a ' +
      'compact `workbench` overview (boards + global status counts) so you always see the whole ' +
      'workbench after writing. Use this when the user asks to 排卡片/批量准备视频任务/在生成视频页帮我' +
      '填好任务; for a single quick video in chat, prefer generate_video.\n' +
      `WRITE IN SMALL BATCHES — at most ${WORKBENCH_MAX_TASKS_PER_CALL} cards per call. For more, call this ` +
      'repeatedly (the cards append in order, so ten cards = two calls). This is deliberate: one giant ' +
      'call is minutes of silent JSON generation during which the user cannot interrupt you and sees ' +
      'nothing appear, whereas each small call makes its cards show up on the page immediately. ' +
      'With autoStart:true the earlier batch starts rendering while you write the next one. ' +
      'WHEN A CARD CARRIES REFERENCE IMAGES, view_image ONE of them BEFORE writing that card\'s prompt — ' +
      'the render follows the picture, so a prompt written from a filename argues with it. Viewing an ' +
      'INPUT is not the batch-opening of generated OUTPUTS that other tools warn against.\n' +
      'EVERY RESULT also tells you `placed` (board + first/last position of the new cards) and, when other ' +
      'conversations or the user touched your boards since your last call, `changedSinceYourLastCall`. Give ' +
      'each card a `clientRef` (your own key, e.g. "ep2-shot-07") so repeating this call never duplicates a card — ' +
      'existing ones come back under `duplicates` and are left exactly as they are.',
    inputSchema: z.object({
      tasks: z.array(cardInputSchema.extend({
        clientRef: z.string().max(64).optional().describe(
          'YOUR stable key for this card, unique within its board (page), e.g. "ep2-shot-07". Strongly '
          + 'recommended whenever the card corresponds to something you can name (a shot number, a scene id). '
          + 'If a card with the same clientRef already exists on that board it is NOT created again and NOT '
          + 'overwritten — the reply lists it under `duplicates`. That makes a retry after a timeout safe, and '
          + 'stops two conversations that both planned shot 12 from creating it twice. The key lives and dies '
          + 'with the card. Boards are separate: "shot-1" on episode 2 does not clash with "shot-1" on episode 1.',
        ),
      })).min(1).max(WORKBENCH_MAX_TASKS_PER_CALL).describe(
        `Cards to append, top-to-bottom order (1–${WORKBENCH_MAX_TASKS_PER_CALL} per call — `
        + 'call again for more rather than trying to fit everything in one request).',
      ),
      autoStart: z.boolean().optional().describe('Start rendering right after adding. Default false (fill only).'),
      navigate: z.boolean().optional().describe('Switch the app to the workbench tab. Default true.'),
      boardId: z.string().optional().describe(
        'Append to THIS board (page) of your project instead of the one the user has open. Ids come from '
        + 'the `boards` list of video_workbench_status / switch_project / create_project. A board of '
        + 'another project is refused. Ignored when afterCardId / beforeCardId is given.',
      ),
      afterCardId: z.string().optional().describe(
        'Insert the new cards right AFTER this card instead of appending. Pass a stable card id from '
        + 'video_workbench_status — NOT a position number, those shift whenever anything is inserted, '
        + 'deleted or dragged. The cards land on the ANCHOR card\'s board, which may differ from the '
        + 'open one. Mutually exclusive with beforeCardId; omit both to append at the end of the '
        + 'board (see boardId). Note this changes the card set, so any structureRevision you are holding for '
        + 'video_workbench_apply becomes stale.',
      ),
      beforeCardId: z.string().optional().describe(
        'Insert right BEFORE this card. Mutually exclusive with afterCardId. Same rules as afterCardId.',
      ),
    }).refine(
      (v) => !(v.afterCardId && v.beforeCardId),
      { message: 'afterCardId and beforeCardId are mutually exclusive' },
    ),
    // 纯增：只往当前页追加/插入卡片，不动任何已有卡。曾经标 DESTRUCTIVE 是因为
    // 卡片总数有 200 张全局上限、加卡会 evict() 淘汰最旧的终态卡；那个上限已于
    // 2026-08-11 移除（见 WorkbenchDb.ts 顶部），加卡不再删任何用户数据。
    annotations: WRITE_ADDITIVE,
    outputSchema: addTasksOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const tasks = (params as { tasks?: AtMentionInput[] }).tasks ?? []
      for (const task of tasks) {
        const atMention = missingRequiredAtMentions(task)
        if (atMention) return errorResult('video_workbench_add_tasks', new Error(atMention))
      }
      const result = await router.call('video_workbench_add_tasks', params as Record<string, unknown>, extractCodexThreadId(ctx))
      // 按**结果**决定第二句,不按 params.autoStart —— 用户可能把总闸关了,
      // 那时一张都没提交,宣布「已开始渲染」就是对用户说假话。
      const start = (result as { start?: unknown } | null | undefined)?.start
      const startedCount = Array.isArray((start as { started?: unknown } | undefined)?.started)
        ? (start as { started: string[] }).started.length
        : 0
      const createdCount = Array.isArray((result as { cardIds?: unknown } | null | undefined)?.cardIds)
        ? (result as { cardIds: unknown[] }).cardIds.length
        : 0
      const dupCount = Array.isArray((result as { duplicates?: unknown } | null | undefined)?.duplicates)
        ? (result as { duplicates: unknown[] }).duplicates.length
        : 0
      if (createdCount === 0 && dupCount > 0) {
        // 全是重放:什么都没写。不能说「cards added」,否则模型会以为又加了一批。
        return okResult([
          `ℹ️ video_workbench_add_tasks — nothing was created: all ${dupCount} task(s) already exist on that board (matched by clientRef). Nothing was overwritten; see \`duplicates\` for their cardIds and whether the text differs.`,
        ], result)
      }
      return okResult([
        '✅ video_workbench_add_tasks — cards added to the workbench page (visible to the user).',
        ...(dupCount > 0
          ? [`ℹ️ ${dupCount} task(s) were skipped because their clientRef already exists on that board — see \`duplicates\`.`]
          : []),
        isAutoStartBlocked(start)
          ? AUTO_START_BLOCKED_BANNER
          : startedCount > 0
            ? 'Rendering started — this returned IMMEDIATELY and a normal render takes 1–3 minutes. Do NOT poll and do NOT wait: a 「[视频工作台] 批次渲染完成」 summary is pushed to you automatically once every card settles. Results play inline on the workbench page and are saved locally + to COS automatically. Answer the user now and stay available.'
            : 'Cards are FILLED but not started. Ask the user to review, or call video_workbench_start to begin rendering.',
      ], result)
    } catch (error) {
      return errorResult('video_workbench_add_tasks', error)
    }
  })

  server.registerTool('video_workbench_set_spec', {
    description:
      'Apply the SAME spec change to many cards at once — resolution, ratio, model, duration, audio, '
      + 'webSearch, mode, draft (样片). This is the tool for "把整板都改成 480p / 都开联网 / 都换 2.5 / 都先出样片".\n'
      + 'USE THIS INSTEAD OF export+apply for spec-only sweeps. apply is declarative over the WHOLE board: '
      + 'omitted fields reset to defaults, so to change three fields you must round-trip every prompt and '
      + 'every material array of every card through the model — on a 17-card board that is the slowest '
      + 'thing in the session, and the user is just sitting there watching RUNNING. This tool carries only '
      + 'the fields you name.\n'
      + 'It CANNOT touch prompts or materials — that is the point, not a limitation. For those, use '
      + 'video_workbench_update_task (one card) or video_workbench_apply (restructuring).\n'
      + 'Omit cardIds to hit every card on the active board. Cards that are rendering are skipped and '
      + 'reported, not errored — a sweep should not fail because one card happens to be busy.',
    inputSchema: z.object({
      cardIds: z.array(z.string()).optional().describe(
        'Cards to change. Omit = every card on the ACTIVE board (the common case for a sweep). '
        + 'Pass ids from `pageIndex` / status when you only want some of them.',
      ),
      boardId: z.string().optional().describe('Sweep this page instead of the active one. Ignored when cardIds is given.'),
      expectedRevs: z.record(z.string(), z.number().int()).optional().describe(
        'Optional {cardId: rev} from the `rev` you last saw. A listed card whose rev has moved on is SKIPPED '
        + '(reported in `skipped` with `conflict` and the current values of the fields you tried to set) instead '
        + 'of being overwritten. Cards you do not list are changed as usual.',
      ),
      model: cardInputSchema.shape.model,
      resolution: cardInputSchema.shape.resolution,
      ratio: cardInputSchema.shape.ratio,
      duration: cardInputSchema.shape.duration,
      generateAudio: cardInputSchema.shape.generateAudio,
      webSearch: cardInputSchema.shape.webSearch,
      draft: cardInputSchema.shape.draft,
      outputFormat: cardInputSchema.shape.outputFormat,
      // ⚠️ 不能写 `cardInputSchema.shape.mode` —— 那个 shape 里**没有** mode，取到
      // undefined，注册时 MCP SDK 读 `undefined._zod` 直接让整个服务器起不来
      // ("Cannot read properties of undefined (reading '_zod')")。TypeScript 早就报了
      // TS2551，被当成预存基线放过了 —— 教训:Zod schema 上的「属性不存在」不是
      // 类型洁癖，是运行时炸弹。
      mode: z.enum([
        'text2video', 'first_frame', 'first_last_frame', 'reference_images',
        'multimodal_ref', 'edit_video', 'extend_video',
        'audio_video', 'audio_av', 'audio_dub', 'audio_text', 'audio_ref', 'audio_image', 'audio_separate',
      ] satisfies readonly VideoWorkbenchMode[]).optional().describe(
        'Workbench mode. Changing it re-checks material caps and may TRUNCATE materials that no longer fit. '
        + 'Switching to edit_video also resets duration to -1 (smart) — upstream takes nothing else there, '
        + 'so a sweep of "改成编辑视频 + 都 10 秒" lands as -1 and that is correct, not a dropped write. '
        + 'edit_video / extend_video additionally require model "2.5", "2.5-flash", "cn-seedance-2.5", "dreamina-seedance-2-5(-flash)" or "happywan(-prime)" and ≥1 reference video per card; '
        + 'cards without one stay unstartable until the user attaches a video. '
        + 'Model "kling4" has no multimodal_ref (kling4-omni does); switching a card to kling auto-picks a legal mode.',
      ),
    }),
    // 与 update_task 同档:换模型/模式时按新上限截断素材(2.5 → 2.0 会掉 21 张),
    // 而这里是**批量**截断,一次能影响整板 —— 更该让客户端问一声。
    annotations: { ...DESTRUCTIVE, idempotentHint: true },
    outputSchema: z.looseObject({
      updated: z.array(z.string()).describe('Card ids actually changed.'),
      skipped: z.array(z.object({
        cardId: z.string(),
        reason: z.string(),
        conflict: z.object({ expectedRev: z.number(), currentRev: z.number() }).optional(),
        current: z.record(z.string(), z.unknown()).optional().describe(
          'On a rev conflict: the card\'s current values for the fields you tried to set.',
        ),
      })).describe(
        'Cards left untouched (rendering, a stale expectedRevs entry, or the patch was a no-op for them).',
      ),
      workbench: workbenchSummarySchema,
      ...changedSinceField,
    }),
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_set_spec',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      ) as { updated: string[]; skipped: Array<{ reason: string }> }
      return okResult([
        `✅ video_workbench_set_spec — ${result.updated.length} card(s) updated.`,
        ...(result.skipped.length > 0
          ? [`⚠️ ${result.skipped.length} skipped — read \`skipped\` and tell the user which ones and why.`]
          : []),
      ], result)
    } catch (error) {
      return errorResult('video_workbench_set_spec', error)
    }
  })

  server.registerTool('video_workbench_update_task', {
    description:
      'Update ONE existing card on the 「生成视频」 workbench page: prompt, spec (model/resolution/ratio/' +
      'duration/generateAudio) and/or reference materials. ' +
      'To change only a few words of the prompt, use video_workbench_patch_prompt instead — it takes ' +
      'just the old and new fragment rather than the entire prompt. ' +
      'Cards that are currently rendering cannot be ' +
      'edited. Get cardIds from video_workbench_add_tasks or video_workbench_status. Returns the updated ' +
      'card snapshot plus a compact `workbench` overview (boards + global status counts). ' +
      'If you are attaching or replacing reference images here, view_image one of them before rewriting ' +
      'the prompt — same reason as on add_tasks: the render follows the picture, not the filename. ' +
      'THIS IS THE TOOL FOR CHANGING ONE CARD — reach for it whenever you are rewriting a single ' +
      "prompt, swapping that card's references, or adjusting its duration/model. It targets the card " +
      'by id, carries no board-wide version token, and cannot be invalidated by the user typing in ' +
      'another card. Do NOT export the whole board and re-apply it just to edit one card: that is far ' +
      'slower and any edit the user makes meanwhile can push your write aside. Reserve ' +
      'video_workbench_apply for RESTRUCTURING (adding/deleting/reordering cards or pages). And if you ' +
      'only want the same spec across many cards ("整板 480p / 都开联网"), use video_workbench_set_spec ' +
      '— NOT apply. Call it once per card — one focused call per card beats one giant IR. ' +
      'To avoid overwriting someone else\'s edit, pass expectedRev (the `rev` you last saw): if the card ' +
      'moved on, you get { ok:false, conflict, card } back with NO write — look at the card, decide again, ' +
      'retry with expectedRev = its current rev; if the same card conflicts twice in a row, stop and ask the user. ' +
      'Material caps per card: referenceImages ≤9, referenceVideos ≤3 and referenceAudios ≤3, each ' +
      'type ≤15s in total — model "2.5" raises all three to 30/10/10 with ≤30s in total ("2.5-flash": 10/5/5). ' +
      'ON AN edit_video CARD, when the user says WHERE to change something and words are not enough ' +
      '("把左边第二个人的外套换掉"), stop writing prose and tell them to click 「✎ 高级编辑」 on that card: ' +
      'it opens the reference video, lets them circle / arrow / label a frame, and drops the annotated ' +
      'frame back in as a reference image with an @ImageN token. A circle on the frame beats any wording. ' +
      'You cannot open it yourself — it is a UI action on their screen. ' +
      `${PROMPT_BASE_DIRECTIVE} ${MATERIAL_ROLE_DIRECTIVE}`,
    inputSchema: z.object({
      cardId: z.string().min(1).describe('Target card id.'),
      expectedRev: z.number().int().optional().describe(
        'The `rev` of the card as you last saw it (status / a previous update_task reply). If the card has '
        + 'changed since — you were working from a stale copy — nothing is written and the reply is '
        + '{ ok:false, conflict, card } with the card as it is now. Pass it whenever you read the card more than '
        + 'a moment ago, or other conversations are active. Omit = overwrite regardless (last write wins).',
      ),
    }).merge(cardInputSchema),
    // 幂等（同参数重复调结果一致），但**会删素材**：切模型 / 切模式时 updateCard 按新
    // 上限截断超限的参考图与音视频（store.ts 的 modeLimit 截断），2.5 降回 2.0 就会掉 21 张。
    // 那是用户拖进去的东西，所以标破坏性而不是 additive。
    annotations: { ...DESTRUCTIVE, idempotentHint: true },
    outputSchema: updateTaskOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const atMention = missingRequiredAtMentions(params as AtMentionInput)
      if (atMention) return errorResult('video_workbench_update_task', new Error(atMention))
      const result = await router.call('video_workbench_update_task', params as Record<string, unknown>, extractCodexThreadId(ctx))
      if ((result as { ok?: unknown } | null | undefined)?.ok === false) {
        // 冲突不是错误:没有写入,但回了这张卡现在的样子 —— 横幅防止模型把它当成已经改好。
        return okResult([
          '⚠️ video_workbench_update_task — NOT written: the card changed since the `rev` you passed. `card` is its current state; re-decide from that (see `hint`).',
        ], result)
      }
      return okResult([], result)
    } catch (error) {
      return errorResult('video_workbench_update_task', error)
    }
  })

  server.registerTool('video_workbench_patch_prompt', {
    description:
      'Change PART of one card\'s prompt by exact string replacement — the tool for "把第 3 张的 '
      + 'dolly in 改成 rack focus".\n'
      + 'USE THIS INSTEAD OF update_task when you are editing a few words. update_task takes the whole '
      + 'prompt, so re-emitting 200 characters to change 8 of them costs you the decode time for all 200 '
      + '— and long re-emissions are exactly where models start eliding content.\n'
      + 'oldText must appear EXACTLY ONCE in that card\'s prompt. It is matched literally: no regex, no '
      + 'fuzzy matching. If it matches 0 or 2+ times the call is REJECTED with zero writes and the full '
      + 'current prompt in the error, so you can lengthen oldText and retry without calling export.\n'
      + 'newText may be empty to delete the fragment. For a genuine full rewrite, use '
      + 'video_workbench_update_task instead — stuffing the entire prompt into oldText is strictly worse.\n'
      + `${PROMPT_BASE_DIRECTIVE} ${MATERIAL_ROLE_DIRECTIVE}`,
    inputSchema: z.object({
      cardId: z.string().min(1).describe('Card to edit. Get ids from video_workbench_status.'),
      oldText: z.string().min(1).describe(
        'Exact text to replace. Must occur exactly once in the card prompt. Matched literally.',
      ),
      newText: z.string().describe('Replacement text. Empty string deletes the fragment.'),
    }),
    // 只改提示词文本，不碰素材/规格，所以不是破坏性的 —— 别让客户端为它弹确认。
    // 重复调用没有额外效果(第二次找不到 oldText 会被拒，状态不变)。
    annotations: WRITE_IDEMPOTENT,
    // 不回 workbench 摘要:改几个字不动卡数/状态/页,它与调用前逐字节相同,而这个
    // 工具是设计来一回合并行调好几次的 —— 回带就是把同一份摘要复制 N 份进上下文。
    outputSchema: z.looseObject({
      prompt: z.string().describe('The full prompt after the edit — check it landed as you intended.'),
    }),
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_patch_prompt',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      )
      return okResult([], result)
    } catch (error) {
      return errorResult('video_workbench_patch_prompt', error)
    }
  })

  server.registerTool('video_workbench_set_card_summary', {
    description:
      'Leave a one-line note on a CARD saying which shot it is ("主角跳车 · 夜外 · 追兵逼近"). '
      + `At most ${WORKBENCH_CARD_SUMMARY_MAX} characters — it is an index entry, not a synopsis, and `
      + 'a 20-card page pays this cost 20 times.\n'
      + 'Why it earns its keep: after sd2-pe engineering every prompt opens with the same structure '
      + '(framing, lens, light), so the truncated prompt head that video_workbench_status falls back to '
      + 'looks nearly identical across cards on a page. A summary is what lets you pick the right card '
      + 'WITHOUT pulling any full prompts.\n'
      + 'It is bound to the prompt it was written for. Edit the prompt and the summary stops being '
      + 'shown — status reports `summaryStale: true` instead, and you can rewrite it. A stale summary '
      + 'is never served as if it were current. Pass an empty string to clear.\n'
      + 'This is a note, not a spec change: it does not bump the card rev, so it cannot invalidate an '
      + 'IR you are holding, and it never reaches the render.',
    inputSchema: z.object({
      cardId: z.string().min(1).describe('Card to annotate. Get ids from video_workbench_status.'),
      summary: z.string().describe(
        `One line, ≤${WORKBENCH_CARD_SUMMARY_MAX} chars, telegraphic. Empty string clears it.`,
      ),
    }),
    // 只贴注解:不碰规格、不碰素材、不进提交参数,所以不是破坏性的。
    annotations: WRITE_IDEMPOTENT,
    outputSchema: cardOnlyOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_set_card_summary',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      )
      return okResult([], result)
    } catch (error) {
      return errorResult('video_workbench_set_card_summary', error)
    }
  })

  server.registerTool('video_workbench_move_task', {
    description:
      'Move ONE card to a new position on its page. Use this instead of video_workbench_apply for '
      + 'reordering — apply is declarative over the whole board, so reordering through it means '
      + 'round-tripping every card.\n'
      + 'toIndex is 0-based WITHIN the page that card belongs to, not across the whole workbench.\n'
      + 'DO NOT issue several move calls in parallel. Unlike prompt/spec edits, moves are order-dependent: '
      + 'two concurrent moves race and the final order is undefined. Move one card, read the returned '
      + 'order, then decide the next move.',
    inputSchema: z.object({
      cardId: z.string().min(1).describe('Card to move. Get ids from video_workbench_status.'),
      toIndex: z.number().int().min(0).describe('0-based target position within that card\'s page.'),
    }),
    annotations: WRITE_IDEMPOTENT,
    // 同 patch_prompt:页内挪位不改卡数/状态,workbench 摘要恒定不变,`order` 才是增量。
    outputSchema: z.looseObject({
      order: z.array(z.string()).describe(
        'Card ids of that page in their new order — verify before the next move.',
      ),
    }),
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_move_task',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      ) as { order: string[] }
      return okResult([`✓ video_workbench_move_task → ${result.order.length} card(s) reordered.`], result)
    } catch (error) {
      return errorResult('video_workbench_move_task', error)
    }
  })

  server.registerTool('video_workbench_reorder', {
    description:
      'Reorder a whole page in ONE call by giving its cards in the order you want. Prefer this over '
      + 'repeated video_workbench_move_task: moves are order-dependent so they cannot run in parallel, '
      + 'and N cards means N sequential round trips.\n'
      + 'cardIds must be the COMPLETE set of that page\'s cards — passing only the ones you want to '
      + 'move is REJECTED with zero writes, because what happens to the cards you left out would be '
      + 'ambiguous. The rejection includes the page\'s current full order, so you can fill it in and '
      + 'retry without calling export.\n'
      + 'This tool does not touch prompts, specs or materials — only position.',
    inputSchema: z.object({
      cardIds: z.array(z.string()).min(1).describe(
        'The page\'s cards, in the desired order. Must be the complete set — get ids from '
        + 'video_workbench_status.',
      ),
    }),
    annotations: WRITE_IDEMPOTENT,
    outputSchema: z.looseObject({
      order: z.array(z.string()).describe('Card ids of that page in their new order.'),
    }),
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_reorder',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      ) as { order: string[] }
      return okResult([`✓ video_workbench_reorder → page reordered (${result.order.length} cards).`], result)
    } catch (error) {
      return errorResult('video_workbench_reorder', error)
    }
  })

  server.registerTool('video_workbench_start', {
    description:
      'Batch output surface of the catimation-video skill (load it for grading and prompt discipline). ' +
      'Start rendering workbench cards (concurrent). Omit cardIds to start every startable card on YOUR ' +
      'board (draft/failed/edited-since-render with a non-empty prompt — cards that already rendered and ' +
      'are unchanged are skipped and counted in `skippedSucceeded`, unless includeSucceeded:true); pass cardIds to start specific ones ' +
      '(any board). Renders run 1–3 minutes each, concurrently. Returns IMMEDIATELY (fire-and-forget) ' +
      'with started/skipped plus a compact `workbench` overview — it does NOT wait for the renders. ' +
      'Do NOT poll video_workbench_status afterwards: when every card in the batch settles you are ' +
      'pushed a 「[视频工作台] 批次渲染完成」 summary listing successes, failures and output paths. ' +
      'The user watches live progress on the workbench page meanwhile. ' +
      'The user can switch off 「允许 AI 自动生成」 in the workbench; then this call starts NOTHING and ' +
      'comes back with blocked:true — do not retry, ask them to click 「全部生成」 themselves. ' +
      '4K cards are never started by this call: they come back in `skipped` with code UHD_CONFIRM_REQUIRED ' +
      '(the user must click 「生成」 on the card and confirm twice) — the rest of the batch still starts; tell the user which ones are waiting.',
    inputSchema: z.object({
      cardIds: z.array(z.string()).optional().describe('Cards to start. Omit = all startable cards on the active board.'),
      includeSucceeded: z.boolean().optional().describe(
        'Only matters when cardIds is omitted. By default a whole-board start LEAVES ALONE cards that already '
        + 'rendered and have not been edited since (re-running them just pays twice; the reply counts them in '
        + '`skippedSucceeded`). true = re-run those too. Naming a card in cardIds always re-runs it.',
      ),
    }),
    annotations: WRITE_ADDITIVE_REMOTE,
    outputSchema: startOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call('video_workbench_start', params as Record<string, unknown>, extractCodexThreadId(ctx)) as {
        started: string[]
        skipped: Array<{ cardId: string; reason: string }>
        skippedSucceeded?: number
      }
      return okResult([
        isAutoStartBlocked(result)
          // 「see skipped reasons」在这条路上会骗人:不带 cardIds 的调用被拦时
          // skipped 是空的,模型被指向一个不存在的东西,永远猜不到是开关关着。
          ? AUTO_START_BLOCKED_BANNER
          : result.started.length > 0
            ? `⏳ video_workbench_start — ${result.started.length} render(s) submitted and this call already returned. Do NOT poll, do NOT wait, do NOT resubmit: you will be pushed a 「[视频工作台] 批次渲染完成」 summary when the batch settles. Reply to the user now.`
            : result.skippedSucceeded
              ? `ℹ️ video_workbench_start — nothing to start: the ${result.skippedSucceeded} card(s) on this board already rendered and are unchanged. To redo specific ones pass their cardIds; to redo all pass includeSucceeded:true.`
              : '⚠️ video_workbench_start — nothing started (see skipped reasons).',
      ], result)
    } catch (error) {
      return errorResult('video_workbench_start', error)
    }
  })

  server.registerTool('video_workbench_finalize_draft', {
    description:
      'Turn workbench cards whose current result is a SUCCEEDED 480p 样片 (draftRun:true in status) into the ' +
      '1080p FINAL (always 1080p — a 4K final is user-only: the user clicks 「生成 4K 成片」 on the card and ' +
      'confirms twice; there is no parameter for it and you cannot confirm for them). Upstream reuses each draft\'s prompt, materials, duration, ratio, seed and audio — nothing ' +
      'can be changed (to change something, edit the card and render a new draft). The final becomes a new ' +
      'version on the same card; the draft stays in its version history. Seedance 2.5 on platform balance only ' +
      '("dreamina-seedance-2-5": either wallet, but the SAME wallet that made the draft), ' +
      'within 7 days of the draft, billed at the 1080p rate. Fire-and-forget like video_workbench_start: returns ' +
      'started/skipped immediately and you are pushed the batch summary when renders settle. Honors the ' +
      '「允许 AI 自动生成」 switch (blocked:true → ask the user to click 「生成 1080P 成片」 on the card).',
    inputSchema: z.object({
      cardIds: z.array(z.string()).min(1).describe('Cards whose current result is a succeeded draft.'),
    }),
    annotations: WRITE_ADDITIVE_REMOTE,
    outputSchema: startOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_finalize_draft',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      ) as { started: string[]; skipped: Array<{ cardId: string; reason: string }> }
      return okResult([
        isAutoStartBlocked(result)
          ? AUTO_START_BLOCKED_BANNER
          : result.started.length > 0
            ? `⏳ video_workbench_finalize_draft — ${result.started.length} 1080p final(s) submitted and this call already returned. Do NOT poll or resubmit; the batch summary is pushed when they settle.`
            : '⚠️ video_workbench_finalize_draft — nothing started (see skipped reasons).',
      ], result)
    } catch (error) {
      return errorResult('video_workbench_finalize_draft', error)
    }
  })

  server.registerTool('video_workbench_status', {
    description:
      'Snapshot of the 「生成视频」 workbench, SCOPED TO THIS CONVERSATION\'S PROJECT (剧). The result carries ' +
      '`project` {id,name,segments,cards}; other projects are invisible here — use ' +
      'video_workbench_list_projects / video_workbench_switch_project. A project has multiple boards ' +
      '(pages = 分段/segments): the result carries `boards` [{id,name,cardCount}] + `activeBoardId`, and every card carries its `boardId` ' +
      '(look up board names in the boards list). Each card: prompt, spec, status (draft/preparing/' +
      'queued/running/succeeded/failed), compact reference-material name lists, taskId, error, and the ' +
      'saved localPath / permanent remoteUrl for finished videos. Use it to inspect what the user has ' +
      'set up before editing cards, or when the user explicitly asks how a render is going — NOT as a ' +
      'polling loop after video_workbench_start (batch completion is pushed to you automatically).\n' +
      'SCOPED TO THE ACTIVE BOARD BY DEFAULT. A workbench can hold a dozen pages; the user is looking at ' +
      'one of them, and that is the one you get. Reach wider only when the task actually needs it: pass ' +
      '`boardId` for a specific page, or `allBoards:true` for everything. The `boards` list always carries ' +
      "every page's id/name/cardCount, so you can see what else exists without pulling its cards. The " +
      'result echoes `scope` so you always know what you just looked at.\n' +
      'THESE TOOLS ARE THE ONLY WAY TO SEE THE WORKBENCH. The board lives in the running app\'s '
      + 'IndexedDB; there is no JSON file on disk that mirrors it. Do NOT go looking for one — grepping '
      + 'LevelDB blobs, page-states.json, Local Storage or the app data directory wastes minutes and '
      + 'returns garbage even when it appears to match. Anything you need is here: this tool for state, '
      + 'video_workbench_export for the full prompts.\n'
      + `Cards come back a few at a time — ${WORKBENCH_STATUS_PAGE_SIZE} per page by default — because a `
      + 'full card is bulky and you usually care about one or two of them.\n'
      + 'PROMPTS ARE TRUNCATED HERE (~120 chars). That is deliberate: this tool is for surveying state, '
      + 'not for reading copy. For a card\'s FULL prompt call '
      + '`video_workbench_export({ cardIds: [...] })` — those cards come back complete, every other card '
      + 'as a position-only `{id}`, so you read a few at a time instead of pulling a 20k-character board. '
      + 'Do not reconstruct a prompt from the truncated text, and do not reach for a whole-board export '
      + 'when you only care about three cards.\n'
      + 'READ `pageIndex` FIRST. It has one line per page across the whole scope (page number, card ids, '
      + 'the opening words of each prompt), so you can jump straight to the page you want instead of '
      + 'walking pages 1..N. Then fetch that page, or skip paging entirely by passing its cardIds.\n'
      + 'Do NOT raise pageSize just to avoid paging: paging is already cheap thanks to pageIndex, while '
      + 'cards you pull sit in your context for the rest of the session, and oversized results get '
      + 'silently truncated by the client. `total` counts every match in scope; hasMore/page/totalPages '
      + 'describe the slice you got.\n'
      + 'PICK THE DETAIL LEVEL. `fields:"concise"` returns each card as id/position/status/summary/'
      + 'a 60-char prompt head/error only — about a third of the size — and is the right call for '
      + '"how is it going", "which cards failed", "which card is the rooftop shot" and for choosing '
      + 'cardIds before acting. Use the default `"detailed"` only when you are about to EDIT specs or '
      + 'need materials/paths/versions. Concise first, detailed for the few cards you then care about.',
    inputSchema: z.object({
      fields: z.enum(['concise', 'detailed']).optional().describe(
        'Detail level per card. "concise" = cardId/boardId/order/summary/prompt(60 chars)/status/error — '
        + 'use it for progress checks and for picking cards. "detailed" (default) adds model/resolution/'
        + 'ratio/duration/generateAudio/mode/webSearch, material name lists, taskId, upstreamTaskId '
        + '(the provider-side id to quote when the user asks the provider about a task), localPath/'
        + 'remoteUrl and versions — use it right before editing specs or when you must report a video '
        + 'address or a task id.',
      ),
      cardIds: z.array(z.string()).optional().describe(
        'Limit to specific cards, ACROSS pages (an explicit id list means "just these", so it is not '
        + 'narrowed to the active board). Omit to list the scoped board.',
      ),
      boardId: z.string().optional().describe('Inspect one specific page. Omit = the ACTIVE page only.'),
      allBoards: z.boolean().optional().describe(
        'Set true to pull cards from EVERY page. Default false — the active page only. Use it when the '
        + 'task genuinely spans pages (a whole-film overview), not as a default reflex.',
      ),
      page: z.number().int().min(1).optional().describe('1-based page number (default 1).'),
      pageSize: z.number().int().min(1).max(WORKBENCH_STATUS_MAX_PAGE_SIZE).optional().describe(
        `Cards per page (default ${WORKBENCH_STATUS_PAGE_SIZE}, max ${WORKBENCH_STATUS_MAX_PAGE_SIZE}).`,
      ),
    }),
    annotations: READ_ONLY,
    outputSchema: statusOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call('video_workbench_status', params as Record<string, unknown>, extractCodexThreadId(ctx)) as {
        cards: Array<{ status: string }>
        page: number
        totalPages: number
        hasMore: boolean
        total: number
      }
      const active = result.cards.filter((c) => c.status === 'preparing' || c.status === 'queued' || c.status === 'running').length
      const banner = active > 0
        ? `⏳ ${active} card(s) still rendering on this page. Report this to the user and move on — do NOT call this again in a loop; the batch-completion summary is pushed to you automatically. The user sees live progress on the page.`
        : '✅ No card on this page is rendering. Finished videos are playing on the workbench page and saved locally (localPath) + to COS (remoteUrl).'
      // 分页提示只在还有下一页时出现 —— 单页就装下的常见情况不该多占一行上下文。
      const paging = result.hasMore
        ? [`📄 Page ${result.page}/${result.totalPages} — ${result.cards.length} of ${result.total} cards shown. Use \`pageIndex\` to pick the page you actually need (or pass its cardIds); page:${result.page + 1} is just the next one, not necessarily the right one.`]
        : []
      return okResult([banner, ...paging], result)
    } catch (error) {
      return errorResult('video_workbench_status', error)
    }
  })

  server.registerTool('video_workbench_export', {
    description:
      'Export the whole 「生成视频」 workbench as an editable JSON IR (boards → cards, array order = '
      + 'display order). Use this whenever the user asks for a change that spans more than one card — '
      + '重排/整理/拆成两页/给这一页所有卡换成 1080p/把这几镜挪到新页 —— then edit the JSON and send it '
      + 'back via video_workbench_apply. That is one round trip instead of a dozen per-card calls, and it '
      + 'is the only way to reorder cards or create/rename/delete boards.\n'
      + 'The IR carries two concurrency tokens, both of which apply must echo back: `structureRevision` '
      + '(whole-IR — stale means cards were added/deleted/reordered, so the apply is rejected outright) and '
      + "a per-card `rev` (stale means the user edited THAT card, so only that card is skipped). "
      + 'Embedded (data:) materials appear as '
      + '`wbref://<cardId>/<kind>/<index>` placeholders — copy them verbatim to keep a material, or copy '
      + 'one onto another card to reuse that material without re-uploading.\n'
      + 'This is also where you READ full prompts: video_workbench_status truncates them to ~120 chars. '
      + 'And it is the only way — the board lives in the running app\'s IndexedDB, there is no file on '
      + 'disk to grep.\n'
      + 'SCOPE: by default this exports only the ACTIVE board, because a full export carries every card\'s '
      + 'full prompt and every material path, which gets big fast. (It is never REJECTED for size — an '
      + 'oversized export degrades to full content for as many cards as fit plus position-only entries '
      + 'for the rest, with a contentFrom offset to continue. But a narrower scope is still cheaper.) '
      + 'That default is '
      + 'safe to apply back — merge mode leaves boards you did not list alone. Pass a specific boardId for '
      + 'another board, or allBoards:true only when the change genuinely spans boards (moving cards '
      + 'between pages, reordering the tabs).',
    inputSchema: z.object({
      boardId: z.string().optional().describe(
        'Export this board instead of the active one. Safe to apply back with the default merge mode: '
        + 'boards you did not list are left alone.',
      ),
      allBoards: z.boolean().optional().describe(
        'Export every board. Only needed for cross-board changes. The payload grows with the whole '
        + 'workbench, so expect it to come back PARTIAL (content for the first N cards, position-only '
        + 'for the rest) — that is a degradation, not a failure. Ignored when boardId is given.',
      ),
      contentFrom: z.number().int().min(0).optional().describe(
        'Continuation offset for an export that came back PARTIAL. A board too large to fit in one '
        + 'response is never rejected — it comes back with full content for as many cards as fit and '
        + 'position-only `{id, rev}` for the rest, plus the offset to resume from. Pass that number here '
        + 'to get the next batch. Usually you do not need this: naming cardIds is more direct.',
      ),
      cardIds: z.array(z.string()).optional().describe(
        'Restore FULL content for THESE cards on top of the default skeleton; every other card stays a '
        + 'position-only `{id, rev}`. This is how you read long prompts a few at a time — status '
        + 'truncates at ~120 chars. Pick the ids from `pageIndex`, pull 3-5 of them, edit, apply, '
        + 'repeat.\n'
        + 'The result is still directly applicable: every card is listed, so order is preserved, and '
        + 'only the ones you named count against apply\'s content-card limit. Ignored when full:true.',
      ),
      full: z.boolean().optional().describe(
        'Return every prompt and every material path. OFF BY DEFAULT — the default response is a '
        + 'SKELETON: every card as a position-only `{id, rev}`, no prompt, no materials.\n'
        + 'You rarely need this. Reordering and editing a few cards out of many do not require reading '
        + "anyone else's prompt: take the skeleton, fill content into just the cards you are changing, "
        + 'apply it back. Order is preserved because every card is listed, and the payload stays tiny no '
        + 'matter how long the prompts are. To read a few specific prompts, name them in cardIds instead '
        + 'of turning this on.\n'
        + 'A full export of a 17-card board is ~20k characters that you must read, hold and re-emit, and '
        + 'it is the call most likely to hit the silent 10k truncation — which is dangerous here, '
        + 'because apply is declarative: writing a truncated IR back resets the missing fields to '
        + 'defaults. Turn this on only when you genuinely need to READ the existing prompts wholesale.',
      ),
    }),
    annotations: READ_ONLY,
    outputSchema: irSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call('video_workbench_export', params as Record<string, unknown>, extractCodexThreadId(ctx))
      // 超预算**不报错**。报错再重试等于把一次大结果的代价翻倍(两个模型回合),
      // 而调用方并没做错什么 —— 只是这块看板大。改成回前缀 + 续取句柄:能用的
      // 部分立刻可用,不够再来一次。「PARTIAL 却不给续取参数」才是礼貌版的硬错误。
      const from = typeof (params as { contentFrom?: unknown }).contentFrom === 'number'
        ? Math.max(0, (params as { contentFrom: number }).contentFrom)
        : 0
      const { ir, kept, total, truncated } = degradeExportToBudget(result, from)
      if (!truncated) {
        return okResult([
          '✅ video_workbench_export — edit this JSON and send it back through video_workbench_apply '
          + '(keep `irVersion`, `structureRevision` and every card `rev` unchanged).',
        ], ir)
      }
      const next = from + kept
      return okResult([
        `⚠️ PARTIAL — full content for cards ${from + 1}–${next} of ${total}; every other card came `
        + 'back as a position-only `{id, rev}` (content omitted, NOT deleted).',
        `Continue with contentFrom:${next} to read the next batch. Or skip the walk entirely: `
        + 'video_workbench_export({ cardIds:[…] }) fetches exactly the cards you name.',
        'This IR is still safe to apply as-is — every card is listed so order is preserved, and the '
        + 'position-only ones keep their current prompt and materials untouched.',
      ], ir)
    } catch (error) {
      return errorResult('video_workbench_export', error)
    }
  })

  server.registerTool('video_workbench_apply', {
    description:
      // 工具间的选择表在 server instructions 里(MCP 官方把「描述里重复 instructions
      // 已有的内容」列为反模式)。这里只留 apply 自己的硬边界。
      'Acts on this conversation\'s project (剧) only: the IR carries `projectId`, and if you (or the user) '
      + 'switched project since your export the whole apply is rejected with conflict.reason="project-mismatch" — re-export. '
      + 'Other conversations adding cards to OTHER projects no longer invalidate your IR (structureSignature '
      + 'fingerprints only your project). '
      + 'STRUCTURE ONLY — this tool CANNOT change the prompt of an existing card. Attempting it is '
      + 'rejected with zero writes, and so is omitting a prompt you were carrying (that reads as '
      + 'clearing it). It exists for rebuilding a board wholesale in one atomic shot — all cards '
      + 'change or none do, which no sequence of per-card calls can guarantee.\n'
      + 'RESTRUCTURE the board: add / delete / reorder cards and pages in one shot, from an IR you got '
      + 'via video_workbench_export.\n'
      + 'CHECK THESE FIRST — reaching for this tool when one of them fits is the single most expensive '
      + 'mistake you can make here:\n'
      + '• Same spec across many cards ("整板 480p", "都开联网", "全部改 2.5") → '
      + 'video_workbench_set_spec. It patches only the fields you name, so a 17-card sweep is one small '
      + 'call. Doing it through this tool instead forces you to echo back every card\'s full prompt and '
      + 'material arrays (see DECLARATIVE below) — minutes of generation for a three-field change.\n'
      + '• One card (its prompt, references, duration) → video_workbench_update_task. Targets the card '
      + 'by id, needs no board token, and the user typing elsewhere cannot push it aside.\n'
      + '• Several cards, each needing DIFFERENT prompts → call update_task once per card. One focused '
      + 'call per card still beats one giant IR: it starts landing immediately, and a conflict on card 7 '
      + 'does not cost you cards 1-6.\n'
      + 'What is left for this tool: changing the SET or ORDER of cards/pages. That is the only thing '
      + 'the others cannot do.\n'
      + 'Rules that matter:\n'
      + '• DECLARATIVE, NOT A PATCH — a card omitting `resolution` gets the DEFAULT resolution, not its '
      + 'old one. Always start from a fresh export and keep the fields you are not changing.\n'
      + '• `id` present = edit that existing card/board; `id` omitted = create a new one; unknown id = error.\n'
      + '• Material caps per card: referenceImages ≤9, referenceVideos ≤3 and referenceAudios ≤3, each '
      + 'type ≤15s in total — model "2.5" raises all three to 30/10/10 with ≤30s in total ("2.5-flash": 10/5/5).\n'
      + `• ${PROMPT_BASE_DIRECTIVE}\n`
      + `• ${MATERIAL_ROLE_DIRECTIVE}\n`
      + '• Array order is the order: reordering cards means reordering the array (there is no order field).\n'
      + '• POSITION-ONLY entries: a card with ONLY `id` (plus optional `rev`) keeps its content exactly '
      + 'as it is and just takes that slot. Use them for every card you are NOT editing.\n'
      + '• LISTED CARDS GO FIRST, OMITTED ONES GET APPENDED AFTER THEM. This bites silently: send 4 of '
      + '17 cards and those 4 jump to the head of the page. Never "batch" by sending a subset — send the '
      + 'whole page every time, the ones you edit with content and the rest as position-only `{id}`. '
      + 'Only content-bearing cards count against the per-call limit, so listing all 17 is free.\n'
      + '• Two tokens, two failure modes. Stale `structureRevision` (cards added/deleted/reordered) → '
      + 'rejected with `conflict`, NOTHING written; re-export, redo your edits, apply again. Stale card '
      + '`rev` (the user edited that one card) → only that card is skipped, everything else lands; read '
      + '`skipped` and tell the user which card you could not change. Do not pass force unless the user '
      + 'accepted that their concurrent edits get overwritten.\n'
      + '• mode "merge" (default) leaves boards/cards you did not list untouched — safe. mode "replace" '
      + 'DELETES every card and board missing from the IR; only use it when the user asked to clear things.\n'
      + '• Cards that are currently rendering keep their frozen spec (they can still be moved), and are '
      + 'never deleted. Read `skipped` in the result to see exactly what did not happen.',
    inputSchema: z.object({
      ir: irSchema.describe('The edited IR, including the original irVersion, structureRevision and card revs.'),
      mode: z.enum(['merge', 'replace']).optional().describe(
        'merge (default): unlisted boards/cards are kept. replace: unlisted boards/cards are DELETED.',
      ),
      force: z.boolean().optional().describe(
        'Skip BOTH token checks, overwriting whatever the user changed meanwhile. Requires explicit user consent.',
      ),
    }),
    annotations: DESTRUCTIVE,
    outputSchema: applyOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      // 入参也要守 —— 一份超预算的 IR 说明它来自一份**已经被截断**的 export,
      // 而 apply 是声明式的:照写下去等于把截掉的字段清成默认值。
      //
      // 这里刻意**不按卡片张数**设上限:IR 的数组顺序就是页内顺序,合并模式下没列出
      // 的卡会被追加到列出的卡后面(workbenchIR 的 placeExisting),所以限制张数会让
      // 「重排一个二十张卡的页」变成不可能 —— 只列前五张就把它们顶到最前、其余全部
      // 挤下去。按体积卡不会误伤那种正当用法。
      // 内容卡硬闸。数的是**携带内容的卡**,不是卡片总数 —— 只给 id 的占位条目
      // 不计入,所以「重排二十张卡」照样一次做完(按总数拦会把没列出的卡挤下去,
      // 见下面那段注释)。这里拦的是另一件事:一次回写十七段完整提示词。
      const irCards = ((params as { ir?: { boards?: Array<{ cards?: unknown[] }> } }).ir?.boards ?? [])
        .flatMap((b) => (Array.isArray(b?.cards) ? b.cards : []))
      const contentCards = irCards.filter((c) => {
        if (!c || typeof c !== 'object') return false
        const keys = Object.keys(c as Record<string, unknown>)
        // id / rev 是身份与令牌,不算内容。其余任何一个字段都算。
        return keys.some((k) => k !== 'id' && k !== 'rev')
      })
      for (const card of contentCards) {
        const atMention = missingRequiredAtMentions(card as AtMentionInput)
        if (atMention) return errorResult('video_workbench_apply', new Error(atMention))
      }
      if (contentCards.length > WORKBENCH_APPLY_MAX_CONTENT_CARDS) {
        return errorResult(
          'video_workbench_apply',
          new Error(
            `this IR carries content for ${contentCards.length} cards, over the limit of `
            + `${WORKBENCH_APPLY_MAX_CONTENT_CARDS}. Nothing was written. Rewriting many cards through `
            + 'apply is the slowest path in the session: apply is declarative, so every card must carry '
            + 'its full prompt and material arrays back through the model.\n'
            + 'Pick the tool that matches what you are actually doing:\n'
            + '• Same spec across many cards (480p / webSearch / model) → video_workbench_set_spec, one call.\n'
            + '• Different prompts per card → video_workbench_update_task, once per card. Best default: '
            + 'it never touches order, each call lands immediately, and a conflict on card 7 does not '
            + 'cost you cards 1-6.\n'
            + '• Pure reordering → keep using apply, but send POSITION-ONLY entries: a card object with '
            + 'ONLY `id` (plus optional `rev`) keeps its content untouched and just takes that slot. '
            + 'Those do not count against this limit, so a 20-card reorder is still one call.\n'
            + 'IF YOU BATCH THROUGH apply, LIST THE WHOLE PAGE EVERY TIME. Cards you list are placed in '
            + 'array order and cards you omit are appended AFTER them — so a batch of 4 silently jumps '
            + 'those 4 to the front and scrambles the page. Send all N cards: the few you are editing '
            + 'with content, every other one as a position-only `{id}`. Order stays correct, and only '
            + 'the edited ones count against the limit. Omitting the rest and "fixing the order later" '
            + 'costs you a second full-board write — the exact thing this limit exists to prevent.',
          ),
        )
      }

      const irChars = JSON.stringify((params as { ir?: unknown }).ir)?.length ?? 0
      if (irChars > RESULT_CHAR_BUDGET) {
        return errorResult(
          'video_workbench_apply',
          new Error(
            `the IR is ~${irChars} characters, over the ${RESULT_CHAR_BUDGET} budget. An IR this large `
            + 'almost certainly came from an export that the client truncated, and apply is declarative — '
            + 'writing a truncated IR back would reset the missing fields to defaults. Re-export ONE board '
            + '(boardId, no allBoards) and apply that; merge mode leaves the other boards alone.',
          ),
        )
      }
      const result = await router.call('video_workbench_apply', params as Record<string, unknown>, extractCodexThreadId(ctx)) as {
        ok: boolean
        conflict?: { expected: number; actual: number }
        skipped: Array<{ reason: string }>
        structureRevision: number
      }
      if (!result.ok) {
        return okResult([
          result.conflict
            ? `⚠️ video_workbench_apply — REJECTED, nothing was written: cards were added, deleted or reordered since your export (structureRevision ${result.conflict.expected} → ${result.conflict.actual}), so the array positions in your IR no longer line up. Call video_workbench_export again, redo your edits on the fresh IR, then apply.`
            : '⚠️ video_workbench_apply — REJECTED, nothing was written.',
          // 「怎么改」要摆在横幅里，不能只丢一句「see skipped reasons」让模型自己去
          // JSON 里翻 —— 拒绝的调用只有带上可执行的下一步才是可自纠的。
          ...(result.conflict ? [] : result.skipped.slice(0, 3).map((s) => `   · ${s.reason}`)),
        ], result)
      }
      return okResult([
        `✅ video_workbench_apply — applied. New structureRevision ${result.structureRevision}; use it for your next apply.`,
        ...(result.skipped.length > 0
          ? [`⚠️ ${result.skipped.length} item(s) skipped — read \`skipped\` and tell the user what did not happen.`]
          : []),
      ], result)
    } catch (error) {
      return errorResult('video_workbench_apply', error)
    }
  })

  server.registerTool('video_workbench_set_board_summary', {
    description:
      'Leave a one-line note on a workbench page saying what it holds ("追车戏 8 镜，全部夜景"). '
      + 'Cheap to write, and it is what makes progressive reading work: video_workbench_status returns '
      + "only the ACTIVE page's cards, so every other page shows up as just id/name/cardCount — and page "
      + 'names are usually "页面 3". A summary lets you (or the next session) pick the right page WITHOUT '
      + 'pulling its cards.\n'
      + 'Write one whenever you finish laying out a page, and refresh it when the page\'s content changes '
      + 'shape. Pass an empty string to clear it.\n'
      + `FORMAT — telegraphic, not prose. Hard limit ${WORKBENCH_BOARD_SUMMARY_MAX} characters; over that the `
      + 'call is REJECTED (not truncated), so compress rather than trail off. Use " · " between 2-4 facts, '
      + 'no verbs, no sentence, no trailing period: "追车 · 夜外 · 主角车vs追兵" / '
      + '"Hospital line · interior day · Mia + doctor". Say what the page CONTAINS; never counts or status '
      + '("8 cards, 3 done") — those are already in the boards list and go stale the moment a card changes.\n'
      + 'Why so short: this rides along with the boards list on EVERY workbench call, so ten pages means ten '
      + 'of these every time. A summary that costs more context than the cards it saves you from reading '
      + 'defeats its own purpose.\n'
      + 'This does NOT invalidate an IR you are holding: a summary is a signpost, not a spec change.',
    inputSchema: z.object({
      boardId: z.string().min(1).describe('Page to annotate. Get ids from the `boards` list.'),
      summary: z.string().max(WORKBENCH_BOARD_SUMMARY_MAX).describe(
        `Telegraphic index entry, max ${WORKBENCH_BOARD_SUMMARY_MAX} chars: 2-4 facts joined by " · ", `
        + 'no verbs, no period ("追车 · 夜外 · 主角车vs追兵"). Empty string clears it. Over the limit is '
        + 'rejected, not trimmed — compress instead of writing a sentence and letting it get cut.',
      ),
    }),
    outputSchema: z.looseObject({
      ok: z.boolean(),
      workbench: workbenchSummarySchema,
    }),
    annotations: WRITE_IDEMPOTENT,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_set_board_summary',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      ) as { ok: boolean }
      return okResult(
        [result.ok
          ? '✅ video_workbench_set_board_summary — saved.'
          : '⚠️ video_workbench_set_board_summary — board not found; check the `boards` list for valid ids.'],
        result,
      )
    } catch (error) {
      return errorResult('video_workbench_set_board_summary', error)
    }
  })

  server.registerTool('video_workbench_set_project_summary', {
    description:
      'Leave a one-line note on a project (剧) saying what it IS ("三集科幻短剧 · 赛博都市 · 主角林夏"). '
      + 'This is the top layer of the three signposts (project → board → card summaries): '
      + 'video_workbench_list_projects otherwise shows only names and counts, and names are often '
      + '"未命名剧 3", so with several projects you would have to switch into each one to learn what it '
      + 'holds. Write one when you start or take over a project, and refresh it when the premise changes. '
      + 'Pass an empty string to clear it. Omit projectId to annotate this conversation\'s project.\n'
      + `FORMAT — telegraphic, not prose. Hard limit ${WORKBENCH_PROJECT_SUMMARY_MAX} characters; over that `
      + 'the call is REJECTED (not truncated). 2-4 facts joined by " · ", no verbs, no period: genre/format · '
      + 'setting · lead characters. Say what the project IS; never counts or progress — those are in '
      + 'list_projects and go stale.\n'
      + 'It rides along in the `project` header of every workbench call, so keep it short. '
      + 'This does NOT invalidate an IR you are holding.',
    inputSchema: z.object({
      projectId: z.string().min(1).optional().describe(
        'Project to annotate. Omit = this conversation\'s project. Other ids come from video_workbench_list_projects.',
      ),
      summary: z.string().max(WORKBENCH_PROJECT_SUMMARY_MAX).describe(
        `Telegraphic index entry, max ${WORKBENCH_PROJECT_SUMMARY_MAX} chars: 2-4 facts joined by " · ", `
        + 'no verbs, no period ("三集科幻短剧 · 赛博都市 · 主角林夏"). Empty string clears it. Over the limit '
        + 'is rejected, not trimmed.',
      ),
    }),
    outputSchema: z.looseObject({
      ok: z.boolean(),
      workbench: workbenchSummarySchema,
    }),
    annotations: WRITE_IDEMPOTENT,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call(
        'video_workbench_set_project_summary',
        params as Record<string, unknown>,
        extractCodexThreadId(ctx),
      ) as { ok: boolean }
      return okResult(['✅ video_workbench_set_project_summary — saved.'], result)
    } catch (error) {
      return errorResult('video_workbench_set_project_summary', error)
    }
  })

  server.registerTool('video_workbench_remove_tasks', {
    description:
      'Remove cards from the 「生成视频」 workbench page. Only use when the user explicitly asks to ' +
      'delete/clear cards — this discards their drafts/results from the page (saved local files are ' +
      'kept). Returns the removed ids plus a compact `workbench` overview.',
    inputSchema: z.object({
      cardIds: z.array(z.string()).min(1).describe('Cards to remove.'),
    }),
    annotations: DESTRUCTIVE,
    outputSchema: removeTasksOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call('video_workbench_remove_tasks', params as Record<string, unknown>, extractCodexThreadId(ctx))
      return okResult([], result)
    } catch (error) {
      return errorResult('video_workbench_remove_tasks', error)
    }
  })

  // ==================== 剧(project) ====================
  // 工作台是「剧 → 分段(board / page)→ 卡片」三层。上面所有工具都隐式作用于
  // **当前剧**;这里三个工具负责看/切/建剧。

  server.registerTool('video_workbench_list_projects', {
    description:
      'List every project (剧 — a series/film that groups the workbench pages/segments). Returns id, name, ' +
      'counts (segments, cards, active, failed, done, doneSeconds) and the one-line `summary` if someone ' +
      'wrote one (video_workbench_set_project_summary) — that summary is how you tell projects apart ' +
      'without switching into each. `activeProjectId` is the project the USER is looking at; `yourProjectId` ' +
      'is the one THIS conversation works on (every other video_workbench_* tool acts on it — call ' +
      'video_workbench_switch_project to change it). A project marked `inUseByOtherChat` is being filled by ' +
      'another conversation right now: do not touch it unless the user told you to.',
    inputSchema: z.object({}),
    annotations: READ_ONLY,
    outputSchema: listProjectsOutputSchema,
  }, async (_params, ctx?: unknown) => {
    try {
      const result = await router.call('video_workbench_list_projects', {}, extractCodexThreadId(ctx))
      return okResult(['✓ video_workbench_list_projects'], result)
    } catch (error) {
      return errorResult('video_workbench_list_projects', error)
    }
  })

  server.registerTool('video_workbench_switch_project', {
    description:
      'Bind THIS CONVERSATION to a project (剧). Every subsequent video_workbench_* call from this conversation ' +
      '(status / add_tasks / apply / start …) operates inside it — other conversations keep their own ' +
      'projects, so several films can be filled at the same time without fighting. The user\'s screen follows ' +
      'only when no other conversation is busy on a different project (result `onScreen`); pass focus:true to ' +
      'force the screen over, focus:false to work silently in the background. Get ids from ' +
      'video_workbench_list_projects. If other conversations are filling OTHER EPISODES of this same project, ' +
      'also pass boardId to pin yours: unpinned conversations all write to the project\'s one current page, ' +
      'and a write that would land on a board someone else pinned is refused. A stale IR exported under another project is rejected by apply ' +
      'with conflict.reason="project-mismatch" — re-export after switching.',
    inputSchema: z.object({
      projectId: z.string().min(1).describe('Project id from video_workbench_list_projects.'),
      boardId: z.string().optional().describe(
        'Also pin THIS conversation to one board (an episode / act) of that project. From then on every call that '
        + 'does not name a board — add_tasks, start, set_spec, export, status — works on that board, no matter which '
        + 'page the user or another conversation has open. Use it when several conversations fill different '
        + 'episodes of the SAME project. Boards marked `inUseByOtherChat` in the reply are pinned by someone else. '
        + 'Omit = stay unpinned (implicit writes land on the project\'s current page).',
      ),
      focus: z.boolean().optional().describe(
        'true = move the user\'s screen to this project; false = bind silently, screen stays. '
        + 'Omit = follow the screen only when no other conversation is busy on a different project.',
      ),
    }),
    annotations: WRITE_IDEMPOTENT,
    outputSchema: switchProjectOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call('video_workbench_switch_project', params as Record<string, unknown>, extractCodexThreadId(ctx))
      return okResult(['✓ video_workbench_switch_project'], result)
    } catch (error) {
      return errorResult('video_workbench_switch_project', error)
    }
  })

  server.registerTool('video_workbench_create_project', {
    description:
      'Create a new project (剧) with one empty segment, bind THIS CONVERSATION to it, and return ' +
      '{ projectId, boardId, name }. The screen follows only when no other conversation is busy on a ' +
      'different project (result `onScreen`; override with focus). ' +
      'Use when the user starts a new film/series; then add cards with video_workbench_add_tasks.',
    inputSchema: z.object({
      name: z.string().max(80).optional().describe('Project name; omitted = 未命名剧 N.'),
      focus: z.boolean().optional().describe(
        'true = move the user\'s screen to the new project; false = create silently in the background. '
        + 'Omit = follow the screen only when no other conversation is busy on a different project.',
      ),
    }),
    annotations: WRITE_ADDITIVE,
    outputSchema: createProjectOutputSchema,
  }, async (params, ctx?: unknown) => {
    try {
      const result = await router.call('video_workbench_create_project', params as Record<string, unknown>, extractCodexThreadId(ctx))
      return okResult(['✓ video_workbench_create_project'], result)
    } catch (error) {
      return errorResult('video_workbench_create_project', error)
    }
  })
}

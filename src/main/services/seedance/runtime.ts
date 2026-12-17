// Seedance 运行时接线：TaskManager 单例 + ToolRouter main handler + 设置 IPC。
// 由 index.ts 在 MCP runtime 就绪后调用一次。

import { app, ipcMain, net, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ToolRouter } from '../../mcp/ToolRouter'
import { MAX_PATH_ATTACHMENT_BYTES, type AttachmentService } from '../../agent/AttachmentService'
import { CHECK_LONG_POLL_MS } from '../../mcp/tools/videoTools'
import { reconcileInFlightTasks } from './adoption'
import { coerceVideoBillingSource, createVideoBillingResolver } from './billing'
import { seedanceClient } from './client'
import {
  getPortraitOverlay,
  mutatePortraitOverlay,
  onPortraitOverlayChange,
} from './portraitOverlay'
import { persistAudioBytes } from './persistAudio'
import { persistVideoBytes, type PersistVideoDeps } from './persistVideo'
import { normalizeSeedancePromptReferences } from './promptReferences'
import {
  applyAssetRewrites,
  collectDirectMediaRefs,
  libraryAssetName,
  type DirectMediaKind,
} from './assetRefRewrite'
import { SeedanceTaskManager } from './taskManager'
import { defaultVideoResolution } from './modelIds'
import { relayDataUrlToCos, relayFileToCos } from '../tencent/mediaRelay'
import { MIME_BY_EXT, resolveMediaUrl, type ResolveMediaOptions } from './mediaResolve'
import { cleanupOrphanParts } from './videoDownload'
import type {
  CreateVideoTaskInput,
  SeedanceContentItem,
  SeedanceModelAlias,
  SeedanceTaskMode,
  VideoBillingSource,
} from './types'
import {
  agentUhdRefusal,
  capabilitiesFor,
  coerceDraftFinalResolutionLoose,
  coerceVideoOutputFormat,
  isSeedanceModelAvailable,
  resolutionsFor,
} from './types'
import type { VideoWorkbenchMode } from '../../../types/videoModes'
import { coerceKlingMultiShot } from '../../../types/klingMultiShot'
import {
  upstreamAcceptsInlineMedia,
  usesPlatformAssetLibrary,
} from './assetLibraryPolicy'
import { verifyPlatformAssetReferences } from './platformAssetGuard'
import { replaceAssetRefsWithPublicUrls } from './assetPublicUrl'
import { gatewayPlatformHeaders, getActivePool, getActivePoolToken } from '../auth/gatewayToken'
import { resolveGatewayOrigin } from '../auth/gatewayHeaderInjector'
import { notePlatformSpend } from '../auth/platformSpend'
import {
  createCustomGatewayFetch,
  isCustomGatewayActive,
  platformTokenUnlessCustom,
  withCustomGatewayBilling,
} from '../customGateway'
import { ensureAsset, lookupAssetBinding, lookupAssetSourceUrl } from '../portraitLibrary/ensureAsset'
// 软删:只在后台隐藏,不释放配额,已经引用它的 `asset://` 仍解析得到(见其注释)。
// 正因为是软删,才能在「开关关着」时既登记又不让它出现在库里。
import {
  getAsset as getPlatformAsset,
  hideAsset as hidePlatformAsset,
  listAssets as listPlatformAssets,
  type PlatformAsset,
  type PlatformAssetScope,
  type PlatformAssetType,
} from '../portraitLibrary/platformAssets'
import { createWan3Client } from '../wan3/client'
import { getWan3ApiKey } from '../wan3/credentials'
import { SEEDANCE_APIHK_TASKS_PATH, createSeedanceGatewayClient } from '../seedanceGateway/client'
import { createSeedanceGatewayTokenResolver } from '../seedanceGateway/credentials'
import type { SeedanceGatewayTokenSources } from '../seedanceGateway/credentials'
import { normalizeKling45Poll } from '../kling45/request'
import {
  createDepthTransport,
  createKling45Transport,
  createKlingTransport,
  createSeedanceApihkTransport,
  createSeedanceGatewayTransport,
  createWan3Transport,
  transportFor,
} from '../videoTransport'
import { createMediaKitClient } from '../mediaKit/client'
import { checkDepthInput } from '../depth/model'
import { translateVideoTaskError } from '../videoTaskError'
import type { PortraitOverlayMutation, VideoResolution } from '../../../types/seedance'
import { isBaiduVideoModel, validateSeedanceRequest, videoModelChannelLabel } from '../../../types/seedance'

/**
 * download_portrait_asset 的自定超时。必须 < codex 默认 tool_timeout_sec(60s),
 * 否则会被 codex 直接砍掉、表现为「没反应」;自己收口才能给出可读错误。
 * 这条时间预算才是这个工具真正的约束 —— 体积不是。
 */
const DOWNLOAD_DEADLINE_MS = 45_000

/** 无 threadId 的任务(手动 MCP 调用等)落到这个伪线程目录。 */
const FALLBACK_THREAD_ID = 'seedance'

/**
 * 网关视频的两枚候选凭据。**决策本身不在这里** —— 见
 * `seedanceGateway/credentials.ts`,那份文件解释了为什么不走
 * `gatewayHeaderInjector`、以及主进程这份 activePool 与渲染层状态之间的已知缺口。
 */
const gatewayTokenSources: SeedanceGatewayTokenSources = {
  // 「自定义网关」生效期间当作没有平台 token:平台的钱不能发往用户填的地址
  // (见 `customGateway.ts` 的第 1 条)。读不到时既有逻辑落到自填 Key 那一支。
  platformToken: platformTokenUnlessCustom(getActivePoolToken),
  ownKey: getWan3ApiKey,
}

/**
 * **平台专用 transport** 取 token 用的那份来源 —— 不套「自定义网关」那层。
 *
 * 它服务的是已经按平台余额建好的任务(轮询 / 取消 / 重取地址),那些任务活在 Miau 官方网关上,
 * 轮询必须回到官方域名、用当初的影子 token。这条 transport 的 fetch 也**不**挂出网改写,
 * 所以它永远只会打默认域名 —— 凭据与去向同属平台一侧,不会交叉。
 */
const platformPinnedTokenSources: SeedanceGatewayTokenSources = {
  platformToken: getActivePoolToken,
  ownKey: getWan3ApiKey,
}

const resolveVideoBillingBase = createVideoBillingResolver(gatewayTokenSources)

/**
 * 这一次的钱从哪出。路由与取 token 共用这一个结论,理由见
 * `billing.ts` 的 `createVideoBillingResolver`。
 *
 * 「自定义网关」生效期间**新提交一律走自填 Key**,不论卡片 / 载荷上带的是 platform:
 * 平台钱包只在官方网关上有效,带去用户的地址只会 401 或更糟(见 `customGateway.ts`)。
 * 已经建好的任务不经这里 —— 它们按任务上钉死的 `billing` 取 transport。
 */
const resolveVideoBilling = withCustomGatewayBilling<VideoBillingSource>(
  resolveVideoBillingBase,
  'own-key',
)

/** 视频类客户端的出网:自定义网关生效时把发往官方域名的请求改发到用户的地址。 */
const customGatewayAwareFetch = createCustomGatewayFetch(
  (url, init) => net.fetch(url, init as Parameters<typeof net.fetch>[1]),
  resolveGatewayOrigin,
)

/** 从扩展名 / mime / data: 头推断素材 kind(供 add_to_portrait_library 自动判断)。 */
function inferAssetKind(src: string, explicit?: string): 'image' | 'video' | 'audio' {
  if (explicit === 'image' || explicit === 'video' || explicit === 'audio') return explicit
  const probe = (/^data:([^;,]+)/i.exec(src.trim())?.[1] ?? src).toLowerCase()
  if (/video|\.(mp4|mov|webm|m4v|ogv)(?:[?#]|$)/.test(probe)) return 'video'
  if (/audio|\.(mp3|wav|m4a|aac|ogg|flac)(?:[?#]|$)/.test(probe)) return 'audio'
  return 'image'
}

/**
 * 「默认上传人像库」总闸 —— 渲染端工具栏那个药丸的当前值。
 *
 * 真相源在渲染端(localStorage `vw-auto-import-portrait`),这里只是给**没有载荷
 * 可带**的那条路(agent 的 generate_video)留的一份镜像:渲染端在开关变化时和
 * store 初始化时各推一次。工作台自己的提交不读它,读 payload 里的字段 —— 那条
 * 路不该依赖「推送到没到」。
 *
 * 默认开(与渲染端一致):只影响**生成后兜底登记**,上传时不再顺带入库。
 */
let autoImportPortraitEnabled = true

export function setAutoImportPortraitEnabled(enabled: boolean): void {
  autoImportPortraitEnabled = enabled
}

/**
 * 当前计费池 → 平台素材库的作用域。取**主进程的 `activePool`**:提交用的 token 就来自它,
 * 素材登记 / 核验 / 列表必须与它同源,跨池的 asset 读不出来(见 `auth/gatewayToken.ts`)。
 */
function activePlatformScope(): PlatformAssetScope | null {
  const pool = getActivePool()
  if (!pool) return null
  return {
    projectId: pool.projectId,
    ...(pool.producerProjectId !== null ? { producerProjectId: pool.producerProjectId } : {}),
  }
}

type AgentAssetLibrary = 'platform'

/**
 * agent 的素材库工具(list / add_to_portrait_library)落在哪个库 —— 与视频提交用
 * **同一个计费结论**。以前固定查 / 存自填 Key 的人像库,平台余额的用户让 agent
 * 挑素材,挑回来的 id 在平台池里不存在,生成时上游回
 * `The specified asset … is not found`(2026-09-24 用户实机)。
 */
function agentPlatformScope(): PlatformAssetScope | null {
  return resolveVideoBilling() === 'platform' ? activePlatformScope() : null
}

function platformAssetKind(a: PlatformAsset): 'image' | 'video' | 'audio' {
  const t = (a.AssetType ?? '').toLowerCase()
  return t === 'video' ? 'video' : t === 'audio' ? 'audio' : 'image'
}

/**
 * 平台素材库给 agent 的一页(items / total / page / hasMore),
 * `library` 字段标明看的是哪个库。
 *
 * 平台列表接口一次回全量(不分页、不按名字查),所以筛选与分页都在这里做。
 * 分组是本地叠加层的概念,平台库没有 —— 带了 group 就如实说明。
 */
async function listPlatformLibraryForAgent(
  p: { query?: string; kind?: string; group?: string; includeHidden?: boolean },
  page: number,
  pageSize: number,
  scope: PlatformAssetScope,
): Promise<Record<string, unknown>> {
  const res = await listPlatformAssets(scope)
  const query = p.query?.trim().toLowerCase()
  const kind = p.kind && p.kind !== 'all' ? (p.kind.startsWith('image') ? 'image' : p.kind) : null
  const matched = (res.Items ?? []).filter((a) => {
    if (!p.includeHidden && a.Hidden) return false
    if (kind && platformAssetKind(a) !== kind) return false
    if (query && !`${a.Name ?? ''} ${a.Id}`.toLowerCase().includes(query)) return false
    return true
  })
  const total = matched.length
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const safePage = Math.min(page, totalPages)
  const items = matched.slice((safePage - 1) * pageSize, safePage * pageSize).map((a) => {
    const itemKind = platformAssetKind(a)
    const media = a.URL || a.cosUrl || a.PreviewUrl
    const preview = a.PreviewUrl || (itemKind === 'image' ? media : undefined)
    return {
      id: a.Id,
      assetId: a.Id,
      assetUrl: `asset://${a.Id}`,
      name: a.Name || a.Id,
      kind: itemKind,
      ...(preview ? { previewUrl: preview } : {}),
      ...(media ? { sourceUrl: media } : {}),
      ...(a.Status ? { status: a.Status } : {}),
      ...(a.Hidden ? { hidden: true } : {}),
      ...(a.CreateTime ? { createdAt: a.CreateTime } : {}),
    }
  })
  return {
    library: 'platform' satisfies AgentAssetLibrary,
    items,
    total,
    page: safePage,
    totalPages,
    hasMore: safePage < totalPages,
    groups: [],
    ...(res.Truncated ? { truncated: true } : {}),
    ...(p.group ? { note: '平台素材库没有分组;已忽略 group 筛选。' } : {}),
  }
}

/** 平台库的 assetType(大小写敏感,见 platformAssets 的说明)。 */
const PLATFORM_ASSET_TYPE_BY_KIND: Readonly<Record<DirectMediaKind, PlatformAssetType>> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
}

/**
 * 把本次提交用到的参考图 / 视频 / 音频登记进**平台素材库**(平台余额下才有这个库)。
 *
 * 登记有两个用处:① 过审 —— 真人图 / 视频只有以 `asset://` 引用提交才不被上游的真人检测拦下;
 * ② 复用 —— 参考图自动成为可复用的锚点,下次跨镜锁同一张脸不必再手动传一次。
 *
 * 池取**主进程的 `activePool`**,不是渲染层递来的:提交用的 token 就来自它,
 * 两者不同源的话素材会登记进一个与计费池不同的组,而跨池的 asset 读不出来。
 * 完整论证见 `auth/gatewayToken.ts` 的 `getActivePool()`。
 *
 * 走 `ensureAsset` 而不是直接 `registerAsset`:前者自带同图同池去重(进程内 +
 * 落盘绑定),否则同一张脸出现在几个镜头里就会在上游留下几份真实副本 ——
 * 占配额、占列表分页预算,而配额只有显式 purge 才回收。
 *
 * 全程吞异常、登记失败照发原 URL;在提交**之前**跑(理由见 `materializeAssetRefs`)。`ensureAsset` 等不到就绪时会抛
 * `ASSET_NOT_READY`,这里当没发生:登记本身已经落库了,只是还没 Active,
 * 下一次引用它时会自愈。
 */
async function importImagesToPlatformLibrary(
  content: SeedanceContentItem[],
  visible: boolean,
): Promise<Map<string, string>> {
  const rewrites = new Map<string, string>()
  const scope = activePlatformScope()
  if (!scope) return rewrites
  // 图片 + 视频 + 音频的挑选规则见 assetRefRewrite。
  const media = collectDirectMediaRefs(content)
  await Promise.all(
    media.map(async (item) => {
      try {
        const raw = item.url
        // 平台库只收公网 URL(上游火山要能自己去拉),data: 一律先过 COS 换永久链。
        const url = raw.startsWith('data:') ? await relayDataUrlToCos(raw) : raw
        // `ensureAsset` 内部已经轮询到就绪才返回(不就绪抛 ASSET_NOT_READY),
        // 所以拿到 assetId 就一定是可引用的 —— 不需要再判 pending。
        // `assetType` 大小写敏感且拼错会被后端静默降级成 Image(见 platformAssets),
        // 视频 / 音频必须显式给对应类型,否则会被当成图片登记。
        const assetId = await ensureAsset(
          {
            url,
            name: libraryAssetName(item),
            assetType: PLATFORM_ASSET_TYPE_BY_KIND[item.kind],
          },
          scope,
        )
        if (assetId) rewrites.set(raw, `asset://${assetId}`)
        if (assetId && !visible) {
          // 隐藏失败不该影响生成 —— 最坏是它出现在库列表里,而素材本身完全可用。
          await hidePlatformAsset(assetId, scope).catch((e: unknown) => {
            console.warn('[seedance] platform-library hide failed (asset still usable):', e)
          })
        }
      } catch (e) {
        console.warn('[seedance] platform-library import failed (generation unaffected):', e)
      }
    }),
  )
  return rewrites
}

/**
 * 提交前把参考图 / 参考视频 / 参考音频登记进人像库,并把 content 里的原始 URL 换成 `asset://` 引用。
 *
 * ## 为什么值得挡在提交前面
 *
 * 上游对直传的 https 图做真人检测,`InputImageSensitiveContentDetected.PrivacyInformation`
 * 会拒绝整次生成;已登记的 `asset://` 不走这道检测。登记发生在提交之后的话,
 * 永远救不了当次 —— 用户看到的是一句关于「真人」的报错,而它与「入库」之间
 * 在代码里没有任何一处关联,只能靠猜。
 *
 * 视频 2026-09-22 起同样收进来:用户上传的参考视频原先裸 URL 直传,撞的是同一道检测的
 * 视频版 `InputVideoSensitiveContentDetected.PrivacyInformation`(工作台真机截图)。当天用
 * 一段合成真人脸 3s 片段做了对照:直传 URL → 400 同码;经平台库登记成 `asset://` 再提交
 * → 任务创建成功。用户自己的 G2_motion.mp4 以 `asset://` 提交也正常渲染。音频随后一并
 * 收进来(用户拍板),不为过审,为同一形态与复用。登记失败照发原 URL,不比改动前更差。
 *
 * ## 🚨 万相必须原样放行
 *
 * `acceptsAssetRefs` 按**模型**判而不是按计费判。万相不认识素材库,
 * `wan3/request.ts` 的 `requireHttpUrl` 见到 `asset://` 直接抛「万相 3.0 不支持
 * 人像库素材」。按计费判的话,平台模式下每一次万相生成都会挂 —— 而那与本函数
 * 想解决的问题毫无关系。
 *
 * ## 失败照发
 *
 * 入库函数吞异常、只回它成功登记的那部分映射。没登记上的图保持原 URL
 * 直传:真人图仍会被上游拒,但不比改动之前更差,也不会因为素材库抖动就发不出生成。
 *
 * ## 只收公网链接的渠道(Roneyun-cn)方向相反
 *
 * 它不登记,而是把卡上已有的 `asset://` 换回公网地址(`publicUrlsForAssetRefs`)。这条分支
 * 排在登记之前:排在后面的话,平台余额下它的图会先进人像库、被改写成 `asset://`,再原样
 * 发给一个不认它的渠道。
 */
async function materializeAssetRefs(
  content: SeedanceContentItem[],
  model: SeedanceModelAlias | undefined,
  billing: VideoBillingSource,
  visibleInLibrary: boolean,
): Promise<SeedanceContentItem[]> {
  const assetRefs = capabilitiesFor(model ?? '2.0').assetRefs
  // 只收公网链接的渠道(Roneyun-cn):方向相反 —— 不登记,把卡上已有的 `asset://` 换回公网地址。
  // 与计费方式无关(自填 Key 也要换);换不出来就抛,一个 id 都不发出去。
  if (assetRefs === 'public-url') return publicUrlsForAssetRefs(content, model, billing)
  // 只有认素材库 id 的模型才改写成 asset://;万相 / 可灵 / 深度捕捉原样返回。
  const acceptsAssetRefs = assetRefs === 'library'
  if (!acceptsAssetRefs) return content

  // 🚨 **登记不受「默认上传人像库」开关管。** 它是过审的前提(真人图只有走
  // `asset://` 才不被上游的真人检测拦下),不该由一个讲「要不要进库」的开关决定
  // 生成能不能成。开关只决定登记完之后**要不要在库里看得见**(软删,可恢复)。
  // 只有平台余额有素材库;自填 Miau Key 没有登录态、也就没有 JWT,这一步整个跳过,
  // 参考素材照旧以 https URL 直传。
  const rewrites =
    billing === 'platform'
      ? await importImagesToPlatformLibrary(content, visibleInLibrary)
      : new Map<string, string>()

  if (rewrites.size === 0) return content
  // 逐项回填(图片 + 视频),**保持数组顺序**:上游按 content[] 的下标解析提示词里的
  // 「图片1 / 视频1」,顺序一乱,生成的内容就跟用户想的不是一回事,而且不报任何错。
  return applyAssetRewrites(content, rewrites)
}

/**
 * `asset://` → 公网地址(只收公网链接的渠道用)。规则与取舍写在 `assetPublicUrl.ts`,这里只接依赖:
 * 本机绑定表,加上(平台余额且已选计费池时)按 id 向素材库取详情。自填 Key 没有登录态,问不了
 * 素材库,只靠本机绑定表 —— 换不出来的会被那边拦下并说明。
 */
function publicUrlsForAssetRefs(
  content: SeedanceContentItem[],
  model: SeedanceModelAlias | undefined,
  billing: VideoBillingSource,
): Promise<SeedanceContentItem[]> {
  const scope = billing === 'platform' ? activePlatformScope() : null
  return replaceAssetRefsWithPublicUrls(content, {
    lookupSourceUrl: lookupAssetSourceUrl,
    ...(scope ? { fetchAsset: (assetId: string) => getPlatformAsset(assetId, scope) } : {}),
    channelLabel: videoModelChannelLabel(model) ?? '当前',
  })
}

/**
 * 素材 → 可提交的 content[]。
 *
 * **顺序即编号,不可乱。** Seedance OpenAPI §2.3:「如果你在提示词中使用
 * `@参考N / @视频N / @音频N` 这类标签,请确保它们与 `content[]` 里的素材顺序
 * 一一对应」——「图片1」就是 content 里第一个 image_url,不是某个 ID。顺序错了
 * 上游照样受理,只是生成的内容跟用户想的不是一回事,不报任何错。
 *
 * 所以这里**先并发把 URL 收齐,再按输入次序拼数组**:`Promise.all` 的返回顺序
 * 等于入参顺序,与谁先完成无关。绝不能写成「谁 resolve 完就 push 谁」——那样
 * 数组顺序会变成完成顺序,一张 4MB 人物图配几张小场景图必然错位,而且网速一变
 * 顺序又变,同一张卡两次结果不同。回归测试见 `__tests__/buildContent.order.test.ts`。
 *
 * 并发的上限由 `mediaRelay` 的 4 槽全局闸兜底,这里不再自设。
 */
async function buildContent(input: CreateVideoTaskInput): Promise<SeedanceContentItem[]> {
  // (下面 mediaOptions 的字面量被 portraitLibraryGuard 钉着 —— 别改写那一行,
  // 要叠加规则就在外面包一层,像 `withSourceVideoRelay` 这样。)
  // 全能参考 / 视频编辑 / 视频延长：视频、音频均可多条（单数字段并入数组，向后兼容）。
  const refImages = input.referenceImages ?? []
  const refVideos = [...(input.referenceVideos ?? []), ...(input.referenceVideo ? [input.referenceVideo] : [])]
  const refAudios = [...(input.referenceAudios ?? []), ...(input.referenceAudio ? [input.referenceAudio] : [])]

  // 万相只认公网 URL —— 必须跳过 ≤512KB 的内联捷径。
  //
  // 默认策略是小素材直接读成 base64 内联进 content[](见 mediaResolve 的
  // MAX_INLINE_FILE_BYTES,注释里明说「视频路径不传这个开关,保留内联线」)。
  // Seedance 吃这一套,DashScope 不吃:它只接受可下载的 https 地址。不开这个开关
  // 的后果很隐蔽 —— 大图正常、小图报错,而用户完全想不到是体积的问题。
  const mediaOptions = withSourceVideoRelay(
    input.model,
    upstreamAcceptsInlineMedia(input.model) ? undefined : { alwaysRelay: true },
  )

  const [firstFrameUrl, lastFrameUrl, imageUrls, videoUrls, audioUrls] = await Promise.all([
    input.firstFrame
      ? resolveMediaUrl(input.firstFrame, 'firstFrame', undefined, mediaOptions)
      : Promise.resolve(null),
    input.lastFrame
      ? resolveMediaUrl(input.lastFrame, 'lastFrame', undefined, mediaOptions)
      : Promise.resolve(null),
    Promise.all(refImages.map((ref, i) => resolveMediaUrl(ref, `referenceImages[${i}]`, undefined, mediaOptions))),
    Promise.all(refVideos.map((ref, i) => resolveMediaUrl(ref, `referenceVideos[${i}]`, undefined, mediaOptions))),
    Promise.all(refAudios.map((ref, i) => resolveMediaUrl(ref, `referenceAudios[${i}]`, undefined, mediaOptions))),
  ])

  const content: SeedanceContentItem[] = [
    { type: 'text', text: normalizeSeedancePromptReferences(input.prompt) },
  ]
  if (firstFrameUrl) {
    content.push({ type: 'image_url', role: 'first_frame', image_url: { url: firstFrameUrl } })
  }
  if (lastFrameUrl) {
    content.push({ type: 'image_url', role: 'last_frame', image_url: { url: lastFrameUrl } })
  }
  for (const url of imageUrls) {
    content.push({ type: 'image_url', role: 'reference_image', image_url: { url } })
  }
  // ⚠️ SDK 文档要求参考视频/音频必须带 reference_video / reference_audio role
  // （多模态参考、编辑视频、延长视频示例均如此）——漏掉会被当成非参考内容处理。
  for (const url of videoUrls) {
    content.push({ type: 'video_url', role: 'reference_video', video_url: { url } })
  }
  for (const url of audioUrls) {
    content.push({ type: 'audio_url', role: 'reference_audio', audio_url: { url } })
  }
  return content
}

/**
 * 上游只吃公网 http(s) 地址的模型(深度捕捉、可灵),在「非 Seedance 一律先中转」之上再加一条
 * `noInline`:COS 中转失败时降级成 data URL 毫无意义 —— 只会把「COS 不通」这个真实原因,
 * 换成上游一句看不懂的 400。其它模型原样返回,行为不变。
 *
 * 判据读能力表的 `publicUrlMediaOnly`,而不是 `sourceVideoTransform`:后者是「这不是生成而是
 * 变换」的语义(它还会放开时长检查、锁画幅),可灵只想要前一半。
 */
export function withSourceVideoRelay(
  model: CreateVideoTaskInput['model'],
  base: ResolveMediaOptions | undefined,
): ResolveMediaOptions | undefined {
  return capabilitiesFor(model ?? '2.0').publicUrlMediaOnly
    ? { ...base, alwaysRelay: true, noInline: true }
    : base
}

/** Exposed for tests only — 顺序不变量的回归护栏需要直接调它。 */
export const __buildContentForTests = buildContent

export interface SeedanceRuntime {
  taskManager: SeedanceTaskManager
  dispose: () => void
}

/**
 * 注册「渲染端面向」的 Seedance IPC —— 人像库叠加层(改名 / 分组 / 隐藏)与「默认上传人像库」开关镜像。
 *
 * 这些 handler 只依赖独立的 overlay 模块,**不依赖** MCP
 * router 或 TaskManager,因此必须在窗口开始加载**之前**注册。否则人像库页面
 * 挂载时的 `getOverlay()` 会与延迟执行的 `initSeedanceRuntime()`
 * (它要等 `await startCatimationMcpServer` 之后才跑)发生竞态,以
 * "No handler registered for 'seedance:overlay-get'" reject,页面随即被钉死在
 * 「人像库未就绪」,只能整页刷新才恢复。与 index.ts 里 agent IPC「在
 * createWindow 之前注册」的处理同理。
 *
 * 返回一个 disposer,用于解除 overlay 变更广播订阅。
 */
export function registerSeedanceRendererIpc(getWindow: () => BrowserWindow | null): () => void {
  // 「默认上传人像库」总闸的镜像推送。单向 send/on(Electron 的 Pattern 1)——
  // 渲染端只是告知,不等回执,没有值得 await 的返回。
  //
  // 注册在这里而不是 initSeedanceRuntime 里:渲染端 store 一初始化就推,那时
  // MCP server 还没起来,晚注册的话首推直接落空,开关状态要等用户手点一次才同步。
  ipcMain.removeAllListeners('video-workbench:set-auto-import-portrait')
  ipcMain.on('video-workbench:set-auto-import-portrait', (_event, enabled: unknown) => {
    setAutoImportPortraitEnabled(enabled === true)
  })

  // ============ 叠加层(改名/分组/隐藏)IPC + 广播 ============
  // 主进程是单一真相源:渲染端 UI 与 MCP agent 共享同一份。任何变更都广播给
  // 渲染端,使人像库页面实时反映 agent 的编辑。
  ipcMain.removeHandler('seedance:overlay-get')
  ipcMain.handle('seedance:overlay-get', () => getPortraitOverlay())
  ipcMain.removeHandler('seedance:overlay-mutate')
  ipcMain.handle('seedance:overlay-mutate', (_event, mutation: PortraitOverlayMutation) =>
    mutatePortraitOverlay(mutation),
  )
  const unsubscribeOverlay = onPortraitOverlayChange((state) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send('seedance:overlay-changed', state)
      } catch (e) {
        console.warn('[seedance/overlay] broadcast failed:', e)
      }
    }
  })

  return () => unsubscribeOverlay()
}

export function initSeedanceRuntime(opts: {
  router: ToolRouter
  attachments: AttachmentService
  getWindow: () => BrowserWindow | null
}): SeedanceRuntime {
  const { router, attachments, getWindow } = opts

  // 清掉上次异常退出(崩溃 / 断电 / 进程被杀)留下的半截下载。失败不影响启动。
  void cleanupOrphanParts(path.join(app.getPath('userData'), 'agent', 'downloads')).then(
    (n) => {
      if (n > 0) console.log(`[seedance] 清理了 ${n} 个残留的 .part 下载文件`)
    },
    () => undefined,
  )

  // 万相那条路。fetch 在这里注入而不是由客户端默认取,是为了让 wan3/client.ts
  // 不必顶层 import electron —— 那会让它在 Electron 之外根本加载不了。
  //
  // 凭据走与 Seedance 网关**同一个解析器**,但意向不钉死 —— 万相同一条 transport
  // 要服务两种计费(理由见 `videoTransport.createWan3Transport` 的注释)。所以这里
  // 传真实的 `resolveVideoBilling`,而不是那边写死的 `() => 'platform'`。
  const wan3Transport = createWan3Transport(
    createWan3Client({
      fetchImpl: customGatewayAwareFetch,
      // 🚨 **必须与出网注入器共用同一个 origin 解析**,理由与下面那个网关客户端
      // 逐字相同 —— 而这里曾经漏了,代价是 2026-08-31 的一次真机故障:
      //
      // 不传 baseUrl 时客户端回落到写死的生产 `MIAU_BASE_URL`。于是在测试服模式下
      // (`CATIMATION_GATEWAY_ORIGIN` 指向测试网关),codex 聊天、出图、平台版
      // Seedance 全都跟着 override 打测试服并正常扣费,**唯独万相把测试服签发的
      // 影子 token 发到了生产网关** —— 生产不认识那枚 token,回一句
      // `401 无效的令牌`,而错误里不会有任何一个字提到是地址分叉了。
      //
      // 症状极具迷惑性:用户看得到余额、看得到已登录、别的功能都在正常扣平台余额,
      // 只有万相失败,于是第一反应必然是去查凭据 —— 而凭据是对的,错的是收件人。
      //
      // `MIAU_BASE_URL` 自带 `/v1`,这里的 origin 没有,所以要补上。
      baseUrl: `${resolveGatewayOrigin()}/v1`,
      // 平台余额那一支才真的动平台的钱;自填 Key 时 `wan3AuthHeaders` 不会带归属头,
      // 多报一次的代价只是一次白查余额,而漏报的代价是数字不动。
      onBilledExchange: notePlatformSpend,
    }),
    createSeedanceGatewayTokenResolver(gatewayTokenSources, resolveVideoBilling),
  )

  /**
   * Seedance —— 经 Miau 网关,**两条**按钱包钉死的 transport(为什么不像万相 / 可灵那样一条现取,
   * 见 `videoTransport.createSeedanceGatewayTransport`)。fetch 注入的理由同万相
   * (顶层 import electron 会让客户端在 Electron 之外加载不了)。
   *
   * 平台余额那条:取 token 的意向**钉死成 platform** —— 能走到这条 transport 就说明分派已经判定
   * 「这一次花平台余额」。再让它按「手上有什么用什么」兜底的话,影子 token 一旦恰好取不到就会静默
   * 换成用户自填的 Miau Key,那正是 credentials.ts 明令禁止的跨模式回落。钉死之后那种情况会在
   * requireApiKey 抛出「请先选择计费池」。
   */
  const seedanceGatewayTransport = createSeedanceGatewayTransport(
    createSeedanceGatewayClient({
      // 平台专用:**不**挂「自定义网关」改写 —— 它永远只打官方域名(见 `platformPinnedTokenSources`)。
      fetchImpl: (url, init) => net.fetch(url, init as Parameters<typeof net.fetch>[1]),
      // 与出网注入器**共用同一个** origin 解析(开发构建才认 `CATIMATION_GATEWAY_ORIGIN`,
      // 打包产物读都不读 —— 理由见 `gatewayHeaderInjector.resolveGatewayOrigin`)。
      //
      // 各写各的话会分叉成「注入器盯着 A、视频提交打到 B」:测试服签的影子 token
      // 发到生产网关一律 401,而错误里不会有任何一个字提到是地址配错了。
      // `MIAU_BASE_URL` 自带 `/v1`,这里的 origin 没有,所以要补上。
      baseUrl: `${resolveGatewayOrigin()}/v1`,
      // 整份组头。少了里面的归属那几个,钱扣对了但用量流水一条都查不到 ——
      // 上游按请求头认归属,而这个函数刻意不给只取 Authorization 的入口。
      authHeaders: gatewayPlatformHeaders,
      // 这条 transport 是**平台余额专用**的(下面那个 resolver 写死 `'platform'`),
      // 所以它的每一次计费往返都该让余额跟着刷新。
      onBilledExchange: notePlatformSpend,
    }),
    createSeedanceGatewayTokenResolver(
      platformPinnedTokenSources,
      () => 'platform',
    ),
  )

  /**
   * 自填 Miau Key 下的 Seedance —— 同一个网关、同一对端点,凭据换成用户自己的 Key。
   *
   * 意向同样**钉死**(`'own-key'`):一条平台任务轮询时不会被换成这把 Key 去查,反之亦然。
   * 客户端**不给** `authHeaders` —— 默认只带 `Authorization: Bearer <Key>`,不贴平台归属头
   * (贴了等于把用户自己的花费记到平台账上)。也不挂 `onBilledExchange`:这条路花的是用户自己的钱,
   * 平台余额不会变,没有什么需要刷新。
   *
   * ⚠️ 网关侧对个人 Key 提交 Seedance 的分组 / 渠道权限**尚未对着真网关证实**,见
   * `createSeedanceGatewayTransport` 的文档。
   */
  const seedanceOwnKeyTransport = createSeedanceGatewayTransport(
    createSeedanceGatewayClient({
      // 自定义网关生效时,这条路改打用户的地址(凭据本来就是用户自己的 Key)。
      fetchImpl: customGatewayAwareFetch,
      baseUrl: `${resolveGatewayOrigin()}/v1`,
    }),
    createSeedanceGatewayTokenResolver(
      gatewayTokenSources,
      () => 'own-key',
    ),
  )

  /**
   * apihk 渠道(`dreamina-seedance-*`)—— 与上面两条一一对应:同样的 fetch / 归属头 / 余额刷新 / 钉死的钱包,
   * 只是客户端打网关 doubao 插件的方舟原生路由(相对网关根地址,**不带** `/v1`),
   * 理由见 `seedanceGateway/client.SEEDANCE_APIHK_TASKS_PATH`。
   */
  const apihkGatewayTransport = createSeedanceApihkTransport(
    createSeedanceGatewayClient({
      fetchImpl: (url, init) => net.fetch(url, init as Parameters<typeof net.fetch>[1]),
      baseUrl: resolveGatewayOrigin(),
      createPath: SEEDANCE_APIHK_TASKS_PATH,
      queryPath: SEEDANCE_APIHK_TASKS_PATH,
      authHeaders: gatewayPlatformHeaders,
      onBilledExchange: notePlatformSpend,
    }),
    createSeedanceGatewayTokenResolver(
      platformPinnedTokenSources,
      () => 'platform',
    ),
  )
  const apihkOwnKeyTransport = createSeedanceApihkTransport(
    createSeedanceGatewayClient({
      fetchImpl: customGatewayAwareFetch,
      baseUrl: resolveGatewayOrigin(),
      createPath: SEEDANCE_APIHK_TASKS_PATH,
      queryPath: SEEDANCE_APIHK_TASKS_PATH,
    }),
    createSeedanceGatewayTokenResolver(
      gatewayTokenSources,
      () => 'own-key',
    ),
  )
  /**
   * 深度捕捉(`depth`)—— 经 Miau 网关的腾讯云点播深度估计通道,与万相一样**不问计费模式**:
   * 同一条 transport 服务两种钱包,凭据按每次调用现取(`resolveVideoBilling`),
   * 所以用户中途切模式,下一次轮询就落到新的归属上。
   *
   * 客户端复用智能擦除「高清」那条 MediaKit 客户端(同一个 `/v1/videos` 提交 / 轮询
   * 协议),fetch 注入与 origin 解析的理由同上两处,不再重复。
   */
  const depthTransport = createDepthTransport(
    createMediaKitClient({
      fetchImpl: customGatewayAwareFetch,
      baseUrl: `${resolveGatewayOrigin()}/v1`,
      onBilledExchange: notePlatformSpend,
    }),
    createSeedanceGatewayTokenResolver(gatewayTokenSources, resolveVideoBilling),
  )

  /**
   * 可灵 4.0 / 4.0 Omni —— 复用 Seedance 网关客户端(同一对提交 / 轮询端点、同一个结果地址位置),
   * 但**不钉死计费模式**:与万相、深度捕捉一样同一条 transport 服务两种钱包,凭据与整份组头
   * 每次调用现取(`resolveVideoBilling`),所以这里**不给** `authHeaders` —— 平台版 Seedance
   * 那份构造期定死的组头会把自填 Key 的用户也贴上平台归属头。fetch 注入与 origin 解析的理由同上。
   */
  const klingTransport = createKlingTransport(
    createSeedanceGatewayClient({
      fetchImpl: customGatewayAwareFetch,
      baseUrl: `${resolveGatewayOrigin()}/v1`,
      onBilledExchange: notePlatformSpend,
    }),
    createSeedanceGatewayTokenResolver(gatewayTokenSources, resolveVideoBilling),
  )

  /**
   * 可灵 4.5 Preview —— TokenHub 插件路由，相对网关根地址，不带 `/v1`。
   * 文生 / 图生是两条 POST，路径由组包器按这次的素材决定；轮询走
   * `/kling-tokenhub/tasks`，成片在 `outputs[]`，先归一化再交给通用解析器。
   * 同样不钉死计费模式，凭据每次现取。
   */
  const kling45Transport = createKling45Transport(
    createSeedanceGatewayClient({
      fetchImpl: customGatewayAwareFetch,
      baseUrl: resolveGatewayOrigin(),
      queryPath: '/kling-tokenhub/tasks',
      normalizeQueryBody: normalizeKling45Poll,
      onBilledExchange: notePlatformSpend,
    }),
    createSeedanceGatewayTokenResolver(gatewayTokenSources, resolveVideoBilling),
  )

  /**
   * 按模型 + 计费模式选上游。除了提交与轮询(taskManager 内部自己选),另外两条路
   * 也认 taskId —— **重启接管**与**按任务号重取过期地址** —— 它们此前写死了
   * Seedance:万相的任务在 Ark 那边查不到,前者会把一条还在跑、已付费的任务
   * 错杀成失败卡片,后者会让「重新保存」报一句「任务不存在」。平台余额那条任务
   * 是影子 token 建的,不带 billing 去问会撞上同一组症状。
   */
  const transportOf = (model: string | undefined, billing: VideoBillingSource | undefined) =>
    transportFor(
      {
        wan3: wan3Transport,
        depth: depthTransport,
        kling: klingTransport,
        kling45: kling45Transport,
        seedanceGateway: seedanceGatewayTransport,
        seedanceOwnKey: seedanceOwnKeyTransport,
        apihkGateway: apihkGatewayTransport,
        apihkOwnKey: apihkOwnKeyTransport,
      },
      model,
      { ...(billing ? { billing } : {}) },
    )

  const taskManager = new SeedanceTaskManager({
    wan3Transport,
    depthTransport,
    klingTransport,
    kling45Transport,
    seedanceGatewayTransport,
    seedanceOwnKeyTransport,
    apihkGatewayTransport,
    apihkOwnKeyTransport,
    resolveBilling: resolveVideoBilling,
    // 轮询失败原先完全没翻译 —— 而它恰恰是上游错误最常出现的地方
    // （提交只走一次，轮询要走几十次）。
    translateError: translateVideoTaskError,
    broadcast: (update) => {
      const win = getWindow()
      if (win && !win.isDestroyed()) {
        try {
          win.webContents.send('seedance:task-update', update)
        } catch (e) {
          console.warn('[seedance] broadcast failed:', e)
        }
      }
    },
    persistVideo: (task) => persistVideoBytes(task, persistDeps),
  })

  const persistDeps: PersistVideoDeps = {
    downloadVideo: (url, dest) => seedanceClient.downloadVideo(url, dest),
    refreshVideoUrl: async (taskId, model, billing) => {
      const r = await transportOf(model, billing).queryTask(taskId)
      return r.content?.video_url
    },
    ingest: (threadId, files) => attachments.ingest(threadId, files),
    relayFileToCos: (p, mime, opts) => relayFileToCos(p, mime, opts),
    stat: (p) => fs.stat(p),
    mkdir: (p) => fs.mkdir(p, { recursive: true }),
    unlink: (p) => fs.unlink(p),
    downloadsDir: path.join(app.getPath('userData'), 'agent', 'downloads'),
    fallbackThreadId: FALLBACK_THREAD_ID,
    uuid: randomUUID,
    join: path.join,
  }

  /**
   * 手动「重新保存」。**不重新生成、不花钱** —— 只是拿卡片上还留着的那条上游
   * 地址(有效期约一天)再抓一次字节。
   *
   * 这是降级路径的最后一环:即时重试约 75 秒、后台重试到 21 分钟,再往后任务
   * 就从内存表清掉了,而地址还能用二十多个小时。断网超过半小时的情况只能靠这里。
   */
  ipcMain.removeHandler('video-workbench:repersist')
  ipcMain.handle('video-workbench:repersist', async (_event, payload: Record<string, unknown>) => {
    const videoUrl = typeof payload?.videoUrl === 'string' ? payload.videoUrl : undefined
    const audioUrl = typeof payload?.audioUrl === 'string' ? payload.audioUrl : undefined
    const audioBase64 = typeof payload?.audioBase64 === 'string' ? payload.audioBase64 : undefined
    // 纯音频没有视频任务可重查。有地址或 base64 就当次下载 / 落盘再上传。
    if (!videoUrl && (audioUrl || audioBase64)) {
      try {
        const saved = await persistAudioBytes({
          audioUrl,
          audioBase64,
          model: String(payload?.model ?? 'seed-audio-1.5'),
          threadId: typeof payload?.threadId === 'string' ? payload.threadId : undefined,
        }, {
          download: persistDeps.downloadVideo,
          writeFile: (p, data) => fs.writeFile(p, data),
          ingest: persistDeps.ingest,
          relayFileToCos: persistDeps.relayFileToCos,
          stat: persistDeps.stat,
          mkdir: persistDeps.mkdir,
          unlink: persistDeps.unlink,
          downloadsDir: persistDeps.downloadsDir,
          fallbackThreadId: persistDeps.fallbackThreadId,
          uuid: persistDeps.uuid,
          join: persistDeps.join,
        })
        return { ok: true, localPath: saved.localPath, remoteUrl: saved.remoteUrl }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
    const taskId = typeof payload?.taskId === 'string' ? payload.taskId : ''
    // taskId 是持久句柄，凭它就能重查出一条新签发的地址；旧地址只是兜底。
    // 两个都没有才是真没救。
    if (!taskId && !videoUrl) {
      return { ok: false, error: '这张卡既没有任务号也没有视频地址，只能重新生成' }
    }
    // 卡片记着自己是哪种计费模式建的。少了它这次重查会打错通道,回一句
    // 「任务不存在」—— 而重查恰恰是上游地址过期后唯一不用花钱的补救。
    const billing = coerceVideoBillingSource(payload?.billing)
    const outputFormat = coerceVideoOutputFormat(payload?.outputFormat)
    try {
      const { localPath, remoteUrl } = await persistVideoBytes({
        videoUrl,
        model: String(payload?.model ?? '2.0'),
        taskId: taskId || randomUUID(),
        threadId: typeof payload?.threadId === 'string' ? payload.threadId : undefined,
        ...(billing ? { billing } : {}),
        ...(outputFormat === 'mov' ? { outputFormat } : {}),
      }, taskId ? persistDeps : { ...persistDeps, refreshVideoUrl: undefined })
      return { ok: true, localPath, remoteUrl }
    } catch (e) {
      // 失败原因如实带回:多半是地址已过期或仍然断网，两者的下一步不同
      // （前者只能重新生成，后者等一会儿再点一次就行）。
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  router.registerMain('generate_video', async (params, threadId) => {
    const input = params as unknown as CreateVideoTaskInput
    // 4K 只能由用户本人在视频工作台里二次确认(渲染层弹窗)。这个入口只有 MCP 工具(= AI)会走,
    // 所以在做任何事之前(连「准备中」气泡都不要)直接拒掉 —— videoTools 里有同一道闸给模型清楚的回执,
    // 这里是第二道:不管上游调用方怎么拼参数,AI 都没有路径提交 4K。
    const uhdRefusal = agentUhdRefusal(input)
    if (uhdRefusal) throw new Error(uhdRefusal)
    // 关键：在任何 COS 中转 / 人像库导入 / createTask 之前，先广播一张「准备中」
    // 卡片。批量并发时每条任务都能瞬间出气泡，不再被前置大图上传压住（根因修复）。
    const clientId = taskManager.announcePreparing({ input, threadId })
    try {
      // 深度捕捉:图片 / 音频 / asset:// / 超 100 MB 的本地文件在本机就能判出来,
      // 必须赶在 COS 中转**之前**拦 —— 否则先把几百兆传上去、再等上游拒。
      if (capabilitiesFor(input.model ?? '2.0').sourceVideoTransform) {
        const problems = await checkDepthInput(input, {
          statSize: async (p) => {
            try {
              const st = await fs.stat(p)
              return st.isFile() ? st.size : null
            } catch {
              return null
            }
          },
        })
        if (problems.length > 0) throw new Error(problems.join('；'))
      }
      const content = await buildContent(input)
      // agent 这条路没有渲染层、拿不到用户的意向,所以在这里用与 taskManager 同一个
      // resolver 落一次锤。**必须在这里落而不是交给 submit 内部兜底** —— 下面的素材库
      // 守卫要用同一个结论;各判各的会长出「按平台余额提交、却去别的池里校验素材」
      // 这种组合,而它的表现是一句关于素材不存在的中文错误,根因完全看不出来。
      // 那个 resolver 自身的已知缺口写在 seedanceGateway/credentials.ts。
      const billing = resolveVideoBilling()
      // 提交前防线:asset:// 引用必须真实存在于当前计费池的素材库(池之间不互通),
      // 确认缺失时用中文报错拦下。只对平台余额下的 Seedance 做:万相不认识素材库,
      // 自填 Key 没有素材库。
      if (usesPlatformAssetLibrary(input.model, billing)) {
        // 平台余额:卡上的 asset:// 必须在当前计费池的素材库里。否则上游先建任务、
        // 跑到取素材才回「asset not found」—— 见 platformAssetGuard。
        const scope = activePlatformScope()
        if (scope) await verifyPlatformAssetReferences(content, scope, getPlatformAsset)
      }
      // 入库 + 改写引用必须在 submit **之前**:asset:// 不走上游的真人检测,而登记
      // 发生在提交之后就永远救不了当次。agent 这条路没有载荷可带,用渲染端推过来
      // 的那份开关镜像。详见 `materializeAssetRefs`。
      const submitContent = await materializeAssetRefs(
        content,
        input.model,
        billing,
        autoImportPortraitEnabled,
      )
      return await taskManager.submit({
        input,
        content: submitContent,
        threadId,
        clientId,
        billing,
      })
    } catch (e) {
      // 前置阶段（素材解析/导入/createTask，如 LOCAL_ASSET_IMPORT_FAILED）抛错时，
      // 把预备卡片落成 failed，避免气泡永远转圈；随后照旧把错误抛给工具层出横幅。
      // 上游裸错误(如 400 LOCAL_ASSET_NOT_FOUND)先翻译成人话再透出。
      const raw = e instanceof Error ? e.message : String(e)
      const message = translateVideoTaskError(raw)
      taskManager.announceFailed({ clientId, input, threadId, error: message })
      throw message === raw && e instanceof Error ? e : new Error(message)
    }
  })

  // ============ 「生成视频」工作台提交通道 ============
  // 与 generate_video 完全同一条生成链路（buildContent → 人像库导入 → 提交 →
  // 后台轮询 → persistVideo 本地落盘 + COS 转存），差异仅两点：
  // 1. clientId 由渲染端生成并透传 —— 广播先于 invoke 返回到达也能对齐卡片；
  // 2. source: 'workbench' —— SeedanceTaskListener 据此跳过聊天气泡，
  //    进度由工作台页自己消费 `seedance:task-update`。
  // 失败直接把错误带回渲染端（卡片落 failed），不走 announce* 合成广播。
  ipcMain.removeHandler('video-workbench:submit')
  ipcMain.handle('video-workbench:submit', async (_event, payload: Record<string, unknown>) => {
    const clientId = String(payload?.clientId ?? '')
    // 🚨 意向必须从渲染层带过来,主进程**不能自己猜**。主进程手上那份 activePool
    // 只是渲染层 `billingSource` 的镜像,而 `setBillingSource('own-key')` 先落
    // 本地状态、再尽力调 `clearBillingPool()`,那一步失败时被吞掉 —— 于是存在
    // 一个窗口:渲染层已是自填 Key,主进程仍握着 activePool。此刻去猜,猜出来的
    // 是平台余额,用户在不知情的情况下花掉组织的钱。
    // (完整论证见 seedanceGateway/credentials.ts 的「已知缺口」。)
    //
    // 例外:设置页选中了「自定义网关」时,一律按自填 Key 提交,不看渲染层带来的意向。
    // 平台余额的钱包、影子 token 与归属头只对官方网关有效,不能花到用户自己的地址上;
    // 渲染层本来就按同一口径取有效值(`stores/effectiveBilling.ts`),这里是第二道。
    const billing = isCustomGatewayActive() ? ('own-key' as const) : coerceVideoBillingSource(payload?.billing)
    const asStringArray = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
    const seedRaw = Number(payload?.seed)
    const durationRaw = Number(payload?.duration)
    // 别名与时长/分辨率的收敛都必须**按模型**来 —— 2.5 能到 30 秒但只到 720p,
    // 写死 15 会把用户选的 30 秒悄悄夹成 15，成片比预期短一半还不报错。
    const model: SeedanceModelAlias = isSeedanceModelAvailable(payload?.model as SeedanceModelAlias)
      ? (payload.model as SeedanceModelAlias)
      : '2.0'
    const caps = capabilitiesFor(model)
    const taskMode: SeedanceTaskMode | undefined =
      (payload?.taskMode === 'edit' || payload?.taskMode === 'extend') &&
      caps.taskModes.includes(payload.taskMode)
        ? payload.taskMode
        : undefined
    // 样片 / 成片(Seedance 2.5 Draft)。成片只认样片的任务号:提示词只给网关记日志,
    // 素材 / 时长 / 比例 / seed / 音频方舟一律沿用样片,这里一样都不往下传。
    const fromDraftTaskId =
      typeof payload?.fromDraftTaskId === 'string' && payload.fromDraftTaskId.trim()
        ? payload.fromDraftTaskId.trim()
        : undefined
    const draft = !fromDraftTaskId && payload?.draft === true
    const input: CreateVideoTaskInput = fromDraftTaskId
      ? {
          prompt: String(payload?.prompt ?? '').trim() || '由样片生成成片',
          model,
          fromDraftTaskId,
          // 样片出成片分辨率:载荷来自渲染端,先按值域保留(720p / 1080p / 4k,认不出的 1080p);
          // 这个模型开不开放这一档由 taskManager.submit 按能力表判断并明说拒绝,这里不悄悄改。
          finalResolution: coerceDraftFinalResolutionLoose(payload?.finalResolution),
        }
      : {
          prompt: String(payload?.prompt ?? ''),
          model,
          // 按计费来源收窄:2.5 的 1080p / 4k 只有平台余额有,自填 Key 选了会被收回 720p
          // (渲染端的下拉本来就不给,这是对不可信载荷的兜底)。
          resolution:
            (resolutionsFor(model, billing).find((r) => r === payload?.resolution) as
              | VideoResolution
              | undefined) ?? defaultVideoResolution(model),
          ratio: typeof payload?.ratio === 'string' ? payload.ratio : '16:9',
          // -1 = 智能时长(文档 8.1:模型自动决定输出时长);其余按该模型的区间收敛。
          // 只有 `smartDuration` 的模型认 -1 —— 可灵没有,网关会直接 400。
          duration: !Number.isFinite(durationRaw)
            ? 5
            : durationRaw === -1 && caps.smartDuration
              ? -1
              : Math.min(caps.duration.max, Math.max(caps.duration.min, Math.round(durationRaw))),
          generateAudio: payload?.generateAudio !== false,
          ...(taskMode ? { taskMode } : {}),
          // 卡片原始模式。只认该模型能力表里开放的模式 —— 载荷是渲染端来的,不能
          // 当成可信输入;不认识就不带,由 resolveVideoMode 按素材形状兜底。
          ...(typeof payload?.mode === 'string' && (caps.modes as readonly string[]).includes(payload.mode)
            ? { mode: payload.mode as VideoWorkbenchMode }
            : {}),
          // 文档/网页链接槽(仅万相,能力表 `documentSlot`)。原样带过去,由组包层解析与校验。
          ...(caps.documentSlot && typeof payload?.documentOrLink === 'string' && payload.documentOrLink
            ? { documentOrLink: payload.documentOrLink }
            : {}),
          // 分镜(仅可灵,能力表 `multiShot`)。载荷来自渲染端,不当成可信输入:先宽松解析,
          // 再按能力表丢弃 —— 其它模型的请求里没有这组字段,留着只会让用户以为生效了。
          ...(() => {
            const multiShot = caps.multiShot ? coerceKlingMultiShot(payload?.multiShot) : null
            return multiShot ? { multiShot } : {}
          })(),
          // 首帧/尾帧(图生视频/首尾帧模式)与 seed/联网:工作台新增,缺省不出现。
          ...(typeof payload?.firstFrame === 'string' && payload.firstFrame ? { firstFrame: payload.firstFrame } : {}),
          ...(typeof payload?.lastFrame === 'string' && payload.lastFrame ? { lastFrame: payload.lastFrame } : {}),
          ...(Number.isFinite(seedRaw) && seedRaw >= 0 ? { seed: Math.round(seedRaw) } : {}),
          // 输出封装(mp4 / mov):按能力表丢弃 —— 只有 apihk 的 2.5 声明了 `outputFormats`;样片不带
          // (它只是 480p 预览,「样片出成片」文档示例里也没有这个字段)。
          ...(() => {
            const format = coerceVideoOutputFormat(payload?.outputFormat)
            return !draft && format && caps.outputFormats?.includes(format) ? { outputFormat: format } : {}
          })(),
          // 联网搜索:按能力表丢弃。卡片的开关默认是开的(cardSpec 缺省 true),不支持的模型(万相 / 可灵,
          // 以及哪天网关又拒 `tools` 的渠道)不按表丢的话,每一次默认提交都会被拒。
          // (Roneyun-cn 曾在 2026-11-17 被网关 400 掉 tools,2026-11-18 起放开,见 types/seedance.ts。)
          ...(payload?.webSearch === true && caps.webSearch ? { webSearch: true } : {}),
          referenceImages: asStringArray(payload?.referenceImages),
          referenceVideos: asStringArray(payload?.referenceVideos),
          referenceAudios: asStringArray(payload?.referenceAudios),
          ...(draft ? { draft: true } : {}),
        }
    try {
      // 百度按秒、按分辨率计价。显式的非法档位不能被上面的旧卡兼容逻辑改成另一档后提交。
      if (isBaiduVideoModel(model) && !fromDraftTaskId) {
        const errors = validateSeedanceRequest(model, {
          billing,
          ...(!draft && payload?.resolution ? { resolution: String(payload.resolution) } : {}),
          ...(payload?.duration != null ? { duration: durationRaw } : {}),
        })
        if (errors.length) throw new Error(errors.join('；'))
        if (payload?.multiShot) throw new Error(`${model} 不支持分镜`)
      }
      // 自定义分镜以各镜头的描述为准,总提示词可以空(组包时拼一份);智能分镜没提示词则由
      // `validateSeedanceRequest` 说明白。
      if (!input.prompt.trim() && input.multiShot?.type !== 'customize') throw new Error('提示词不能为空')
      const content = await buildContent(input)
      // 同上:只有平台余额下的 Seedance 才碰素材库。
      // `billing` 缺省(旧渲染层的载荷没有这个字段)时按自填 Key 处理。
      if (usesPlatformAssetLibrary(input.model, billing)) {
        const scope = activePlatformScope()
        if (scope) await verifyPlatformAssetReferences(content, scope, getPlatformAsset)
      }
      // 入库 + 改写引用在 submit **之前**(理由见 `materializeAssetRefs`)。
      // 开关缺省开(与 UI 默认一致);只有显式 false 才跳过。
      const submitContent = await materializeAssetRefs(
        content,
        input.model,
        billing ?? 'own-key',
        payload?.autoImportPortrait !== false,
      )
      const state = await taskManager.submit({
        input,
        content: submitContent,
        source: 'workbench',
        ...(billing ? { billing } : {}),
        ...(clientId ? { clientId } : {}),
      })
      return { success: true, taskId: state.taskId }
    } catch (e) {
      // 上游裸错误(如 400 LOCAL_ASSET_NOT_FOUND)翻译成人话再回渲染端卡片。
      return {
        success: false,
        error: translateVideoTaskError(e instanceof Error ? e.message : String(e)),
      }
    }
  })

  // 取消。计费语义由 taskManager 按上游分档判定并原样带回渲染端（billed），
  // 卡片按钮据此显示「取消」还是「放弃结果（仍会计费）」。
  ipcMain.removeHandler('video-workbench:cancel')
  ipcMain.handle('video-workbench:cancel', async (_event, taskId: unknown) => {
    const id = String(taskId ?? '')
    if (!id) return { ok: false, billed: false, reason: '缺少 taskId' }
    return taskManager.cancel(id)
  })

  // 重启对账。任务表是纯内存的，应用重启后就空了，但上游任务还在跑 —— 工作台
  // 卡片（IndexedDB 持久化）启动时把进行中的 taskId 送回来重新接管，结果照旧
  // 走 persistVideo + 广播的正常回流路径（含写历史）。
  //
  // 接管前先探一次上游：taskId 可能早已过期/被删，此时直接告诉渲染端「查不到」，
  // 免得卡片又靠 pollLoop 的重试熬满 30 分钟才落 failed。判定逻辑见 adoption.ts
  // （暂时性失败不算「任务没了」，否则会错杀还在跑、已付费的任务）。
  ipcMain.removeHandler('video-workbench:reconcile')
  ipcMain.handle('video-workbench:reconcile', async (_event, rawItems: unknown) =>
    reconcileInFlightTasks(Array.isArray(rawItems) ? rawItems : [], {
      isTracked: (taskId) => Boolean(taskManager.get(taskId)),
      probe: (taskId, model, billing) => transportOf(model, billing).queryTask(taskId),
      adopt: (params) => { taskManager.adopt(params) },
      translateError: translateVideoTaskError,
    }),
  )

  router.registerMain('check_video_task', async (params) => {
    const taskId = String((params as { taskId?: unknown }).taskId ?? '')
    // 可选短轮询窗口：generate_video 在「已成功、落盘仍在跑」时用它做几秒的
    // 短等待，慢落盘绝不把回包拖到 25s（坑 3：bookkeeping 不配阻塞）。
    const rawPoll = Number((params as { pollMs?: unknown }).pollMs)
    const pollMs = Number.isFinite(rawPoll) && rawPoll > 0 ? Math.min(rawPoll, CHECK_LONG_POLL_MS) : CHECK_LONG_POLL_MS
    const task = await taskManager.waitForChange(taskId, pollMs)
    return task ? { found: true, task } : { found: false }
  })

  // 渲染端面向的 IPC(seedance:overlay-* 等)已改为在窗口加载前由 `registerSeedanceRendererIpc()`
  // 注册(见上),避免人像库页面挂载时调用比本函数(要等 `await startCatimationMcpServer` 之后
  // 才执行)更早而 reject,把页面永久钉死在「人像库未就绪」。

  // ============ MCP agent 人像库工具(自主上传/搜索/整理/下载) ============
  /** 把素材源(本地路径/data:/http/asset:)上传到人像库。 */
  async function addAsset(params: {
    source: string
    kind?: string
    name?: string
    imageCategory?: 'image_people' | 'image_environment'
  }): Promise<{
    duplicated: boolean
    assetId: string
    assetUrl: string
    name: string
    kind: string
    library: AgentAssetLibrary
  }> {
    const source = String(params.source ?? '').trim()
    if (!source) throw new Error('add_to_portrait_library: source is required (local path / data: URL / https URL).')
    const kind = inferAssetKind(source, params.kind)
    const platformScope = agentPlatformScope()
    if (platformScope) {
      // 平台素材库只收公网 URL(上游火山自己去拉),本地 / data: 一律先过 COS。
      const url = await resolveMediaUrl(source, 'add_to_portrait_library.source', undefined, {
        alwaysRelay: true,
        noInline: true,
      })
      const duplicated = lookupAssetBinding(url, platformScope) !== null
      const name = params.name?.trim() || path.basename(source.split('?')[0] ?? '') || `${kind}-${Date.now()}`
      const assetId = await ensureAsset(
        { url, name, assetType: PLATFORM_ASSET_TYPE_BY_KIND[kind] },
        platformScope,
      )
      return { duplicated, assetId, assetUrl: `asset://${assetId}`, name, kind, library: 'platform' }
    }
    // 没有平台素材库(未登录 / 自填 Miau Key 模式)。素材库依赖平台登录态,如实说,
    // 而不是悄悄存到别处 —— 否则 agent 以为存好了,生成时却引用不到。
    throw new Error('add_to_portrait_library: 人像库只在登录并使用平台余额时可用(自填 Miau Key 模式没有人像库)。')
  }

  /**
   * 下载素材文件到本地(走附件落盘,返回本地路径)。
   *
   * 分块落盘,整个文件不进内存 —— 与上传方向的 relayFileToCos 口径一致。写法照
   * AttachmentService.ingestOne:pipeline 到临时文件,失败就清掉(Windows 上
   * pipeline 不保证替你 unlink)。
   *
   * 这里**没有产品意义上的体积上限**:真正的约束是时间。本工具由 codex 调用,
   * 默认 tool_timeout_sec 是 60s,超了会被直接砍掉、表现为「没反应」,所以我们
   * 自己在 45s 主动收口并给出可读错误。剩下那个字节闸门只是与下游 AttachmentService
   * 的 path 上限对齐(它接不下就别白写一遍磁盘),不是我们另立的规矩。
   */
  async function downloadAsset(params: { url: string; name?: string }): Promise<{ localPath: string; name: string }> {
    const url = String(params.url ?? '').trim()
    if (!/^https?:/i.test(url)) {
      throw new Error('download_portrait_asset: url must be an http(s) source URL (use sourceUrl from list_portrait_library).')
    }
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), DOWNLOAD_DEADLINE_MS)
    const timedOut = (): Error =>
      new Error(
        `download_portrait_asset: download timed out after ${DOWNLOAD_DEADLINE_MS / 1000}s — file too large or network too slow.`,
      )
    let res: Awaited<ReturnType<typeof net.fetch>>
    try {
      res = await net.fetch(url, { signal: ac.signal })
    } catch (e) {
      clearTimeout(timer)
      if (ac.signal.aborted) throw timedOut()
      throw e
    }
    const tooBig = (bytes: number): Error =>
      new Error(
        `download_portrait_asset: file is ${(bytes / 1024 / 1024).toFixed(0)}MB — exceeds the ${MAX_PATH_ATTACHMENT_BYTES / 1024 / 1024 / 1024}GB local-attachment limit.`,
      )
    try {
      if (!res.ok) throw new Error(`download_portrait_asset: fetch failed ${res.status}`)
      const declared = Number(res.headers.get('content-length') ?? '')
      // 声明了体积就先否决,省下一次注定作废的下载。
      if (Number.isFinite(declared) && declared > MAX_PATH_ATTACHMENT_BYTES) throw tooBig(declared)
      if (!res.body) throw new Error('download_portrait_asset: response has no body')

      const ext = path.extname(new URL(url).pathname) || '.bin'
      const mime =
        res.headers.get('content-type')?.split(';')[0] ?? MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream'
      const name = params.name?.trim() || `portrait-${Date.now()}${ext}`

      const tmpDir = path.join(app.getPath('userData'), 'agent', 'downloads')
      await fs.mkdir(tmpDir, { recursive: true })
      const tmpPath = path.join(tmpDir, `_dl_${randomUUID()}${ext}`)

      let written = 0
      // 没有 content-length 时(chunked)边下边数,超了立刻中断,别把磁盘写满。
      const guard = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          written += chunk.byteLength
          if (written > MAX_PATH_ATTACHMENT_BYTES) {
            cb(tooBig(written))
            return
          }
          cb(null, chunk)
        },
      })
      try {
        await pipeline(Readable.fromWeb(res.body as never), guard, createWriteStream(tmpPath))
      } catch (e) {
        await fs.unlink(tmpPath).catch(() => undefined)
        if (ac.signal.aborted) throw timedOut()
        throw e
      }

      try {
        const [saved] = await attachments.ingest(FALLBACK_THREAD_ID, [
          { name, mime, size: written, path: tmpPath },
        ])
        if (!saved) throw new Error('download_portrait_asset: attachment ingest produced no file')
        return { localPath: saved.localPath, name }
      } finally {
        // ingest 会把内容按 hash 重新落到 uploads 目录,临时件留着只是垃圾。
        await fs.unlink(tmpPath).catch(() => undefined)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  router.registerMain('list_portrait_library', async (params) => {
    const p = params as {
      query?: string
      kind?: string
      group?: string
      page?: number
      pageSize?: number
      includeHidden?: boolean
    }
    const page = p.page && p.page > 0 ? p.page : 1
    const pageSize = p.pageSize && p.pageSize > 0 ? Math.min(p.pageSize, 50) : 12
    const platformScope = agentPlatformScope()
    if (platformScope) return listPlatformLibraryForAgent(p, page, pageSize, platformScope)
    // 没有平台素材库(未登录 / 自填 Miau Key 模式)。回一个空页并说明原因,别抛错 ——
    // agent 看到的是「这里没有库」而不是「工具坏了」,不会拿同样的参数重试。
    return {
      library: 'none',
      items: [],
      total: 0,
      page: 1,
      totalPages: 1,
      hasMore: false,
      groups: [],
      note: '人像库只在登录并使用平台余额时可用;当前是自填 Miau Key 模式,没有人像库。',
    }
  })

  router.registerMain('add_to_portrait_library', (params) =>
    addAsset(params as Parameters<typeof addAsset>[0]),
  )

  router.registerMain('download_portrait_asset', (params) =>
    downloadAsset(params as Parameters<typeof downloadAsset>[0]),
  )

  router.registerMain('edit_portrait_library', async (params) => {
    const p = params as {
      action: 'rename' | 'move_group' | 'hide' | 'unhide' | 'new_group' | 'delete_group'
      assetId?: string
      assetIds?: string[]
      name?: string
      group?: string
    }
    const ids = p.assetIds ?? (p.assetId ? [p.assetId] : [])
    let mutation: PortraitOverlayMutation
    switch (p.action) {
      case 'rename':
        if (!p.assetId) throw new Error('edit_portrait_library rename: assetId is required.')
        mutation = { op: 'rename', assetId: p.assetId, name: p.name ?? '' }
        break
      case 'move_group':
        if (ids.length === 0) throw new Error('edit_portrait_library move_group: assetId(s) required.')
        mutation = { op: 'moveToGroup', assetIds: ids, group: p.group }
        break
      case 'hide':
        if (ids.length === 0) throw new Error('edit_portrait_library hide: assetId(s) required.')
        mutation = { op: 'setHidden', assetIds: ids, hidden: true }
        break
      case 'unhide':
        if (ids.length === 0) throw new Error('edit_portrait_library unhide: assetId(s) required.')
        mutation = { op: 'setHidden', assetIds: ids, hidden: false }
        break
      case 'new_group':
        if (!p.group) throw new Error('edit_portrait_library new_group: group name is required.')
        mutation = { op: 'addGroup', name: p.group }
        break
      case 'delete_group':
        if (!p.group) throw new Error('edit_portrait_library delete_group: group name is required.')
        mutation = { op: 'removeGroup', name: p.group }
        break
      default: {
        const _exhaustive: never = p.action
        throw new Error(`edit_portrait_library: unknown action ${String(_exhaustive)}`)
      }
    }
    const state = mutatePortraitOverlay(mutation)
    return { ok: true, action: p.action, affected: ids.length, groups: state.groups }
  })

  return {
    taskManager,
    dispose: () => {
      taskManager.dispose()
    },
  }
}

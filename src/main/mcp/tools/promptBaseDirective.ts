// 「写 prompt 之前，先按 model 载对应的提示词底座」—— 两条出片面共用的同一句话。
//
// 为什么要写死在**工具描述**里，而不是只靠入口卡去说：agent 完全可以直接调
// `video_workbench_add_tasks` / `generate_video`，不先加载 catimation-video。
// 一旦这样，「load the entry skill first」那一跳间接就断了，两个底座一个都不会载 ——
// 出来的 prompt 既没有素材引用语法，也没有 2.5 的编辑/延长/关键帧模板。这是实测
// 漏掉的路径，不是假想。
//
// 底座按模型二选一而不是二选零：2.0 的八大要素公式和 2.5 的模板结构不是一回事，
// 载错那个等于用另一代模型的写法去喂这一代。
//
// 单一真源：同一份素材上限口径今晚因为被复制成三份而漂移过三次（schema 放宽了、
// prose 没跟上；IR 素材放宽了、model 枚举没跟上）。这句话不再复制。
//
// 「底座是知识源，不接管回合」这一句也写死在这里：sd25-pe 的正文是火山官方给独立
// 优化助手写的，自带「只输出 Prompt、不调接口」的结束规则。实测 agent 读完就停在输出
// 一段模板上，入口的交付 / QA 全丢。skill 顶部已经翻译过裁决顺序，但 agent 直接调工具
// 时读的是工具描述，所以这里也要有一句。
//
// `model` 必须显式传：工具不传时落到 "2.0"（见 taskManager 的 `input.model ?? '2.0'`），
// 而底座默认按 2.5 写 —— 不传就是拿 2.5 模板去喂 2.0。

/** 单次生成、工作台与 IR 共用；model 枚举给出准确 ID，这里说明同名模型在百度的差异。 */
export const BAIDU_VIDEO_DIRECTIVE =
  '百度智能云 (baidu): use the exact bd- model ID; PUBLIC URLs only upstream, no portrait registration. ' +
  '"bd-seedance-2.0" / "bd-seedance-2.0-fast" / "bd-seedance-2.0-mini" / "bd-seedance-2.5" / "bd-seedance-2.5-flash" ' +
  'follow the matching Seedance tiers; 2.0 and 2.5 support 1080p on either wallet; only "bd-seedance-2.5" can draft. ' +
  '"bd-wan3.0-video" / "bd-wan3.0-video-prime" and "bd-happywan" / "bd-happywan-prime" follow wan3 and HappyWan respectively. ' +
  'The following take fixed seconds only, no video/audio references or multiShot: ' +
  '"bd-kling-4.0" (720p/1080p) and "bd-kling-4.0-flash" (720p only): 3–30s, text or first/first+last frames, no reference images. ' +
  '"bd-kling-3.0-turbo": text only, 3–15s, 720p/1080p, 16:9/9:16/1:1. ' +
  '海螺 "bd-minimax-h3" (4–15s, 768p/2k, ≤5 images) / "bd-minimax-h3-max" (5–15s, 480p/768p, ≤2 images): ' +
  'text, frames OR reference images, never mix frames and references. "bd-magi-2": text only, 4–30s, 1080p only.'

/** 单条生成和工作台共用的 2.6 规格说明。 */
export const SEEDANCE_26_DIRECTIVE =
  'Volcengine "2.6" (30 images/10 videos/10 audios) and "2.6-flash" (10/5/5) support 720p or 1080p, ' +
  '4–30s or -1, edit/extend and audio-only refs. Neither supports 480p or draft. ' +
  'Only standard 2.6 also offers 4K via manual workbench confirmation. Keep the requested alias when using sd25-pe. '

export const PROMPT_BASE_DIRECTIVE =
  'PROMPT BASE for Seedance ONLY — load exactly ONE, keyed by `model`: "2.6" / "2.6-flash" / "2.5" / "2.5-flash" / "bd-seedance-2.5" / ' +
  '"bd-seedance-2.5-flash" / "cn-seedance-2.5" / "dreamina-seedance-2-5" / ' +
  '"dreamina-seedance-2-5-flash" (also the default when the model is unknown) → skill `sd25-pe`; "2.0" / "2.0-fast" / ' +
  '"2.0-mini" / "bd-seedance-2.0*" / "cn-seedance-2.0*" / "dreamina-seedance-2-0*" → skill `sd2-pe` (the "bd-seedance-", "cn-" and "dreamina-" names are the ' +
  'same models on other channels — same base). Load it ONCE per task and reuse ' +
  'it across every card — re-reading it per shot is pure overhead. Never load both: they are ~40k characters ' +
  'combined and you can only follow one template anyway. The base owns the material reference syntax ' +
  '(@ImageN / @VideoN / @AudioN, a space on each side, sent verbatim — the @ stays; every attached material MUST be named this way), the shot-structure formula, and, on the 2.5 and 2.6 families, the edit / extend / keyframe / ' +
  'grid-storyboard templates (its references/*.md load on demand by task). The base is a KNOWLEDGE ' +
  'source, not a new workflow: its "output only the prompt / never call the generator" wording describes ' +
  'the vendor skill running standalone — here the finished prompt goes into this tool\'s `prompt` field ' +
  'and the entry flow (spec ask_user, name the mode, deliver, tiered QA) continues. Always pass `model` ' +
  'explicitly, preserving the requested alias (including 2.6 when using sd25-pe). An omitted `model` falls back to "2.0", which sends ' +
  'an sd25-pe prompt to the wrong generation. LAYOUT: write the prompt as continuous prose — no blank ' +
  'lines, no one-sentence-per-line; consecutive actions / plot / character / setting / inner-state join ' +
  'with 、，；。—— and a newline appears only between shots (镜头N) or template blocks; the base templates\' ' +
  'spacing is for human reading, not the submission format, and the prompt is sent exactly as you write ' +
  'it — the runtime does not reflow it, so every blank line or stray space reaches the model. Writing the ' +
  'prompt from memory instead is how you end up with one that argues with the attached materials.'

/**
 * 视频出片面用：素材逐份负责。
 *
 * 与图片侧同一条纪律，只是这边有三类素材。sd25-pe 的官方原文叫「素材逐份负责 +
 * 【未采用素材】」，sd2-pe 叫「素材职责优先级 + 收束权重（必须写出）」—— 两边都有，
 * 但**工具描述里一句没有**，而 agent 直接调工具时读的就是工具描述。
 *
 * 漏写职责的那份素材不会被忽略，模型会自己给它安排一个用途：最常见的是把氛围板
 * 里的人一起演进画面，或者拿风格参考的运镜去覆盖你写好的镜头。
 */
export const MATERIAL_ROLE_DIRECTIVE =
  'ORDER IS IDENTITY, AND EVERY MATERIAL NEEDS A ROLE: the Nth entry of each array is @ImageN / @VideoN / ' +
  '@AudioN in the prompt (a space on each side), and the app preserves that order exactly. Naming it is ' +
  'MANDATORY: a prompt that attaches materials and omits @ is rejected. @图片N / bare 图片N / <图片N> do ' +
  'not count. Give EVERY material you pass one explicit role line — a person gets bound ' +
  '(`将 @Image1 中的[2-3 个稳定静态特征] 定义为 <主体1>`), a mood board / style clip / voice sample gets ' +
  'told what it contributes and what it must NOT contribute. An unaccounted material gets a role invented ' +
  'for it, typically the people from a mood board walking into the shot. If you are not using one this ' +
  'turn, drop it from the array rather than passing it silently. Never write a raw asset:// id in the ' +
  'prompt body — bridge it through @ImageN / <主体N>.'

/**
 * 出图面用。图片这边**只有一个**底座，而且就是入口卡本身。
 *
 * 别照搬视频那套「按模型二选一」：sd2-pe / sd25-pe 写的是 Seedance 的素材职责与
 * 镜头运动，对静帧没有意义，载进来只是白烧一次文件读 + 把视频模板的措辞带进图片
 * 提示词。这里显式写一句「video-only」正是因为视频工具的描述刚把那两个名字变得
 * 很显眼，不挡一下会被顺手载错。
 *
 * 同样不点名 director-prompt-engineering：七字段骨架已经内联进 catimation-image，
 * 那个叶子给的就是同样七行加查库纪律。把它写进工具描述 = 每次出图多一个来回，
 * 而「出图慢」的头号成因恰恰是这类多余往返。够用就别读，是入口卡自己写明的纪律。
 */
export const IMAGE_PROMPT_BASE_DIRECTIVE =
  'PROMPT BASE (load before writing ANY image prompt): skill `catimation-image`. It is the single image ' +
  'entry and already carries the 7-field prompt skeleton inline (subject+action → character refs → scene ' +
  '→ camera → lighting → composition → style/mood; English, ≤120 words) together with the ' +
  'cinematography-KB lookup rule — one read, no second hop. Reach for `director-prompt-engineering` only ' +
  'when that inline skeleton is genuinely not enough; it costs an extra round trip and mostly restates ' +
  'the same seven fields. The Seedance bases (`sd2-pe` / `sd25-pe`) are VIDEO-ONLY — never load them for stills. ' +
  '百度智能云: image model "baidu" maps ONLY to "bd-seedream-5.5".'

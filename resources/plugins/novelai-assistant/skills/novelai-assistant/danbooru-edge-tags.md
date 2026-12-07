# Danbooru 边缘类目 tag 速查（药物 / 酒精 / 意识控制 / 人外 / 义体 / 遮挡）

> 本表全部经 `scripts/danbooru-lib.ps1` 双库核验（2026-12-06），数字是 Danbooru 帖子量。
> `tag-reference.md` 覆盖的是性/血腥主线；**这里补的是它没有的类目**——药物、医疗、酒精、
> 烟草、意识操控、人外魔物、身体改造、绷带伤口、审查遮挡、偷窥露出、体型差。
>
> 三级可信度（读表前先弄清，否则会误杀标签）：
> - **CONFIRMED** = 中文对照表 + 流量快照都有
> - **EXISTS** = 只有一边有。中文对照表是 5481 条人工精选子集，流量快照是 Top 50000 截断
> - **NOT INDEXED** ≠ 无效。**两个词库都有已知空洞**：`creampie` / `blowjob` / `topless`
>   在流量快照里完全不存在，但 `fellatio`(78693)、`vaginal`(230518)、`anal`(60446)、
>   `nude`(570972) 都在。所以查不到时先回 `tag-reference.md` 和 `prompt-templates.md` 复核，
>   不要直接从 prompt 里删词。
>
> 现场查询 / 核验：
> ```powershell
> # 触发本 skill 后先跑一次，解压 xlsx 建缓存（约 3 秒）
> powershell -NoProfile -ExecutionPolicy Bypass -File scripts/danbooru-lib.ps1 extract
> # 中文或英文关键词检索（自动回退流量快照）
> powershell -NoProfile -ExecutionPolicy Bypass -File scripts/danbooru-lib.ps1 lookup 注射 恶堕 触手
> # 批量核验拼写，逗号分隔
> powershell -NoProfile -ExecutionPolicy Bypass -File scripts/danbooru-lib.ps1 verify drugged,mind_break,creampie
> ```

---

## 1. 药物 / 医疗 / 针剂

词库确认存在，但**没有任何实测配方**——原 skill 的 NSFW 章节不涉及药物，所以这一段要自己搭 scene。

| 立意 | 标签 | 帖子量 | 备注 |
|---|---|---|---|
| 药物（泛指） | `drugs` | 1774 | 名词，配容器一起写更稳 |
| 被下药 / 神志不清 | `drugged` | 1082 | **在流量快照里，中文对照表没有**；别写成 `drug use`（不存在） |
| 药丸 | `pill` | 5034 | `pills` 未被索引 |
| 药剂 / 吃药 | `medicine` | 634 | |
| 注射器 | `syringe` | 11930 | 主用 |
| 手持注射器 | `holding_syringe` | 4949 | 强调动作，比裸 `syringe` 有效 |
| 注射 | `injection` | 455 | 低频，做点缀 |
| 针 | `needle` | 5098 | ⚠️ 中文对照是「缝衣针」，缝纫语境会跑偏；医疗向请用 `syringe` |
| 拿着缝衣针 | `holding_needle` | 2150 | 同上，缝纫语义 |
| 医院 | `hospital` | 1312 | |
| 病床 | `hospital_bed` | 2108 | 比 `hospital` 更高频，场景首选 |
| 发烧 | `fever` | 760 | |
| 眩晕 | `dizzy` | 386 | 药物过量状态的好替身 |
| 恶心 | `nausea` | 125 | 极低频 |
| 呕吐 | `vomit` | 635 | |
| 毒 / 下毒 | `poison` | 798 | `poisonous` / `antidote` 未被索引 |
| 输液架类 | `iv_drip` / `iv drip` | — | **两库都没有**，别写 |

**写法建议**：`drugged` 是状态词，`holding_syringe` + `hospital_bed` 是实体词，模型对实体词更听话。
组合控制在 2-3 个（沿用 §3.7 规范），例如 `drugged, hazy eyes, holding_syringe, hospital_bed`。

## 2. 酒精 / 烂醉

| 立意 | 标签 | 帖子量 |
|---|---|---|
| 酒 | `alcohol` | 42062 |
| 喝醉的 | `drunk` | 17005 |
| 喝 / 饮酒动作 | `drinking` | 22200 |
| 啤酒 | `beer` | 10538 |
| 听装啤酒 | `beer_can` | 中文对照有 |
| 啤酒杯 | `beer_mug` | 中文对照有 |
| 葡萄酒 | `wine` | 10276 |
| 红酒杯 | `wine_glass` | 中文对照有 |
| 清酒 | `sake` | 8244 |
| 酒瓶 | `sake_bottle` / `wine_bottle` | 中文对照有 |
| 鸡尾酒 | `cocktail` | 中文对照有 |
| 拿着瓶子 | `holding_bottle` | 中文对照有 |
| 酒瓶（泛） | `bottle` | 中文对照有 |

⚠️ `cocktail` 同时命中 `cocktail_dress`（鸡尾酒裙）和 `cocktail_glass`，单独写 `cocktail` 有歧义，
要酒就写 `cocktail glass` + `drinking`，要裙子写全称。
`alcohol_bottle` / `beer_bottle` / `as_a_result_of_drinking` 均未被索引。

## 3. 烟草

| 立意 | 标签 | 帖子量 |
|---|---|---|
| 香烟 | `cigarette` | 40274 |
| 吸烟 | `smoking` | 27821 |
| 烟雾 | `smoke` | 48885 |
| 手叼香烟 | `holding_cigarette` | 13639 |
| 雪茄 | `cigar` | 4519 |
| 打火机 | `lighter` | 2378 |
| 烟灰缸 | `ashtray` | 1219 |
| 烟头 | `cigarette_butt` | 391 |
| 水烟 | `hookah` | 287 |
| 烟草 | `tobacco` | 187 |

⚠️ 拼写陷阱：`smokestack` 是烟囱、`smoking_gun` 是枪口冒烟，都不是吸烟。想要烟斗用 `holding_pipe`
（中文对照有），但 `pipe` 单写会被理解成管子/管道。`vape` / `电子烟` / `tobacco pipe` 未被索引。

## 4. 意识控制 / 堕落 / 失神

这是原 skill §3.7 只给了 `mind control` / `hypnosis` 两个词、实际词库丰富得多的区域。

| 立意 | 标签 | 帖子量 | 备注 |
|---|---|---|---|
| 洗脑 | `mind_control` | 11131 | **下划线**，不是 `mind control` |
| 催眠 | `hypnosis` | 7827 | |
| 恶堕 / 婊子化 | `corruption` | 6278 | 堕落弧线的核心词 |
| 精神崩坏 | `mind_break` | 501 | 低频但真实存在，`brainwash` 不存在 |
| 调教 | `training` | 722 | 中文对照表没有，流量快照有 |
| 病娇 | `yandere` | 8017 | |
| 奴隶 | `slave` | 4795 | `enslaved` / `slaveworks` 未被索引 |
| 娼妓 | `prostitution` | 3271 | |
| 失神 | `unconscious` | 2842 | 药物 / 窒息 / 高潮后都可用 |
| 阿嘿颜 | `ahegao` | 23018 | |
| 无神双眼 | `blank_eyes` | 14245 | 催眠 / 药物最佳配角 |
| 翻白眼 | `rolling_eyes` | 16121 | |
| 喘粗气 | `heavy_breathing` | 43118 | |
| 出汗 | `sweat` | 617979 | `sweating` 未被索引，用 `sweat` |
| 脸红 | `blush` | 3395246 | 全库最高频之一 |
| 身体泛红 | `body_blush` | 7412 | |
| 耳红 | `ear_blush` | 14795 | |
| 整张脸泛红 | `full-face_blush` | 26660 | `flushed` 未被索引，用这个 |
| 编号纹身 | `number_tattoo` | 9638 | 物化 / 奴隶编号的现成符号 |
| 编号（泛） | `numbered` | 5202 | 不想指定纹身位置时用这个 |
| 条形码纹身 | `barcode_tattoo` | 3519 | 同上，赛博向 |

⚠️ `master` / `dutch_wife` / `hypnotic_marks` / `brainwash` 两库都没有。支配关系请按 §3.7 用场面词写：
`size difference, pinned, grabbing another's hair, collar, leash`，而不是找一个不存在的 `domination`。
`leash` 中文对照是「皮带」，单独写有歧义，配 `collar`（227049）一起用。
## 5. 人外 / 触手 / 魔物化

| 立意 | 标签 | 帖子量 |
|---|---|---|
| 触手 | `tentacles` | 48265 |
| 触手头发 | `tentacle_hair` | 36338 |
| 触手奸 | `tentacle_sex` | 10505 |
| 触手吸盘 | `suction_cups` | 6519 |
| 触手伸进衣服里 | `tentacles_under_clothes` | 1723 |
| 非强行的触手 | `consensual_tentacles` | 1606 |
| 人外娘 | `monster_girl` | 68828 |
| 亚人 | `monster_boy` | 中文对照有 |
| 魔物化 | `monsterification` | 4061 |
| 怪物 | `monster` | 中文对照有 |
| 恶魔 | `demon` | 中文对照有 |
| 恶魔角 / 尾 / 翼 | `demon_horns` / `demon_tail` / `demon_wings` | 中文对照有 |
| 哥布林 | `goblin` | 中文对照有 |
| 半兽人 | `orc` | 中文对照有 |
| 吸血鬼 | `vampire` | 中文对照有 |
| 僵尸 | `zombie` | 中文对照有 |
| 木乃伊 | `mummy` | 中文对照有 |
| 猫娘 / 犬娘 / 兔娘 / 龙娘 | `cat_girl` / `dog_girl` / `bunny_girl` / `dragon_girl` | 中文对照有 |
| 精灵 | `elf` | 中文对照有 |
| 尾巴 / 翅膀 | `tail` / `wings` | 中文对照有 |

⚠️ `horned` / `undead` / `ghoul` 未被索引，恶魔属性请用 `demon_horns` 这类全称。
`interspecies`（异种）中文对照有，但本表**不建议用于兽交立意**，见第 10 节。
触手 + 意识控制的组合是本类目最好用的非露骨张力配方：`tentacles, tentacles_under_clothes,
blank_eyes, heavy_breathing, sweat` —— 有压迫感但不依赖 explicit 动作词，过审风险低得多。

## 6. 身体改造 / 义体 / 伤口

| 立意 | 标签 | 帖子量 |
|---|---|---|
| 赛博人类 | `cyborg` | 中文对照有 |
| 机械臂 / 义足 / 露出机损 | `mechanical_arms` / `mechanical_legs` / `mechanical_parts` | 中文对照有 |
| 假肢 | `prosthesis` | 中文对照有 |
| 肢体残缺 | `amputee` | 中文对照有 |
| 穿洞 | `piercing` | 中文对照有 |
| 纹身 | `tattoo` | 167793 |
| 纹身部位 | `arm_tattoo` / `chest_tattoo` / `breast_tattoo` / `back_tattoo` / `stomach_tattoo` / `leg_tattoo` / `facial_tattoo` | 30900 / 14997 / 6568 / 4693 / 7793 / 11738 / 18062 |
| 绷带 | `bandages` | 108524 |
| 缠绷带的手臂 / 腿 / 头 | `bandaged_arm` / `bandaged_leg` / `bandaged_head` | 36737 / 17601 / 6169 |
| 单眼缠绷带 | `bandage_over_one_eye` | 6706 |
| 脸贴绷带 | `bandage_on_face` | 3950 |
| 裸体裹绷带 | `naked_bandage` | 3130 | ryona / 战后氛围首选 |
| 绷带裹胸 | `budget_sarashi` | 2480 | |
| 包扎（石膏类） | `cast` | 972 | |
| 缠着绷带的手 | `bandaged_hands` | 中文对照有 |
| 淤青 | `bruise` | 10649 | |
| 伤痕 | `scar` | 中文对照有 |
| 有伤的 | `injury` | 中文对照有 |
| 医生 | `doctor` | 中文对照有 |

⚠️ `bandage` / `bandaged`（单数、形容词形）未被索引，请用 `bandages` 或 `bandaged_arm` 这类复合形。
`prosthesis` 与 `mechanical_parts` 语义重叠，二选一，别堆。

## 7. 遮挡 / 审查家族（NSFW 必查）

原 skill 只提醒「NSFW 的 UC 不要加 `censored`」。词库这里有一整套遮挡手段，
**SFW 想打码时用得上，NSFW 则是负面清单**——写进去就等于自废。

| 立意 | 标签 | 帖子量 | NSFW 时 |
|---|---|---|---|
| 打码的 | `censored` | 533866 | ✗ 会打码 |
| 黑条打码 | `bar_censor` | 183122 | ✗ |
| 马赛克 | `mosaic_censoring` | 237876 | ✗ |
| 头发遮三点 | `hair_censor` | 11193 | ✗ |
| 三点贴纸 | `maebari` | 9769 | ✗ |
| 模糊打码 | `blur_censor` | 4325 | ✗ |
| 蒸汽 / 雾气马赛克 | `steam_censor` | 3515 | ✗ 但浴室场景可当氛围 |
| 尾巴遮三点 | `tail_censor` | 2494 | ✗ |
| 圣光 | `light_censor` | 2059 | ✗ |
| 用人脸打码 | `character_censor` | 1816 | ✗ |
| 眼部打码 | `identity_censor` | 中文对照有 | ✗ |
| 巧妙遮挡 | `convenient_censoring` | 45341 | △ 构图技巧词，非真打码 |
| 敷衍打码 | `pointless_censoring` | 15664 | △ 同上 |
| 乳贴 | `pasties` | 28532 | ✓ 这是服装，不是审查 |
| 激凸 / 隐约可见乳头 | `covered_nipples` | 177889 | ✓ 暗示向利器 |
| 无修正 | `uncensored` | 159069 | ✓ NSFW 该加这个 |

韩网统计（`SKILL.md` §1.8 附近）里 `uncensored` 在 NSFW 语料占 19.7%，是正面词位。
`pasties` / `covered_nipples` / `convenient_censoring` 属于「不露但更有张力」，
和 §3.7 的 questionable 档位天然搭配。

## 8. 偷窥 / 露出 / 公共场所

| 立意 | 标签 | 帖子量 | 备注 |
|---|---|---|---|
| 偷窥癖 | `voyeurism` | 2387 | **不是 `voyeur`**（未索引） |
| 偷窥姿态 | `peeking_out` | 7311 | 比 `peeking` 更具象 |
| 偷看 | `peeking` | 4014 | |
| 偷窥（强调视角） | `peeping` | 中文对照有 | 不在流量快照 |
| 露出 | `exhibitionism` | 8657 | |
| 走光 / 掀裙 | `flashing` | 6443 | |
| 从下往上瞥 | `upskirt` | 35624 | |
| 胸部走光 | `downblouse` | 8850 | |
| 野外露出 | `public_nudity` | 4603 | |
| 公用 / 肉便器 | `public_use` | 1357 | |
| 公开场所性交 | `public` | 中文对照有 | ⚠️ `public` 不在流量快照，`public_sex` 也不存在；用 `public_nudity` 或 `exhibitionism` |
| 浴室 | `bathroom` | 中文对照有 | |
| 淋浴 | `showering` | 中文对照有 | |

`flashing` 有「闪烁」歧义，配 `upskirt` / `exhibitionism` 一起写才锁定露出义。

## 9. 体型 / 体格差 / 尺度对比

| 立意 | 标签 | 帖子量 |
|---|---|---|
| 体格差 | `size_difference` | 25724 |
| 巨大少女 | `giantess` | 10037 |
| 迷你女孩 | `minigirl` | 28553 |
| 娇小 | `petite` | 23156 |
| 肥胖 / 大号美女 | `fat` | 15624 |
| 肉腿 | `thick_thighs` | 123299 |
| 腹部 | `belly` | 19160 |
| 肚脐 | `navel` | 1335588 |
| 腋下 | `armpits` | 278731 |
| 悬吊 | `suspension` | 4498 |
| 无脸男性 | `faceless_male` | 40014 |

⚠️ `tall` / `huge` / `giant_man` 未被索引。男主偏高别写 `tall`，用 `size_difference`。
`minigirl` 是韩网实测的极端透视手法（体内 / 手中小人，7.2%），**不是年龄词**，
和 `giantess` 是同一套尺度工具；用在人身上的「变小」立意可以，往未成年方向靠的不做。

## 10. 拼写陷阱（写错就静默失效）

| 你以为 | 词库实际 | 结论 |
|---|---|---|
| `foot_job` | `footjob` | 9639，无空格 |
| `two-footed_foot job` | `two-footed_footjob` | 6181 |
| `thigh_highs` | `thighhighs` | 1314206 |
| `voyeur` | `voyeurism` | 2387 |
| `mind control` | `mind_control` | 11131 |
| `flushed` | `full-face_blush` / `body_blush` | 前者未索引 |
| `sweating` | `sweat` | 617979 |
| `gore` | `guro` | 5692（原 skill 已强调，此处复核） |
| `trap` | `trap` | 64982，存在；但 `crossdressing` 44690 更稳，`reverse_trap` 7447 是男装 |
| `gender_bending` | `genderswap` / `genderswap_(mtf)` / `genderswap_(ftm)` | 53417 / 中文对照有 |
| `strap_on` | `strap-on` | 3024，**连字符** |
| `internal_cum` / `creampied` | 都不存在 | 用 `creampie`（见下） |
| `semen` | 不存在 | 用 `cum` 284221 |
| `onahole` | 未在流量快照 | 中文对照表也无，慎用 |
| `after_rape` | 存在 | 2150 |

**词库空洞（查不到 ≠ 无效，务必保留）**：`creampie`、`blowjob`、`topless`。
这三个在流量快照里完全缺席，但都是 Danbooru 顶级标签，
且 `tag-reference.md` 已把它们写进主线配方。不要因为 `verify` 报 NOT INDEXED 就删。

## 11. 不做的项目

以下标签在词库里确实存在（`loli` 174874、`shota` 24873、`oppai_loli`、`bestiality` 10109），
但本 skill **不组装、不扩写、不提供配方**：

- 任何未成年指向（`loli` / `shota` / `petite` 往低龄方向的组合）
- 兽交 / 异种奸（`bestiality` / `interspecies`）

理由不只是平台条款和出图通道禁令——原 skill 的全部 NSFW 模板本身就一律锚定
`adult woman, late twenties` / `two adult women` / `three adults`。沿用这个锚：
**主体永远带 `adult`，体型词只用于成年人之间的尺度差**。

## 12. 组合公式（把上面的词接进原 skill 的五层）

`tag-reference.md` 的场景模板是 `rating:` + 人数 + 场景 + 2-3 动作词。边缘类目按同样纪律：

```
rating:{档位}, {adult 主体锚}, {场景},
{1 个实体道具词}, {1 个身体状态词}, {1 个眼神/呼吸词},
{画风串}
```

- 实体道具词优先（`holding_syringe` / `beer_mug` / `bandages` / `tentacles`）——模型最容易执行
- 身体状态词做第二层（`drugged` / `drunk` / `unconscious` / `heavy_breathing` / `sweat`）
- 眼神词收尾（`blank_eyes` / `rolling_eyes` / `full-face_blush` / `ear_blush`）
- **一段里边缘类目只取 1 类**，药物 + 触手 + 血腥同时上会互相稀释（同 §3.7「别堆太多」）

例（药物失神，questionable 档，不写 explicit 动作）：
```
rating:questionable, adult woman, late twenties, hospital_bed, indoors, cold overhead light,
holding_syringe, drugged, blank_eyes, heavy_breathing, sweat, thin wrapper
```
例（恶堕 / 编号，explicit 档但无动作词，靠符号承压）：
```
rating:explicit, adult woman, late twenties, collar, number_tattoo, corruption,
blank_eyes, tears, bruise, dim room, single spotlight
```
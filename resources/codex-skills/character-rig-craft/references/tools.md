# 四个脚本怎么用

目录：先看哪个 · bl_scan.py 找出该看哪里 · bl_check.py 把一处看清楚 · 怎样指定姿势 · 开关与状态 · audit.py 自查账本 · 其它软件里

四个脚本都在 `scripts/` 下。两个 `bl_` 开头的在 Blender 后台运行，只读工程、不保存。`blender` 不在 PATH 上时换成可执行文件的完整路径；脚本和输出目录都写绝对路径。

下文用 `SCAN` 代表 `blender -b <工程.blend> -P <技能目录>/scripts/bl_scan.py --`，`BL` 代表 `blender -b <工程.blend> -P <技能目录>/scripts/bl_check.py --`。

## 先看哪个

| 想回答的问题 | 用 |
|---|---|
| 不知道问题在哪，想让它告诉我去看哪里 | `SCAN scan` |
| 目标以外有没有被改坏 | `SCAN dump` 旧版，`SCAN diff` 新版 |
| 没有旧版；左右两侧哪里不一样 | `SCAN mirror` |
| 权重有没有多刷、漏刷；和工程里的参考网格差在哪 | `SCAN islands` |
| 缝里透不透光 | `SCAN holes` |
| 动画哪里僵、拖、顿、抽 | `SCAN motion` |
| 工程现在开着哪些层 | `BL list` |
| 用户说的角度是哪一帧 | `BL angles` |
| 这片形状是哪一层、哪根骨给的 | `BL layers`，`BL weights` |
| 必测姿势都摆过没有 | 任何取样命令加 `--preset shoulder:…` 或 `--preset hip:…` |
| 姿势本身像不像人：段长比例、膝踝间距、锁骨跟了多少 | `BL posture` |
| 换一种旋转写法，修正还在不在 | `BL modes` |
| 折根是线还是空腔 | `BL fold` |
| 哪一段变瘦、压扁 | `BL ring` |
| 出图给自己看 | `BL shots` |
| 诉求、担心、看图记录、每轮读数 | `audit.py` |
| 以前有没有出过、该问自己什么 | `kb.py` |

顺序通常是：`list` 看状态 → `shots` 出整块图冷读 → `mirror`、`scan` 找清单外的地方 → 逐处看图 → `fold`、`ring`、`layers`、`weights` 定位 → 改 → `diff`、`scan --against` 查有没有弄坏别处。

## bl_scan.py 找出该看哪里

```
SCAN scan --action <动作名> --frames 1:180:2 --skip "toe|finger|eye" --shots 12 --out <目录>
SCAN scan --cone "upperarm_l:30,60,90:12" --only "arm|shoulder|scap|clav" --shots 8 --out <目录>
SCAN scan --preset shoulder:upperarm_l --only "spine|scap|clav|arm" --shots 8 --out <目录>
SCAN scan --preset hip:thigh_l,calf_l --skip "toe|finger" --shots 8 --out <目录>
SCAN dump --action <动作名> --out <旧版目录>                                  # 对旧版工程跑
SCAN diff --action <动作名> --against <旧版目录>/dump.npz --intend "calf|knee" --out <目录>   # 对新版工程跑
SCAN scan --action <动作名> --against <旧版目录>/dump.npz --out <目录>        # 只列比旧版更糟的
SCAN mirror --only "calf|knee|shin|arm|elbow|hand|foot" --shots 6 --out <目录>
SCAN islands --only "calf|shin|arm|elbow" --ref-mesh "参考笼" --out <目录>
SCAN holes --sweep calf_l:x:110:150:20 --focus-bone calf_l --size 0.26 --around-views 90:0,270:0 --out <目录>
SCAN motion --action <动作名> --out <目录>
SCAN motion --action <动作名> --against <旧版目录>/motion.json --out <目录>
```

- `scan`：扫整张皮肤和整批姿势，把反常的地方聚成块、排好序。七种信号：
  - **变薄、变厚**：皮肤到静息时正对面那处皮肤的距离。变薄可能是塌陷、压扁、拧细；变厚可能是充气，也可能是正常的肌肉隆起。
  - **整段**：以一截肢体为单位，体积比静息少了或多了多少。一侧挤扁、另一侧鼓出会互相抵消，整圈变细、错切成软管、发肿才报。查"瘪了""肿了"先看它。紧挨着弯折关节的 75 毫米不报，那里弯起来体积本来就会变，用 `ring`、`fold` 看。
  - **尖坑**：一个点相对四周单独凸出或凹进。
  - **拉伸**：边长是静息的几倍，皮肤被扯开。
  - **突跳**：相邻几个样之间形状忽快忽慢。只在步长 1 到 2 的帧、或不超过 5 度的扫掠里算。
  - **牵连**：只转指定的骨时，远处不该动的皮肤动了。用 `--sweep`、`--cone`、`--combo` 时才有。

  `--shots N` 给前 N 处各出三格图：正对、斜视带线框、静息同一处。清单里每处都写着静息时皮肤朝哪边、离地多高，用来核对它是不是你要找的那一处。结果写进 `spots.json`，每处有两个空字段 `seen` 和 `verdict`，看过图以后填上看到了什么、是缺陷还是正常。`--signals` 只查其中几种，`--threshold 变薄=0.2` 改阈值。
- `diff`：同一批姿势逐点比新旧两版。`--intend` 写这一轮打算改的区域（主导骨名的正则），其余算计划外，每一处都要解释。两次的取样选项必须一样，点数点序也要一样。
- `mirror`：左右两侧互为参照。先列出只有一侧才有的骨、顶点组、形态键、修改器和开关，再比静息形和权重，最后把两侧摆成互为镜像的姿势逐点比。不给姿势就用一套标准动作（大腿、小腿、脚、上臂、前臂、手各绕三个轴来回转），也可以配 `--action`、`--cone` 等。每处报出相差多少，以及这一截两侧的体积各比静息多了还是少了，好判断是哪一侧不对。身体中线附近的点偶尔会配错，那里的权重差不算数。两侧坏得一样时它什么都不会报。
- `islands`：静态查权重。同一根骨的权重本该连成一片，离开主片单独存在的几十个点，多半是刷错或漏清的。辅助骨多的工程会列出不少正常的，先看排在前面、离骨头远的主骨。`--ref-mesh` 和工程里留着的参考网格逐点比，直接看出多了哪一圈。`scan` 开头也会顺带报前几处。
- `holes`：围着关节一格一格换机位，找四周封闭的透光孔。从画面边上敞进来的缝不算，那种用 `fold`。
- `motion`：把动画变成曲线。报出每次落脚的滑移、每次摆动的中段最低离地、骨盆的谷和落脚次数、步与步的差异、同起同停、定住不动、皮肤相对骨骼的突变、关节顿点，画成 `motion.png`。原地循环会自动扣掉地速。骨名认不出时用 `--parts 骨盆=…,左脚=…` 指定。

出图默认会带到周围的部位。`--only` 只管挑哪些点；想让画面里只剩某几段肢体，用 `--show "calf|knee|shin|thigh"`。裁出来的锯齿边和缺口是裁剪造成的，不是缺陷。

**扫描不敏感的**：局部平缓的塌陷、轮廓变直、整段错位、折痕位置不对、像不像；左右不对称要用 `mirror`。没列出来不等于没问题，这些靠冷读和剪影。列出来的也不等于有错，正常的折痕一样会进清单。

`holes` 比较慢，膝窝、肘窝先跑 `fold`，剖面里没有空腔再用它找侧面的孔。

大动作先用 `--frames` 隔帧取样，再对可疑的区段逐帧。几个部位可以分几个进程同时跑，每个一分钟左右。

## bl_check.py 把一处看清楚

骨名以膝为例：

```
BL list --match "calf|thigh" --text "先读我|说明"
BL angles --action <动作名> --bone-a thigh_l --bone-b calf_l --min-deg 120 --at-deg 90,130 --out <目录>
BL layers  --action <动作名> --frames <帧> --bone calf_l --out <目录>
BL weights --action <动作名> --frames <帧> --bone calf_l --radius-mm 90 --expect "thigh|calf|knee" --out <目录>
BL shots --action <动作名> --frames <帧,帧> --focus-bone calf_l --size 0.5 --angle-bones thigh_l,calf_l --views hinge,back,back_left,low_back --modes clay,cage,zebra,silhouette --hide-vgroup "_r$" --out <目录>
BL fold  --action <动作名> --frames <帧,帧,帧> --bone-a thigh_l --bone-b calf_l --offsets-mm -30,-15,0,15,30 --out <目录>
BL ring  --action <动作名> --frames <帧范围> --bone calf_l --at-mm 60,120,200 --base-frame <伸直帧> --angle-with thigh_l --out <目录>
BL posture --preset hip:thigh_l,calf_l --chain thigh_l,calf_l,foot_l --out <目录>
BL posture --sweep upperarm_l:z:0:150:30 --chain upperarm_l,lowerarm_l,hand_l --watch clavicle_l,scapula_l --out <目录>
BL modes --sweep upperarm_l:z:60:120:30 --out <目录>
```

- `list`：骨架和它的数值开关、每个修改器的视口与渲染开关、形态键（非零的、由姿势驱动的、只有一侧才有的）、动作、匹配骨的长度与父子关系、工程内嵌的文本块。**先看这里再做别的**：工程存盘时未必是"全部修形层都开"的状态，细分、接触层常常关着；内嵌文本块里常有制作说明，当资料读。
- `angles`：逐帧量两根骨的夹角。用户说"屈到 130 度以后"，用它把角度换成帧号。`--frames` 一律是帧号，不是角度。
- `layers`：分层开关。逐个关掉修改器、数值开关和正在起作用的形态键，报出焦点骨附近的顶点各动了多少。位移最大的不一定是毛病的来源，关掉以后缺陷消失的才是。基础权重、骨约束和辅助骨驱动不在表里，要靠 `weights` 或另一侧对照。
- `weights`：焦点骨附近的权重表，线性蒙皮的位移按骨分解，并列出近端骨越过关节以后还剩多少权重。近端骨自己没动，"带动"是 0，却会把远端的皮肤拽住，只看带动量会漏掉它。`--expect` 的名单别把近端骨一并放过。表里还并报出实际的形与纯线性蒙皮相差多少。体积塌陷、权重泄漏先看它。
- `shots`：多视角、多着色的联络图。`clay` 灰模加凹凸强调，`wire` 线框，`cage` 原笼线框，`zebra` 反射条纹，`silhouette` 黑白剪影。给了 `--angle-bones` 以后，标注里带关节角，并多出 `hinge`、`hinge_rev` 两个沿关节轴看过去的视角，配 `silhouette` 就是透光检查。`--show "calf|knee|shin|thigh"` 只留这些变形骨主导的皮肤，没点名的一律不出现；`--hide-vgroup` 反过来，藏掉挡住视线的肢体。`--grid` 只在同一帧、同一着色内拼格，不同的帧各出一张。每格标注末尾写着 `CAGE` 或 `SUBDIV`，说明这张图是哪一级。
- `fold`：在关节弯折平面内做纵剖面，`--offsets-mm` 沿关节轴排开，要从内侧一直排到外侧。灰色实体，蓝色是两层表面压叠，红色封闭空腔，橙色窄口空腔，黄色是宽度不到 `--gap-mm` 的敞口窄缝。红和橙在折根就是水滴缝；又长又近乎等宽的一条黄色是留缝，这种缝不封口，空腔读数是 0，只看数字会漏掉。蓝色在折痕里是应有的贴合。图上右边朝近端骨的头端，上边是伸侧，绿十字是关节中心。深屈时用 `--window-mm`、`--shift-u-mm`、`--shift-v-mm` 调取景窗。
- `ring`：沿骨轴取垂直截面，逐帧给出面积和两个方向的宽度相对基准帧的百分比，并把轮廓叠画成一张图。用来查"先变瘦再突然饱满"、压扁和干瘪。"中心偏移"是整段肉相对骨轴挪了多少，正常屈曲也会有一些，要跟另一侧或归零后的读数比。肢体常被拆成主骨加几段分转骨，先看 `list` 给的骨长再选骨和站位。量肢体根部以前先叠几档自转：只转摆动、不带自转，根部自己就会变细，那是姿势不自然。站位贴近躯干，或者关节弯起来以后离关节只有几厘米，截面会并进相邻的肢体，那几帧脚本会标成无效。基准帧自己并进了躯干时，整个站位都不能用，换个离关节远一点的 `--at-mm`。
- `posture`：只看骨头，不看皮肤。`--chain` 给一条肢体的骨，读静息段长和比例、各关节夹角、左右两侧的间距；`--watch` 给旁边该跟着动的骨，读它们转了多少度。姿势本身不像人的时候，修皮肤没有用。
- `modes`：同一个旋转按四元数写一遍、按欧拉写一遍，比皮肤差多少。有的绑定用驱动直接读旋转通道，换了旋转模式修正就不再跟随，工程也不报错。读数不为 0，说明只有按骨原来的模式摆姿才算数。

## 怎样指定姿势

两个 `bl_` 脚本通用，一次选一种：

- `--action <动作名> --frames 90,130` 或 `1:130:5`：取动作里的帧。
- `--pose <文件>`：摆姿 JSON，`{"骨名": [rx, ry, rz]}`，局部 XYZ 欧拉角，单位度。文件里的骨会盖过动作。
- `--sweep 骨名:轴:起:止:步`：把一根骨绕局部轴扫一遍，例如 `calf_l:x:0:160:10`。动作没有覆盖到的角度用它补，结果里的"帧"是扫过的角度，开头会打印它对应的实际夹角，跟用户说话用后者。
- `--preset shoulder:上臂骨` 或 `--preset hip:大腿骨,小腿骨`：必测姿势组，**肩和髋先跑这个**。按解剖方向摆，和骨的局部轴怎么定无关。肩 11 个方向，髋腿 10 个姿势（端坐、深蹲、M 字蹲、盘坐、斜前抬、后伸屈膝、内收过中线等），每个叠三种自转。角色不是面朝 -Y 时加 `--facing`。摆出来的是基本姿势，某个姿势看着不像真人，先看是不是自转不对。
- `--cone "骨名:锥角[,锥角]:每圈步数[:自转,…]"`：绕圈，肩和髋的标准检查。`upperarm_l:30,60,90:12:-40,0,40` 是三个锥角各转一圈、每圈 12 步、叠三种自转。
- `--combo "骨:轴:起:止:步;骨:轴:起:止:步"`：几段扫掠的全组合。固定髋只弯膝、抬腿同时屈膝都用它。
- `--around "骨,骨:4,10"`：在当前姿势上把这些骨的每个局部轴各加减几度。查修正是不是只在标定那一帧成立。

`--preset` 和后三种会生成一批合成姿势，输出里的"帧"是样号，对照表写在输出目录的 `samples.json`。以 `-` 开头的负数值照常写，不用转义。

## 开关与状态

- `--mod-on` / `--mod-off`：取形前在内存里开、关指定的修改器（名字或正则）。原笼和细分两级都要看，就各跑一遍。`bl_check.py` 的 `--cage` 强制关细分；`bl_scan.py` 一律按原笼取形。
- `--drop-weight "骨名正则@参照骨:起mm[:止mm]"`：在内存里拿掉一些骨的权重，空出来的按比例还给同一点上的其余骨。`thigh_twist@calf_l:15` 就是拿掉大腿分转骨在膝下 15 毫米以外的权重。怀疑是哪根骨带走的，拿掉再出一次图和 `ring`。起点取得离关节太远，会自己造出一圈假凹口。
- `--set 名=值`：在内存里改骨架上的数值开关，可重复给。和 `layers` 配合做关断实验。

每次运行开头会打印取形状态。要留意三件事：细分关着时出的是原笼级；依赖插件或启动脚本的层在后台可能不工作，打开以后位移是 0，这时要如实说明没能复现用户在界面里看到的那一套，并问清他看的是哪种模式；出现"脚本驱动被拦"的警告时，取到的形不可信。

自己另写脚本时注意三点：摆姿要按骨原来的旋转模式写，改成欧拉可能让驱动失效，先用 `modes` 查一遍；网格物体可能带缩放，按局部坐标量出来的毫米数是错的，要先乘世界矩阵；没给 `--out` 时，两个 `bl_` 脚本把结果放在系统临时目录，自己的脚本也不要往工程目录里写。

要做脚本没有的实验，先写一个只改内存的小脚本，连着跑：`blender -b <工程.blend> -P <实验.py> -P bl_check.py -- …`。

在 Windows PowerShell 里直接调用，中文参数和输出容易乱码，退出码也不准。用这个写法，几个可以并行：

```powershell
$p = Start-Process <blender.exe> -ArgumentList "-b `"<工程.blend>`" -t 4 -P `"<脚本.py>`" -- scan … --out `"<目录>`"" -RedirectStandardOutput <日志> -RedirectStandardError <错误日志> -PassThru -WindowStyle Hidden
$p | Wait-Process -Timeout 110
Get-Content <日志>,<错误日志> -Encoding utf8 | Where-Object { $_ -notmatch '^(Fra|Saved)' }
```

脚本输出的数字只用来定位。图出来以后照 `visual-inspection.md` 逐张看。

## audit.py 自查账本

只用标准库，普通 Python 运行。它把诉求、担心、看过的图和每轮读数落到一个 JSON 文件里，任务拖长、上下文压缩以后还在。账本放临时目录或验证目录，不进交付包，不写账号、路径和对话原话。

```
python scripts/audit.py --book <账本.json> start "本轮目标"
… add ask    "屈膝 130 度以后膝窝有水滴缝" --at "帧 60 后斜"      # 用户的每一条诉求
… add keep   "腿肚向两侧摊开的宽度"        --at "帧 72 正面"      # 不能弄坏的
… add todo   "压平起伏以后看摆动脚有没有拖地"                     # 自己说过要查的，随手记
… add doubt  "折痕末端有一点内凹"          --at "帧 177 后斜"     # 自己觉得不对的
… add metric "贴合带宽" --opposite "腿根厚度占静息的百分比" --base 静息 --bad-sample-ok
… seen  --frames 40,60,72 --views back,low_back --note "膝窝外侧仍有约 3 mm 圆底"
… round "加宽膝窝辅助骨" --reading 9.3 --broke "腿肚变平"         # 每改一轮记一次
… close A1 --status solved --at "帧 60 后斜" --found "折根闭合成线"
… lint 草稿.md          # 只扫措辞
… gate --draft 草稿.md  # 交付门槛，有条目没答案就以 1 退出
```

- 独立复审的结果也用 `seen` 记，备注以"复审："开头；改过东西而没有这条记录，门槛会提醒。
- `--reading` 填用户点名的那个毛病的读数，不填自己另立的指标。连续四次几乎没动，或者两次修一处坏一处，它会提醒停下来，并列出停下以后先做什么。
- 状态有六种：`solved` 已解决，`smaller` 缩小但仍可见，`open` 未解决，`unchecked` 未验证，`ok` 查过没有问题，`user` 交给用户定。`solved`、`smaller`、`ok` 必须写出帧、视角和看到了什么。
- `lint` 会挑出十类说法：轻描淡写、拿自己比自己、单向判据、只报降幅、全称断言、疑点甩给用户、还没查的事、只跟开启时比、空话，以及说完成又留疑点。命中不等于写错，把反问的答案写进去就行。
- 门槛过了，只说明每条都有答案，不说明形对了。

## 其它软件里

Maya 或引擎里没有这两个 `bl_` 脚本。同样的扫描、截面、剖面、曲线要用那边的工具做出来，问的问题和看法不变。`audit.py` 和 `kb.py` 不依赖 Blender，照常用。

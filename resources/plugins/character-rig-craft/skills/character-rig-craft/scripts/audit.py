#!/usr/bin/env python3
"""自查账本：把诉求、担心、看过的图和每轮读数落到文件里，交付前逐条结账。

它不判断形体对不对，只管三件事：
  1. 上下文压缩或任务拖长以后，用户的诉求和自己写过的"还要检查"不丢；
  2. 连续几轮没有进展，或者修一处坏一处，及时提醒停下来；
  3. 交付前指出哪些条目没有答案，哪些措辞是在替自己开脱。

只用标准库。账本默认是当前目录的 rig_audit.json，用 --book 指定别处；放在临时或验证目录，
不要放进交付包。只写形体与技术内容，不写账号、路径、对话原话。

    python audit.py start "膝窝水滴缝和腿根变瘪"
    python audit.py add ask   "屈膝 130 度以后膝窝有水滴缝" --at "帧 60，后斜"
    python audit.py add keep  "腿肚向两侧摊开的宽度，上一版被认可" --at "帧 72 正面"
    python audit.py add todo  "压平骨盆起伏以后看摆动脚有没有拖地"
    python audit.py add doubt "后斜面折痕末端有一点内凹" --at "帧 177 后斜"
    python audit.py add metric "贴合带宽" --opposite "腿根厚度占静息的百分比" --base 静息
    python audit.py seen --frames 40,60,72 --views back,low_back --note "膝窝外侧仍有约 3 mm 圆底"
    python audit.py round "加宽膝窝辅助骨" --reading 9.3 --broke "腿肚变平"
    python audit.py close A1 --status solved --at "帧 60 后斜" --found "折根闭合成线，外口最后 5 mm 仍是圆弧"
    python audit.py gate --draft 答复草稿.md
"""
import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path

KINDS = {
    "ask": ("A", "用户诉求"),
    "keep": ("K", "不能弄坏的"),
    "todo": ("T", "自己说过要查的"),
    "doubt": ("D", "自己觉得不对的"),
    "metric": ("M", "准备报的指标"),
}
STATUS = {
    "solved": "已解决", "smaller": "缩小但仍可见", "open": "未解决", "unchecked": "未验证", "ok": "查过，没有问题", "user": "交给用户定",
}
BASES = ("静息", "手雕", "真人", "参考", "上一版", "绝对值")
LOW_VIEWS = re.compile(r"low|底|仰|斜下|:-\d", re.I)
BACK_VIEWS = re.compile(r"back|背|后|:?1[3-9]\d:|2[0-2]\d:", re.I)

# (类别, 正则, 该反问自己的话)
LINT = [
    ("轻描淡写", r"轻微|略有|略微|略显|稍(?:微|尖|硬|有|显)|不明显|几乎看不出|仍需注意|基本(?:上)?(?:解决|正常|闭合|消除)|极限(?:时|姿势下)(?:仍|还)",
     "把这一处放大到占满画面，遮住旧版单看，合格吗？不合格就继续修，或者把状态写成未解决。"),
    ("拿自己比自己", r"(?:没有|未|无)新增[^，。；、|]{0,8}(?:翻|折|穿|交|扭|塌|凹|凸|问题|缺陷|异常|坏)|(?:与|和|跟)上一版(?:完全)?(?:一致|相同)|零变化|没有变差",
     "现在一共还有多少，最差的是哪一帧？跟静息形、手雕或真人比过吗？"),
    ("单向判据", r"(?:没有|未检出|无|零)(?:任何)?(?:穿插|相交|翻折|反折|扭折|翻面|穿模|自交)|(?:相交|翻折|反折|穿插)\S{0,6}(?:为零|归零|为 ?0|降到 ?0)",
     "两面拉开一厘米，这条检查会报错吗？塌陷、留缝、压平它看得见吗？反方向的读数是多少？"),
    ("只报降幅", r"[从由]\s*[-−]?\d[\d.]*[^，。；|]{0,8}(?:降|减|缩|收|升|增|提高|恢复)\S{0,4}到\s*[-−]?\d|\d\s*(?:mm|毫米|cm|厘米|%|°|度)?\s*(?:→|->|➜)\s*[-−]?\d|(?:减少|降低|缩小|改善|提升|收窄)(?:了|约)*\s*\d+(?:\.\d+)?\s*[%％]",
     "剩下的这个数本身合格吗？肉眼还看得见吗？"),
    ("全称断言", r"全部通过|均(?:已)?通过(?=$|[\s，。；、|（(]|检|验|测|了)|完全(?:解决|修复|正常)|彻底(?:解决|修复)|所有姿势|任何姿势",
     "清单以外的姿势和角度看过吗？没看过的写出来。"),
    ("疑点甩给用户", r"(?:建议|请|可以)(?:你|您)?(?:重点|着重|留意|多)(?:看|检查|关注|观察)|重点(?:看|检查)(?:一下)?(?:第|帧)",
     "你为什么觉得要看这里？自己放大看过没有？看过就写看到了什么。"),
    ("还没查的事", r"接下来(?:会|要|再)|还要(?:看|查|再)|后续(?:会|再|可以)|有待|尚未(?:核对|检查|验证)",
     "能现在查的就现在查完。查不了的，写进没有验证的范围。"),
    ("只跟开启时比", r"(?:关(?:闭|掉|了)|停用)[^。；\n]{0,14}(?:回到|恢复|还原|退回)[^。；\n]{0,8}(?:开启|打开|启用|原)",
     "开关能还原，不等于关着的时候形是对的。跟改动之前的成品比过全身吗？基础形是不是靠它撑着？"),
    ("空话", r"看起来(?:正常|自然|不错)|无明显(?:问题|异常)|更(?:加)?(?:自然|顺滑|平滑|合理|顺|圆润|饱满)|过渡自然|明显(?:改善|好转|更好)",
     "跟什么比？写具体位置、帧号和看到的形。"),
]


class AuditError(Exception):
    """用法或账本有问题。"""


def out(text=""):
    sys.stdout.write(str(text) + "\n")


def load(path):
    """读账本；没有就提示先 start。"""
    if not path.exists():
        raise AuditError(f"没有找到账本 {path}。先运行 audit.py start \"本轮目标\"")
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, book):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(book, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def stamp():
    return datetime.now().strftime("%m-%d %H:%M")


def numbers(text):
    """把 1:9:2,20 这样的帧写法展开成集合；不是数字的部分忽略。"""
    found = set()
    for part in re.split(r"[,，\s]+", text or ""):
        m = re.fullmatch(r"(-?\d+):(-?\d+)(?::(\d+))?", part)
        if m:
            a, b, s = int(m[1]), int(m[2]), int(m[3] or 1)
            found.update(range(a, b + 1, max(1, s)))
        elif re.fullmatch(r"-?\d+", part):
            found.add(int(part))
    return found


def cmd_start(args):
    if args.book.exists() and not args.force:
        raise AuditError(f"{args.book} 已经有账本。接着用它，或者加 --force 重开（旧内容会被覆盖）。")
    save(args.book, {"goal": args.goal, "started": stamp(), "items": [], "seen": [], "rounds": []})
    out(f"已开账：{args.book}")
    out("现在就补三样：用户的每一条诉求（ask）、不能弄坏的旧成果（keep）、准备拿来报的指标和它的反面（metric）。")


def cmd_add(args):
    book = load(args.book)
    prefix = KINDS[args.kind][0]
    count = sum(1 for i in book["items"] if i["id"].startswith(prefix)) + 1
    item = {"id": f"{prefix}{count}", "kind": args.kind, "text": args.text, "at": args.at or "", "status": "", "found": "", "added": stamp()}
    if args.kind == "metric":
        item["opposite"], item["base"], item["tested"] = args.opposite or "", args.base or "", bool(args.bad_sample_ok)
    book["items"].append(item)
    save(args.book, book)
    out(f"{item['id']} {KINDS[args.kind][1]}：{args.text}")
    if args.kind == "metric" and not args.opposite:
        out("  还缺 --opposite：这个数做到极限会得到什么坏形状？用哪个反方向的读数盯住它？")


def cmd_close(args):
    book = load(args.book)
    item = next((i for i in book["items"] if i["id"].upper() == args.id.upper()), None)
    if not item:
        raise AuditError(f"账本里没有 {args.id}")
    if args.status in ("solved", "ok", "smaller") and not (args.found and (args.at or item["at"])):
        raise AuditError("这个状态要同时给 --at（哪一帧、哪个视角）和 --found（图上具体看到了什么）。写不出来就是还没看。")
    item["status"], item["found"], item["closed"] = args.status, args.found or "", stamp()
    if args.at:
        item["seen_at"] = args.at
    save(args.book, book)
    out(f"{item['id']} → {STATUS[args.status]}")


def cmd_seen(args):
    if len(args.note.strip()) < 6 or re.fullmatch(r"\s*(看起来)?(正常|没问题|无明显问题|ok)\S{0,3}\s*", args.note, re.I):
        raise AuditError("--note 要写图上的具体观察：哪里、什么形、大约多少。只写得出「正常」说明还没看。")
    book = load(args.book)
    book["seen"].append({"frames": args.frames, "views": args.views, "note": args.note, "time": stamp()})
    save(args.book, book)
    out(f"已记：帧 {args.frames} · {args.views}")


def stall(rounds):
    """按每轮读数判断要不要停。返回提醒文字列表。"""
    tips = []
    reads = [r["reading"] for r in rounds if r.get("reading") is not None]
    if len(reads) >= 4:
        last, base = reads[-4:], max(abs(reads[-4]), 1e-9)
        if (max(last) - min(last)) / base < 0.1:
            tips.append(f"用户那条读数连续 {len(last)} 轮几乎没动：{' → '.join(f'{x:g}' for x in last)}")
    broke = [r["broke"] for r in rounds[-5:] if r.get("broke")]
    if len(broke) >= 2:
        tips.append("最近五轮里修一处坏一处出现了 " + str(len(broke)) + " 次：" + "；".join(broke))
    silent = 0
    for r in reversed(rounds):
        if r.get("reading") is not None:
            break
        silent += 1
    if silent >= 3:
        tips.append(f"已经 {silent} 轮没有报用户点名的那个读数了，现在盯的是自己另立的指标")
    return tips


def cmd_round(args):
    book = load(args.book)
    book["rounds"].append({"what": args.what, "reading": args.reading, "broke": args.broke or "", "time": stamp()})
    save(args.book, book)
    out(f"第 {len(book['rounds'])} 轮：{args.what}")
    tips = stall(book["rounds"])
    if tips:
        out("\n停一下：")
        for tip in tips:
            out("  - " + tip)
        out("  先做三件事再动手：")
        out("    1. 回到用户原图的机位出一张整块区域的图，不看数字，写出最不像人的地方；")
        out("    2. 把这几轮加的东西全关掉，看毛病还在不在；用旧版摆同一姿势对照；")
        out("    3. 查这一处的修复记录，并问骨点、转轴、扭转分配、原网格这些前提对不对。")
        out("  换一种方法继续消同一处读数，不算跳出来；换了问题才算。")


BEFORE = re.compile(r"上一?版|旧版|修[改订]前|改前|原版|原来|之前|调整前|v\d+|修订 ?\d+|开启前", re.I)
AFTER = re.compile(r"新版|本版|当前|现在|修[改订]后|改后|调整后|v\d+|修订 ?\d+|开启后", re.I)


def table_hits(lines):
    """前后对照表：表头里既有旧又有新，而没有静息、真人这类绝对参照列。"""
    question = next(q for n, _, q in LINT if n == "只报降幅")
    hits = []
    for k in range(len(lines) - 1):
        if "|" not in lines[k] or not re.fullmatch(r"[\s|:\-]+", lines[k + 1]) or "-" not in lines[k + 1]:
            continue
        cells = [c for c in lines[k].split("|") if c.strip()]
        old = {i for i, c in enumerate(cells) if BEFORE.search(c)}
        new = {i for i, c in enumerate(cells) if AFTER.search(c)}
        if old and new and len(old | new) >= 2 and not re.search(r"静息|手雕|真人|参考|合格|标准", lines[k]):
            hits.append((k + 1, "只报降幅", "前后对照表：" + " | ".join(c.strip() for c in cells)[:60] + "（没有静息、真人或合格线那一列）", question))
    return hits


def lint_text(text):
    """逐句找替自己开脱的说法。返回 (行号, 类别, 句子, 反问)。"""
    hits = table_hits(text.splitlines())
    for number, line in enumerate(text.splitlines(), 1):
        for sentence in re.split(r"(?<=[。；！？])", line):
            for name, pattern, question in LINT:
                if re.search(pattern, sentence):
                    hits.append((number, name, sentence.strip()[:70], question))
    soft = [h for h in hits if h[1] in ("轻描淡写", "疑点甩给用户", "还没查的事")]
    done = next(((n, s) for n, s in enumerate(text.splitlines(), 1) if re.search(r"(?:已|已经|全部|均已|都)(?:完成|修好|解决|修复)|(?:修复|修订|制作)完成|可以交付", s)), None)
    if soft and done:
        hits.append((done[0], "说完成又留疑点", done[1].strip()[:70], f"第 {soft[0][0]} 行自己还写着没了结的事。先了结，或者把状态写成未完成，放在第一句。"))
    return sorted(hits, key=lambda h: h[0])


def show_lint(path):
    hits = lint_text(path.read_text(encoding="utf-8-sig"))
    if not hits:
        out("草稿措辞：没有命中。这只说明没有踩到已知的说法，不说明内容对。")
        return hits
    out(f"草稿里有 {len(hits)} 处要先反问自己（命中不等于写错，答得上来就把答案写进去）：")
    asked = set()
    for number, name, sentence, question in hits:
        out(f"  第 {number} 行〔{name}〕{sentence}")
        if name not in asked:
            out(f"      问：{question}")
            asked.add(name)
    return hits


def cmd_lint(args):
    show_lint(args.draft)


def cmd_gate(args):
    """交付门槛。有没有答案的条目就以非零码退出。"""
    book = load(args.book)
    items, block, warn = book["items"], [], []
    if not any(i["kind"] == "ask" for i in items):
        block.append("没有登记任何用户诉求，无从对账")
    for i in items:
        label = f"{i['id']} {i['text']}"
        if i["kind"] == "metric":
            if not i.get("opposite"):
                block.append(f"{label}：没写反方向的读数，做到极限会得到什么坏形状？")
            if i.get("base") in ("", "上一版"):
                warn.append(f"{label}：基准是{i.get('base') or '空的'}，只能证明没变差。补一个跟静息、手雕或真人比的数")
            if not i.get("tested"):
                warn.append(f"{label}：没有拿已知的坏样试过它会不会报警")
        elif not i["status"]:
            hint = {"ask": "没有结论", "keep": "改完没有回头看", "todo": "说过要查，没有结果", "doubt": "自己觉得不对，还没有放大复判"}[i["kind"]]
            block.append(f"{label}：{hint}")
        elif i["kind"] == "doubt" and i["status"] in ("smaller", "open", "unchecked"):
            warn.append(f"{label}：仍是「{STATUS[i['status']]}」。标题不要写「已完成」，把它放进答复的第一段")
        elif i["kind"] == "keep" and i["status"] != "ok":
            block.append(f"{label}：旧成果没有保住（{STATUS[i['status']]}），先恢复或者说明取舍")
    views = " ".join(s["views"] for s in book["seen"])
    seen_frames = set().union(*[numbers(s["frames"]) for s in book["seen"]]) if book["seen"] else set()
    target = set()
    for i in items:
        if i["kind"] == "ask":
            for m in re.finditer(r"-?\d+", i["at"]):
                target.add(int(m[0]))
    if not book["seen"]:
        block.append("没有一条看图记录")
    else:
        if not BACK_VIEWS.search(views):
            block.append("看图记录里没有背面或后斜的视角")
        if not LOW_VIEWS.search(views):
            block.append("看图记录里没有底视、仰视或斜下的视角")
        if target and seen_frames and seen_frames <= target:
            block.append("看过的帧全是用户点名的那几帧，没有去别处看过")
    if book["rounds"] and not any("复审" in s.get("note", "") for s in book["seen"]):
        warn.append("改过东西，却没有独立复审的记录。请没参与修改的一方只凭用户原话从头查一遍，结果用 seen --note \"复审：…\" 记下")
    warn.extend(stall(book["rounds"]))

    out(f"# 交付门槛 · {book['goal']}\n")
    for kind, (_, name) in KINDS.items():
        group = [i for i in items if i["kind"] == kind]
        if group:
            out(f"{name}：")
            for i in group:
                state = STATUS.get(i["status"], "—") if kind != "metric" else f"反面：{i.get('opposite') or '—'}；基准：{i.get('base') or '—'}"
                out(f"  {i['id']} {i['text']} → {state}" + (f"（{i.get('seen_at') or i['at']}：{i['found']}）" if i["found"] else ""))
    out(f"看过的帧：{len(seen_frames)} 个；视角记录 {len(book['seen'])} 条；改了 {len(book['rounds'])} 轮\n")
    if block:
        out(f"过不了（{len(block)}）：")
        for line in block:
            out("  × " + line)
    if warn:
        out(f"要写进答复或补查（{len(warn)}）：")
        for line in warn:
            out("  ! " + line)
    if args.draft:
        out()
        show_lint(args.draft)
    if block:
        out("\n有条目没有答案。补上，或者在答复里明说没有验证。")
        sys.exit(1)
    out("\n账都结了。这只说明每条都有答案，形对不对还是看图。")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="自查账本：诉求、担心、看图记录、每轮读数和交付门槛")
    parser.add_argument("--book", type=Path, default=Path("rig_audit.json"), help="账本文件，默认当前目录 rig_audit.json")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("start", help="开一本账")
    p.add_argument("goal")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_start)
    p = sub.add_parser("add", help="登记：" + "，".join(f"{k} {v[1]}" for k, v in KINDS.items()))
    p.add_argument("kind", choices=list(KINDS))
    p.add_argument("text")
    p.add_argument("--at", help="帧、角度、视角")
    p.add_argument("--opposite", help="metric 专用：反方向的读数")
    p.add_argument("--base", choices=BASES, help="metric 专用：跟谁比")
    p.add_argument("--bad-sample-ok", action="store_true", help="metric 专用：拿已知坏样试过，它会报警")
    p.set_defaults(fn=cmd_add)
    p = sub.add_parser("close", help="给一条下结论")
    p.add_argument("id")
    p.add_argument("--status", choices=list(STATUS), required=True, help="，".join(f"{k} {v}" for k, v in STATUS.items()))
    p.add_argument("--at")
    p.add_argument("--found")
    p.set_defaults(fn=cmd_close)
    p = sub.add_parser("seen", help="记一次看图")
    p.add_argument("--frames", required=True)
    p.add_argument("--views", required=True)
    p.add_argument("--note", required=True, help="图上具体看到了什么")
    p.set_defaults(fn=cmd_seen)
    p = sub.add_parser("round", help="记一轮修改；没有进展时会提醒停下来")
    p.add_argument("what")
    p.add_argument("--reading", type=float, help="用户点名的那个毛病，现在的读数")
    p.add_argument("--broke", help="这一轮弄坏了什么")
    p.set_defaults(fn=cmd_round)
    p = sub.add_parser("lint", help="只扫答复草稿的措辞")
    p.add_argument("draft", type=Path)
    p.set_defaults(fn=cmd_lint)
    p = sub.add_parser("gate", help="交付门槛：没有答案的条目会让它以 1 退出")
    p.add_argument("--draft", type=Path, help="答复草稿，一并扫措辞")
    p.set_defaults(fn=cmd_gate)
    args = parser.parse_args()
    try:
        args.fn(args)
    except AuditError as exc:
        out(str(exc))
        sys.exit(2)


if __name__ == "__main__":
    main()

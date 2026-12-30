#!/usr/bin/env python3
"""角色绑定 / 修形 / 动画 经验知识库。

条目原件是 knowledge/source/*.json（人可读、可手改），本脚本把它们校验后构建成
knowledge/rig_kb.sqlite3，并提供查询、验收清单和新增条目的命令。只用 Python 标准库。

知识库只记录"经验与知识"：原则、技术做法、问题档案、坑、验收项、验收姿势、指标、
用户指导（转述）、参考来源、技术选型、工程实况、自问（拿来逼自己发现问题的具体问句）。不记录原始对话，不记录路径、账号、
主机等私密信息——构建时有隐私检查，命中就拒绝构建。

常用：
    python kb.py find 膝 水滴缝
    python kb.py ask 膝 --stage corrective
    python kb.py checklist corrective --region knee
    python kb.py stubborn --region shoulder
    python kb.py show PB-012
    python kb.py new problem --stage corrective --region elbow --title "..."
    python kb.py add <草稿.json>
"""
import argparse
import json
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KNOW = ROOT / "knowledge"
SOURCE = KNOW / "source"
DRAFTS = KNOW / "drafts"
DB = KNOW / "rig_kb.sqlite3"
FIELD_NOTES = SOURCE / "zz_field_notes.json"
PRIVATE_TERMS = KNOW / "private_terms.txt"
SCHEMA_VERSION = "2"

KINDS = {
    "principle": ("PR", "原则"),
    "technique": ("TQ", "技术做法"),
    "problem": ("PB", "问题档案"),
    "pitfall": ("PT", "坑"),
    "check": ("CK", "验收项"),
    "question": ("SQ", "自问"),
    "pose": ("PS", "验收姿势"),
    "metric": ("MT", "指标"),
    "guidance": ("GD", "用户指导"),
    "reference": ("RF", "参考来源"),
    "decision": ("DC", "技术选型"),
    "fact": ("FX", "工程实况"),
}
STAGES = {
    "rig": "基础绑定蒙皮",
    "corrective": "复杂区域修形",
    "animation": "动画制作",
    "cloth": "服装绑定",
    "engine": "引擎与架构",
    "process": "流程与协作",
    "all": "通用",
}
REGIONS = {
    "global": ("全身", ["全身", "整体", "通用"]),
    "knee": ("膝", ["膝", "膝盖", "膝窝"]),
    "calf": ("小腿", ["小腿", "腿肚", "腿腹"]),
    "thigh": ("大腿", ["大腿", "股"]),
    "hip": ("髋/大腿根", ["髋", "大腿根", "腹股沟", "胯", "胯部"]),
    "glute": ("臀", ["臀", "臀部"]),
    "pelvis": ("骨盆/胯底中线", ["骨盆", "会阴", "胯底", "耻骨", "中线"]),
    "abdomen": ("腰腹", ["腰", "腹", "腰腹", "小腹"]),
    "spine": ("脊柱/背", ["脊柱", "背", "背部"]),
    "chest": ("胸", ["胸", "胸部", "乳房"]),
    "shoulder": ("肩", ["肩", "肩部", "三角肌"]),
    "scapula": ("肩胛/锁骨", ["肩胛", "锁骨", "肩带"]),
    "axilla": ("腋", ["腋", "腋下", "腋窝"]),
    "upperarm": ("上臂", ["上臂", "大臂"]),
    "elbow": ("肘", ["肘", "手肘", "肘窝"]),
    "forearm": ("前臂", ["前臂", "小臂"]),
    "wrist": ("腕", ["腕", "手腕"]),
    "hand": ("手/指", ["手", "手指", "指", "虎口", "握拳"]),
    "ankle": ("踝/足", ["踝", "脚踝", "足", "脚", "脚跟"]),
    "neck": ("颈", ["颈", "脖子"]),
    "head": ("头/面", ["头", "面", "脸", "表情"]),
    "hair": ("头发", ["头发", "发"]),
    "garment": ("衣物", ["衣", "服装", "衣物", "袖", "裤"]),
}
TEXT_FIELDS = ("title", "body", "symptom", "misdiagnosis", "cause", "fix", "verify", "why", "reveal")
FIELD_LABELS = {
    "body": "要点", "symptom": "症状", "misdiagnosis": "常见误诊", "cause": "真因", "fix": "解法",
    "verify": "怎么验", "why": "为什么", "reveal": "暴露条件",
}
PRIVACY = [
    (re.compile(r"[A-Za-z]:[\\/]"), "盘符绝对路径"),
    (re.compile(r"\\\\[\w.-]+\\"), "UNC 路径"),
    (re.compile(r"/(?:Users|home)/", re.I), "用户目录路径"),
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "邮箱或 SSH 地址"),
    (re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])"), "IP 地址"),
    (re.compile(r"(?i)\b(?:codex|ssh|sftp|ftp)://"), "会话或远程链接"),
    (re.compile(r"(?i)https?://\S*[?&][\w-]+="), "带参数的网址"),
    (re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I), "UUID / 会话编号"),
    (re.compile(r"(?i)(?:token|password|passwd|secret|api[_-]?key)\s*[=:]\s*\S+"), "凭据"),
]


class KbError(Exception):
    """资料有误：保留旧库，把问题讲清楚。"""


def out(text=""):
    """统一按 UTF-8 输出，避免 Windows 控制台代码页把中文打坏。"""
    sys.stdout.write(str(text) + "\n")


def region_code(name):
    """把中文别名或代码统一成区域代码。"""
    key = name.strip().lower()
    if key in REGIONS:
        return key
    for code, (label, aliases) in REGIONS.items():
        if name == label or name in aliases:
            return code
    raise KbError(f"未知部位「{name}」。可用：" + "、".join(f"{c}({v[0]})" for c, v in REGIONS.items()))


def stage_code(name):
    """把中文阶段名或代码统一成阶段代码。"""
    key = name.strip().lower()
    if key in STAGES:
        return key
    for code, label in STAGES.items():
        if name == label:
            return code
    raise KbError(f"未知阶段「{name}」。可用：" + "、".join(f"{c}({v})" for c, v in STAGES.items()))


def kind_code(name):
    """把中文类别、前缀或代码统一成类别代码。"""
    key = name.strip().lower()
    if key in KINDS:
        return key
    for code, (prefix, label) in KINDS.items():
        if name == label or name.upper() == prefix:
            return code
    raise KbError(f"未知类别「{name}」。可用：" + "、".join(f"{c}({v[1]})" for c, v in KINDS.items()))


def private_terms():
    """读取可选的自定义敏感词表（每行一个，# 开头为注释）。"""
    if not PRIVATE_TERMS.exists():
        return []
    terms = []
    for line in PRIVATE_TERMS.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            terms.append(line)
    return terms


def lint_privacy(entry_id, text, terms):
    """检查一段文字里有没有不该进知识库的私密信息。"""
    problems = []
    for pattern, label in PRIVACY:
        hit = pattern.search(text)
        if hit:
            problems.append(f"{entry_id}: 含{label}「{hit.group(0)[:40]}」")
    low = text.lower()
    for term in terms:
        if term.lower() in low:
            problems.append(f"{entry_id}: 含自定义敏感词「{term}」")
    return problems


def load_sources():
    """读取全部条目原件并做完整校验。

    Returns:
        (entries, problems)：条目列表与问题列表。问题非空时不应构建。
    """
    entries, problems, seen = [], [], {}
    terms = private_terms()
    files = sorted(SOURCE.glob("*.json"))
    if not files:
        raise KbError(f"没有找到条目原件：{SOURCE}")
    for path in files:
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            problems.append(f"{path.name}: JSON 解析失败 {exc}")
            continue
        if not isinstance(data, list):
            problems.append(f"{path.name}: 顶层应为条目数组")
            continue
        for i, raw in enumerate(data):
            where = f"{path.name}[{i}]"
            if not isinstance(raw, dict):
                problems.append(f"{where}: 条目应为对象")
                continue
            eid = str(raw.get("id", "")).strip()
            if not eid:
                problems.append(f"{where}: 缺 id")
                continue
            if eid in seen:
                problems.append(f"{eid}: id 重复（{seen[eid]} 与 {path.name}）")
                continue
            seen[eid] = path.name
            try:
                kind = kind_code(str(raw.get("kind", "")))
                stage = stage_code(str(raw.get("stage", "")))
                regions = [region_code(r) for r in (raw.get("region") or [])]
            except KbError as exc:
                problems.append(f"{eid}: {exc}")
                continue
            if not regions:
                problems.append(f"{eid}: region 不能为空（通用请写 global）")
            if not eid.startswith(KINDS[kind][0] + "-"):
                problems.append(f"{eid}: 类别 {kind} 的 id 应以 {KINDS[kind][0]}- 开头")
            entry = {"id": eid, "kind": kind, "stage": stage, "regions": regions, "file": path.name}
            for field in TEXT_FIELDS:
                value = raw.get(field, "")
                if not isinstance(value, str):
                    problems.append(f"{eid}: {field} 应为字符串")
                    value = ""
                entry[field] = value.strip()
            if not entry["title"] or not entry["body"]:
                problems.append(f"{eid}: title 与 body 必填")
            severity = raw.get("severity", 2)
            recurrence = raw.get("recurrence", 0)
            if severity not in (1, 2, 3):
                problems.append(f"{eid}: severity 只能是 1/2/3（3 最重）")
                severity = 2
            if not isinstance(recurrence, int) or recurrence < 0:
                problems.append(f"{eid}: recurrence 应为非负整数（复发次数）")
                recurrence = 0
            entry["severity"], entry["recurrence"] = severity, recurrence
            entry["tags"] = [str(t).strip() for t in (raw.get("tags") or []) if str(t).strip()]
            entry["origin"] = [str(t).strip() for t in (raw.get("origin") or []) if str(t).strip()]
            links = []
            for link in raw.get("links") or []:
                if isinstance(link, (list, tuple)) and len(link) == 2:
                    links.append((str(link[0]).strip(), str(link[1]).strip()))
                else:
                    problems.append(f"{eid}: links 每项应为 [目标id, 关系]")
            entry["links"] = links
            unknown = set(raw) - set(TEXT_FIELDS) - {"id", "kind", "stage", "region", "severity", "recurrence", "tags", "origin", "links"}
            if unknown:
                problems.append(f"{eid}: 未知字段 {sorted(unknown)}")
            blob = " ".join([entry[f] for f in TEXT_FIELDS] + entry["tags"] + entry["origin"])
            problems.extend(lint_privacy(eid, blob, terms))
            entries.append(entry)
    ids = {e["id"] for e in entries}
    for entry in entries:
        for target, _ in entry["links"]:
            if target not in ids:
                problems.append(f"{entry['id']}: links 指向不存在的 {target}")
    return entries, problems


def search_text(entry):
    """拼出用于检索的小写文本。"""
    parts = [entry["id"], KINDS[entry["kind"]][1], STAGES[entry["stage"]]]
    parts += [entry[f] for f in TEXT_FIELDS]
    parts += entry["tags"] + entry["origin"]
    for code in entry["regions"]:
        parts.append(REGIONS[code][0])
        parts.extend(REGIONS[code][1])
    return " ".join(parts).lower()


def build(quiet=False):
    """校验原件并重建 SQLite。校验不过时保留旧库。"""
    entries, problems = load_sources()
    if problems:
        raise KbError("条目原件有问题，未构建：\n  " + "\n  ".join(problems))
    tmp = DB.with_suffix(".tmp")
    if tmp.exists():
        tmp.unlink()
    con = sqlite3.connect(tmp)
    con.executescript(
        """
        CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE entries(
            id TEXT PRIMARY KEY, kind TEXT NOT NULL, stage TEXT NOT NULL, title TEXT NOT NULL,
            body TEXT NOT NULL, symptom TEXT NOT NULL, misdiagnosis TEXT NOT NULL, cause TEXT NOT NULL,
            fix TEXT NOT NULL, verify TEXT NOT NULL, why TEXT NOT NULL, reveal TEXT NOT NULL,
            severity INTEGER NOT NULL, recurrence INTEGER NOT NULL, source_file TEXT NOT NULL);
        CREATE TABLE regions(entry_id TEXT REFERENCES entries(id), region TEXT NOT NULL, PRIMARY KEY(entry_id, region));
        CREATE TABLE tags(entry_id TEXT REFERENCES entries(id), tag TEXT NOT NULL, PRIMARY KEY(entry_id, tag));
        CREATE TABLE links(entry_id TEXT REFERENCES entries(id), related_id TEXT REFERENCES entries(id),
            relation TEXT NOT NULL, PRIMARY KEY(entry_id, related_id));
        CREATE TABLE origins(entry_id TEXT REFERENCES entries(id), record_id TEXT NOT NULL, PRIMARY KEY(entry_id, record_id));
        CREATE TABLE search(entry_id TEXT PRIMARY KEY REFERENCES entries(id), text TEXT NOT NULL);
        CREATE VIEW checklist AS SELECT e.*, (SELECT group_concat(region, ' ') FROM regions r WHERE r.entry_id = e.id) AS region_codes
            FROM entries e WHERE kind = 'check' ORDER BY stage, severity DESC, id;
        CREATE VIEW stubborn AS SELECT * FROM entries WHERE kind = 'problem' AND recurrence >= 2 ORDER BY recurrence DESC, severity DESC;
        """
    )
    for e in entries:
        con.execute(
            "INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (e["id"], e["kind"], e["stage"], e["title"], e["body"], e["symptom"], e["misdiagnosis"], e["cause"],
             e["fix"], e["verify"], e["why"], e["reveal"], e["severity"], e["recurrence"], e["file"]),
        )
        con.executemany("INSERT OR IGNORE INTO regions VALUES(?,?)", [(e["id"], r) for r in e["regions"]])
        con.executemany("INSERT OR IGNORE INTO tags VALUES(?,?)", [(e["id"], t) for t in e["tags"]])
        con.executemany("INSERT OR IGNORE INTO links VALUES(?,?,?)", [(e["id"], t, rel) for t, rel in e["links"]])
        con.executemany("INSERT OR IGNORE INTO origins VALUES(?,?)", [(e["id"], o) for o in e["origin"]])
        con.execute("INSERT INTO search VALUES(?,?)", (e["id"], search_text(e)))
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    con.executemany("INSERT INTO meta VALUES(?,?)", [("schema", SCHEMA_VERSION), ("built_at", now), ("entries", str(len(entries)))])
    con.commit()
    con.close()
    tmp.replace(DB)
    if not quiet:
        out(f"已构建 {DB.name}：{len(entries)} 条")
    return len(entries)


def connect():
    """打开只读库；原件比库新或库不存在时先重建。"""
    newest = max((p.stat().st_mtime for p in SOURCE.glob("*.json")), default=0)
    if not DB.exists() or DB.stat().st_mtime < newest:
        build(quiet=True)
    con = sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def filters(args, alias="e"):
    """把 --stage / --region / --kind 变成 SQL 条件。"""
    where, params = [], []
    if getattr(args, "stage", None):
        code = stage_code(args.stage)
        where.append(f"({alias}.stage = ? OR {alias}.stage = 'all')")
        params.append(code)
    if getattr(args, "kind", None):
        where.append(f"{alias}.kind = ?")
        params.append(kind_code(args.kind))
    if getattr(args, "region", None):
        codes = [region_code(r) for r in args.region.split(",") if r.strip()]
        marks = ",".join("?" * len(codes))
        where.append(f"EXISTS(SELECT 1 FROM regions r WHERE r.entry_id = {alias}.id AND (r.region IN ({marks}) OR r.region = 'global'))")
        params.extend(codes)
    return where, params


def region_labels(con, entry_id):
    """条目的部位中文名。"""
    rows = con.execute("SELECT region FROM regions WHERE entry_id = ? ORDER BY region", (entry_id,)).fetchall()
    return "、".join(REGIONS[r[0]][0] for r in rows)


def brief(con, row):
    """一行摘要。"""
    flags = "★" * row["severity"]
    rec = f" 复发{row['recurrence']}次" if row["recurrence"] else ""
    return f"{row['id']} [{KINDS[row['kind']][1]}·{STAGES[row['stage']]}·{region_labels(con, row['id'])}] {flags}{rec} {row['title']}"


def detail(con, row):
    """完整条目文本。"""
    lines = [brief(con, row)]
    for field in ("body", "symptom", "reveal", "misdiagnosis", "cause", "fix", "verify", "why"):
        if row[field]:
            lines.append(f"  {FIELD_LABELS[field]}：{row[field]}")
    tags = [r[0] for r in con.execute("SELECT tag FROM tags WHERE entry_id = ?", (row["id"],))]
    if tags:
        lines.append("  标签：" + "、".join(tags))
    links = con.execute(
        "SELECT l.related_id, l.relation, e.title FROM links l JOIN entries e ON e.id = l.related_id WHERE l.entry_id = ?", (row["id"],)).fetchall()
    back = con.execute(
        "SELECT l.entry_id, l.relation, e.title FROM links l JOIN entries e ON e.id = l.entry_id WHERE l.related_id = ?", (row["id"],)).fetchall()
    for target, relation, title in links:
        lines.append(f"  → {relation}：{target} {title}")
    for source, relation, title in back:
        lines.append(f"  ← 被 {source} 引用（{relation}）：{title}")
    origins = [r[0] for r in con.execute("SELECT record_id FROM origins WHERE entry_id = ?", (row["id"],))]
    if origins:
        lines.append("  项目履历编号：" + "、".join(origins))
    return "\n".join(lines)


def cmd_build(args):
    build()


def cmd_check(args):
    entries, problems = load_sources()
    if problems:
        raise KbError("发现问题：\n  " + "\n  ".join(problems))
    out(f"原件校验通过：{len(entries)} 条，隐私检查无命中。")


def cmd_stats(args):
    con = connect()
    out("构建时间：" + con.execute("SELECT value FROM meta WHERE key='built_at'").fetchone()[0])
    out("按类别：" + "，".join(f"{KINDS[k][1]} {n}" for k, n in con.execute("SELECT kind, count(*) FROM entries GROUP BY kind ORDER BY 2 DESC")))
    out("按阶段：" + "，".join(f"{STAGES[s]} {n}" for s, n in con.execute("SELECT stage, count(*) FROM entries GROUP BY stage ORDER BY 2 DESC")))
    out("按部位：" + "，".join(f"{REGIONS[r][0]} {n}" for r, n in con.execute("SELECT region, count(*) FROM regions GROUP BY region ORDER BY 2 DESC")))
    out("顽固问题（复发≥2）：" + str(con.execute("SELECT count(*) FROM stubborn").fetchone()[0]))


def cmd_find(args):
    con = connect()
    where, params = filters(args)
    words = [w.lower() for w in args.words]
    for word in words:
        where.append("s.text LIKE ?")
        params.append(f"%{word}%")
    sql = "SELECT e.* FROM entries e JOIN search s ON s.entry_id = e.id"
    if where:
        sql += " WHERE " + " AND ".join(where)
    rows = con.execute(sql, params).fetchall()

    def score(row):
        title = row["title"].lower()
        return (sum(w in title for w in words), row["recurrence"], row["severity"])

    rows.sort(key=score, reverse=True)
    if not rows:
        out("没有匹配。换个说法或减少关键词；用 `kb.py list --region <部位>` 浏览。")
        return
    out(f"匹配 {len(rows)} 条" + (f"，显示前 {args.limit} 条" if len(rows) > args.limit else ""))
    for row in rows[: args.limit]:
        out(detail(con, row) if args.full else brief(con, row))
        if args.full:
            out()


def cmd_show(args):
    con = connect()
    for eid in args.ids:
        row = con.execute("SELECT * FROM entries WHERE id = ?", (eid.upper(),)).fetchone()
        if not row:
            out(f"{eid}: 不存在")
            continue
        out(detail(con, row))
        out()


def cmd_list(args):
    con = connect()
    where, params = filters(args)
    sql = "SELECT e.* FROM entries e" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY e.kind, e.severity DESC, e.recurrence DESC, e.id"
    rows = con.execute(sql, params).fetchall()
    out(f"共 {len(rows)} 条")
    for row in rows:
        out(brief(con, row))


def cmd_checklist(args):
    """按阶段（可选部位）输出验收清单：验收项 + 暴露条件 + 关联的顽固问题。"""
    con = connect()
    args.kind = "check"
    where, params = filters(args)
    rows = con.execute("SELECT e.* FROM entries e WHERE " + " AND ".join(where) + " ORDER BY e.severity DESC, e.id", params).fetchall()
    stage = STAGES[stage_code(args.stage)]
    out(f"# 验收清单 · {stage}" + (f" · {args.region}" if args.region else "") + f"（{len(rows)} 项，★越多越不能漏）")
    for row in rows:
        out(f"\n[ ] {row['id']} {'★' * row['severity']} {row['title']}  〔{region_labels(con, row['id'])}〕")
        out(f"    看什么：{row['body']}")
        if row["reveal"]:
            out(f"    暴露条件：{row['reveal']}")
        if row["verify"]:
            out(f"    怎么验：{row['verify']}")
        if row["why"]:
            out(f"    为什么：{row['why']}")
        for target, relation, title in con.execute(
                "SELECT l.related_id, l.relation, e.title FROM links l JOIN entries e ON e.id = l.related_id WHERE l.entry_id = ?", (row["id"],)):
            out(f"    关联 {target}（{relation}）：{title}")
    if not rows:
        out("（该范围暂无验收项）")


MOMENTS = ("开工", "每轮", "看图", "交付", "卡住")


def cmd_ask(args):
    """输出自问清单：先部位专属，再通用。每一条都要写得出具体答案。"""
    con = connect()
    codes = [region_code(r) for r in re.split(r"[,，、]", args.region) if r.strip()] if args.region else []
    if args.moment and args.moment not in MOMENTS:
        raise KbError("时机只有：" + "、".join(MOMENTS))
    where, params = ["e.kind = 'question'"], []
    if args.stage:
        where.append("(e.stage = ? OR e.stage IN ('all', 'process'))")
        params.append(stage_code(args.stage))
    rows = con.execute("SELECT e.* FROM entries e WHERE " + " AND ".join(where) + " ORDER BY e.severity DESC, e.recurrence DESC, e.id", params).fetchall()
    local, common = [], []
    for row in rows:
        regions = {r[0] for r in con.execute("SELECT region FROM regions WHERE entry_id = ?", (row["id"],))}
        tags = {r[0] for r in con.execute("SELECT tag FROM tags WHERE entry_id = ?", (row["id"],))}
        if args.moment and args.moment not in tags:
            continue
        if "global" in regions:
            if codes and not args.stage and row["stage"] not in ("all", "process", "corrective"):
                continue  # 只问了部位没说阶段时，不混进动画、引擎那几类的通用问题
            common.append((row, tags))
        elif not codes and args.stage or regions & set(codes):
            local.append((row, tags))
    if args.limit:
        common = common[: args.limit]
    if args.brief:
        out("# 自问（只列问句；怎么查用 show <编号> 看）")
        for row, _ in local + common:
            out(f"[ ] {row['id']} {row['title']}")
        return
    out("# 自问（写得出具体的帧、角度、毫米或图上位置才算答过；写不出就是还没查）")
    for name, group in ((f"部位专属{'：' + args.region if args.region else ''}", local), ("通用", common)):
        if not group:
            continue
        out(f"\n## {name}（{len(group)}）")
        for row, tags in group:
            when = "/".join(m for m in MOMENTS if m in tags)
            out(f"\n[ ] {row['id']} {row['title']}" + (f"  〔{when}〕" if when else ""))
            out(f"    怎么查：{row['body']}")
            if row["why"]:
                out(f"    为什么问：{row['why']}")
    if not local and not common:
        out("（该范围暂无自问条目）")


def cmd_poses(args):
    con = connect()
    args.kind = "pose"
    where, params = filters(args)
    rows = con.execute("SELECT e.* FROM entries e WHERE " + " AND ".join(where) + " ORDER BY e.severity DESC, e.id", params).fetchall()
    out(f"# 验收姿势（{len(rows)} 个）")
    for row in rows:
        out(f"\n{row['id']} {'★' * row['severity']} {row['title']}  〔{region_labels(con, row['id'])}〕")
        out(f"    姿势：{row['body']}")
        if row["reveal"]:
            out(f"    能暴露：{row['reveal']}")
        if row["verify"]:
            out(f"    怎么看：{row['verify']}")


def cmd_stubborn(args):
    con = connect()
    args.kind = "problem"
    where, params = filters(args)
    where.append("e.recurrence >= 2")
    rows = con.execute("SELECT e.* FROM entries e WHERE " + " AND ".join(where) + " ORDER BY e.recurrence DESC, e.severity DESC", params).fetchall()
    out(f"# 顽固问题（复发≥2，共 {len(rows)} 条）——动到相关部位时每条都要主动排查")
    if args.brief:
        for row in rows:
            out(f"{row['id']} {'★' * row['severity']} {row['title']}")
        return
    for row in rows:
        out()
        out(detail(con, row))


def next_id(kind):
    """给新条目取同类别的下一个编号。"""
    prefix = KINDS[kind][0]
    entries, _ = load_sources()
    numbers = [int(m.group(1)) for e in entries if (m := re.fullmatch(prefix + r"-(\d+)", e["id"]))]
    return f"{prefix}-{(max(numbers) if numbers else 0) + 1:03d}"


def cmd_new(args):
    """生成一份待填草稿。"""
    kind = kind_code(args.kind)
    draft = {
        "id": "",
        "kind": kind,
        "stage": stage_code(args.stage),
        "region": [region_code(r) for r in args.region.split(",")],
        "title": args.title,
        "body": "",
        "symptom": "", "reveal": "", "misdiagnosis": "", "cause": "", "fix": "", "verify": "", "why": "",
        "severity": 2, "recurrence": 0, "tags": [], "links": [], "origin": [],
    }
    DRAFTS.mkdir(parents=True, exist_ok=True)
    path = DRAFTS / f"{kind}_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
    path.write_text(json.dumps(draft, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    out(str(path))
    out("填写后执行：python kb.py add \"" + str(path) + "\"   （id 留空会自动编号；只写经验，不要贴原话、路径、账号）")


def cmd_add(args):
    """把草稿并入现场笔记原件并重建。"""
    path = Path(args.draft)
    raw = json.loads(path.read_text(encoding="utf-8-sig"))
    items = raw if isinstance(raw, list) else [raw]
    existing = json.loads(FIELD_NOTES.read_text(encoding="utf-8-sig")) if FIELD_NOTES.exists() else []
    backup = json.dumps(existing, ensure_ascii=False, indent=2) + "\n"
    added = []
    for item in items:
        kind = kind_code(str(item.get("kind", "")))
        if not str(item.get("id", "")).strip():
            FIELD_NOTES.write_text(json.dumps(existing, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            item["id"] = next_id(kind)
        for key in [k for k, v in item.items() if v in ("", [], None) and k not in ("id", "kind", "stage", "region", "title", "body")]:
            item.pop(key)
        existing.append(item)
        added.append(item["id"])
        FIELD_NOTES.write_text(json.dumps(existing, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    try:
        build(quiet=True)
    except KbError:
        FIELD_NOTES.write_text(backup, encoding="utf-8")
        raise
    if path.resolve().parent == DRAFTS.resolve():
        path.unlink()  # 已收录的草稿不留在草稿目录，避免重复收录
    out("已收录：" + "、".join(added) + f"（写入 {FIELD_NOTES.name}，库已重建）")


def main():
    """命令行入口。"""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="角色绑定/修形/动画 经验知识库")
    sub = parser.add_subparsers(dest="cmd", required=True)

    def scoped(p, stage=True):
        if stage:
            p.add_argument("--stage", help="rig / corrective / animation / cloth / engine / process")
        p.add_argument("--region", help="部位代码或中文，如 knee、肩、elbow,forearm")

    sub.add_parser("build", help="校验原件并重建数据库").set_defaults(fn=cmd_build)
    sub.add_parser("check", help="只校验原件与隐私").set_defaults(fn=cmd_check)
    sub.add_parser("stats", help="条目统计").set_defaults(fn=cmd_stats)
    p = sub.add_parser("find", help="关键词检索（多个词取交集）")
    p.add_argument("words", nargs="+")
    scoped(p)
    p.add_argument("--kind", help="principle/technique/problem/pitfall/check/question/pose/metric/guidance/reference/decision/fact")
    p.add_argument("--limit", type=int, default=20)
    p.add_argument("--full", action="store_true", help="显示完整条目")
    p.set_defaults(fn=cmd_find)
    p = sub.add_parser("show", help="查看条目全文")
    p.add_argument("ids", nargs="+")
    p.set_defaults(fn=cmd_show)
    p = sub.add_parser("list", help="按阶段/部位/类别列出")
    scoped(p)
    p.add_argument("--kind")
    p.set_defaults(fn=cmd_list)
    p = sub.add_parser("checklist", help="输出某阶段的验收清单")
    p.add_argument("stage")
    p.add_argument("--region")
    p.set_defaults(fn=cmd_checklist)
    p = sub.add_parser("ask", help="自问清单：按部位和时机取，用来自己找问题")
    p.add_argument("region", nargs="?", help="部位代码或中文，逗号分隔；不写只列通用的（给了 --stage 则列该阶段全部）")
    p.add_argument("--stage", help="rig / corrective / animation / cloth / engine / process")
    p.add_argument("--moment", help="时机：开工 / 每轮 / 看图 / 交付 / 卡住")
    p.add_argument("--limit", type=int, default=0, help="通用条目最多列几条，默认全列")
    p.add_argument("--brief", action="store_true", help="只列问句，一条一行")
    p.set_defaults(fn=cmd_ask)
    p = sub.add_parser("poses", help="验收姿势库")
    scoped(p)
    p.set_defaults(fn=cmd_poses)
    p = sub.add_parser("stubborn", help="复发过的顽固问题")
    scoped(p)
    p.add_argument("--brief", action="store_true", help="只列标题，一条一行")
    p.set_defaults(fn=cmd_stubborn)
    p = sub.add_parser("new", help="生成新条目草稿")
    p.add_argument("kind")
    p.add_argument("--stage", required=True)
    p.add_argument("--region", required=True)
    p.add_argument("--title", required=True)
    p.set_defaults(fn=cmd_new)
    p = sub.add_parser("add", help="收录草稿并重建")
    p.add_argument("draft")
    p.set_defaults(fn=cmd_add)
    args = parser.parse_args()
    try:
        args.fn(args)
    except KbError as exc:
        out(str(exc))
        sys.exit(1)


if __name__ == "__main__":
    main()

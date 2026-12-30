"""Blender 后台扫描工具：不预设问题在哪，告诉你该去看哪里。

bl_check.py 检查你点名的骨和帧；这个脚本扫整张皮肤、整批姿势，把反常的地方排出来，再由你逐处看图下判断。

    blender -b <工程.blend> -P bl_scan.py -- scan  --action <动作> --shots 12 --out <目录>
    blender -b <工程.blend> -P bl_scan.py -- scan  --cone upperarm_l:30,60,90:12 --shots 12 --out <目录>
    blender -b <旧版.blend> -P bl_scan.py -- dump  --action <动作> --out <目录>
    blender -b <新版.blend> -P bl_scan.py -- diff  --action <动作> --against <目录>/dump.npz --intend "calf|knee" --out <目录>
    blender -b <新版.blend> -P bl_scan.py -- scan  --action <动作> --against <目录>/dump.npz --out <目录>
    blender -b <工程.blend> -P bl_scan.py -- holes --focus-bone calf_l --size 0.3 --frames 90,130 --out <目录>
    blender -b <工程.blend> -P bl_scan.py -- mirror --shots 6 --out <目录>
    blender -b <动画.blend> -P bl_scan.py -- motion --action <动作> --out <目录>

扫描只回答"哪里反常"，不回答"对不对"。正常的折痕也会被列进来，没列出来的地方也可能有问题。
每一处都要打开图看过再定。工程不会被保存。
"""
import argparse
import csv
import json
import math
import os
import re
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bl_check as bc  # noqa: E402

# 信号名: (含义, 默认阈值, 单位)。超过阈值的顶点参加聚类。
SIGNALS = {
    "变薄": ("皮肤到静息时正对面那处皮肤的距离变小，可能是塌陷、压扁、拧细", 0.25, "比例"),
    "变厚": ("同一距离变大，可能是充气、肿胀，也可能是正常的肌肉隆起", 0.30, "比例"),
    "整段": ("以一截肢体为单位，体积比静息少了或多了多少。平缓的大片塌陷、整段变细或发肿看它", 0.08, "比例"),
    "尖坑": ("一个点相对四周单独凸出或凹进，正常折痕是一串点一起凹，不算在内", 1.2, "mm"),
    "拉伸": ("网格边比静息长出的倍数，皮肤被扯开", 0.80, "倍"),
    "突跳": ("相邻几个样之间局部形状忽快忽慢，只在连续帧或小步扫掠里有意义", 0.6, "mm"),
    "牵连": ("只转指定的骨，远处不该动的皮肤也动了", 1.5, "mm"),
}


# ---------------------------------------------------------------- 取形与拓扑 --

class Topology:
    """原笼的边、邻接、主导骨。只算一次。"""

    def __init__(self, body, arm, tris):
        mesh = body.data
        self.count = len(mesh.vertices)
        edges = np.empty(len(mesh.edges) * 2, dtype=np.int64)
        mesh.edges.foreach_get("vertices", edges)
        self.edges = edges.reshape(-1, 2)
        self.a, self.b = self.edges[:, 0], self.edges[:, 1]
        self.degree = np.maximum(np.bincount(self.edges.ravel(), minlength=self.count), 1)
        self.tris = tris
        order = np.argsort(np.concatenate([self.a, self.b]), kind="stable")
        self.targets = np.concatenate([self.b, self.a])[order]
        self.starts = np.concatenate([[0], np.cumsum(np.bincount(self.edges.ravel(), minlength=self.count))])
        deform = {b.name for b in arm.data.bones if b.use_deform}
        names = {g.index: g.name for g in body.vertex_groups if g.name in deform}
        self.bone = []
        for vert in mesh.vertices:
            best = max(((g.weight, names[g.group]) for g in vert.groups if g.group in names), default=(0.0, "（无权重）"))
            self.bone.append(best[1])
        self.bone = np.array(self.bone)

    def neighbours(self, index):
        return self.targets[self.starts[index]:self.starts[index + 1]]

    def average(self, values):
        """每点与邻点的平均，跳过空值。"""
        ok = np.isfinite(values)
        filled = np.where(ok, values, 0.0)
        total = filled + np.bincount(self.a, filled[self.b], self.count) + np.bincount(self.b, filled[self.a], self.count)
        weight = ok + np.bincount(self.a, ok[self.b], self.count) + np.bincount(self.b, ok[self.a], self.count)
        return np.where(weight > 0, total / np.maximum(weight, 1), np.nan)

    def components(self, flagged):
        """把相连的可疑点并成一片一片。"""
        left, groups = set(np.nonzero(flagged)[0].tolist()), []
        while left:
            stack, group = [left.pop()], []
            while stack:
                index = stack.pop()
                group.append(index)
                for near in self.neighbours(index).tolist():
                    if near in left:
                        left.remove(near)
                        stack.append(near)
            groups.append(np.array(group))
        return groups


def vertex_normals(co, tris):
    face = np.cross(co[tris[:, 1]] - co[tris[:, 0]], co[tris[:, 2]] - co[tris[:, 0]])
    out = np.zeros_like(co)
    for axis in range(3):
        for corner in range(3):
            out[:, axis] += np.bincount(tris[:, corner], face[:, axis], len(co))
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


class Opposite:
    """静息时每个点正对面的那一处皮肤。摆姿以后量这两处的距离，就是这一段肢体在这个方向上的粗细。

    只在静息形上打一次射线，之后跟着同一处皮肤走，肢体压叠、法线转向都不影响读数。
    """

    def __init__(self, rest, tris, normals):
        tree = BVHTree.FromPolygons(rest.tolist(), tris.tolist(), epsilon=0.0)
        reach = float(np.max(rest.max(axis=0) - rest.min(axis=0))) * 1.5
        step = reach * 2e-5
        self.corner = np.zeros((len(rest), 3), dtype=np.int64)
        self.share = np.zeros((len(rest), 3))
        self.known = np.zeros(len(rest), dtype=bool)
        for index, (point, normal) in enumerate(zip(rest, normals)):
            direction, origin, travelled, hits = Vector(-normal), Vector(point), step, []
            for _ in range(16):
                spot, hit_normal, face, distance = tree.ray_cast(origin + direction * travelled, direction, reach)
                if hit_normal is None:
                    break
                travelled += distance
                hits.append((spot, face, -1 if hit_normal.dot(direction) > 0 else 1))
                travelled += step
            layers = -sum(turn for _, _, turn in hits)
            for spot, face, turn in hits:
                layers += turn
                if layers <= 0:
                    corners = rest[tris[face]]
                    solved, *_ = np.linalg.lstsq(np.vstack([corners.T, np.ones(3)]), np.append(np.array(spot), 1.0), rcond=None)
                    self.corner[index], self.share[index], self.known[index] = tris[face], solved, True
                    break

    def distance(self, co):
        far = np.einsum("ij,ijk->ik", self.share, co[self.corner])
        return np.where(self.known, np.linalg.norm(co - far, axis=1), np.nan)


class Girth:
    """一截肢体的体积：每小块皮肤和它对面之间算一个柱体，把轴心靠近的一圈合起来。一侧挤扁另一侧鼓出会互相抵消，整圈变细才报。"""

    def __init__(self, rest, topo, opposite, solid, mm):
        middle = (rest + np.einsum("ij,ijk->ik", opposite.share, rest[opposite.corner])) / 2 * mm
        self.topo, self.opposite = topo, opposite
        self.solid = np.nonzero(solid)[0]
        self.count = topo.count
        cells, self.cell = np.unique(np.floor(middle[self.solid] / 25).astype(np.int64), axis=0, return_inverse=True)
        self.cell = self.cell.ravel()
        tree = KDTree(len(self.solid))
        for slot, index in enumerate(self.solid):
            tree.insert(middle[index], slot)
        tree.balance()
        size = np.bincount(self.cell, minlength=len(cells))
        centre = np.stack([np.bincount(self.cell, middle[self.solid, k], len(cells)) for k in range(3)], axis=1) / size[:, None]
        self.centre = centre
        near = [[slot for _, slot, _ in tree.find_range(Vector(c), 38)] for c in centre]
        self.row = np.repeat(np.arange(len(cells)), [len(n) for n in near])
        self.member = self.solid[np.array([s for n in near for s in n], dtype=np.int64)]
        self.cells = len(cells)

    def pillars(self, co):
        """每点分到的面积矢量，点乘它到对面那处皮肤的矢量。皮肤错切、整段拧瘪时距离没变，这个数会变小。"""
        tris = self.topo.tris
        face = np.cross(co[tris[:, 1]] - co[tris[:, 0]], co[tris[:, 2]] - co[tris[:, 0]])
        area = np.stack([sum(np.bincount(tris[:, k], face[:, axis], self.topo.count) for k in range(3)) for axis in range(3)], axis=1)
        far = np.einsum("ij,ijk->ik", self.opposite.share, co[self.opposite.corner])
        return np.einsum("ij,ij->i", area, co - far)

    def change(self, co, reference, joints=()):
        now, base = self.pillars(co), self.pillars(reference)
        out = np.zeros(self.count)
        now = np.bincount(self.row, now[self.member], self.cells)
        base = np.bincount(self.row, base[self.member], self.cells)
        ratio = now / np.where(np.abs(base) < 1e-12, 1e-12, base) - 1.0
        for joint in joints:  # 紧挨着弯折关节的一截，两头分属两段肢体，弯起来体积本来就会变，留给 fold 看
            ratio[np.linalg.norm(self.centre - joint, axis=1) < 75] = 0.0
        out[self.solid] = ratio[self.cell]
        return out


def bent_joints(arm):
    """这个姿势里弯了 25 度以上的主要关节，返回它们在静息形里的位置，毫米。"""
    found = []
    for bone in arm.pose.bones:
        if bone.parent is None or not bone.bone.use_deform or bone.bone.length * bc.unit_mm() < 100 or MASTER.search(bone.name):
            continue
        own = bone.matrix @ bone.bone.matrix_local.inverted()
        above = bone.parent.matrix @ bone.parent.bone.matrix_local.inverted()
        if (above.inverted() @ own).to_quaternion().angle > math.radians(25):
            found.append(np.array(arm.matrix_world @ bone.bone.head_local) * bc.unit_mm())
    return found


def shape_of(co, topo, mm, opposite):
    """与摆位无关的局部形状：对径、相对四周的凸凹、边长。单位毫米。"""
    normals = vertex_normals(co, topo.tris)
    mean = np.stack([np.bincount(topo.a, co[topo.b, k], topo.count) + np.bincount(topo.b, co[topo.a, k], topo.count)
                     for k in range(3)], axis=1) / topo.degree[:, None]
    bump = np.einsum("ij,ij->i", co - mean, normals) * mm
    length = np.linalg.norm(co[topo.a] - co[topo.b], axis=1) * mm
    return {"co": co, "normal": normals, "bump": bump, "length": length, "thick": opposite.distance(co) * mm}


def isolated(values, topo):
    """一个点与最接近它的邻点差多少。一串点一起凹的折痕，这个值小；孤立的尖点，这个值大。"""
    gap = values[topo.a] - values[topo.b]
    least = np.full(topo.count, np.inf)
    np.minimum.at(least, topo.a, np.abs(gap))
    np.minimum.at(least, topo.b, np.abs(gap))
    least[~np.isfinite(least)] = 0.0
    around = topo.average(values)
    return np.sign(values - around) * least


def edge_to_vertex(values, topo):
    out = np.zeros(topo.count)
    np.maximum.at(out, topo.a, values)
    np.maximum.at(out, topo.b, values)
    return out


def rest_positions(arm, body):
    """静息形：骨架切到静置姿势后求值，修形层照常参与。"""
    old = arm.data.pose_position
    arm.data.pose_position = "REST"
    bpy.context.view_layer.update()
    co, tris, _ = bc.evaluated_arrays(body, subsurf=False)
    arm.data.pose_position = old
    bpy.context.view_layer.update()
    return co, tris


def prepare(args):
    """公共的开场：找对象、挂动作、摆姿、切换层，返回样列表和静息形。"""
    scene = bpy.context.scene
    arm, body = bc.find_armature(args.armature), bc.find_mesh(args.mesh)
    bc.assign_action(arm, args.action)
    bc.apply_pose(arm, args.pose)
    bc.apply_state(arm, body, args)
    bc.describe_state(body)
    os.makedirs(args.out, exist_ok=True)
    default = None
    if args.action:
        start, end = (int(v) for v in bpy.data.actions[args.action].frame_range)
        step = max(1, math.ceil((end - start + 1) / (args.max_samples or 120)))
        default = list(range(start, end + 1, step))
        if step > 1 and not args.frames:
            print(f"[bl_scan] 动作有 {end - start + 1} 帧，按每 {step} 帧取一个样。要逐帧，用 --frames {start}:{end}:1。")
    samples = bc.sample_list(args, scene, default=default)
    rest, tris = rest_positions(arm, body)
    if len(rest) != len(body.data.vertices):
        bc.fail("有修改器改变了顶点数，逐点比较不了。用 --mod-off 关掉它（细分已自动关）再试。")
    return scene, arm, body, samples, rest, Topology(body, arm, tris)


def tag(sample):
    label = bc.sample_label(sample)
    return f"样 {sample}（{label}）" if label else f"帧 {sample}"


def where_on_body(normal, height_mm):
    """用静息时皮肤朝哪边、离地多高说明位置，免得把胸前的点当成背后的。角色面朝 -Y。"""
    if abs(normal[2]) > 0.75:
        side = "上" if normal[2] > 0 else "下"
    else:
        turn = math.degrees(math.atan2(normal[0], -normal[1])) % 360
        side = ("前", "左前", "左", "左后", "后", "右后", "右", "右前")[int((turn + 22.5) // 45) % 8]
    return f"静息时朝{side}、高 {height_mm / 10:.0f} 厘米"


def allowed_points(topo, args):
    """--only / --skip 按主导骨筛选要看的皮肤。"""
    keep = np.ones(topo.count, dtype=bool)
    if args.only:
        pattern = re.compile(args.only, re.I)
        keep &= np.array([bool(pattern.search(b)) for b in topo.bone])
    if args.skip:
        pattern = re.compile(args.skip, re.I)
        keep &= ~np.array([bool(pattern.search(b)) for b in topo.bone])
    if not keep.any():
        bc.fail("--only / --skip 把所有顶点都排除了。主导骨有：" + "、".join(sorted(set(topo.bone))[:40]))
    return keep


def load_dump(path, topo):
    if not os.path.exists(path):
        bc.fail(f"找不到 {path}。先对旧版工程跑一遍 dump。")
    data = np.load(path, allow_pickle=False)
    if data["co"].shape[1] != topo.count:
        bc.fail(f"旧版 {data['co'].shape[1]} 点，现在 {topo.count} 点，点序对不上，逐点比较不了。改用 bl_check.py 的 shots 同机位对照。")
    return data


def pair_samples(data, samples):
    """旧版记录里的样要和这次一一对应：样号和说明都相同才算同一姿势。"""
    old = {(int(s), str(l)): i for i, (s, l) in enumerate(zip(data["samples"], data["labels"]))}
    pairs = [(s, old[(s, bc.sample_label(s))]) for s in samples if (s, bc.sample_label(s)) in old]
    if not pairs:
        bc.fail("旧版记录和这次取的样没有一个对得上。两次要用同样的 --action / --frames / --cone / --combo / --around。")
    if len(pairs) < len(samples):
        print(f"[bl_scan] 注意：{len(samples)} 个样里只有 {len(pairs)} 个在旧版记录里，其余跳过。")
    return pairs


# ------------------------------------------------------------------- scan --

WAYS = [Vector((math.sin(math.radians(a)) * math.cos(math.radians(e)), -math.cos(math.radians(a)) * math.cos(math.radians(e)),
                math.sin(math.radians(e)))) for a in range(0, 360, 30) for e in (-60, -30, 0, 30, 60)]


def open_views(tree, co, normals, order):
    """从最重的点开始，找一个露在外面的点，给出两个没被挡住的观察方向：一个尽量正对，一个偏开至少 35 度。"""
    def angles(way):
        return round(math.degrees(math.atan2(way.x, -way.y)) % 360), round(math.degrees(math.asin(max(-1.0, min(1.0, way.z)))))

    for index in list(order)[:16]:
        point, normal = Vector(co[index]), Vector(normals[index])
        ways = sorted((w for w in WAYS if w.dot(normal) > 0.25), key=lambda w: -w.dot(normal))
        clear = [w for w in ways if tree.ray_cast(point + normal * 0.002 + w * 0.003, w, 10.0)[0] is None]
        if clear:
            side = next((w for w in clear if w.dot(clear[0]) < math.cos(math.radians(35))), clear[-1])
            return int(index), angles(clear[0]), angles(side), True
    first = int(order[0])
    return first, angles(Vector(normals[first])), angles(Vector(normals[first])), False


def collect(signal, sample, values, threshold, topo, keep, min_points, spots, rest_mm):
    """把一个样里超阈值的点聚成片，并进已有的同类可疑处。"""
    strength = np.where(np.isfinite(values), np.abs(values), 0.0)
    flagged = keep & (strength > threshold)
    if not flagged.any():
        return
    for group in topo.components(flagged):
        if len(group) < min_points:
            continue
        top = group[np.argmax(strength[group])]
        peak = float(values[top])
        centre = rest_mm[group].mean(axis=0)
        found = None
        for spot in spots:
            if spot["signal"] == signal and np.linalg.norm(spot["centre"] - centre) < 45 and (spot["peak"] > 0) == (peak > 0):
                found = spot
                break
        if found is None:
            found = {"signal": signal, "centre": centre, "peak": 0.0, "samples": [], "points": 0}
            spots.append(found)
        found["samples"].append(sample)
        if abs(peak) > abs(found["peak"]):
            found.update(peak=peak, sample=sample, vertex=int(top), points=len(group), centre=centre,
                         group=group[np.argsort(-strength[group])])


def cmd_scan(args):
    """扫整张皮肤和整批姿势，排出可疑处，可选直接给每一处出图。"""
    scene, arm, body, samples, rest, topo = prepare(args)
    mm = bc.unit_mm()
    keep = allowed_points(topo, args)
    limits = {name: spec[1] for name, spec in SIGNALS.items()}
    for item in args.threshold or []:
        name, _, value = item.partition("=")
        if name not in limits:
            bc.fail(f"没有名为「{name}」的信号。可用：" + "、".join(limits))
        limits[name] = float(value)
    wanted = [s.strip() for s in args.signals.split(",")] if args.signals else list(SIGNALS)
    old = load_dump(args.against, topo) if args.against else None
    old_index = dict(pair_samples(old, samples)) if old is not None else {}
    if old is not None:
        samples = [s for s in samples if s in old_index]

    opposite = Opposite(rest, topo.tris, vertex_normals(rest, topo.tris))
    still = shape_of(rest, topo, mm, opposite)
    still_old = shape_of(old["rest"].astype(np.float64), topo, mm, opposite) if old is not None else None
    solid = np.isfinite(still["thick"]) & (still["thick"] > 12) & (still["thick"] < 300)
    rest_mm = rest * mm
    girth = Girth(rest, topo, opposite, solid, mm)

    turned = sorted({b for _, pose in bc.POSES.values() for b in pose}) or ([args.sweep.split(":")[0]] if args.sweep else [])
    base_co, joint, away = None, None, None
    if turned and "牵连" in wanted:
        rigs = {b: arm.pose.bones[b] for b in turned}
        base_co = rest
        joint = np.array([np.array(arm.matrix_world @ p.bone.head_local) for p in rigs.values()])
        away = np.min(np.linalg.norm(rest[:, None, :] - joint[None], axis=2), axis=1) * mm > args.far_mm
        family = set(turned)
        for name in turned:
            family |= {c.name for c in arm.data.bones[name].children_recursive}
        away &= ~np.isin(topo.bone, list(family))

    def signals_of(co, shape, reference, solid_mask, joints):
        out = {}
        ratio = topo.average(np.where(solid_mask, shape["thick"] / reference["thick"], np.nan)) - 1.0
        lost = topo.average(np.where(solid_mask, shape["thick"] - reference["thick"], np.nan))
        ratio = np.where(np.abs(lost) > 5, ratio, 0.0)
        out["变薄"] = np.where(ratio < 0, ratio, 0.0)
        out["变厚"] = np.where(ratio > 0, ratio, 0.0)
        out["整段"] = girth.change(co, reference["co"], joints)
        out["尖坑"] = isolated(shape["bump"] - reference["bump"], topo)
        out["拉伸"] = edge_to_vertex(shape["length"] / np.maximum(reference["length"], 0.3) - 1.0, topo)
        return out

    gaps = set(np.diff(samples))
    steady = len(samples) > 2 and len(gaps) == 1 and not bc.POSES and abs(gaps.copy().pop()) <= (5 if args.sweep else 2)
    if "突跳" in wanted and not steady:
        print("[bl_scan] 这批样不是等间隔的连续帧，跳过「突跳」。查突跳要用步长 1 或 2 的帧，或步长不超过 5 度的扫掠。")
    spots, history, history_old = [], [], []
    for order, sample in enumerate(samples):
        bc.goto_sample(scene, arm, sample, args)
        co = bc.evaluated_arrays(body, subsurf=False)[0]
        shape = shape_of(co, topo, mm, opposite)
        joints = bent_joints(arm)
        values = signals_of(co, shape, still, solid, joints)
        if old is not None:
            co_old = old["co"][old_index[sample]].astype(np.float64)
            shape_old = shape_of(co_old, topo, mm, opposite)
            before = signals_of(co_old, shape_old, still_old, solid, joints)
            for name in values:  # 只留比旧版更糟的部分
                worse = np.abs(values[name]) - np.abs(before[name])
                values[name] = np.where(worse > limits[name] * 0.4, values[name], 0.0)
        if base_co is not None:
            drift = np.linalg.norm(co - base_co, axis=1) * mm
            values["牵连"] = np.where(away, drift, 0.0)
        for name, field in values.items():
            if name in wanted:
                collect(name, sample, field, limits[name], topo, keep, 1 if name == "尖坑" else args.min_points, spots, rest_mm)
        if steady and "突跳" in wanted:
            history.append((sample, shape["bump"], shape["length"]))
            if len(history) == 3:
                (_, b0, l0), (middle, b1, l1), (_, b2, l2) = history
                jump = np.maximum(np.abs(b2 - 2 * b1 + b0), edge_to_vertex(np.abs(l2 - 2 * l1 + l0), topo) * 0.5)
                collect("突跳", middle, jump, limits["突跳"], topo, keep, args.min_points, spots, rest_mm)
                history.pop(0)
        if (order + 1) % 20 == 0:
            print(f"[bl_scan] 已扫 {order + 1}/{len(samples)}")

    found = weight_islands(arm, body, topo, keep, 0.03) if old is None else []
    if found:
        print(f"\n[bl_scan] 顺带查了权重：{len(found)} 处孤岛（同一根骨的权重断成几片），排在前面的：")
        say_islands(found, 4)
    ranked = []
    for name in wanted:
        group = [s for s in spots if s["signal"] == name]
        group.sort(key=lambda s: -(abs(s["peak"]) / limits[name]) * math.sqrt(min(s["points"], 60)))
        ranked.extend(group[:args.top])
    print(f"\n[bl_scan] {len(samples)} 个样，全部 {int(keep.sum())} 个原笼点，每种信号最多列 {args.top} 处"
          + ("；只列比旧版更糟的" if old is not None else ""))
    records = []
    rest_normals = vertex_normals(rest, topo.tris)
    for number, spot in enumerate(ranked, 1):
        place = where_on_body(rest_normals[spot["vertex"]], rest_mm[spot["vertex"]][2])
        bc.goto_sample(scene, arm, spot["sample"], args)
        co, tris, _ = bc.evaluated_arrays(body, subsurf=False)
        normals = vertex_normals(co, tris)
        tree = BVHTree.FromPolygons(co.tolist(), tris.tolist(), epsilon=0.0)
        shown_at, straight, aside, visible = open_views(tree, co, normals, spot["group"])
        names, counts = np.unique(topo.bone[spot["group"]], return_counts=True)
        bones = [str(n) for n in names[np.argsort(-counts)][:3]]
        unit = SIGNALS[spot["signal"]][2]
        shown = f"{spot['peak'] * 100:+.0f}%" if unit == "比例" else (f"{spot['peak'] + 1:.1f} 倍" if unit == "倍" else f"{spot['peak']:+.1f} mm")
        first, last = spot["samples"][0], spot["samples"][-1]
        records.append({"no": number, "signal": spot["signal"], "peak": round(spot["peak"], 3), "shown": shown, "worst": spot["sample"],
                        "label": bc.sample_label(spot["sample"]), "from": first, "to": last, "hits": len(set(spot["samples"])),
                        "points": spot["points"], "bones": bones, "place": place, "focus": [round(float(v), 4) for v in co[shown_at]],
                        "view": f"{straight[0]}:{straight[1]}", "side_view": f"{aside[0]}:{aside[1]}", "visible": visible, "vertex": shown_at, "verdict": "", "seen": ""})
        print(f"  {number:>2} {spot['signal']} {shown:>9}  最重 {tag(spot['sample'])}，出现在 {len(set(spot['samples']))} 个样（{first}–{last}），"
              f"{spot['points']} 点，{'/'.join(bones)}，{place}，" + (f"看 {straight[0]}:{straight[1]} 和 {aside[0]}:{aside[1]}" if visible else "埋在压叠里，外面看不见，用 fold 剖开看"))
    if not records:
        print("  没有超过阈值的地方。这只说明这几种信号没报警，不说明形体没问题。")
    if args.shots:
        render_spots(args, scene, arm, body, records, rest, topo)
    with open(os.path.join(args.out, "spots.json"), "w", encoding="utf-8") as handle:
        json.dump(records, handle, ensure_ascii=False, indent=1)
    print(f"[bl_scan] 清单：{os.path.join(args.out, 'spots.json')}。每一处看过图以后，把 seen（看到了什么）和 verdict（缺陷 / 正常 / 拿不准）填上。")
    print("[bl_scan] 扫描对这些不敏感：局部平缓的塌陷、轮廓变直、整段错位、折痕位置不对、左右不对称。它们要靠全身图和剪影看。")


def render_spots(args, scene, arm, body, records, rest, topo):
    """每处可疑一行三格：正对着看、斜着看线框、同一片皮肤静息时的样子。"""
    picked = []
    by_signal = {}
    for record in records:
        by_signal.setdefault(record["signal"], []).append(record)
    while len(picked) < args.shots and any(by_signal.values()):  # 各种信号轮流取，不让一种占满
        for queue in by_signal.values():
            if queue and len(picked) < args.shots:
                picked.append(queue.pop(0))
    picked.sort(key=lambda r: r["no"])
    res = args.res
    size = args.size_mm / bc.unit_mm()
    camera, data = setup_studio(scene, res)
    arm.data.pose_position = "REST"
    bpy.context.view_layer.update()
    still = trim(bc.make_snapshot(body, "bl_scan_rest", False, None), topo, args.show)
    arm.data.pose_position = "POSE"
    bpy.context.view_layer.update()
    still.hide_render = True
    rest_normals = vertex_normals(rest, topo.tris)
    rest_tree = BVHTree.FromPolygons(rest.tolist(), topo.tris.tolist(), epsilon=0.0)

    def still_view(vertex):
        return open_views(rest_tree, rest, rest_normals, [vertex])[1]

    rows = []
    for record in picked:
        views = [tuple(float(v) for v in record[k].split(":")) for k in ("view", "side_view")]
        focus = np.array(record["focus"])
        bc.goto_sample(scene, arm, record["worst"], args)
        posed = trim(bc.make_snapshot(body, "bl_scan_posed", False, None), topo, args.show)
        row = [shoot(scene, camera, data, [posed], focus, *views[0], size, args.out, "a"),
               shoot(scene, camera, data, [posed], focus, *views[1], size, args.out, "b", wire=True)]
        bpy.data.objects.remove(posed, do_unlink=True)
        row.append(shoot(scene, camera, data, [still], rest[record["vertex"]], *still_view(record["vertex"]), size, args.out, "c"))
        for slot, tile in enumerate(row):
            mark_centre(tile)
            tile[:20, :] = (25, 25, 25)
            code = {"变薄": "THIN", "变厚": "THICK", "整段": "GIRTH", "尖坑": "SPIKE", "拉伸": "STRETCH", "突跳": "JUMP", "牵连": "DRAG"}[record["signal"]]
            title = f"{record['no']} {code} F{record['worst']}" if slot < 2 else f"{record['no']} REST"
            bc.draw_text(tile, 6, 5, title, color=(255, 255, 255), scale=2)
        rows.append(np.concatenate(row, axis=1))
    per_page = 3
    for page, start in enumerate(range(0, len(rows), per_page), 1):
        path = os.path.join(args.out, f"spots_p{page}.png")
        bc.save_png(path, np.concatenate(rows[start:start + per_page], axis=0))
        numbers = "、".join(str(r["no"]) for r in picked[start:start + per_page])
        print(f"[bl_scan] {os.path.basename(path)}：第 {numbers} 处。每行左起：正对、斜视线框、静息时的同一片皮肤，小圈是最重又看得见的点。")


def setup_studio(scene, res):
    """灰模棚拍：Workbench 加凹凸强调，正交相机。"""
    for obj in bpy.data.objects:
        obj.hide_render = True
    data = bpy.data.cameras.new("bl_scan_cam")
    data.type = "ORTHO"
    camera = bpy.data.objects.new("bl_scan_cam", data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    if scene.world is None:
        scene.world = bpy.data.worlds.new("bl_scan_world")
    scene.render.resolution_x = scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "Standard"
    bc.set_engine(scene, ["BLENDER_WORKBENCH"])
    display = scene.display.shading
    display.color_type = "OBJECT"
    display.show_shadows = display.show_object_outline = False
    return camera, data


def shoot(scene, camera, data, objects, focus, azimuth, elevation, size, out, name, wire=False, flat=False):
    """拍一格，返回像素。"""
    display = scene.display.shading
    display.light = "FLAT" if flat else "STUDIO"
    display.show_cavity = not flat
    if not flat:
        display.cavity_type = "BOTH"
    bc.set_background(scene, (1.0, 1.0, 1.0) if flat else (0.16, 0.20, 0.30))
    extra = None
    for obj in objects:
        obj.hide_render = False
        obj.data.materials.clear()
        obj.color = (0.0, 0.0, 0.0, 1.0) if flat else (0.78, 0.78, 0.76, 1.0)
    if wire:
        extra = bpy.data.objects.new("bl_scan_wire", objects[0].data.copy())
        extra.matrix_world = objects[0].matrix_world.copy()
        scene.collection.objects.link(extra)
        mod = extra.modifiers.new("wire", "WIREFRAME")
        mod.thickness, mod.use_replace = size * 0.004, True
        extra.color = (0.05, 0.05, 0.08, 1.0)
    az, el = math.radians(azimuth), math.radians(elevation)
    way = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    data.ortho_scale = size
    data.clip_start, data.clip_end = 0.001, size * 20 + 50
    camera.location = Vector(focus) + way * (size * 8 + 5)
    camera.rotation_euler = way.to_track_quat("Z", "Y").to_euler()
    path = os.path.join(out, f"_tile_{name}.png")
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    pixels = bc.load_png(path)[:, :, :3].copy()
    os.remove(path)
    if extra is not None:
        bpy.data.objects.remove(extra, do_unlink=True)
    for obj in objects:
        obj.hide_render = True
    return pixels


def trim(snap, topo, pattern):
    """出图时只留主导骨匹配的皮肤，去掉遮挡和不相干的部位。"""
    if not pattern:
        return snap
    wanted = re.compile(pattern, re.I)
    doomed = np.nonzero(~np.array([bool(wanted.search(b)) for b in topo.bone]))[0]
    build = bmesh.new()
    build.from_mesh(snap.data)
    build.verts.ensure_lookup_table()
    bmesh.ops.delete(build, geom=[build.verts[i] for i in doomed], context="VERTS")
    build.to_mesh(snap.data)
    build.free()
    return snap


def mark_centre(tile):
    """在画面中央画一个小圈。"""
    height, width, _ = tile.shape
    for angle in np.linspace(0, 2 * math.pi, 240):
        for radius in (17, 18):
            y, x = int(height / 2 + math.sin(angle) * radius), int(width / 2 + math.cos(angle) * radius)
            tile[y, x] = (235, 80, 40)


# ------------------------------------------------------------- dump / diff --

def cmd_dump(args):
    """把这批姿势下的原笼顶点存下来，给新版本做逐点比对。"""
    scene, arm, body, samples, rest, topo = prepare(args)
    stack = np.empty((len(samples), topo.count, 3), dtype=np.float32)
    for order, sample in enumerate(samples):
        bc.goto_sample(scene, arm, sample, args)
        stack[order] = bc.evaluated_arrays(body, subsurf=False)[0]
    path = os.path.join(args.out, "dump.npz")
    np.savez_compressed(path, co=stack, rest=rest.astype(np.float32), samples=np.array(samples),
                        labels=np.array([bc.sample_label(s) for s in samples]))
    print(f"[bl_scan] 已存 {len(samples)} 个样：{path}。新版工程用同样的取样选项跑 diff --against 这个文件。")


def cmd_diff(args):
    """同一批姿势逐点比新旧两版：没打算动的地方动了没有。"""
    scene, arm, body, samples, rest, topo = prepare(args)
    mm = bc.unit_mm()
    data = load_dump(args.against, topo)
    pairs = pair_samples(data, samples)
    keep = allowed_points(topo, args)
    intend = re.compile(args.intend, re.I) if args.intend else None
    planned = np.array([bool(intend and intend.search(b)) for b in topo.bone])
    shift = np.linalg.norm(rest - data["rest"], axis=1) * mm
    print(f"[bl_scan] 静息形：新旧最大相差 {shift.max():.2f} mm，超过 {args.min_mm:g} mm 的 {int((shift > args.min_mm).sum())} 点")
    spots, rows = [], []
    for sample, index in pairs:
        bc.goto_sample(scene, arm, sample, args)
        co = bc.evaluated_arrays(body, subsurf=False)[0]
        delta = co - data["co"][index]
        normals = vertex_normals(co, topo.tris)
        moved = np.linalg.norm(delta, axis=1) * mm
        outward = np.einsum("ij,ij->i", delta, normals) * mm
        outside = keep & ~planned
        rows.append([sample, bc.sample_label(sample), round(float(moved[keep].max()), 3),
                     round(float(moved[outside].max()), 3) if outside.any() else 0.0, int((moved[outside] > args.min_mm).sum())])
        signed = np.where(outward >= 0, moved, -moved)
        for where, mask in (("计划外", outside), ("计划内", keep & planned)):
            collect(where, sample, signed, args.min_mm, topo, mask, args.min_points, spots, rest * mm)
    with open(os.path.join(args.out, "diff.csv"), "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(["sample", "label", "max_mm", "max_outside_plan_mm", "points_outside_plan"])
        writer.writerows(rows)
    for where in ("计划外", "计划内"):
        group = sorted((s for s in spots if s["signal"] == where), key=lambda s: -abs(s["peak"]) * math.sqrt(min(s["points"], 60)))
        if where == "计划内" and not intend:
            continue
        print(f"\n[bl_scan] {where}的改动 {len(group)} 处" + ("" if intend else "（没有给 --intend，全部算计划外）"))
        for spot in group[:args.top]:
            names, counts = np.unique(topo.bone[spot["group"]], return_counts=True)
            way = "外凸" if spot["peak"] > 0 else "内收"
            print(f"  {way} {abs(spot['peak']):5.1f} mm  最重 {tag(spot['sample'])}，出现在 {len(set(spot['samples']))} 个样，{spot['points']} 点，"
                  f"{'/'.join(str(n) for n in names[np.argsort(-counts)][:3])}")
    print(f"\n[bl_scan] 逐样汇总：{os.path.join(args.out, 'diff.csv')}")
    print("[bl_scan] 计划外的每一处都要解释：是有意的连带、可接受，还是改坏了。用 bl_check.py 的 shots 在那一帧新旧同机位各出一张再定。"
          "差别为零只说明没改坏，旧缺陷照样还在。")


# ------------------------------------------------------------------ holes --

def cmd_holes(args):
    """从一格一格的机位看折缝，找能透出背景的封闭小孔。单一视角看不见的缝靠这个发现。"""
    scene = bpy.context.scene
    arm, body = bc.find_armature(args.armature), bc.find_mesh(args.mesh)
    bc.assign_action(arm, args.action)
    bc.apply_pose(arm, args.pose)
    bc.apply_state(arm, body, args)
    bc.describe_state(body)
    samples = bc.sample_list(args, scene)
    os.makedirs(args.out, exist_ok=True)
    camera, data = setup_studio(scene, args.res)
    steps = np.arange(-args.spread, args.spread + 1e-6, args.step)
    centres = [tuple(float(v) for v in token.split(":")) for token in args.around_views.split(",")]
    pixel_mm = args.size * bc.unit_mm() / args.res
    rows, worst = [], []
    for sample in samples:
        bc.goto_sample(scene, arm, sample, args)
        head, tail, _, _ = bc.bone_points(arm, args.focus_bone)
        focus = {"head": head, "mid": (head + tail) / 2, "tail": tail}[args.focus_at]
        snap = bc.make_snapshot(body, "bl_scan_hole", True, None)
        seen = []
        for azimuth, elevation in centres:
            for da in steps:
                for de in steps:
                    tile = shoot(scene, camera, data, [snap], focus, azimuth + da, elevation + de, args.size, args.out, "h", flat=True)
                    empty = tile[:, :, 0] > 127
                    hole = bc.enclosed(empty)
                    area = float(hole.sum()) * pixel_mm ** 2
                    if hole.sum() >= args.min_pixels:
                        seen.append((area, azimuth + da, elevation + de, tile, hole))
                    rows.append([sample, bc.sample_label(sample), round(azimuth + da, 1), round(elevation + de, 1), int(hole.sum()), round(area, 2)])
        bpy.data.objects.remove(snap, do_unlink=True)
        total = len(centres) * len(steps) ** 2
        if seen:
            area, azimuth, elevation, tile, hole = max(seen, key=lambda s: s[0])
            print(f"  {tag(sample)}：{total} 个机位里 {len(seen)} 个能看到封闭的透光孔，最大 {area:.1f} mm²，在 {azimuth:.0f}:{elevation:.0f}")
            picture = np.where(tile > 127, 255, 90).astype(np.uint8)
            picture[hole] = (235, 80, 40)
            bc.draw_text(picture, 6, 6, f"F{sample} {azimuth:.0f}:{elevation:.0f}", color=(20, 60, 160), scale=2)
            worst.append(picture)
        else:
            print(f"  {tag(sample)}：{total} 个机位都没有封闭的透光孔")
    with open(os.path.join(args.out, "holes.csv"), "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(["sample", "label", "azimuth", "elevation", "pixels", "area_mm2"])
        writer.writerows(rows)
    if worst:
        blank = np.full_like(worst[0], 255)
        worst += [blank] * (-len(worst) % 3)
        sheet = np.concatenate([np.concatenate(worst[i:i + 3], axis=1) for i in range(0, len(worst), 3)], axis=0)
        bc.save_png(os.path.join(args.out, "holes.png"), sheet)
        print(f"[bl_scan] 每个样最大的一处标成橙色：{os.path.join(args.out, 'holes.png')}。手臂叉腰、两腿之间这类天然的空当也会被圈成孔，看图分辨。")
    print("[bl_scan] 只认四周封闭的孔。从画面边上敞进来的缝不算在内，那种要用 bl_check.py 的 fold 看黄色窄缝。")


# ------------------------------------------------------------------- main --

# ----------------------------------------------------------------- motion --

PARTS = (("骨盆", r"^(pelvis|hips?|root_?hips?|骨盆)$|pelvis"), ("头", r"^(head|头)$|(^|[_:.])head($|[_.])"),
         ("左手", r"^hand[_.]?l$|^left_?hand$|(^|:)lefthand$"), ("右手", r"^hand[_.]?r$|^right_?hand$|(^|:)righthand$"),
         ("左脚", r"^foot[_.]?l$|^left_?foot$|(^|:)leftfoot$"), ("右脚", r"^foot[_.]?r$|^right_?foot$|(^|:)rightfoot$"))
MASTER = re.compile(r"ctrl|control|ik|pole|target|helper|twist|roll|corr|jiggle", re.I)


def pick_parts(arm, text):
    """找出骨盆、头、双手、双脚对应的骨。认不出来的让使用者用 --parts 指定。"""
    given = {}
    for item in (text or "").split(","):
        if "=" in item:
            name, bone = item.split("=", 1)
            given[name.strip()] = bone.strip()
    found = {}
    for name, pattern in PARTS:
        if name in given:
            if given[name] not in arm.pose.bones:
                bc.fail(f"--parts 里的骨 {given[name]} 不存在。")
            found[name] = given[name]
            continue
        hits = [b.name for b in arm.data.bones if re.search(pattern, b.name, re.I) and not MASTER.search(b.name)]
        if hits:
            found[name] = min(hits, key=len)
    missing = [n for n, _ in PARTS if n not in found]
    if missing:
        bc.fail("认不出这些部位的骨：" + "、".join(missing) + "。用 --parts 指定，如 骨盆=pelvis,左脚=foot_l。")
    return found


def runs(mask):
    """把布尔序列拆成连续为真的 (起, 止) 下标段，含两端。"""
    edges = np.flatnonzero(np.diff(np.concatenate([[0], mask.astype(int), [0]])))
    return [(int(a), int(b) - 1) for a, b in zip(edges[::2], edges[1::2])]


def spans(mask, loop):
    """连续为真的时段，每段是一串帧下标。循环动作把跨接缝的一段接成一段（末帧与首帧同姿，只算一次）。"""
    if not loop:
        return [list(range(a, b + 1)) for a, b in runs(mask)]
    ring = mask[:-1]
    if ring.all():
        return [list(range(len(ring)))]
    offset = int(np.flatnonzero(~ring)[0])
    return [[(i + offset) % len(ring) for i in range(a, b + 1)] for a, b in runs(np.roll(ring, -offset))]


def valleys(values, prominence):
    """曲线里明显的谷：两侧都要回升超过 prominence。"""
    found, low, high = [], 0, 0
    going_down = True
    for i, v in enumerate(values):
        if going_down:
            if v < values[low]:
                low = i
            elif v > values[low] + prominence:
                if low > 0 and max(values[: low + 1]) > values[low] + prominence:
                    found.append(low)
                going_down, high = False, i
        else:
            if v > values[high]:
                high = i
            elif v < values[high] - prominence:
                going_down, low = True, i
    return found


def second_diff(values, loop):
    """逐帧二阶差的大小，首尾补零；循环动作按首尾相接算。values 第一维是帧。"""
    if loop:
        ring = values[:-1]
        inner = np.roll(ring, -1, axis=0) - 2 * ring + np.roll(ring, 1, axis=0)
        return np.concatenate([inner, inner[:1]])
    result = np.zeros_like(values)
    result[1:-1] = values[2:] - 2 * values[1:-1] + values[:-2]
    return result


def top_frames(score, frames, count, gap=3):
    """从大到小取互相隔开的几帧。"""
    chosen = []
    for i in np.argsort(-score):
        if len(chosen) >= count or score[i] <= 0:
            break
        if all(abs(int(i) - j) >= gap for j in chosen):
            chosen.append(int(i))
    return [(frames[i], float(score[i]), i) for i in chosen]


def plot_curves(path, frames, curves, bars):
    """把几条曲线画成一张图。curves: [(英文名, 数组)]，bars: [(英文名, 布尔数组)]。"""
    width, row, left = 1200, 130, 130
    image = bc.canvas(row * len(curves) + 26 * len(bars) + 40, width)
    span = max(len(frames) - 1, 1)
    xs = left + (np.arange(len(frames)) / span) * (width - left - 20)
    y0 = 0
    for name, values in curves:
        lo, hi = float(np.min(values)), float(np.max(values))
        scale = (row - 40) / max(hi - lo, 1e-6)
        bc.draw_polyline(image, [(left, y0 + row - 10), (width - 20, y0 + row - 10)], (210, 210, 210), closed=False)
        bc.draw_polyline(image, list(zip(xs, y0 + row - 16 - (values - lo) * scale)), (30, 90, 200), closed=False)
        bc.draw_text(image, 6, y0 + 16, name, scale=2)
        bc.draw_text(image, 6, y0 + 34, f"{hi:.1f}", (120, 120, 120), scale=2)
        bc.draw_text(image, 6, y0 + row - 24, f"{lo:.1f}", (120, 120, 120), scale=2)
        y0 += row
    for name, mask in bars:
        bc.draw_text(image, 6, y0 + 6, name, scale=2)
        for a, b in runs(mask):
            image[y0 + 6:y0 + 18, int(xs[a]):int(xs[b]) + 3] = (70, 160, 90)
        y0 += 26
    step = max(1, round(len(frames) / 12))
    for i in range(0, len(frames), step):
        bc.draw_text(image, int(xs[i]) - 8, y0 + 12, str(frames[i]), scale=2)
    bc.save_png(path, image)


def cmd_motion(args):
    """把动画变成曲线和一张反常帧清单：僵硬、拖脚、连顿、抽动这些单看一帧都看不出来。"""
    if args.action and not args.frames:
        start, end = (int(v) for v in bpy.data.actions[args.action].frame_range)
        args.frames = f"{start}:{end}:1"
    elif not args.frames:
        scene = bpy.context.scene
        args.frames = f"{scene.frame_start}:{scene.frame_end}:1"
    scene, arm, body, frames, rest, topo = prepare(args)
    if len(frames) < 8 or any(b - a != 1 for a, b in zip(frames, frames[1:])):
        bc.fail("motion 要逐帧连续取样，至少 8 帧。用 --frames 起:止:1。")
    mm, parts = bc.unit_mm(), pick_parts(arm, args.parts)
    fps = scene.render.fps / scene.render.fps_base
    print("[bl_scan] 部位取的骨：" + "，".join(f"{k}={v}" for k, v in parts.items()) + f"；{len(frames)} 帧，{fps:g} 帧/秒")

    foot_points = {}
    for side in ("左脚", "右脚"):
        family = {parts[side]} | {b.name for b in arm.data.bones[parts[side]].children_recursive}
        foot_points[side] = np.flatnonzero(np.isin(topo.bone, list(family)))
        if not len(foot_points[side]):
            bc.fail(f"{side} 的骨没有带动任何皮肤，用 --parts 换一根。")
    bones = sorted(set(topo.bone) & {b.name for b in arm.pose.bones})
    groups = {b: np.flatnonzero(topo.bone == b) for b in bones}
    joints = [b.name for b in arm.data.bones if b.use_deform]
    skin = np.empty((len(frames), topo.count, 3), dtype=np.float32)
    local = np.empty_like(skin)
    heads = np.empty((len(frames), len(joints), 3), dtype=np.float32)
    spots = {k: np.empty((len(frames), 3)) for k in parts}
    for i, frame in enumerate(frames):
        bc.goto_sample(scene, arm, frame, args)
        co = bc.evaluated_arrays(body, subsurf=False)[0]
        skin[i] = co * mm
        for bone, index in groups.items():
            inverse = np.array((arm.matrix_world @ arm.pose.bones[bone].matrix).inverted())
            local[i, index] = (co[index] @ inverse[:3, :3].T + inverse[:3, 3]) * mm
        for j, name in enumerate(joints):
            heads[i, j] = (arm.matrix_world @ arm.pose.bones[name].head) * mm
        for k, name in parts.items():
            spots[k][i] = np.array(arm.matrix_world @ arm.pose.bones[name].head) * mm

    drift = skin[-1] - skin[0]
    travel = np.median(drift, axis=0)
    loop = bool(np.percentile(np.linalg.norm(drift - travel, axis=1), 95) < 5.0) and len(frames) > 12
    lowest = {s: skin[:, idx, 2].min(axis=1) for s, idx in foot_points.items()}
    ground = args.ground_mm if args.ground_mm is not None else float(np.percentile(np.minimum(*lowest.values()), 5))
    report = {"loop": loop, "fps": fps, "frames": [frames[0], frames[-1]], "ground_mm": round(ground, 1)}
    print(f"[bl_scan] {'首尾同姿，按循环算' if loop else '首尾姿势不同，按单段算'}；地面高度取 {ground:.1f} mm")

    # 脚：贴地期的水平速度减去整体地速，剩下的才是滑
    contact = {s: lowest[s] < ground + args.contact_mm for s in lowest}
    speed = {}
    for side, index in foot_points.items():
        per_frame = np.zeros((len(frames), 2))
        for i in range(1, len(frames)):
            z = skin[i, index, 2]
            sole = index[z < z.min() + 6.0]
            per_frame[i] = np.median(skin[i, sole, :2] - skin[i - 1, sole, :2], axis=0)
        per_frame[0] = per_frame[-1] if loop else per_frame[1]
        speed[side] = per_frame
    planted = np.concatenate([speed[s][contact[s]] for s in speed]) if any(c.any() for c in contact.values()) else np.zeros((1, 2))
    belt = np.median(planted, axis=0)
    in_place = float(np.linalg.norm(belt)) > 3.0 and np.linalg.norm(travel[:2]) / len(frames) < 0.3 * np.linalg.norm(belt)
    if not in_place:
        belt = np.zeros(2)
    in_place = bool(in_place)
    report["in_place"] = in_place
    print("[bl_scan] " + (f"原地动作，贴地的脚以 {np.linalg.norm(belt):.1f} mm/帧 向后走，约合 {np.linalg.norm(belt) * fps / 1000:.2f} 米/秒；滑移按偏离这个速度算" if in_place else "带位移的动作，贴地的脚应当不动"))
    steps = []
    for side in ("左脚", "右脚"):
        off = np.linalg.norm(speed[side] - belt, axis=1)
        for span in spans(contact[side], loop):
            if len(span) >= 3:
                inner = span[1:-1]
                worst = max(inner, key=lambda i: off[i])
                steps.append({"side": side, "land": frames[span[0]], "lift": frames[span[-1]], "slide_mm": round(float(sum(off[i] for i in inner)), 1),
                              "worst_frame": frames[worst], "worst_mm": round(float(off[worst]), 1), "a": span[0]})
        lifts = [s for s in spans(~contact[side], loop) if len(s) >= 4]
        for span in lifts:
            cut = max(1, len(span) // 4)
            low = min(span[cut:-cut], key=lambda i: lowest[side][i])
            print(f"  {side} 摆动 帧 {frames[span[0]]}–{frames[span[-1]]}：中段最低离地 {lowest[side][low] - ground:.1f} mm（帧 {frames[low]}），"
                  f"最高 {max(lowest[side][i] for i in span) - ground:.1f} mm")
            report.setdefault("swing", []).append({"side": side, "frames": [frames[span[0]], frames[span[-1]]], "mid_low_mm": round(float(lowest[side][low] - ground), 1)})
        if not lifts:
            print(f"  {side}：离地没有超过 {args.contact_mm:g} mm 的时段。人在移动的话就是一直贴着地拖")
    for s in steps:
        print(f"  {s['side']} 贴地 帧 {s['land']}–{s['lift']}：累计滑移 {s['slide_mm']} mm，最重在帧 {s['worst_frame']}（{s['worst_mm']} mm/帧）")
    flight = ~(contact["左脚"] | contact["右脚"])
    if flight.any() and not flight.all():
        print("  双脚同时离地：" + "，".join(f"帧 {frames[s[0]]}–{frames[s[-1]]}" for s in spans(flight, loop)) + "。跑有腾空，走没有")

    # 骨盆和头的起伏
    pelvis, head = spots["骨盆"][:, 2], spots["头"][:, 2]
    dips = valleys(np.concatenate([pelvis[:-1]] * 2) if loop else pelvis, args.dip_mm)
    if loop:
        dips = sorted({d % (len(frames) - 1) for d in dips})
    lands = sorted(s["a"] for s in steps if s["a"] > 0 or loop)
    print(f"  骨盆起伏 {np.ptp(pelvis):.1f} mm，头起伏 {np.ptp(head):.1f} mm；骨盆的谷在帧 " + ("、".join(str(frames[d]) for d in dips) or "（没有）")
          + (f"；落脚 {len(lands)} 次，谷 {len(dips)} 个" + ("，谷比落脚多，有一步两顿的嫌疑" if lands and len(dips) > len(lands) else "") if lands else ""))
    report["pelvis"] = {"range_mm": round(float(np.ptp(pelvis)), 1), "dips": [frames[d] for d in dips], "lands": [frames[i] for i in lands]}
    if len(lands) >= 4 and not loop:
        rows = [(b - a, float(np.ptp(pelvis[a:b + 1])), float(np.ptp(np.linalg.norm(spots["左手"][a:b + 1] - spots["骨盆"][a:b + 1], axis=1)))) for a, b in zip(lands, lands[1:])]
        spread = np.std(rows, axis=0) / np.maximum(np.mean(rows, axis=0), 1e-6) * 100
        print(f"  步与步之间的差异：步时 {spread[0]:.0f}%，骨盆起伏 {spread[1]:.0f}%，摆手幅度 {spread[2]:.0f}%" + ("。三项都不到 5%，看着会很机械" if (spread < 5).all() else ""))
        report["step_spread_percent"] = [round(float(v), 1) for v in spread]

    # 同起同停、定住不动
    pace = {k: np.concatenate([[0.0], np.linalg.norm(np.diff(v, axis=0), axis=1)]) for k, v in spots.items()}
    moving = {k: v > max(0.15 * np.percentile(v, 90), 0.3) for k, v in pace.items()}
    for word, sign in (("起", 1), ("停", -1)):
        hits = np.zeros(len(frames), int)
        for k, m in moving.items():
            change = np.flatnonzero(np.diff(m.astype(int)) == sign) + 1
            for c in change:
                hits[max(0, c - 1):c + 2] += 1
        full = [a for a, b in runs(hits >= 5)]
        if full and not loop:
            print(f"  六个部位里五个以上几乎同一帧{word}：帧 " + "、".join(str(frames[min(a + 1, len(frames) - 1)]) for a in full) + "。人动起来各部位有先后")
            report[f"together_{'start' if sign > 0 else 'stop'}"] = [frames[a] for a in full]
    still = np.concatenate([[False], np.percentile(np.linalg.norm(np.diff(skin, axis=0), axis=2), 95, axis=1) < 0.05])
    frozen = [(a, b) for a, b in runs(still) if b - a + 1 >= max(4, fps * 0.25)]
    if frozen:
        print("  全身完全不动：" + "，".join(f"帧 {frames[a]}–{frames[b]}" for a, b in frozen) + "。停住也应当有呼吸和余动")
        report["frozen"] = [[frames[a], frames[b]] for a, b in frozen]

    # 皮肤抽动：在主导骨的坐标里看，扣掉了肢体本身的运动
    keep = allowed_points(topo, args)
    jerk = np.linalg.norm(second_diff(local, loop), axis=2)
    jerk[:, ~keep] = 0
    ranked = -np.sort(-jerk, axis=1)[:, :8]
    score = ranked[:, min(4, ranked.shape[1] - 1)]
    typical = float(np.median(score))
    print(f"  皮肤相对骨骼的突变（平时 {typical:.2f} mm），最大的几帧：")
    report["skin"] = []
    for frame, value, i in top_frames(score, frames, args.top):
        index = np.argsort(-jerk[i])[:8]
        names, counts = np.unique(topo.bone[index], return_counts=True)
        where = "/".join(str(n) for n in names[np.argsort(-counts)][:3])
        print(f"    帧 {frame}：{value:.2f} mm，{value / max(typical, 0.01):.0f} 倍于平时，{where}")
        report["skin"].append({"frame": frame, "mm": round(value, 2), "bones": where})
    bend = np.linalg.norm(second_diff(heads, loop), axis=2)
    print("  关节位置的顿点（二阶差），最大的几帧：")
    report["joints"] = []
    for frame, value, i in top_frames(bend.max(axis=1), frames, args.top):
        name = joints[int(np.argmax(bend[i]))]
        print(f"    帧 {frame}：{value:.1f} mm，{name}")
        report["joints"].append({"frame": frame, "mm": round(value, 1), "bone": name})

    table = {"pelvis_z": pelvis, "head_z": head, "foot_l_clear": lowest["左脚"] - ground, "foot_r_clear": lowest["右脚"] - ground,
             "hand_l_speed": pace["左手"], "hand_r_speed": pace["右手"], "skin_jerk": score, "joint_jerk": bend.max(axis=1)}
    with open(os.path.join(args.out, "motion.csv"), "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(["frame", *table, "contact_l", "contact_r"])
        for i, frame in enumerate(frames):
            writer.writerow([frame, *(round(float(v[i]), 3) for v in table.values()), int(contact["左脚"][i]), int(contact["右脚"][i])])
    plot_curves(os.path.join(args.out, "motion.png"), frames, [(k.replace("_", " "), v) for k, v in table.items()],
                [("CONTACT L", contact["左脚"]), ("CONTACT R", contact["右脚"])])
    with open(os.path.join(args.out, "motion.json"), "w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=1, default=float)
    if args.against:
        with open(args.against, encoding="utf-8") as handle:
            old = json.load(handle)
        print("\n[bl_scan] 和旧版并排（压低一项时看另一项有没有变坏）：")
        lows = [[s["mid_low_mm"] for s in r.get("swing", [])] for r in (old, report)]
        for name, a, b in (("骨盆起伏 mm", old["pelvis"]["range_mm"], report["pelvis"]["range_mm"]),
                           ("骨盆谷数", len(old["pelvis"]["dips"]), len(report["pelvis"]["dips"])),
                           ("摆动脚中段最低离地 mm", min(lows[0], default=None), min(lows[1], default=None)),
                           ("皮肤突变最大 mm", old["skin"][0]["mm"] if old["skin"] else 0, report["skin"][0]["mm"] if report["skin"] else 0)):
            print(f"    {name}：{a} → {b}")
    print(f"\n[bl_scan] 曲线图 {os.path.join(args.out, 'motion.png')}，逐帧数据 motion.csv。")
    print("[bl_scan] 这些帧只是最突出的，不等于有错。每一帧连同前后各两帧出图看过再定。像不像、有没有重量，数字答不了："
          "用不动的机位从头到尾看一遍，先写下最怪的三处。")


# ----------------------------------------------------------------- mirror --

LIMBS = (("大腿", r"thigh|up_?leg|upper_?leg|大腿"), ("小腿", r"calf|shin|lower_?leg|(left|right)leg$|小腿"), ("脚", r"foot|ankle|脚"),
         ("上臂", r"upper_?arm|(left|right)arm$|上臂"), ("前臂", r"lower_?arm|fore_?arm|前臂"), ("手", r"hand|wrist|手"))


def limb_bones(arm, text):
    """标准动作要转的六根骨，只取一侧：另一侧由镜像摆姿代劳。"""
    if text:
        chosen = [b.strip() for b in text.split(",") if b.strip()]
        for name in chosen:
            if name not in arm.pose.bones or (bc.other_side(name) or "") not in arm.pose.bones:
                bc.fail(f"骨「{name}」不存在，或者找不到它在另一侧的同名骨。")
        return chosen
    chosen = []
    for label, pattern in LIMBS:
        found = [b.name for b in arm.data.bones if b.use_deform and re.search(pattern, b.name, re.I)
                 and not MASTER.search(b.name) and (bc.other_side(b.name) or "") in arm.data.bones]
        if found:
            best = min(found, key=lambda n: (len(n), n))
            chosen.append(min(best, bc.other_side(best)))
        else:
            print(f"[bl_scan] 没认出{label}的骨，这一段没有摆。用 --bones 一侧的骨名,… 指定。")
    if not chosen:
        bc.fail("一根肢体骨都没认出来，用 --bones 指定一侧的骨名。")
    return chosen


def pose_state(arm):
    """记下每根骨的局部姿势和数值开关。"""
    def numbers(holder):
        return {k: holder[k] for k in holder.keys() if isinstance(holder[k], (int, float))}
    return {b.name: (b.matrix_basis.copy(), numbers(b)) for b in arm.pose.bones}, numbers(arm)


def put_state(arm, state, flip):
    """摆回记下的姿势；flip 时左右对调并镜像。"""
    bones, switches = state
    turn = Matrix.Diagonal((-1, 1, 1, 1))
    for name, (basis, numbers) in bones.items():
        target = (bc.other_side(name) or name) if flip else name
        bone = arm.pose.bones.get(target)
        if bone is None:
            continue
        if flip:
            source = arm.data.bones[name].matrix_local.to_3x3().to_4x4()
            rest = arm.data.bones[target].matrix_local.to_3x3().to_4x4()
            basis = rest.inverted() @ turn @ source @ basis @ source.inverted() @ turn @ rest
        bone.matrix_basis = basis
        for key, value in numbers.items():
            if key in bone.keys():
                bone[key] = value
    for key, value in switches.items():
        target = (bc.other_side(key) or key) if flip else key
        if target in arm.keys():
            arm[target] = value
    arm.update_tag()
    bpy.context.view_layer.update()


def one_sided(arm, body):
    """只有一侧才有的骨、顶点组、形态键、修改器和开关。"""
    keys = body.data.shape_keys
    pools = (("骨", [b.name for b in arm.data.bones]), ("顶点组", [g.name for g in body.vertex_groups]),
             ("形态键", [k.name for k in keys.key_blocks] if keys else []), ("修改器", [m.name for m in body.modifiers]),
             ("骨架上的开关", [k for k in arm.keys()]))
    return {label: bc.lonely(names) for label, names in pools}


def weight_gap(arm, body, pair, other=None):
    """每点和它配对点的权重差：最大差值、是哪根骨、两边各是多少。不给 other 时比镜像点，骨名左右对调。"""
    deform = {b.name for b in arm.data.bones if b.use_deform}

    def read(obj):
        names = {g.index: g.name for g in obj.vertex_groups if g.name in deform}
        rows = []
        for vert in obj.data.vertices:
            row = {names[g.group]: g.weight for g in vert.groups if g.group in names and g.weight > 0}
            total = sum(row.values()) or 1.0
            rows.append({k: v / total for k, v in row.items()})
        return rows

    table = read(body)
    far = read(other) if other else table
    gap, detail = np.zeros(len(table)), {}
    for index, mate in enumerate(pair):
        if mate < 0:
            continue
        mine, theirs = table[index], {(k if other else bc.other_side(k) or k): v for k, v in far[mate].items()}
        worst = max(set(mine) | set(theirs), key=lambda k: abs(mine.get(k, 0) - theirs.get(k, 0)), default=None)
        if worst is not None:
            gap[index] = mine.get(worst, 0) - theirs.get(worst, 0)
            detail[index] = (worst, mine.get(worst, 0), theirs.get(worst, 0))
    return gap, detail


def weight_islands(arm, body, topo, keep, floor):
    """同一根骨的权重本该连成一片。离开主片单独存在的，多半是多刷或漏刷出来的。"""
    deform = {b.name: b for b in arm.data.bones if b.use_deform}
    names = {g.index: g.name for g in body.vertex_groups if g.name in deform}
    fields = {}
    for vert in body.data.vertices:
        pairs = [(names[g.group], g.weight) for g in vert.groups if g.group in names and g.weight > 0]
        total = sum(w for _, w in pairs) or 1.0
        for name, weight in pairs:
            if weight / total > floor:
                fields.setdefault(name, {})[vert.index] = weight / total
    rest = np.array([body.matrix_world @ v.co for v in body.data.vertices])
    found = []
    for name, field in fields.items():
        flagged = np.zeros(topo.count, bool)
        flagged[list(field)] = True
        pieces = sorted(topo.components(flagged), key=lambda g: -sum(field[int(i)] for i in g))
        if len(pieces) < 2:
            continue
        head, tail = np.array(arm.matrix_world @ deform[name].head_local), np.array(arm.matrix_world @ deform[name].tail_local)
        way = tail - head
        for piece in pieces[1:]:
            if len(piece) < 3 or not keep[piece].any():
                continue
            share = np.clip((rest[piece] - head) @ way / max(way @ way, 1e-12), 0, 1)
            arms = np.linalg.norm(rest[piece] - head - share[:, None] * way, axis=1) * bc.unit_mm()
            peak = max(field[int(i)] for i in piece)
            near, counts = np.unique(topo.bone[piece], return_counts=True)
            found.append({"bone": name, "points": len(piece), "peak": round(peak, 3), "near": str(near[np.argmax(counts)]), "away_mm": round(float(np.median(arms)), 1)})
    return sorted(found, key=lambda f: -f["peak"] * f["away_mm"] * math.sqrt(f["points"]))


def say_islands(found, top):
    for item in found[:top]:
        print(f"  {item['bone']}：在 {item['near']} 一带单独有 {item['points']} 点，最高 {item['peak'] * 100:.0f}%，离这根骨约 {item['away_mm']:.0f} mm")


def cmd_islands(args):
    """静态查权重：离开主片的孤岛；给了 --ref-mesh 时再和工程里留着的参考网格逐点比。"""
    arm, body = bc.find_armature(args.armature), bc.find_mesh(args.mesh)
    _, tris = rest_positions(arm, body)
    topo = Topology(body, arm, tris)
    keep = allowed_points(topo, args)
    os.makedirs(args.out, exist_ok=True)
    found = weight_islands(arm, body, topo, keep, args.min_weight)
    print(f"[bl_scan] 权重孤岛 {len(found)} 处（同一根骨的权重断成几片，离开主片的那些）：")
    say_islands(found, args.top)
    report = {"islands": found}
    if args.ref_mesh:
        other = bpy.data.objects.get(args.ref_mesh) or next((o for o in bpy.data.objects if o.type == "MESH" and re.search(args.ref_mesh, o.name)), None)
        if other is None:
            bc.fail(f"没有网格匹配「{args.ref_mesh}」。用 bl_check.py list 看名字。")
        tree = KDTree(len(other.data.vertices))
        for vert in other.data.vertices:
            tree.insert(other.matrix_world @ vert.co, vert.index)
        tree.balance()
        pair = np.full(topo.count, -1)
        for vert in body.data.vertices:
            _, index, distance = tree.find(body.matrix_world @ vert.co)
            if distance * bc.unit_mm() < 0.5:
                pair[vert.index] = index
        gap, detail = weight_gap(arm, body, pair, other)
        groups = sorted(topo.components(keep & (np.abs(gap) > args.min_weight)), key=lambda g: -np.abs(gap[g]).max() * math.sqrt(len(g)))
        print(f"\n[bl_scan] 和「{other.name}」比：{int((pair >= 0).sum())}/{topo.count} 点对得上，权重不同的 {len(groups)} 片：")
        report["reference"] = []
        for group in groups[:args.top]:
            worst = int(group[np.argmax(np.abs(gap[group]))])
            bone, mine, theirs = detail[worst]
            print(f"  {len(group)} 点，在 {topo.bone[worst]} 一带：{bone} 现在 {mine * 100:.1f}%，参考 {theirs * 100:.1f}%")
            report["reference"].append({"points": len(group), "near": str(topo.bone[worst]), "bone": bone, "here": round(mine, 4), "there": round(theirs, 4)})
        print("[bl_scan] 参考网格可能更旧也可能更新，差异只说明两边不一样。哪边对，摆姿看形。")
    with open(os.path.join(args.out, "islands.json"), "w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=1, default=float)
    print("[bl_scan] 孤岛不一定是错：辅助骨有时故意隔开。拿不准就用 bl_check.py 的 --drop-weight 把它拿掉再看形。")


def cmd_mirror(args):
    """左右两侧互为参照：没有旧版、不知道改了什么时，先看哪一侧和另一侧不一样。"""
    scene = bpy.context.scene
    arm, body = bc.find_armature(args.armature), bc.find_mesh(args.mesh)
    bc.assign_action(arm, args.action)
    bc.apply_pose(arm, args.pose)
    bc.apply_state(arm, body, args)
    bc.describe_state(body)
    os.makedirs(args.out, exist_ok=True)
    mm = bc.unit_mm()
    if any(getattr(args, k, None) for k in ("sweep", "preset", "cone", "combo", "around", "frames")):
        samples = bc.sample_list(args, scene)
    elif args.action:
        start, end = (int(v) for v in bpy.data.actions[args.action].frame_range)
        samples = list(range(start, end + 1, max(1, math.ceil((end - start + 1) / 60))))
    else:
        bones, batch = limb_bones(arm, args.bones), []
        for name in bones:
            deep = re.search(LIMBS[1][1] + "|" + LIMBS[4][1], name, re.I)
            for axis, unit in (("x", (1, 0, 0)), ("y", (0, 1, 0)), ("z", (0, 0, 1))):
                for angle in ((-110, -60, 60, 110) if deep and axis != "y" else (-60, 60)):
                    batch.append((f"{name}.{axis}={angle}", {name: angle, "axis": unit}))
        bc.POSES.clear()
        base = {b: bc.bone_quat(arm, b).copy() for b in bones}
        for i, (label, turn) in enumerate(batch, 1):
            name = label.split(".")[0] if label.split(".")[0] in base else label.rsplit(".", 1)[0]
            quats = {b: q.copy() for b, q in base.items()}
            quats[name] = quats[name] @ Quaternion(Vector(turn["axis"]), math.radians(turn[name]))
            bc.POSES[i] = (label, quats)
        samples = list(bc.POSES)
        print(f"[bl_scan] 没给姿势，用标准动作：{'、'.join(bones)} 各绕自己的三个轴来回转，共 {len(samples)} 个样。有的方向人做不到，这里只比左右是否一致。")

    rest, tris = rest_positions(arm, body)
    topo = Topology(body, arm, tris)
    keep = allowed_points(topo, args)
    heads = [(np.array(arm.matrix_world @ b.head_local), np.array(arm.matrix_world @ arm.data.bones[bc.other_side(b.name)].head_local))
             for b in arm.data.bones if (bc.other_side(b.name) or "") in arm.data.bones]
    if not heads:
        bc.fail("骨名看不出左右（认 _l/_r、.L/.R、left/right、左/右），没法比。")
    plane = float(np.median([(a[0] + b[0]) / 2 for a, b in heads]))
    flip = np.array([-1.0, 1.0, 1.0])
    offset = np.array([2 * plane, 0.0, 0.0])
    tree = KDTree(topo.count)
    for index, point in enumerate(rest):
        tree.insert(point, index)
    tree.balance()
    pair = np.full(topo.count, -1)
    for index, point in enumerate(rest):
        _, mate, distance = tree.find(Vector(point * flip + offset))
        if distance * mm <= args.pair_mm:
            pair[index] = mate
    paired = pair >= 0
    paired &= np.where(paired, pair[pair] == np.arange(topo.count), False)
    print(f"[bl_scan] 对称面 x = {plane:.4f}，{int(paired.sum())}/{topo.count} 点找到镜像点" + (
        "。配不上的多，说明网格两侧布线不同，下面只能看配上的部分" if paired.mean() < 0.9 else ""))
    pair[~paired] = -1
    mate = np.where(paired, pair, 0)

    lone = one_sided(arm, body)
    print("\n[bl_scan] 只有一侧才有的东西：")
    for label, names in lone.items():
        if names:
            print(f"  {label}：" + "、".join(names[:12]) + (f" 等 {len(names)} 个" if len(names) > 12 else ""))
    if not any(lone.values()):
        print("  没有")

    away = np.where(paired, np.linalg.norm(rest - (rest[mate] * flip + offset), axis=1) * mm, 0.0)
    print(f"\n[bl_scan] 静息形左右最大差 {away.max():.2f} mm，超过 {args.min_mm:g} mm 的 {int((away > args.min_mm).sum())} 点")
    gap, detail = weight_gap(arm, body, pair)
    groups = [g for g in topo.components(keep & (np.abs(gap) > args.min_weight))]
    groups.sort(key=lambda g: -np.abs(gap[g]).max() * math.sqrt(len(g)))
    print(f"[bl_scan] 权重左右差超过 {args.min_weight:g} 的 {len(groups)} 片（两侧各算一次）：")
    records = {"one_sided": lone, "weights": [], "posed": []}
    for group in groups[:args.top]:
        top = group[np.argmax(np.abs(gap[group]))]
        bone, mine, theirs = detail[int(top)]
        print(f"  {len(group)} 点，在 {topo.bone[top]} 一带：{bone} 这侧 {mine * 100:.1f}%，另一侧对应 {theirs * 100:.1f}%")
        records["weights"].append({"points": len(group), "near": str(topo.bone[top]), "bone": bone, "here": round(mine, 4), "there": round(theirs, 4)})

    opposite = Opposite(rest, topo.tris, vertex_normals(rest, topo.tris))
    thick = opposite.distance(rest) * mm
    solid = np.isfinite(thick) & (thick > 12) & (thick < 300)
    girth = Girth(rest, topo, opposite, solid, mm)
    states, here, there = {}, {}, {}
    for sample in samples:
        bc.goto_sample(scene, arm, sample, args)
        states[sample] = pose_state(arm)
        here[sample] = bc.evaluated_arrays(body, subsurf=False)[0].astype(np.float32)
    if arm.animation_data:
        arm.animation_data.action = None
    spots, idle = [], []
    for sample in samples:
        put_state(arm, states[sample], True)
        there[sample] = bc.evaluated_arrays(body, subsurf=False)[0].astype(np.float32)
        if sample in bc.POSES and np.linalg.norm(there[sample] - rest, axis=1).max() * mm < 1:
            idle.append(bc.sample_label(sample))
        delta = np.where(paired[:, None], here[sample] - (there[sample][mate] * flip + offset), 0.0)
        extra = np.maximum(np.linalg.norm(delta, axis=1) * mm - away, 0.0)
        outward = np.einsum("ij,ij->i", delta, vertex_normals(here[sample].astype(np.float64), topo.tris))
        collect("左右", sample, np.where(outward >= 0, extra, -extra), args.min_mm, topo, keep & paired, 1, spots, rest * mm)
    if idle:
        print(f"[bl_scan] 这些样摆了没有动：{'、'.join(idle[:6])}。这几根骨可能由控制器驱动，改用 --action 或 --pose。")
    spots.sort(key=lambda s: -abs(s["peak"]) * math.sqrt(min(s["points"], 60)))
    print(f"\n[bl_scan] {len(samples)} 个样，左右互为镜像地摆，形状差超过 {args.min_mm:g} mm 的 {len(spots)} 处：")
    for number, spot in enumerate(spots[:args.top], 1):
        sample, group = spot["sample"], spot["group"]
        names, counts = np.unique(topo.bone[group], return_counts=True)
        bones = [str(n) for n in names[np.argsort(-counts)][:3]]
        mine = girth.change(here[sample].astype(np.float64), rest)[spot["vertex"]]
        theirs = girth.change(there[sample].astype(np.float64), rest)[mate[spot["vertex"]]]
        way = "外凸" if spot["peak"] > 0 else "内收"
        print(f"  {number:>2} 比另一侧{way} {abs(spot['peak']):5.1f} mm  最重 {tag(sample)}，出现在 {len(set(spot['samples']))} 个样，{spot['points']} 点，"
              f"{'/'.join(bones)}；这一截体积相对静息：本侧 {mine * 100:+.0f}%，另一侧 {theirs * 100:+.0f}%")
        records["posed"].append({"no": number, "peak_mm": round(spot["peak"], 2), "worst": sample, "label": bc.sample_label(sample), "points": spot["points"],
                                 "bones": bones, "girth_here": round(float(mine), 3), "girth_there": round(float(theirs), 3), "vertex": spot["vertex"], "seen": "", "verdict": ""})
    if not spots:
        print("  没有。只说明两侧一致，两侧可以一起错。")
    if args.shots and spots:
        shoot_pairs(args, scene, arm, body, records["posed"][:args.shots], spots, states, here, topo)
    with open(os.path.join(args.out, "mirror.json"), "w", encoding="utf-8") as handle:
        json.dump(records, handle, ensure_ascii=False, indent=1, default=float)
    print(f"\n[bl_scan] 清单：{os.path.join(args.out, 'mirror.json')}")
    print("[bl_scan] 哪一侧错，看图和静息定，差异也可能是有意的。两侧一模一样地坏，这里一处也不会报，所以它代替不了 scan 和冷读。")


def shoot_pairs(args, scene, arm, body, records, spots, states, here, topo):
    """每处一行两格：左格本侧，右格是另一侧摆镜像姿势再左右翻过来，两格可以直接对着看。"""
    camera, data = setup_studio(scene, args.res)
    size, rows = args.size_mm / bc.unit_mm(), []
    for record, spot in zip(records, spots):
        co = here[record["worst"]].astype(np.float64)
        normals = vertex_normals(co, topo.tris)
        shown, view, _, _ = open_views(BVHTree.FromPolygons(co.tolist(), topo.tris.tolist(), epsilon=0.0), co, normals, spot["group"])
        row, flip = [], np.array([-1.0, 1.0, 1.0])
        plane = None
        for mirrored in (False, True):
            put_state(arm, states[record["worst"]], mirrored)
            posed = trim(bc.make_snapshot(body, "bl_scan_pair", False, None), topo, args.show)
            focus = co[shown]
            if mirrored:
                heads = [((arm.matrix_world @ b.head_local).x + (arm.matrix_world @ arm.data.bones[bc.other_side(b.name)].head_local).x) / 2
                         for b in arm.data.bones if (bc.other_side(b.name) or "") in arm.data.bones]
                plane = float(np.median(heads))
                focus = focus * flip + np.array([2 * plane, 0.0, 0.0])
            tile = shoot(scene, camera, data, [posed], focus, -view[0] if mirrored else view[0], view[1], size, args.out, "m", wire=True)
            bpy.data.objects.remove(posed, do_unlink=True)
            tile = tile[:, ::-1].copy() if mirrored else tile
            mark_centre(tile)
            tile[:20, :] = (25, 25, 25)
            bc.draw_text(tile, 6, 5, f"{record['no']} F{record['worst']} " + ("OTHER SIDE FLIPPED" if mirrored else "THIS SIDE"), color=(255, 255, 255), scale=2)
            row.append(tile)
        rows.append(np.concatenate(row, axis=1))
    for page, start in enumerate(range(0, len(rows), 3), 1):
        bc.save_png(os.path.join(args.out, f"mirror_p{page}.png"), np.concatenate(rows[start:start + 3], axis=0))
        print(f"[bl_scan] mirror_p{page}.png：左格本侧，右格是另一侧翻过来的样子，小圈是同一处。")

def main():
    raw = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="bl_scan", description="全身可疑处扫描、新旧逐点比对、透光孔搜索")
    sub = parser.add_subparsers(dest="cmd", required=True)

    def common(p):
        p.add_argument("--mesh", help="网格物体名，默认取带骨架修改器且顶点最多的")
        p.add_argument("--armature", help="骨架物体名，默认取骨最多的")
        p.add_argument("--action", help="动作名；不给 --frames 时均匀取到 --max-samples 个样，默认 120")
        p.add_argument("--pose", help="摆姿 JSON，同 bl_check.py")
        p.add_argument("--sweep", help="单骨扫掠：骨名:轴:起:止:步")
        bc.add_pose_batches(p)
        p.add_argument("--frames", help="帧号：90,130 或 1:130:2")
        p.add_argument("--out", default=bc.default_out("bl_scan"), help="输出目录，默认在系统临时目录")
        p.add_argument("--mod-on")
        p.add_argument("--mod-off")
        p.add_argument("--set", action="append", help="名=值，内存里改强度开关")
        p.add_argument("--drop-weight", action="append", help="内存里拿掉一些骨的权重：骨名正则[@参照骨:起mm[:止mm]]")

    def region(p):
        p.add_argument("--only", help="只看主导骨匹配这个正则的皮肤")
        p.add_argument("--skip", help="跳过主导骨匹配这个正则的皮肤，如 toe|finger|eye")
        p.add_argument("--min-points", type=int, default=2, help="少于这么多点的不列，「尖坑」不受此限")
        p.add_argument("--top", type=int, default=8, help="每类最多列几处")

    p = sub.add_parser("scan", help="扫整张皮肤和整批姿势，排出可疑处")
    common(p)
    region(p)
    p.add_argument("--signals", help="只查这几种，逗号分隔：" + "、".join(SIGNALS))
    p.add_argument("--threshold", action="append", help="改阈值，如 变薄=0.2")
    p.add_argument("--far-mm", type=float, default=220.0, help="「牵连」：离转动关节超过这么远才算远处")
    p.add_argument("--against", help="旧版 dump.npz；给了就只列比旧版更糟的地方")
    p.add_argument("--shots", type=int, default=0, help="给排在前面的几处直接出图")
    p.add_argument("--size-mm", type=float, default=170.0, help="出图时每格的边长")
    p.add_argument("--res", type=int, default=420, help="每格像素")
    p.add_argument("--show", help="出图时只留主导骨匹配这个正则的皮肤。--only 只管挑哪些点，不管画面里露出什么")
    p.set_defaults(func=cmd_scan)

    p = sub.add_parser("dump", help="存下这批姿势的顶点，给新版比对")
    common(p)
    p.set_defaults(func=cmd_dump)

    p = sub.add_parser("diff", help="同一批姿势逐点比新旧两版")
    common(p)
    region(p)
    p.add_argument("--against", required=True, help="旧版 dump.npz")
    p.add_argument("--intend", help="这一轮打算改的区域，主导骨名的正则；其余算计划外")
    p.add_argument("--min-mm", type=float, default=1.0, help="位移超过多少毫米才算动了")
    p.set_defaults(func=cmd_diff)

    p = sub.add_parser("holes", help="一格一格换机位找透光孔")
    common(p)
    p.add_argument("--focus-bone", required=True, help="镜头对准的骨，默认取头端")
    p.add_argument("--focus-at", choices=["head", "mid", "tail"], default="head")
    p.add_argument("--size", type=float, default=0.3, help="画面边长（场景单位）")
    p.add_argument("--around-views", default="0:0,90:0,180:0,270:0", help="围绕哪几个机位搜，方位角:仰角")
    p.add_argument("--spread", type=float, default=24.0, help="每个机位四周偏开多少度")
    p.add_argument("--step", type=float, default=12.0, help="每隔多少度拍一张")
    p.add_argument("--res", type=int, default=300)
    p.add_argument("--min-pixels", type=int, default=4)
    p.set_defaults(func=cmd_holes)

    p = sub.add_parser("motion", help="动画体检：骨盆与头的起伏、落脚与滑移、摆动脚离地、步间差异、皮肤抽动、关节顿点")
    common(p)
    p.add_argument("--only", help="皮肤抽动只看主导骨匹配这个正则的皮肤")
    p.add_argument("--skip", help="皮肤抽动跳过主导骨匹配这个正则的皮肤，如 hair|breast|eye")
    p.add_argument("--parts", help="认不出骨名时指定：骨盆=…,头=…,左手=…,右手=…,左脚=…,右脚=…")
    p.add_argument("--ground-mm", type=float, help="地面高度，默认取双脚最低处")
    p.add_argument("--contact-mm", type=float, default=12.0, help="脚底离地低于多少算贴地")
    p.add_argument("--dip-mm", type=float, default=2.0, help="骨盆两侧都回升超过多少才算一个谷")
    p.add_argument("--top", type=int, default=5)
    p.add_argument("--against", help="旧版的 motion.json，关键读数并排列出")
    p.set_defaults(func=cmd_motion)

    p = sub.add_parser("islands", help="静态查权重：离开主片的孤岛；可和工程里的参考网格逐点比")
    common(p)
    region(p)
    p.add_argument("--min-weight", type=float, default=0.03, help="权重低于多少不算")
    p.add_argument("--ref-mesh", help="工程里留着的参考网格，名字或正则")
    p.set_defaults(func=cmd_islands)

    p = sub.add_parser("mirror", help="左右两侧互为参照，找只有一侧才有的东西和摆出来不一样的形")
    common(p)
    region(p)
    p.add_argument("--bones", help="标准动作转哪几根骨，写一侧的骨名，逗号分隔；默认认大腿、小腿、脚、上臂、前臂、手")
    p.add_argument("--min-mm", type=float, default=1.0, help="形状差超过多少毫米才列")
    p.add_argument("--min-weight", type=float, default=0.02, help="权重差超过多少才列")
    p.add_argument("--pair-mm", type=float, default=3.0, help="镜像点相距多少毫米以内才算配上")
    p.add_argument("--shots", type=int, default=0, help="给排在前面的几处出左右对照图")
    p.add_argument("--size-mm", type=float, default=170.0, help="出图时每格的边长")
    p.add_argument("--res", type=int, default=420, help="每格像素")
    p.add_argument("--show", help="出图时只留主导骨匹配这个正则的皮肤。--only 只管挑哪些点，不管画面里露出什么")
    p.set_defaults(func=cmd_mirror)

    args = parser.parse_args(bc.merge_negative(raw))
    args.func(args)


if __name__ == "__main__":
    main()

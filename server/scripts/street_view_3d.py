"""
360 度動画から作った 3D(カメラの姿勢と点群)から、床と壁を見つけて見取り図に重ね、
ストリートビューの点(位置・向き・写真)を自動で作る(2026-12-23、段階 2・段 H。利用者「正面を撮影したら、
自動で床と壁などを認識して無編集ですぐ取り込めるようにしてほしい」)。

できたもの(manifest.json と photos\\)は、管理画面「ストリートビューの点」の「まとめて取り込む」で、
点・写真・向きを一度に入れられる(admin/street-view.php・admin/api/street-view-import.php)。

使い方(この PC。numpy が要る。写真を縮めるのに Pillow があれば使う):
  python street_view_3d.py --model <COLMAP のテキストの地図> --floor 3 --landmarks landmarks.json
                           --frames <正距円筒のコマのフォルダ> --out <出す先>
  python street_view_3d.py --poses poses.json --ply points.ply --floor 3 --landmarks landmarks.json --out <出す先>

  --model <dir>       COLMAP のテキストの地図(cameras.txt・images.txt・points3D.txt)。bin しか無ければ
                      colmap model_converter --output_type TXT で直す
  --poses <json>      COLMAP の代わりに、コマごとの姿勢 [{"frame", "center":[x,y,z], "forward":[x,y,z]}](forward は
                      正距円筒の写真の真ん中の向き)。点群は --ply で渡す
  --ply <path>        点群の PLY(3DGS の .ply も読める。x・y・z だけ使う)。--model のときは points3D.txt を使う
  --face-pattern      キューブマップの面の名前の決まり(正規表現。frame と face の組)。既定は
                      "(?P<frame>.+?)[_-](?P<face>front|right|back|left|up|down)$"。合わなければ 1 枚 = 1 コマ。
                      面ごとのフォルダ(front/frame_00001.jpg。auto3dgs・pycolmap.panorama の形)は、
                      この決まりより先に、フォルダの名前を面として読む(up・down は使わない)
  --face-yaw          面の向き(写真の真ん中から右回りの度)。既定 "front=0,right=90,back=180,left=270"。
                      **3DGS の自動化ツールの面の向きの決まりに合わせて確かめること**
  --landmarks <json>  見取り図との合わせ方の目印。[{"frame": "frame_0001", "x": 812.5, "y": 433.0}, …](2 つ以上)。
                      「このコマを撮った所は見取り図のここ」を、管理画面の見取り図で押した x・y(Web の座標。y は上へ増える)で書く
  --camera-height 1.5 カメラの床からの高さ(m)。分かれば、縮尺の確かめに使う(合わせ方は変えない)
  --spacing 3         点の間隔(m)。歩く矢印は 30 m 以内をつなぐので、それより短く
  --snap-walls 5      壁の向きが見取り図の縦横から この度以内なら、縦横にそろえる(0 でしない)
  --frames <dir>      正距円筒(横:縦 = 2:1)のコマのフォルダ。名前はコマの名前(拡張子は jpg・jpeg・png・webp)
  --label-prefix      点の名前の頭(既定 "動画")。名前は「動画 001」のようになる
  --out <dir>         出す先(既定 .\\street-view-out)

出すもの(--out):
  manifest.json   取り込む点の一覧(形 kosenmap-street-view-import 版 1)
  photos\\         縮めた写真(横 3840 まで・1 枚 5 MB まで。--frames があるとき)
  alignment.json  見つけた床・壁と、見取り図への合わせ方(同じ地図でやり直すときの確かめ用)
  summary.txt     床・天井・壁の向き・縮尺・合わせの誤差・飛ばしたコマとその理由

座標と角度:
  - 見取り図の座標は Web と同じ(1 m = 10・y は上へ増える。lib/street-view-points.php)
  - 向き(heading)は、写真の真ん中が見取り図のどの向きか(見取り図の上 = 0°・右回り。Main/panorama-viewer.js と同じ)

限界(2026-12-23):
  - 見取り図のどこかを写真だけから決める方法は無いので、最初に目印を 2 つ以上もらう(--landmarks)
  - 1 回に 1 つの階だけ。別の撮影(別の 3D の地図)は座標が違うので、目印はその都度要る
  - **人の顔は、この道具はぼかさない**。来場者に出す前に scripts\\ar-blur-faces.ps1 の考え方でぼかすか、人のいない時間に撮る
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import struct
import sys
from dataclasses import dataclass, field

import numpy as np

PX_PER_M = 10.0
MAX_PHOTO_BYTES = 5 * 1024 * 1024
MAX_PHOTO_WIDTH = 3840
FORMAT = "kosenmap-street-view-import"
FORMAT_VERSION = 1
DEFAULT_FACE_PATTERN = r"(?P<frame>.+?)[_-](?P<face>front|right|back|left|up|down)$"
DEFAULT_FACE_YAW = "front=0,right=90,back=180,left=270"
SIDE_FACES = ("front", "right", "back", "left")
FOLDER_FACES_SKIPPED = ("up", "down")
PHOTO_EXTS = (".jpg", ".jpeg", ".png", ".webp")


# ---------------------------------------------------------------- 読む

def qvec_to_rotmat(q) -> np.ndarray:
    """COLMAP の四元数(w, x, y, z)→ 回転行列(世界 → カメラ)"""
    w, x, y, z = (float(v) for v in q)
    n = math.sqrt(w * w + x * x + y * y + z * z) or 1.0
    w, x, y, z = w / n, x / n, y / n, z / n
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ])


@dataclass
class Shot:
    """1 枚の画像の姿勢(世界の座標)"""
    name: str
    center: np.ndarray
    forward: np.ndarray  # カメラの正面(COLMAP の +z)
    down: np.ndarray     # カメラの下(COLMAP の +y)


def read_colmap_images(path: str) -> list[Shot]:
    """images.txt を読む。2 行で 1 枚(2 行目は特徴点なので読み飛ばす)"""
    shots: list[Shot] = []
    with open(path, encoding="utf-8") as handle:
        lines = [line.rstrip("\n") for line in handle if not line.startswith("#")]
    for index in range(0, len(lines), 2):
        parts = lines[index].split()
        if len(parts) < 10:
            continue
        q = parts[1:5]
        t = np.array([float(v) for v in parts[5:8]])
        name = " ".join(parts[9:])
        rot = qvec_to_rotmat(q)
        shots.append(Shot(name=name, center=-rot.T @ t, forward=rot[2, :].copy(), down=rot[1, :].copy()))
    return shots


def read_colmap_points(path: str) -> np.ndarray:
    points = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            if line.startswith("#") or not line.strip():
                continue
            parts = line.split()
            points.append([float(parts[1]), float(parts[2]), float(parts[3])])
    return np.array(points, dtype=float).reshape(-1, 3)


_PLY_TYPES = {
    "char": "b", "int8": "b", "uchar": "B", "uint8": "B", "short": "h", "int16": "h", "ushort": "H", "uint16": "H",
    "int": "i", "int32": "i", "uint": "I", "uint32": "I", "float": "f", "float32": "f", "double": "d", "float64": "d",
}


def read_ply_xyz(path: str) -> np.ndarray:
    """PLY の頂点の x・y・z だけを読む(ascii と binary_little_endian。3DGS の .ply も同じ形)"""
    with open(path, "rb") as handle:
        header = []
        while True:
            line = handle.readline()
            if not line:
                raise ValueError("PLY の見出しが終わりません")
            text = line.decode("ascii", "replace").strip()
            header.append(text)
            if text == "end_header":
                break
        fmt = next((h.split()[1] for h in header if h.startswith("format ")), "")
        count = 0
        props: list[tuple[str, str]] = []
        in_vertex = False
        for text in header:
            words = text.split()
            if words[:1] == ["element"]:
                in_vertex = words[1] == "vertex"
                if in_vertex:
                    count = int(words[2])
            elif words[:1] == ["property"] and in_vertex:
                if words[1] == "list":
                    raise ValueError("頂点に list の性質がある PLY は読めません")
                props.append((words[2], _PLY_TYPES[words[1]]))
        names = [p[0] for p in props]
        if not {"x", "y", "z"} <= set(names):
            raise ValueError("PLY に x・y・z がありません")
        ix, iy, iz = names.index("x"), names.index("y"), names.index("z")
        if fmt == "ascii":
            rows = []
            for _ in range(count):
                values = handle.readline().split()
                rows.append([float(values[ix]), float(values[iy]), float(values[iz])])
            return np.array(rows, dtype=float).reshape(-1, 3)
        if fmt != "binary_little_endian":
            raise ValueError("PLY の形 " + fmt + " は読めません")
        record = struct.Struct("<" + "".join(p[1] for p in props))
        data = handle.read(record.size * count)
        dtype = np.dtype([(n, "<" + t) for n, t in props])
        arr = np.frombuffer(data, dtype=dtype, count=count)
        return np.stack([arr["x"], arr["y"], arr["z"]], axis=1).astype(float)


# ---------------------------------------------------------------- コマにまとめる

@dataclass
class Frame:
    """正距円筒の 1 コマ。center は撮った位置、forward は写真の真ん中の向き(世界の座標)"""
    name: str
    center: np.ndarray
    forward: np.ndarray
    downs: list = field(default_factory=list)


def parse_face_yaw(text: str) -> dict[str, float]:
    out = {}
    for part in (text or "").split(","):
        if "=" in part:
            key, value = part.split("=", 1)
            out[key.strip()] = float(value)
    return out


def rotate_about(vec: np.ndarray, axis: np.ndarray, degrees: float) -> np.ndarray:
    """vec を axis の周りに回す(右手の決まり。axis が上なら、上から見て左回りが +)"""
    axis = axis / (np.linalg.norm(axis) or 1.0)
    rad = math.radians(degrees)
    return (vec * math.cos(rad) + np.cross(axis, vec) * math.sin(rad)
            + axis * float(np.dot(axis, vec)) * (1 - math.cos(rad)))


def natural_key(text: str):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", text)]


def group_frames(shots: list[Shot], pattern: str, face_yaw: dict[str, float]) -> list[Frame]:
    """
    キューブマップの面をコマにまとめる。位置は横の面の平均、写真の真ん中の向きは、各面の正面を面の向きだけ戻した平均。
    面の向きは「真ん中から右回り」なので、上から見て右回り = 上の軸の周りに負の向き。上は面の下の向きの逆の平均で決める。
    名前が決まりに合わなければ、1 枚 = 1 コマとして扱う(正距円筒の写真を直接の地図にしたとき)
    """
    regex = re.compile(pattern) if pattern else None
    groups: dict[str, list[tuple[str, Shot]]] = {}
    singles: list[Frame] = []
    for shot in shots:
        stem = os.path.splitext(os.path.basename(shot.name))[0]
        # 面ごとのフォルダ(front/frame_00001.jpg)。COLMAP の組(rig)の image_prefix の決まりで、
        # auto3dgs(2026-12-23)と pycolmap.panorama がこの形で書く
        parts = shot.name.replace("\\", "/").split("/")
        folder = parts[-2] if len(parts) >= 2 else ""
        if folder in face_yaw:
            groups.setdefault(stem, []).append((folder, shot))
            continue
        if folder in FOLDER_FACES_SKIPPED:
            continue  # 上・下の面は向きに使わない
        match = regex.search(stem) if regex else None
        if match and match.group("face") in face_yaw:
            groups.setdefault(match.group("frame"), []).append((match.group("face"), shot))
        elif match:
            continue  # 上・下の面は向きに使わない
        else:
            singles.append(Frame(name=stem, center=shot.center, forward=shot.forward, downs=[shot.down]))
    frames = singles
    for name, faces in groups.items():
        centers = np.array([s.center for _, s in faces])
        up = -np.mean([s.down for _, s in faces], axis=0)
        up = up / (np.linalg.norm(up) or 1.0)
        fronts = [rotate_about(s.forward, up, face_yaw[f]) for f, s in faces]
        forward = np.mean(fronts, axis=0)
        frames.append(Frame(name=name, center=centers.mean(axis=0), forward=forward / (np.linalg.norm(forward) or 1.0),
                            downs=[s.down for _, s in faces]))
    frames.sort(key=lambda f: natural_key(f.name))
    return frames


# ---------------------------------------------------------------- 平面と線

def ransac_plane(points: np.ndarray, threshold: float, normal_hint: np.ndarray | None = None, max_angle: float = 15.0,
                 iterations: int = 600, seed: int = 0):
    """
    点群から平面を 1 つ見つける(RANSAC。Open3D の segment_plane と同じ考え方)。normal_hint があれば、
    その向きから max_angle 度以内の平面だけを候補にする。戻り (法線 n, d, 当たった点の印)。平面は n·p + d = 0
    """
    rng = np.random.default_rng(seed)
    count = len(points)
    if count < 3:
        return None
    cos_limit = math.cos(math.radians(max_angle))
    best = None
    best_hits = 0
    for _ in range(iterations):
        a, b, c = points[rng.choice(count, 3, replace=False)]
        normal = np.cross(b - a, c - a)
        norm = np.linalg.norm(normal)
        if norm < 1e-12:
            continue
        normal = normal / norm
        if normal_hint is not None:
            if abs(float(np.dot(normal, normal_hint))) < cos_limit:
                continue
            if float(np.dot(normal, normal_hint)) < 0:
                normal = -normal
        d = -float(np.dot(normal, a))
        hits = np.abs(points @ normal + d) < threshold
        n_hits = int(hits.sum())
        if n_hits > best_hits:
            best_hits, best = n_hits, (normal, d, hits)
    if best is None:
        return None
    # 当たった点で最小二乗に直す
    normal, d, hits = best
    inl = points[hits]
    centroid = inl.mean(axis=0)
    _, _, vt = np.linalg.svd(inl - centroid)
    refined = vt[-1]
    if float(np.dot(refined, normal)) < 0:
        refined = -refined
    d = -float(np.dot(refined, centroid))
    hits = np.abs(points @ refined + d) < threshold
    return refined, d, hits


def ransac_lines_2d(points: np.ndarray, threshold: float, max_lines: int = 8, min_inliers: int = 30,
                    iterations: int = 400, seed: int = 0) -> list[tuple[float, int]]:
    """2 次元の点から線を順に見つける(壁を上から見た線)。戻り [(線の向き(度、0〜180), 当たった数)]"""
    rng = np.random.default_rng(seed)
    remaining = points.copy()
    lines = []
    for _ in range(max_lines):
        if len(remaining) < max(2, min_inliers):
            break
        best_hits = None
        best_angle = 0.0
        for _ in range(iterations):
            a, b = remaining[rng.choice(len(remaining), 2, replace=False)]
            direction = b - a
            length = np.linalg.norm(direction)
            if length < 1e-12:
                continue
            direction = direction / length
            normal = np.array([-direction[1], direction[0]])
            hits = np.abs((remaining - a) @ normal) < threshold
            if best_hits is None or hits.sum() > best_hits.sum():
                best_hits = hits
                best_angle = math.degrees(math.atan2(direction[1], direction[0])) % 180.0
        if best_hits is None or int(best_hits.sum()) < min_inliers:
            break
        lines.append((best_angle, int(best_hits.sum())))
        remaining = remaining[~best_hits]
    return lines


def manhattan_angle(lines: list[tuple[float, int]]) -> float | None:
    """線の向きを 90° で折りたたんで平均する(4 倍の角度の円の平均)。戻り 0〜90 度。線が無ければ None"""
    if not lines:
        return None
    s = sum(w * math.sin(math.radians(4 * a)) for a, w in lines)
    c = sum(w * math.cos(math.radians(4 * a)) for a, w in lines)
    if abs(s) < 1e-12 and abs(c) < 1e-12:
        return None
    return (math.degrees(math.atan2(s, c)) / 4.0) % 90.0


# ---------------------------------------------------------------- 床・天井・壁

@dataclass
class Structure:
    up: np.ndarray
    floor_d: float
    e1: np.ndarray
    e2: np.ndarray
    camera_height: float           # 床からカメラまで(3D の地図の単位)
    ceiling_height: float | None   # 床から天井まで(同じ単位)
    wall_angle: float | None       # 壁の向き(床の平面の座標で、0〜90 度)
    wall_lines: int
    floor_points: int


def plane_basis(up: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """床の平面の 2 つの軸。上から見て e1 → e2 が左回り(見取り図の x → y と同じ回り方。鏡にならない)"""
    helper = np.array([1.0, 0.0, 0.0]) if abs(up[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    e1 = np.cross(helper, up)
    e1 = e1 / np.linalg.norm(e1)
    e2 = np.cross(up, e1)
    return e1, e2


def find_structure(points: np.ndarray, frames: list[Frame], seed: int = 0) -> Structure:
    """
    床: カメラの上の向きの見当(カメラの下の向きの逆の平均)から 15° 以内で、全部のカメラより下の点の中の一番大きい平面。
    天井: 全部のカメラより上の点の同じ平面(無くてもよい)。壁: 床と天井の間の点を上から見た線
    """
    if len(frames) < 2:
        raise ValueError("コマが 2 つ以上要ります")
    downs = [d for f in frames for d in f.downs]
    up_hint = -np.mean(downs, axis=0)
    up_hint = up_hint / (np.linalg.norm(up_hint) or 1.0)
    centers = np.array([f.center for f in frames])
    heights = points @ up_hint
    cam_h = centers @ up_hint
    extent = float(np.percentile(heights, 95) - np.percentile(heights, 5)) or 1.0
    threshold = 0.01 * extent
    below = points[heights < cam_h.min() - 0.02 * extent]
    found = ransac_plane(below, threshold, up_hint, 15.0, seed=seed)
    if found is None:
        raise ValueError("床の平面が見つかりません(カメラより下に点が足りない)")
    up, floor_d, hits = found
    up = up / np.linalg.norm(up)
    if float(np.mean(centers @ up + floor_d)) < 0:
        up, floor_d = -up, -floor_d
    cam_height = float(np.median(centers @ up + floor_d))
    rel = points @ up + floor_d
    ceiling = None
    above = points[rel > float((centers @ up + floor_d).max()) + 0.02 * extent]
    if len(above) >= 30:
        top = ransac_plane(above, threshold, up, 15.0, seed=seed + 1)
        if top is not None and int(top[2].sum()) >= 30:
            ceiling = float(np.median(above[top[2]] @ up + floor_d))
    lo = 0.25 * (ceiling if ceiling else 2 * cam_height)
    hi = 0.75 * (ceiling if ceiling else 2 * cam_height)
    middle = points[(rel > lo) & (rel < hi)]
    e1, e2 = plane_basis(up)
    flat = np.stack([middle @ e1, middle @ e2], axis=1) if len(middle) else np.zeros((0, 2))
    lines = ransac_lines_2d(flat, threshold, min_inliers=max(20, len(flat) // 50), seed=seed + 2) if len(flat) >= 20 else []
    return Structure(up=up, floor_d=floor_d, e1=e1, e2=e2, camera_height=cam_height, ceiling_height=ceiling,
                     wall_angle=manhattan_angle(lines), wall_lines=len(lines), floor_points=int(hits.sum()))


# ---------------------------------------------------------------- 見取り図に合わせる

@dataclass
class Fit:
    scale: float      # 見取り図の座標 / 3D の単位
    angle: float      # 回す角度(度。左回りが +)
    tx: float
    ty: float
    snapped: float    # 壁で縦横にそろえた角度(度)
    rms_px: float     # 目印の合わせの誤差(見取り図の座標)

    def apply(self, uv: np.ndarray) -> np.ndarray:
        rad = math.radians(self.angle)
        rot = np.array([[math.cos(rad), -math.sin(rad)], [math.sin(rad), math.cos(rad)]])
        return (self.scale * (rot @ np.asarray(uv, dtype=float).T)).T + np.array([self.tx, self.ty])

    def direction(self, duv: np.ndarray) -> np.ndarray:
        rad = math.radians(self.angle)
        rot = np.array([[math.cos(rad), -math.sin(rad)], [math.sin(rad), math.cos(rad)]])
        return rot @ np.asarray(duv, dtype=float)


def fit_similarity_2d(src: np.ndarray, dst: np.ndarray) -> Fit:
    """2 次元の相似変換(縮尺・回転・ずらし。鏡なし)を最小二乗で(Umeyama の方法)。目印は 2 つ以上"""
    src = np.asarray(src, dtype=float)
    dst = np.asarray(dst, dtype=float)
    if len(src) < 2 or len(src) != len(dst):
        raise ValueError("目印は 2 つ以上、同じ数ずつ要ります")
    mu_s, mu_d = src.mean(axis=0), dst.mean(axis=0)
    xs, xd = src - mu_s, dst - mu_d
    var_s = float((xs ** 2).sum()) / len(src)
    if var_s < 1e-18:
        raise ValueError("目印のコマが同じ位置です。離れた所で撮ったコマを選んでください")
    cov = xd.T @ xs / len(src)
    u, sing, vt = np.linalg.svd(cov)
    sign = np.diag([1.0, 1.0 if np.linalg.det(u @ vt) > 0 else -1.0])
    rot = u @ sign @ vt
    scale = float(np.trace(np.diag(sing) @ sign)) / var_s
    t = mu_d - scale * rot @ mu_s
    angle = math.degrees(math.atan2(rot[1, 0], rot[0, 0]))
    fit = Fit(scale=scale, angle=angle, tx=float(t[0]), ty=float(t[1]), snapped=0.0, rms_px=0.0)
    fit.rms_px = float(np.sqrt(np.mean(np.sum((fit.apply(src) - dst) ** 2, axis=1))))
    return fit


def snap_to_walls(fit: Fit, wall_angle: float | None, limit: float, src: np.ndarray, dst: np.ndarray) -> Fit:
    """
    壁の向き(床の平面の座標)を見取り図に移した向きが、縦横から limit 度以内なら縦横にそろえる
    (目印の真ん中を中心に回し、ずらしを直す)。見取り図の壁が縦横に描かれている前提なので、そうでなければ --snap-walls 0
    """
    if wall_angle is None or limit <= 0:
        return fit
    mapped = (wall_angle + fit.angle) % 90.0
    delta = -mapped if mapped <= 45.0 else 90.0 - mapped
    if abs(delta) > limit:
        return fit
    center = np.asarray(dst, dtype=float).mean(axis=0)
    out = Fit(scale=fit.scale, angle=fit.angle + delta, tx=0.0, ty=0.0, snapped=delta, rms_px=0.0)
    mapped_src = out.apply(np.asarray(src, dtype=float))
    shift = center - mapped_src.mean(axis=0)
    out.tx, out.ty = float(shift[0]), float(shift[1])
    out.rms_px = float(np.sqrt(np.mean(np.sum((out.apply(src) - np.asarray(dst)) ** 2, axis=1))))
    return out


def bearing_of(direction: np.ndarray) -> float | None:
    """見取り図の向き(x 右・y 上)→ 方角(上 = 0°・右回り)。Main/panorama-viewer.js の bearing と同じ"""
    dx, dy = float(direction[0]), float(direction[1])
    if abs(dx) < 1e-12 and abs(dy) < 1e-12:
        return None
    return math.degrees(math.atan2(dx, dy)) % 360.0


def pick_keyframes(positions: list[np.ndarray], spacing_px: float) -> list[int]:
    """歩いた道に沿って、前に選んだコマから spacing_px 以上離れたコマを選ぶ(最初のコマは必ず)"""
    chosen: list[int] = []
    for index, pos in enumerate(positions):
        # 浮動小数の誤差でちょうどの間隔を落とさないように、ほんの少しだけ甘くする
        if not chosen or float(np.linalg.norm(pos - positions[chosen[-1]])) >= spacing_px * (1 - 1e-6):
            chosen.append(index)
    return chosen


# ---------------------------------------------------------------- 写真

def find_photo(frames_dir: str, name: str) -> str | None:
    for ext in PHOTO_EXTS:
        for candidate in (name + ext, name + ext.upper()):
            path = os.path.join(frames_dir, candidate)
            if os.path.isfile(path):
                return path
    return None


def export_photo(src: str, dst: str) -> tuple[bool, str]:
    """横 3840・5 MB までの JPEG にする。Pillow が無ければ写すだけ(大きすぎれば断る)。戻り (できたか, 理由)"""
    try:
        from PIL import Image  # type: ignore
    except ImportError:
        if os.path.getsize(src) > MAX_PHOTO_BYTES:
            return False, "5 MB を超えている(Pillow を入れると縮められる)"
        shutil.copyfile(src, dst)
        return True, ""
    with Image.open(src) as image:
        width, height = image.size
        if abs(width - 2 * height) > max(2, width // 100):
            return False, "横:縦が 2:1 ではない(" + str(width) + "×" + str(height) + ")"
        image = image.convert("RGB")
        if width > MAX_PHOTO_WIDTH:
            image = image.resize((MAX_PHOTO_WIDTH, MAX_PHOTO_WIDTH // 2), Image.LANCZOS)
        for quality in (88, 82, 76, 70, 62):
            image.save(dst, "JPEG", quality=quality, optimize=True)
            if os.path.getsize(dst) <= MAX_PHOTO_BYTES:
                return True, ""
        smaller = image.resize((1920, 960), Image.LANCZOS)
        smaller.save(dst, "JPEG", quality=85, optimize=True)
        return os.path.getsize(dst) <= MAX_PHOTO_BYTES, "" if os.path.getsize(dst) <= MAX_PHOTO_BYTES else "縮めても 5 MB を超える"


# ---------------------------------------------------------------- まとめて動かす

def build(frames: list[Frame], points: np.ndarray, landmarks: list[dict], floor: str, spacing_m: float = 3.0,
          snap_limit: float = 5.0, camera_height_m: float | None = None, label_prefix: str = "動画", seed: int = 0) -> dict:
    """床と壁を見つけ、目印で見取り図に合わせ、点を選ぶ。写真は扱わない(main が足す)。戻りは manifest と確かめの値"""
    structure = find_structure(points, frames, seed=seed)
    by_name = {f.name: f for f in frames}
    src, dst, missing = [], [], []
    for mark in landmarks:
        frame = by_name.get(str(mark.get("frame", "")))
        if frame is None:
            missing.append(str(mark.get("frame", "")))
            continue
        src.append([float(frame.center @ structure.e1), float(frame.center @ structure.e2)])
        dst.append([float(mark["x"]), float(mark["y"])])
    if missing:
        raise ValueError("目印のコマが見つかりません: " + ", ".join(missing))
    fit = fit_similarity_2d(np.array(src), np.array(dst))
    fit = snap_to_walls(fit, structure.wall_angle, snap_limit, np.array(src), np.array(dst))
    positions = [fit.apply(np.array([[f.center @ structure.e1, f.center @ structure.e2]]))[0] for f in frames]
    chosen = pick_keyframes(positions, spacing_m * PX_PER_M)
    out_points = []
    for number, index in enumerate(chosen, start=1):
        frame = frames[index]
        flat = np.array([frame.forward @ structure.e1, frame.forward @ structure.e2])
        heading = bearing_of(fit.direction(flat))
        out_points.append({
            "frame": frame.name,
            "label": (label_prefix + " " + format(number, "03d")).strip(),
            "x": round(float(positions[index][0]), 2),
            "y": round(float(positions[index][1]), 2),
            # 0.1° に丸めたあとも 0 以上 360 未満に(359.97 が 360.0 になると取り込みで断られる)
            "heading": None if heading is None else round(heading, 1) % 360.0,
        })
    meters_per_unit = fit.scale / PX_PER_M
    checks = {
        "cameraHeightM": round(structure.camera_height * meters_per_unit, 3),
        "ceilingHeightM": None if structure.ceiling_height is None else round(structure.ceiling_height * meters_per_unit, 3),
        "scaleErrorPercent": None if not camera_height_m else round(
            100.0 * (structure.camera_height * meters_per_unit - camera_height_m) / camera_height_m, 1) + 0.0,
        "landmarkRmsM": round(fit.rms_px / PX_PER_M, 3),
        "wallAngleDeg": None if structure.wall_angle is None else round(structure.wall_angle, 1),
        "wallLines": structure.wall_lines,
        "snappedDeg": round(fit.snapped, 2) + 0.0,  # -0.0 を 0.0 に
        "floorPoints": structure.floor_points,
        "frames": len(frames),
    }
    manifest = {"format": FORMAT, "version": FORMAT_VERSION, "floor": str(floor), "points": out_points}
    alignment = {
        "up": [round(float(v), 6) for v in structure.up], "floorD": round(structure.floor_d, 6),
        "e1": [round(float(v), 6) for v in structure.e1], "e2": [round(float(v), 6) for v in structure.e2],
        "scale": fit.scale, "angle": fit.angle, "tx": fit.tx, "ty": fit.ty, "snapped": fit.snapped,
        "landmarks": landmarks, "checks": checks,
    }
    return {"manifest": manifest, "alignment": alignment, "checks": checks}


def summary_text(result: dict, skipped: list[tuple[str, str]]) -> str:
    c = result["checks"]
    lines = [
        "ストリートビューの点を 3D から作った結果",
        "",
        "階: " + result["manifest"]["floor"] + "・点 " + str(len(result["manifest"]["points"])) + " 個(コマ " + str(c["frames"]) + " から)",
        "床の点: " + str(c["floorPoints"]) + "・カメラの高さ 約 " + str(c["cameraHeightM"]) + " m"
        + ("・天井 約 " + str(c["ceilingHeightM"]) + " m" if c["ceilingHeightM"] is not None else "・天井は見つからず"),
        "壁の線: " + str(c["wallLines"]) + " 本・壁の向き " + (str(c["wallAngleDeg"]) + "°" if c["wallAngleDeg"] is not None else "分からず")
        + "・縦横にそろえた角度 " + str(c["snappedDeg"]) + "°",
        "目印の合わせの誤差: 約 " + str(c["landmarkRmsM"]) + " m(目印が 2 つだけのときは 0 になる)",
    ]
    if c["scaleErrorPercent"] is not None:
        lines.append("縮尺の確かめ: カメラの高さが、渡した高さより " + str(c["scaleErrorPercent"]) + " % ずれている"
                     + ("(10 % を超えているので、目印を見直してください)" if abs(c["scaleErrorPercent"]) > 10 else ""))
    if skipped:
        lines.append("")
        lines.append("写真を付けられなかったコマ(manifest からも外した):")
        lines.extend("  " + name + ": " + reason for name, reason in skipped)
    return "\n".join(lines) + "\n"


class _JapaneseHelpFormatter(argparse.HelpFormatter):
    """-Help の見出しを日本語にする(argparse の既定は usage: / options:)"""

    def add_usage(self, usage, actions, groups, prefix=None):
        return super().add_usage(usage, actions, groups, prefix="使い方: ")


def parse_args(argv: list[str]):
    parser = argparse.ArgumentParser(
        description="360 度動画の 3D から床と壁を見つけ、ストリートビューの点を作る", formatter_class=_JapaneseHelpFormatter, add_help=False,
    )
    parser._optionals.title = "オプション"
    parser.add_argument("-Help", "-h", "--help", action="help", help="オプションとその意味を出して終わる")
    parser.add_argument("--model", help="COLMAP のテキストの地図のフォルダ")
    parser.add_argument("--poses", help="コマごとの姿勢の JSON(--model の代わり)")
    parser.add_argument("--ply", help="点群の PLY(--poses のときは必須)")
    parser.add_argument("--face-pattern", default=DEFAULT_FACE_PATTERN, help="キューブマップの面の名前の決まり(正規表現)")
    parser.add_argument("--face-yaw", default=DEFAULT_FACE_YAW, help="面の向き(真ん中から右回りの度)")
    parser.add_argument("--floor", required=True, help="階の id(管理画面の階のタブと同じ。例: 3)")
    parser.add_argument("--landmarks", required=True, help="目印の JSON([{frame, x, y}] を 2 つ以上)")
    parser.add_argument("--camera-height", type=float, help="カメラの床からの高さ(m。縮尺の確かめ用)")
    parser.add_argument("--spacing", type=float, default=3.0, help="点の間隔(m。既定 3)")
    parser.add_argument("--snap-walls", type=float, default=5.0, help="壁を縦横にそろえる上限の角度(度。既定 5・0 でしない)")
    parser.add_argument("--frames", help="正距円筒のコマのフォルダ(写真を付けるとき)")
    parser.add_argument("--label-prefix", default="動画", help="点の名前の頭(既定 動画)")
    parser.add_argument("--out", default="street-view-out", help="出す先(既定 street-view-out)")
    args = parser.parse_args(argv)
    if not args.model and not (args.poses and args.ply):
        parser.error("--model か、--poses と --ply の組が要ります")
    return args


def load_frames_and_points(args) -> tuple[list[Frame], np.ndarray]:
    if args.model:
        shots = read_colmap_images(os.path.join(args.model, "images.txt"))
        frames = group_frames(shots, args.face_pattern, parse_face_yaw(args.face_yaw))
        points = read_ply_xyz(args.ply) if args.ply else read_colmap_points(os.path.join(args.model, "points3D.txt"))
        return frames, points
    with open(args.poses, encoding="utf-8") as handle:
        raw = json.load(handle)
    frames = []
    for item in raw:
        forward = np.array(item["forward"], dtype=float)
        down = np.array(item["down"], dtype=float) if "down" in item else None
        frames.append(Frame(name=str(item["frame"]), center=np.array(item["center"], dtype=float),
                            forward=forward / (np.linalg.norm(forward) or 1.0), downs=[down] if down is not None else []))
    if any(not f.downs for f in frames):
        raise ValueError("--poses には、上下を決めるために各コマの down(カメラの下の向き)も入れてください")
    frames.sort(key=lambda f: natural_key(f.name))
    return frames, read_ply_xyz(args.ply)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    frames, points = load_frames_and_points(args)
    with open(args.landmarks, encoding="utf-8") as handle:
        landmarks = json.load(handle)
    result = build(frames, points, landmarks, args.floor, args.spacing, args.snap_walls, args.camera_height, args.label_prefix)
    os.makedirs(args.out, exist_ok=True)
    skipped: list[tuple[str, str]] = []
    if args.frames:
        photo_dir = os.path.join(args.out, "photos")
        os.makedirs(photo_dir, exist_ok=True)
        kept = []
        for point in result["manifest"]["points"]:
            src = find_photo(args.frames, point["frame"])
            if src is None:
                skipped.append((point["frame"], "写真のファイルが無い"))
                continue
            name = point["frame"] + ".jpg"
            ok, reason = export_photo(src, os.path.join(photo_dir, name))
            if not ok:
                skipped.append((point["frame"], reason))
                continue
            point["photo"] = name
            kept.append(point)
        result["manifest"]["points"] = kept
    with open(os.path.join(args.out, "manifest.json"), "w", encoding="utf-8") as handle:
        json.dump(result["manifest"], handle, ensure_ascii=False, indent=1)
    with open(os.path.join(args.out, "alignment.json"), "w", encoding="utf-8") as handle:
        json.dump(result["alignment"], handle, ensure_ascii=False, indent=1)
    text = summary_text(result, skipped)
    with open(os.path.join(args.out, "summary.txt"), "w", encoding="utf-8") as handle:
        handle.write(text)
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

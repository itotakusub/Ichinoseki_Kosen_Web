"""
street_view_3d.py の試験(2026-12-23、段階 2)。**この PC の Python で走らせる**(numpy が要る)。

  python scripts/street_view_3d_test.py

作り物の廊下(床・天井・両側の壁。幅 4 m・長さ 30 m・天井 3 m)を、知らない回転・縮尺・ずらしの 3D の地図の中に置き、
キューブマップの 4 面で撮ったことにして、床・天井・壁・見取り図への合わせ・点の位置と向きが戻るかを見る。
COLMAP のテキストと PLY(binary)を書いて、読む側も通す。
"""

from __future__ import annotations

import json
import math
import os
import struct
import sys
import tempfile

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import street_view_3d as sv  # noqa: E402

failures = 0
count = 0


def check(label: str, ok: bool, detail: str = "") -> None:
    global failures, count
    count += 1
    if ok:
        print("  " + label.ljust(48) + " PASS")
    else:
        failures += 1
        print("  " + label.ljust(48) + " FAIL " + detail)


def rot_axis(axis, degrees):
    axis = np.asarray(axis, dtype=float)
    axis = axis / np.linalg.norm(axis)
    x, y, z = axis
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return np.array([
        [c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
        [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
        [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)],
    ])


def rotmat_to_qvec(r):
    w = math.sqrt(max(0.0, 1 + r[0, 0] + r[1, 1] + r[2, 2])) / 2
    x = math.copysign(math.sqrt(max(0.0, 1 + r[0, 0] - r[1, 1] - r[2, 2])) / 2, r[2, 1] - r[1, 2])
    y = math.copysign(math.sqrt(max(0.0, 1 - r[0, 0] + r[1, 1] - r[2, 2])) / 2, r[0, 2] - r[2, 0])
    z = math.copysign(math.sqrt(max(0.0, 1 - r[0, 0] - r[1, 1] + r[2, 2])) / 2, r[1, 0] - r[0, 1])
    return [w, x, y, z]


# ---- 作り物の廊下(廊下の座標: x 横・y 奥・z 上。m)
rng = np.random.default_rng(1)
corridor = []
for _ in range(6000):  # 床
    corridor.append([rng.uniform(0, 4), rng.uniform(0, 30), rng.normal(0, 0.005)])
for _ in range(4000):  # 天井
    corridor.append([rng.uniform(0, 4), rng.uniform(0, 30), 3 + rng.normal(0, 0.005)])
for wall_x in (0.0, 4.0):  # 両側の壁
    for _ in range(4000):
        corridor.append([wall_x + rng.normal(0, 0.005), rng.uniform(0, 30), rng.uniform(0, 3)])
corridor = np.array(corridor)

# 3D の地図の世界へ(知らない回転・縮尺 0.37・ずらし)。上は世界の z ではなくなる
WORLD_ROT = rot_axis([0.3, -0.5, 0.8], 70)
WORLD_SCALE = 0.37
WORLD_SHIFT = np.array([5.0, -2.0, 11.0])


def to_world(p):
    return (WORLD_SCALE * (WORLD_ROT @ np.asarray(p, dtype=float).T)).T + WORLD_SHIFT


world_points = to_world(corridor)

# 見取り図への本当の合わせ: 廊下の (x, y) を 10 px/m・左回り 30°・(500, 200) へ
MAP_ANGLE = 30.0
MAP_SHIFT = np.array([500.0, 200.0])


def to_map(xy):
    rad = math.radians(MAP_ANGLE)
    rot = np.array([[math.cos(rad), -math.sin(rad)], [math.sin(rad), math.cos(rad)]])
    return 10.0 * rot @ np.asarray(xy, dtype=float) + MAP_SHIFT


# カメラ: 廊下の真ん中(x = 2)を y = 1 → 28 へ 0.5 m ごと・高さ 1.5 m。正面(front)は奥(+y)
shots = []
faces = {"front": 0, "right": 90, "back": 180, "left": 270}
frame_names = []
for i, y in enumerate(np.arange(1.0, 28.01, 0.5), start=1):
    name = "frame_" + format(i, "04d")
    frame_names.append(name)
    center_c = np.array([2.0, y, 1.5])
    for face, yaw in faces.items():
        # 面の正面: 奥(+y)を上(+z)の周りに右回り yaw 度(上から見て右回り = z の周りに -yaw)
        fwd_c = rot_axis([0, 0, 1], -yaw) @ np.array([0.0, 1.0, 0.0])
        down_c = np.array([0.0, 0.0, -1.0])
        right_c = np.cross(down_c, fwd_c)  # カメラの x = y × z
        fwd_w = WORLD_ROT @ fwd_c
        down_w = WORLD_ROT @ down_c
        right_w = WORLD_ROT @ right_c
        r = np.stack([right_w, down_w, fwd_w])  # 世界 → カメラ(行がカメラの軸)
        center_w = to_world(center_c)
        t = -r @ center_w
        shots.append((name + "_" + face, r, t))

print("\n== street_view_3d: 読む ==")
with tempfile.TemporaryDirectory() as tmp:
    model = os.path.join(tmp, "model")
    os.makedirs(model)
    with open(os.path.join(model, "images.txt"), "w", encoding="utf-8") as h:
        h.write("# IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME\n")
        for idx, (name, r, t) in enumerate(shots, start=1):
            q = rotmat_to_qvec(r)
            h.write(" ".join(str(v) for v in [idx, *q, *t, 1, name + ".jpg"]) + "\n\n")
    with open(os.path.join(model, "points3D.txt"), "w", encoding="utf-8") as h:
        for idx, p in enumerate(world_points, start=1):
            h.write(f"{idx} {p[0]} {p[1]} {p[2]} 128 128 128 0.5\n")
    read = sv.read_colmap_images(os.path.join(model, "images.txt"))
    check("images.txt を全部読む", len(read) == len(shots), str(len(read)))
    first_center = -shots[0][1].T @ shots[0][2]
    check("カメラの位置(−Rᵀt)が戻る", np.allclose(read[0].center, first_center, atol=1e-6))
    pts = sv.read_colmap_points(os.path.join(model, "points3D.txt"))
    check("points3D.txt を読む", pts.shape == world_points.shape)

    # 3DGS 風の binary PLY(x, y, z のほかに float がたくさん)
    ply = os.path.join(tmp, "points.ply")
    extra = ["nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity"]
    with open(ply, "wb") as h:
        head = "ply\nformat binary_little_endian 1.0\nelement vertex " + str(len(world_points)) + "\n"
        head += "".join("property float " + n + "\n" for n in ["x", "y", "z"] + extra) + "end_header\n"
        h.write(head.encode("ascii"))
        for p in world_points:
            h.write(struct.pack("<" + "f" * (3 + len(extra)), p[0], p[1], p[2], *([0.0] * len(extra))))
    ply_pts = sv.read_ply_xyz(ply)
    check("binary の PLY の x・y・z を読む", np.allclose(ply_pts, world_points, atol=1e-3))

    frames = sv.group_frames(read, sv.DEFAULT_FACE_PATTERN, sv.parse_face_yaw(sv.DEFAULT_FACE_YAW))
    check("4 面を 1 コマにまとめる", len(frames) == len(frame_names), str(len(frames)))
    expected_fwd = WORLD_ROT @ np.array([0.0, 1.0, 0.0])
    check("コマの真ん中の向き = front の向き", np.allclose(frames[0].forward, expected_fwd, atol=1e-6))
    check("コマは名前の数の順", [f.name for f in frames[:3]] == frame_names[:3])

    # 面ごとのフォルダ(front/frame_0001.jpg。auto3dgs・pycolmap.panorama の形)と、使わない上の面
    folder_shots = []
    for s in read:
        frame, face = s.name[:-4].rsplit("_", 1)
        folder_shots.append(sv.Shot(name=face + "/" + frame + ".jpg", center=s.center, forward=s.forward, down=s.down))
        if face == "front":
            folder_shots.append(sv.Shot(name="up/" + frame + ".jpg", center=s.center, forward=-s.down, down=s.forward))
    folder_frames = sv.group_frames(folder_shots, sv.DEFAULT_FACE_PATTERN, sv.parse_face_yaw(sv.DEFAULT_FACE_YAW))
    check("面のフォルダの形も 1 コマにまとめる(上の面は使わない)", len(folder_frames) == len(frame_names), str(len(folder_frames)))
    check("面のフォルダの形でも、真ん中の向き = front の向き",
          np.allclose(folder_frames[0].forward, expected_fwd, atol=1e-6) and folder_frames[0].name == frame_names[0])
    check("面のフォルダの形でも、位置は同じ", np.allclose(folder_frames[5].center, frames[5].center, atol=1e-9))

print("\n== street_view_3d: 床・天井・壁 ==")
structure = sv.find_structure(world_points, frames)
true_up = WORLD_ROT @ np.array([0.0, 0.0, 1.0])
check("床の上の向き", float(np.dot(structure.up, true_up)) > 0.9999, str(structure.up))
check("カメラの高さ(3D の単位)= 1.5 × 0.37", abs(structure.camera_height - 1.5 * WORLD_SCALE) < 0.01, str(structure.camera_height))
check("天井の高さ = 3 × 0.37", structure.ceiling_height is not None and abs(structure.ceiling_height - 3 * WORLD_SCALE) < 0.01,
      str(structure.ceiling_height))
# 壁の向き(床の平面の座標)を廊下の向きと比べる
wall_dir_c = WORLD_ROT @ np.array([0.0, 1.0, 0.0])
wall_angle_true = math.degrees(math.atan2(wall_dir_c @ structure.e2, wall_dir_c @ structure.e1)) % 90.0
check("壁の向き(90° で折りたたみ)", structure.wall_angle is not None
      and sv.manhattan_angle([(structure.wall_angle, 1), (wall_angle_true + 0.0, 1)]) is not None
      and min(abs(structure.wall_angle - wall_angle_true), 90 - abs(structure.wall_angle - wall_angle_true)) < 1.0,
      str((structure.wall_angle, wall_angle_true)))

print("\n== street_view_3d: 見取り図に合わせる ==")
landmarks = [
    {"frame": frame_names[0], "x": float(to_map([2.0, 1.0])[0]), "y": float(to_map([2.0, 1.0])[1])},
    {"frame": frame_names[-1], "x": float(to_map([2.0, 28.0])[0]), "y": float(to_map([2.0, 28.0])[1])},
]
result = sv.build(frames, world_points, landmarks, "3", spacing_m=3.0, snap_limit=0.0, camera_height_m=1.5)
points_out = result["manifest"]["points"]
check("点は 3 m ごと(27 m → 10 個)", len(points_out) == 10, str(len(points_out)))
errs = []
for p in points_out:
    idx = frame_names.index(p["frame"])
    true_xy = to_map([2.0, 1.0 + 0.5 * idx])
    errs.append(math.hypot(p["x"] - true_xy[0], p["y"] - true_xy[1]))
check("点の位置が見取り図に乗る(誤差 0.5 px 未満)", max(errs) < 0.5, str(max(errs)))
true_heading = sv.bearing_of(to_map([2.0, 2.0]) - to_map([2.0, 1.0]))
check("向き = 歩いた向きの方角(左回り 30° → 330°)", all(abs(((p["heading"] - true_heading + 180) % 360) - 180) < 0.5 for p in points_out),
      str((points_out[0]["heading"], true_heading)))
check("見取り図の縮尺でカメラの高さが 1.5 m", abs(result["checks"]["cameraHeightM"] - 1.5) < 0.02, str(result["checks"]["cameraHeightM"]))
check("縮尺の確かめのずれが 2 % 未満", abs(result["checks"]["scaleErrorPercent"]) < 2.0, str(result["checks"]["scaleErrorPercent"]))
check("manifest の形と版", result["manifest"]["format"] == "kosenmap-street-view-import" and result["manifest"]["version"] == 1)
check("名前は「動画 001」から", points_out[0]["label"] == "動画 001" and points_out[1]["label"] == "動画 002")
check("向きはどれも 0 以上 360 未満(丸めで 360 にならない)", all(0 <= p["heading"] < 360 for p in points_out))

print("\n== street_view_3d: 壁で縦横にそろえる ==")
# 見取り図の廊下が 30° 傾いているので、5° 以内のそろえは起きない(30° は縦横から 30° 離れている)
snapped = sv.build(frames, world_points, landmarks, "3", snap_limit=5.0)
check("縦横から遠ければそろえない", abs(snapped["checks"]["snappedDeg"]) < 1e-9, str(snapped["checks"]["snappedDeg"]))
# 目印を 3° ずらすと(右の目印を回す)、そろえて縦横に戻す。見取り図の廊下を縦に描いた場合
MAP_ANGLE = 0.0
lm_vertical = [
    {"frame": frame_names[0], "x": float(to_map([2.0, 1.0])[0]), "y": float(to_map([2.0, 1.0])[1])},
]
end = to_map([2.0, 28.0]) - to_map([2.0, 1.0])
rad = math.radians(3.0)
end = np.array([[math.cos(rad), -math.sin(rad)], [math.sin(rad), math.cos(rad)]]) @ end + to_map([2.0, 1.0])
lm_vertical.append({"frame": frame_names[-1], "x": float(end[0]), "y": float(end[1])})
fixed = sv.build(frames, world_points, lm_vertical, "3", snap_limit=5.0)
headings = [p["heading"] for p in fixed["manifest"]["points"]]
check("3° のずれを縦にそろえる(向きが 0°)", all(min(h, 360 - h) < 0.5 for h in headings), str(headings[:3]))
check("縦にそろえた向きは 360.0 ではなく 0.0", all(h < 360 for h in headings), str(headings[:3]))
check("そろえた角度は約 −3°", abs(fixed["checks"]["snappedDeg"] + 3.0) < 0.5, str(fixed["checks"]["snappedDeg"]))

print("\n== street_view_3d: 本物の廊下に近い点群(床の取り違え。2026-12-23) ==")
rng2 = np.random.default_rng(7)
CAMERA_M, CEILING_M = 1.9, 2.7  # 頭より少し高く持って歩いた形


def make_frames(path, height=CAMERA_M, tilt=None):
    """廊下の座標の道筋 [(x, y), …] → コマ。tilt は、カメラの上の向きの見当を傾ける回転(廊下の座標)"""
    down = (np.eye(3) if tilt is None else tilt) @ np.array([0.0, 0.0, -1.0])
    return [sv.Frame(name="walk_" + format(number, "04d"), center=to_world(np.array([x, y, height])),
                     forward=WORLD_ROT @ np.array([0.0, 1.0, 0.0]), downs=[WORLD_ROT @ down])
            for number, (x, y) in enumerate(path, start=1)]


def sheet(count_of, xs, ys, z, noise=0.01):
    """水平な面の点"""
    return np.stack([rng2.uniform(*xs, count_of), rng2.uniform(*ys, count_of), z + rng2.normal(0, noise, count_of)], axis=1)


def walls(count_of, xs, ys, zs):
    """x = xs[0] と xs[1] の壁の点(高さは zs の間)"""
    side = rng2.integers(0, 2, count_of)
    return np.stack([np.where(side == 0, xs[0], xs[1]) + rng2.normal(0, 0.01, count_of), rng2.uniform(*ys, count_of), rng2.uniform(*zs, count_of)], axis=1)


def tilt_error(found):
    return math.degrees(math.acos(min(1.0, float(np.dot(found.up, true_up)))))


# 幅 2.4 m・長さ 30 m。床は模様が少なく点が薄い。窓の下の枠の高さに点が濃い。床の下に映った天井・窓の外の地面
HALL_X, HALL_Y = (0.0, 2.4), (0.0, 30.0)
hall_floor = sheet(500, HALL_X, HALL_Y, 0.0)
hall_rest = np.concatenate([
    sheet(4000, HALL_X, HALL_Y, CEILING_M), walls(4000, HALL_X, HALL_Y, (0.0, CEILING_M)), walls(6000, HALL_X, HALL_Y, (0.9, 1.3)),
    sheet(1500, HALL_X, HALL_Y, -CEILING_M), sheet(6000, (3.0, 15.0), HALL_Y, -7.0),
])
hall_path = [(1.2, y) for y in np.arange(1.0, 28.01, 0.5)]
hall_frames = make_frames(hall_path)
hall_points = to_world(np.concatenate([hall_floor, hall_rest]))
hall = sv.find_structure(hall_points, hall_frames)
check("窓の点が床より濃くても、床までの高さが出る", hall.camera_height is not None and abs(hall.camera_height / WORLD_SCALE - CAMERA_M) < 0.02,
      str(None if hall.camera_height is None else hall.camera_height / WORLD_SCALE))
check("天井までの高さも出る", hall.ceiling_height is not None and abs(hall.ceiling_height / WORLD_SCALE - CEILING_M) < 0.02,
      str(None if hall.ceiling_height is None else hall.ceiling_height / WORLD_SCALE))
check("床が見えた所の割合が付く", hall.floor_seen > 0.8, str(hall.floor_seen))
check("上の向きが傾かない", tilt_error(hall) < 0.3, str(tilt_error(hall)))

# 壁から 0.5 m の所を行って戻る(人とすれ違う歩き方)。足元の円すいが太いと、壁の下の方と窓が入る
hug_path = [(0.5, y) for y in np.arange(1.0, 28.6, 0.5)] + [(1.9, y) for y in np.arange(28.5, 0.9, -0.5)]
plain_points = to_world(np.concatenate([
    sheet(2000, HALL_X, HALL_Y, 0.0), sheet(4000, HALL_X, HALL_Y, CEILING_M),
    walls(4000, HALL_X, HALL_Y, (0.0, CEILING_M)), walls(2000, HALL_X, HALL_Y, (0.9, 1.3)),
]))


def height_error(found, meters=CAMERA_M):
    return math.inf if found.camera_height is None else abs(found.camera_height / WORLD_SCALE - meters)


hugged = sv.find_structure(plain_points, make_frames(hug_path))
check("壁から 0.5 m を歩いても、床までの高さが出る", height_error(hugged) < 0.05, str(hugged.camera_height))
# 始めに 8 分止まっていた(同じ所のコマが 960 枚)。そのときだけカメラを 1.5 m に下ろしていた
waited = sv.find_structure(plain_points, make_frames([(1.2, 1.0)] * 960, height=1.5) + make_frames(hall_path))
check("長く止まっていても、床と天井が見つかる", waited.camera_height is not None and waited.ceiling_height is not None, str(waited.camera_height))
check("カメラの高さは、止まっていた所でなく歩いた道の高さ", height_error(waited) < 0.05, str(waited.camera_height))
# 床の点が、道の 3 分の 1 にだけある(磨いた床や敷物で、点の付く所が限られる)
partial = sv.find_structure(to_world(np.concatenate([
    sheet(800, HALL_X, (10.0, 20.0), 0.0), sheet(4000, HALL_X, HALL_Y, CEILING_M), walls(4000, HALL_X, HALL_Y, (0.0, CEILING_M)),
])), hall_frames)
check("床が道の 3 分の 1 でしか見えなくても見つける", height_error(partial) < 0.05 and 0.2 < partial.floor_seen < 0.6, str((partial.camera_height, partial.floor_seen)))
# 1 か所だけに濃い台(高さ 0.9 m)。床より手前にあるが、道のほとんどでは見えない
bench = sv.find_structure(np.concatenate([plain_points, to_world(sheet(600, (0.7, 1.7), (10.0, 11.0), 0.9))]), hall_frames)
check("1 か所だけの濃い台を床にしない", height_error(bench) < 0.05, str(bench.camera_height))

# 床の点がまったく無いとき(撮影者を広く隠した)。止めずに、位置と向きは同じ物が出る
hall_marks = [
    {"frame": hall_frames[0].name, "x": float(to_map([1.2, 1.0])[0]), "y": float(to_map([1.2, 1.0])[1])},
    {"frame": hall_frames[-1].name, "x": float(to_map([1.2, 28.0])[0]), "y": float(to_map([1.2, 28.0])[1])},
]
no_floor_points = to_world(hall_rest[hall_rest[:, 2] > 0.5])
with_floor = sv.build(hall_frames, hall_points, hall_marks, "3", camera_height_m=CAMERA_M)
no_floor = sv.build(hall_frames, no_floor_points, hall_marks, "3", camera_height_m=CAMERA_M)
check("床が無ければ、高さと縮尺の確かめは出さない",
      no_floor["checks"]["cameraHeightM"] is None and no_floor["checks"]["ceilingHeightM"] is None and no_floor["checks"]["scaleErrorPercent"] is None)
check("床が無くても、点の位置と向きは同じ", len(no_floor["manifest"]["points"]) == len(with_floor["manifest"]["points"])
      and all(math.hypot(a["x"] - b["x"], a["y"] - b["y"]) < 0.5 and abs((a["heading"] - b["heading"] + 180) % 360 - 180) < 0.5
              for a, b in zip(no_floor["manifest"]["points"], with_floor["manifest"]["points"])))
check("要約に、床が見つからなかったと書く", "床: 見つからなかった" in sv.summary_text(no_floor, []) and "床: 足元の点" in sv.summary_text(with_floor, []))
check("床が無い結果も JSON に書ける", "\"floorD\": null" in json.dumps(no_floor["alignment"]))
# 床の点は無く、磨いた床に映った天井だけがある。見分けられないので、要約が注意を出す
mirror = sv.build(hall_frames, to_world(hall_rest[(hall_rest[:, 2] > 0.5) | (np.abs(hall_rest[:, 2] + CEILING_M) < 0.1)]), hall_marks, "3")
check("床の下の映り込みを床と取り違えたら、要約が注意を出す", "注意: 手で持つ高さ" in sv.summary_text(mirror, []), str(mirror["checks"]["cameraHeightM"]))
check("床が正しく見つかれば、注意は出さない", "注意" not in sv.summary_text(with_floor, []), sv.summary_text(with_floor, []))
only_walls = sv.find_structure(to_world(walls(4000, HALL_X, HALL_Y, (1.0, 2.0))), hall_frames)
check("床も天井も無ければ、壁の向きも言わない", only_walls.camera_height is None and only_walls.wall_angle is None)

# カメラの上の向きの見当が 6° 傾いた撮影
corner_points = to_world(np.concatenate([
    sheet(1500, HALL_X, HALL_Y, 0.0), sheet(1500, HALL_X, HALL_Y, CEILING_M),
    sheet(1500, (0.0, 30.0), (30.0, 32.4), 0.0), sheet(1500, (0.0, 30.0), (30.0, 32.4), CEILING_M),
]))
corner_path = [(1.2, y) for y in np.arange(1.0, 31.21, 0.5)] + [(x, 31.2) for x in np.arange(1.7, 29.01, 0.5)]
corner = sv.find_structure(corner_points, make_frames(corner_path, tilt=rot_axis([1.0, 0.4, 0.0], 6.0)))
check("L 字の廊下なら、6° の傾きを床で直す", tilt_error(corner) < 0.3 and abs(corner.camera_height / WORLD_SCALE - CAMERA_M) < 0.03,
      str((tilt_error(corner), None if corner.camera_height is None else corner.camera_height / WORLD_SCALE)))
corner_ceiling = sv.find_structure(np.concatenate([corner_points[1500:3000], corner_points[4500:]]), make_frames(corner_path, tilt=rot_axis([1.0, 0.4, 0.0], 6.0)))
check("床が無ければ、天井で傾きを直す", corner_ceiling.camera_height is None and tilt_error(corner_ceiling) < 0.3, str(tilt_error(corner_ceiling)))
# 点が多すぎて間引いたあとも、元の点の番号で面を当てはめる(点の順は混ざっている)
most, sv.LAYER_MAX_POINTS = sv.LAYER_MAX_POINTS, 1500
thinned = sv.find_structure(np.random.default_rng(0).permutation(corner_points), make_frames(corner_path, tilt=rot_axis([1.0, 0.4, 0.0], 6.0)))
sv.LAYER_MAX_POINTS = most
check("間引いても、傾きと高さが出る", tilt_error(thinned) < 0.3 and height_error(thinned) < 0.03, str((tilt_error(thinned), thinned.camera_height)))
# 1 本の廊下では、道に直角の傾きは決まらない。床の片側だけが 3 cm 高くても、勝手に傾けない
lopsided = np.concatenate([sheet(800, (0.0, 1.2), HALL_Y, 0.0, 0.005), sheet(800, (1.2, 2.4), HALL_Y, 0.03, 0.005)])
straight = sv.find_structure(to_world(lopsided), hall_frames)
check("1 本の廊下では、横の傾きは動かさない", tilt_error(straight) < 0.2, str(tilt_error(straight)))

print("\n== street_view_3d: 往復した所をまとめる(2026-12-23) ==")
there_and_back = [(0.9, y) for y in np.arange(1.0, 28.01, 0.5)] + [(1.5, y) for y in np.arange(28.0, 0.99, -0.5)]
back_frames = make_frames(there_and_back)
back_marks = [
    {"frame": back_frames[0].name, "x": float(to_map([0.9, 1.0])[0]), "y": float(to_map([0.9, 1.0])[1])},
    {"frame": back_frames[54].name, "x": float(to_map([0.9, 28.0])[0]), "y": float(to_map([0.9, 28.0])[1])},
]
both = sv.build(back_frames, hall_points, back_marks, "3", spacing_m=3.0)
both_points = both["manifest"]["points"]
gaps = [math.hypot(a["x"] - b["x"], a["y"] - b["y"]) for i, a in enumerate(both_points) for b in both_points[i + 1:]]
check("往復しても、点の数は行きだけのときと同じ(10 個)", len(both_points) == 10, str(len(both_points)))
check("どの 2 つの点も 3 m より近くない", min(gaps) >= 30 - 1e-3, str(min(gaps)))
check("残すのは先に通ったコマ", all(int(p["frame"][-4:]) <= 55 for p in both_points))
check("使わなかったコマの数を要約に書く", both["checks"]["overlappedFrames"] > 0 and "先に通ったコマの点 1 つにまとめた" in sv.summary_text(both, []))
check("往復していなければ、要約に書かない", with_floor["checks"]["overlappedFrames"] == 0 and "まとめた" not in sv.summary_text(with_floor, []))
branch = there_and_back + [(x, 1.0) for x in np.arange(2.0, 15.01, 0.5)]
branch_result = sv.build(make_frames(branch), hall_points, back_marks, "3", spacing_m=3.0)
branch_new = [p for p in branch_result["manifest"]["points"] if int(p["frame"][-4:]) > len(there_and_back)]
check("往復のあとで入った新しい廊下は、点が続く", len(branch_new) == 4, str([p["frame"] for p in branch_new]))

print("\n== street_view_3d: 細かい計算 ==")
check("方角: 上・右・下・左", [sv.bearing_of(np.array(v)) for v in ([0, 1], [1, 0], [0, -1], [-1, 0])] == [0.0, 90.0, 180.0, 270.0])
check("方角: 長さ 0 なら None", sv.bearing_of(np.array([0.0, 0.0])) is None)
pos = [np.array([0.0, float(v)]) for v in range(0, 100, 5)]
check("コマ選び: 30 ごと", sv.pick_keyframes(pos, 30.0) == ([0, 6, 12, 18], 0))
check("コマ選び: 来た道を戻っても増えない", sv.pick_keyframes(pos + pos[::-1], 30.0)[0] == [0, 6, 12, 18] and sv.pick_keyframes(pos + pos[::-1], 30.0)[1] > 0)
check("間引き: 上限までなら全部・超えたら上限の数だけ", len(sv.thin_out(10, 20, 0)) == 10 and len(set(sv.thin_out(100, 20, 0).tolist())) == 20)
fit = sv.fit_similarity_2d(np.array([[0, 0], [1, 0], [0, 1]]), np.array([[10, 10], [10, 12], [8, 10]]))
check("相似変換: 縮尺 2・左回り 90°", abs(fit.scale - 2) < 1e-9 and abs(fit.angle - 90) < 1e-9 and fit.rms_px < 1e-9)
try:
    sv.fit_similarity_2d(np.array([[1, 1], [1, 1]]), np.array([[0, 0], [5, 5]]))
    check("同じ位置の目印は断る", False)
except ValueError:
    check("同じ位置の目印は断る", True)
check("線の向きの平均は 90° で折りたたむ", abs(sv.manhattan_angle([(10.0, 1), (100.0, 1), (190.0, 1)]) - 10.0) < 1e-6)
try:
    sv.build(frames, world_points, [{"frame": "nope", "x": 0, "y": 0}, landmarks[1]], "3")
    check("目印のコマが無ければ断る", False)
except ValueError as error:
    check("目印のコマが無ければ断る", "nope" in str(error))

print("\n== street_view_3d: 写真 ==")
try:
    from PIL import Image  # type: ignore
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "frame_0001.png")
        Image.new("RGB", (7680, 3840), (90, 120, 160)).save(src)
        dst = os.path.join(tmp, "out.jpg")
        ok, reason = sv.export_photo(src, dst)
        with Image.open(dst) as done:
            size = done.size
        check("8K を横 3840 の JPEG に縮める", ok and size == (3840, 1920), str((ok, reason, size)))
        check("5 MB まで", os.path.getsize(dst) <= sv.MAX_PHOTO_BYTES)
        bad = os.path.join(tmp, "frame_0002.png")
        Image.new("RGB", (1000, 1000)).save(bad)
        ok2, reason2 = sv.export_photo(bad, os.path.join(tmp, "bad.jpg"))
        check("2:1 でなければ断る", not ok2 and "2:1" in reason2, reason2)
        check("コマの名前で写真を探す", sv.find_photo(tmp, "frame_0001") == src)
except ImportError:
    print("  (Pillow が無いので写真の試験は飛ばした)")

print("")
if failures == 0:
    print("すべて通過 (" + str(count) + " 件)")
    sys.exit(0)
print(str(failures) + " 件失敗 / " + str(count) + " 件")
sys.exit(1)

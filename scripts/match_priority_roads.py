#!/usr/bin/env python3
"""OSM の道（幹線）を、国土数値情報の緊急輸送道路（N10）・重要物流道路（N12）に突き合わせる。

使い方:
    python3 scripts/match_priority_roads.py

入力:
- ../data-exploration/data/ksj/gj/N10-24_*.geojson（緊急輸送道路 2024。区分 1〜3 次）
- ../data-exploration/data/ksj/gj/N12-21_*.geojson（重要物流道路 2021。区分 1 重要物流道路・2 代替・補完路）
- work/roads/<地方>.pbf（build_roads.sh が作る幹線だけの OSM）

出力: work/roads/priority_ways.tsv = 「way の ID <TAB> 段」
- 段 1: 重要物流道路・代替・補完路・第 1 次緊急輸送道路（国が災害時に道路啓開・災害復旧を代行できる道を含む）
- 段 2: 第 2 次緊急輸送道路
- 段 3: 第 3 次・その他の緊急輸送道路
- 入らない way は「指定なし」
- OSM の motorway（とランプ）は突き合わせによらず段 1

突き合わせ: way を 30m ごとの点にし、指定の線から 25m 以内にある点の割合が 6 割以上なら、その段にする。
道路の種別が合う線だけを数える（高架の高速道路の下の国道を取り違えないように）。
"""
import glob
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
import shapely
from shapely import STRtree

ROOT = Path(__file__).resolve().parent.parent
KSJ = ROOT.parent / "data-exploration" / "data" / "ksj" / "gj"
ROADS = ROOT / "work" / "roads"
OUT = ROADS / "priority_ways.tsv"
REG = "hokkaido tohoku kanto chubu kansai chugoku shikoku kyushu".split()
STEP = 30.0   # way を点にする間隔（m）
DIST = 25.0   # 指定の線からの距離（m）
SHARE = 0.6   # この割合以上の点が指定の線に乗っていれば、その段にする

# 道路の種別（国土数値情報の道路種別コード）→ 合う OSM の highway
MW = {"motorway", "trunk"}
NAT = {"motorway", "trunk", "primary", "secondary"}  # 一般国道の自動車専用道路（松江道・尾道道など）は OSM で motorway
PREF = {"primary", "secondary"}
COMPAT = {1: MW, 2: MW, 3: NAT, 4: PREF | {"trunk"}, 5: PREF, 6: PREF}  # 7〜9 は何でも


def proj(lon, lat):
    """日本の真ん中（東経 137 度）を中心にした正弦図法（m）。25m の近さを見るには十分"""
    lat = np.asarray(lat, dtype=float)
    return (np.asarray(lon, dtype=float) - 137.0) * 111320.0 * np.cos(np.radians(lat)), lat * 110574.0


def load_priority():
    """指定の線を短い区間に切って返す（STRtree の箱を小さくするため）"""
    geoms, tier, cls = [], [], []

    def add(coords, t, c):
        xs, ys = proj([p[0] for p in coords], [p[1] for p in coords])
        for i in range(0, len(xs) - 1, 8):  # 8 点ずつに切る
            j = min(i + 9, len(xs))
            if j - i >= 2:
                geoms.append(shapely.linestrings(np.column_stack([xs[i:j], ys[i:j]])))
                tier.append(t)
                cls.append(c)

    for f in sorted(glob.glob(str(KSJ / "N10-24_*.geojson"))):
        for ft in json.load(open(f))["features"]:
            p = ft["properties"]
            if p.get("N01_009") == "未供用":
                continue
            t = {1: 1, 2: 2}.get(p.get("N01_002"), 3)
            g = ft["geometry"]
            parts = g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]
            for c in parts:
                add(c, t, p.get("N01_003") or 9)
    n10 = len(geoms)
    for f in sorted(glob.glob(str(KSJ / "N12-21_*.geojson"))):
        for ft in json.load(open(f))["features"]:
            p = ft["properties"]
            g = ft["geometry"]
            parts = g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]
            for c in parts:
                add(c, 1, p.get("N12_003") or 9)
    print("priority pieces N10", n10, "N12", len(geoms) - n10, flush=True)
    return STRtree(geoms), np.array(tier), np.array(cls)


def ways(region):
    """幹線の way を (id, highway, [(lon, lat), ...]) で流す"""
    cmd = ["osmium", "export", "-f", "geojsonseq", "-x", "print_record_separator=false",
           "--add-unique-id=type_id", "--geometry-types=linestring", "-o", "-", str(ROADS / f"{region}.pbf")]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True, bufsize=1 << 20) as p:
        for line in p.stdout:
            ft = json.loads(line)
            wid = ft.get("id", "")
            if not wid.startswith("w"):
                continue
            hw = (ft["properties"].get("highway") or "")
            yield int(wid[1:]), hw, ft["geometry"]["coordinates"]


def densify(xs, ys):
    """30m ごとの点（頂点も含む）"""
    px, py = [xs[0]], [ys[0]]
    for i in range(1, len(xs)):
        dx, dy = xs[i] - xs[i - 1], ys[i] - ys[i - 1]
        n = max(1, int(math.hypot(dx, dy) // STEP))
        for k in range(1, n + 1):
            px.append(xs[i - 1] + dx * k / n)
            py.append(ys[i - 1] + dy * k / n)
    return px, py


HW = {"motorway": 0, "trunk": 1, "primary": 2, "secondary": 3}
OK = np.ones((10, 5), dtype=bool)  # OK[種別コード, highway の番号]
for c, hs in COMPAT.items():
    OK[c, :] = False
    for h in hs:
        OK[c, HW[h]] = True


def run_batch(tree, tier, cls, batch, out, counts):
    pts_x, pts_y, owner = [], [], []
    for wi, (wid, hw, coords) in enumerate(batch):
        xs, ys = proj([c[0] for c in coords], [c[1] for c in coords])
        px, py = densify(list(xs), list(ys))
        pts_x += px
        pts_y += py
        owner += [wi] * len(px)
    pts = shapely.points(np.array(pts_x), np.array(pts_y))
    owner = np.array(owner)
    hw_way = np.array([HW.get(b[1].replace("_link", ""), 4) for b in batch])
    pi, si = tree.query(pts, predicate="dwithin", distance=DIST)
    # 点ごとに、種別の合う線のいちばん上の段
    keep = OK[np.clip(cls[si], 0, 9), hw_way[owner[pi]]]
    best = np.full(len(pts), 9)
    np.minimum.at(best, pi[keep], tier[si[keep]])
    n = np.bincount(owner, minlength=len(batch))
    for t in (1, 2, 3):
        counts_t = np.bincount(owner[best <= t], minlength=len(batch))
        if t == 1:
            share = {1: counts_t / n}
        else:
            share[t] = counts_t / n
    for wi, (wid, hw, coords) in enumerate(batch):
        if hw.startswith("motorway") or hw == "trunk_link":
            # 高速道路（とランプ）は段 1 にする。高速自動車国道はほぼすべて第 1 次緊急輸送道路で、
            # 突き合わせで漏れるのは線の位置のずれ（25m 超）や新しい区間。短い「指定なし」が混じると一般道に降りてしまう
            out.write(f"{wid}\t1\n")
            counts[1] += 1
            continue
        for t in (1, 2, 3):
            if share[t][wi] >= SHARE:
                out.write(f"{wid}\t{t}\n")
                counts[t] += 1
                break
        else:
            counts[0] += 1


def main():
    tree, tier, cls = load_priority()
    counts = {0: 0, 1: 0, 2: 0, 3: 0}
    with open(OUT, "w") as out:
        for r in REG:
            batch = []
            for w in ways(r):
                batch.append(w)
                if len(batch) >= 20000:
                    run_batch(tree, tier, cls, batch, out, counts)
                    batch = []
            if batch:
                run_batch(tree, tier, cls, batch, out, counts)
            print(r, "done", counts, flush=True)
    print("ways by tier (0 = 指定なし)", counts)


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""フェリー航路の両端のまわり（約 1.5km 四方）を囲む多角形を作る。

港の中の細い道でフェリーと幹線道路をつなぐため、この範囲だけは全部の車道を残す（scripts/build_roads.sh で使う）。
使い方: python3 scripts/ferry_boxes.py work/roads/ferry.geojsonseq work/roads/ferry-boxes.geojson
"""
import json
import math
import sys

MIN_KM = 10   # これより短い航路は橋や道で足りることが多いので、港のまわりの道は足さない
D = 0.015     # 緯度で約 1.7km


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, [a[1], a[0], b[1], b[0]])
    x = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(x))


polys = []
n = 0
for line in open(sys.argv[1], encoding="utf-8"):
    f = json.loads(line.lstrip("\x1e"))
    if f["geometry"]["type"] != "LineString":
        continue
    c = f["geometry"]["coordinates"]
    if sum(km(c[i], c[i + 1]) for i in range(len(c) - 1)) < MIN_KM:
        continue
    n += 1
    for lon, lat in (c[0], c[-1]):
        dx = D / math.cos(math.radians(lat))
        polys.append([[[lon - dx, lat - D], [lon + dx, lat - D], [lon + dx, lat + D], [lon - dx, lat + D], [lon - dx, lat - D]]])
json.dump({"type": "Feature", "properties": {}, "geometry": {"type": "MultiPolygon", "coordinates": polys}}, open(sys.argv[2], "w"))
print("ferries", n, "boxes", len(polys))

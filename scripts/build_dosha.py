#!/usr/bin/env python3
"""線路の上の土砂災害警戒区域を読む（ハザードマップポータルのタイル）。

使い方:
    python3 scripts/build_dosha.py      # web/data/segments.json を読んで web/data/dosha.json を書く

- 土石流・急傾斜地の崩壊・地すべりの 3 つの警戒区域のタイル（z12、1 画素およそ 30m）を、線路の上で 100m ごとに読む
- 段階 1: 土砂災害警戒区域、2: 土砂災害特別警戒区域（赤い色）
- 出力は flood.json と同じ詰め方: 区間ごとに 100m 単位の整数の並び [前の終わりからの間, 長さ×2＋(段階−1), ...]
  画面の plan.js の loadBase で元に戻す
- タイルは work/tiles/dosha/<種類>/ に取っておく（2 回目からは取りに行かない）
"""
import json
import math
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SEGS = ROOT / "web" / "data" / "segments.json"
OUT = ROOT / "web" / "data" / "dosha.json"
TILES = ROOT / "work" / "tiles" / "dosha"
LAYERS = ["05_dosekiryukeikaikuiki", "05_kyukeishakeikaikuiki", "05_jisuberikeikaikuiki"]
URL = "https://disaportaldata.gsi.go.jp/raster/{layer}/{z}/{x}/{y}.png"
Z = 12
UA = {"User-Agent": "rail-container-bcp (prototype)"}


def decode(s):
    pts, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        for k in range(2):
            sh = r = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                r |= (b & 31) << sh
                sh += 5
                if b < 32:
                    break
            d = ~(r >> 1) if r & 1 else r >> 1
            if k == 0:
                lat += d
            else:
                lon += d
        pts.append((lat / 1e5, lon / 1e5))
    return pts


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, [a[0], a[1], b[0], b[1]])
    x = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(min(1, x)))


def densify(pts, step=0.1):
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        n = max(1, math.ceil(km(a, b) / step))
        for k in range(1, n + 1):
            out.append((a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n))
    return out


def tile_px(lat, lon):
    n = 2 ** Z
    x = (lon + 180) / 360 * n
    r = math.radians(lat)
    y = (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n
    return int(x), int(y), min(255, int((x % 1) * 256)), min(255, int((y % 1) * 256))


def fetch(key):
    layer, x, y = key
    p = TILES / layer / f"{Z}/{x}/{y}.png"
    miss = p.with_suffix(".none")
    if p.exists() or miss.exists():
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    for _ in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(URL.format(layer=layer, z=Z, x=x, y=y), headers=UA), timeout=30) as r:
                p.write_bytes(r.read())
            return
        except urllib.error.HTTPError as e:
            if e.code == 404:  # データの無いタイル
                miss.write_text("")
                return
            time.sleep(2)
        except Exception:
            time.sleep(2)


_cache = {}


def klass(x, y, px, py):
    best = 0
    for layer in LAYERS:
        key = (layer, x, y)
        if key not in _cache:
            p = TILES / layer / f"{Z}/{x}/{y}.png"
            _cache[key] = Image.open(p).convert("RGBA").load() if p.exists() else None
        im = _cache[key]
        if im is None:
            continue
        r, g, b, a = im[px, py]
        if a < 128:  # ふちのにじみは数えない
            continue
        best = max(best, 2 if (r >= 150 and g <= 60) else 1)
    return best


def main():
    segs = json.load(open(SEGS))
    dense = {}
    need = set()
    for k, s in segs.items():
        if s.get("truck"):
            continue
        pts = decode(s["p"])
        d = densify(pts)
        dense[k] = d
        for lat, lon in d:
            x, y, _, _ = tile_px(lat, lon)
            for layer in LAYERS:
                need.add((layer, x, y))
    todo = [t for t in need if not (TILES / t[0] / f"{Z}/{t[1]}/{t[2]}.png").exists()
            and not (TILES / t[0] / f"{Z}/{t[1]}/{t[2]}.none").exists()]
    print("tiles needed", len(need), "to fetch", len(todo), flush=True)
    t0 = time.time()
    with ThreadPoolExecutor(8) as ex:
        for i, _ in enumerate(ex.map(fetch, todo)):
            if i % 1000 == 0:
                print(f"  fetched {i}/{len(todo)} ({time.time() - t0:.0f}s)", flush=True)
    out, total = {}, {1: 0.0, 2: 0.0}
    for k, d in dense.items():
        cum = [0.0]
        for a, b in zip(d, d[1:]):
            cum.append(cum[-1] + km(a, b))
        scale = segs[k]["len"] / (cum[-1] or 1)  # 画面と同じく、データの長さに合わせる
        runs = []
        for i, (lat, lon) in enumerate(d):
            c = klass(*tile_px(lat, lon))
            a, b = cum[max(0, i - 1)] * scale, cum[i] * scale
            if runs and runs[-1][2] == c:
                runs[-1][1] = b
            else:
                runs.append([a, b, c])
        merged = []
        for a, b, c in runs:
            if c < 1:
                continue
            if merged and merged[-1][2] == c and a - merged[-1][1] <= 0.2:
                merged[-1][1] = b
            else:
                merged.append([a, b, c])
        arr, pos = [], 0
        for a, b, c in merged:
            if b - a < 0.05:
                continue
            ia, ib = round(a * 10), max(round(a * 10) + 1, round(b * 10))
            arr += [ia - pos, (ib - ia) * 2 + (c - 1)]
            pos = ib
            total[c] += (ib - ia) / 10
        if arr:
            out[k] = arr
    json.dump(out, open(OUT, "w"), separators=(",", ":"))
    print("dosha.json", OUT.stat().st_size, "bytes, segments", len(out), "km", {k: round(v) for k, v in total.items()})


if __name__ == "__main__":
    main()

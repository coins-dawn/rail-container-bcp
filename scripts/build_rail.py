#!/usr/bin/env python3
"""JR貨物 コンテナ時刻表（GTFS）から、画面で使う鉄道のデータを作る。

使い方:
    python3 scripts/build_rail.py            # 経路・線路の形・近くの駅
    python3 scripts/build_rail.py --hazard   # 上に加えて、線路の浸水想定（タイルを取得。初回は時間がかかる）

入力: ../data-exploration/data/jrfreight/250/ （scripts/jrfreight_fetch.py で取得。チャレンジ限定ライセンス）
出力: web/data/stations.json, web/data/segments.json, web/data/flood.json, web/data/routes/<駅コード>.json

- 1 つの trip は「発の拠点から着の拠点まで、コンテナがどの列車を乗り継ぐか」。
  shape_id = 駅_列車_駅_列車_..._駅（列車 0 はオフレールステーションとのトラック便）
- 乗継駅の時刻は空欄なので、列車ごとの発着時刻を、その列車が最初・最後の区間になる別の経路から集めて埋める
- 浸水想定: 国土地理院 ハザードマップポータル「洪水浸水想定区域（想定最大規模）」のタイル（z12、1 画素およそ 30m）を線路の上で読む。
  色 → 3 段階（1: 0.5m 未満、2: 0.5〜3m、3: 3m 以上）。web/data/flood.json には 2・3 だけを入れる
"""
import argparse
import collections
import csv
import io
import json
import math
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT.parent / "data-exploration" / "data" / "jrfreight" / "250"
OUT = ROOT / "web" / "data"
TILES = ROOT / "work" / "tiles" / "flood"
FLOOD_URL = "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png"
Z = 12
UA = {"User-Agent": "rail-container-bcp (prototype)"}

# 浸水深の色（ハザードマップポータル）→ 3 段階
# 凡例: https://disaportal.gsi.go.jp/hazardmap/copyright/img/shinsui_legend3.png
FLOOD_COLORS = {
    (255, 255, 179): 1,  # 0.3m 未満（細かい区分）
    (247, 245, 169): 1,  # 0.5m 未満
    (248, 225, 166): 2,  # 0.5m 以上（細かい区分）
    (255, 216, 192): 2,  # 0.5〜3m
    (255, 183, 183): 3,  # 3〜5m
    (255, 145, 145): 3,  # 5〜10m
    (242, 133, 201): 3,  # 10〜20m
    (220, 122, 220): 3,  # 20m 以上
}


def read(name):
    return list(csv.DictReader(open(SRC / name, encoding="utf-8-sig")))


def hm(t):
    h, m, _ = map(int, t.split(":"))
    return h * 60 + m


def km(a, b):
    """a, b = (lat, lon)"""
    la1, lo1, la2, lo2 = map(math.radians, [a[0], a[1], b[0], b[1]])
    x = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(min(1, x)))


def align(mod, after):
    """after 以降で、1 日の中の時刻が mod になる最初の時刻"""
    t = after - after % 1440 + mod
    return t if t >= after else t + 1440


def simplify(pts, tol_km):
    """Douglas-Peucker（平面近似）。pts = [(lat, lon)]"""
    if len(pts) < 3:
        return pts
    lat0 = math.radians(pts[0][0])
    xy = [(p[1] * 111.32 * math.cos(lat0), p[0] * 110.57) for p in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (x1, y1), (x2, y2) = xy[i], xy[j]
        dx, dy = x2 - x1, y2 - y1
        L = dx * dx + dy * dy
        best, bi = 0, -1
        for k in range(i + 1, j):
            x, y = xy[k]
            if L == 0:
                d = math.hypot(x - x1, y - y1)
            else:
                t = max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / L))
                d = math.hypot(x - x1 - t * dx, y - y1 - t * dy)
            if d > best:
                best, bi = d, k
        if best > tol_km:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]


def encode(pts):
    """Google の encoded polyline（精度 1e5）。pts = [(lat, lon)]"""
    out, plat, plon = [], 0, 0
    for lat, lon in pts:
        ilat, ilon = round(lat * 1e5), round(lon * 1e5)
        for v in (ilat - plat, ilon - plon):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = ilat, ilon
    return "".join(out)


def cumulative(pts):
    c = [0.0]
    for i in range(1, len(pts)):
        c.append(c[-1] + km(pts[i - 1], pts[i]))
    return c


def tile_px(lat, lon):
    n = 2 ** Z
    x = (lon + 180) / 360 * n
    y = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
    return int(x), int(y), int((x % 1) * 256), int((y % 1) * 256)


def fetch_tile(key):
    z, x, y = key
    p = TILES / f"{z}/{x}/{y}.png"
    miss = TILES / f"{z}/{x}/{y}.none"
    if p.exists() or miss.exists():
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    for _ in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(FLOOD_URL.format(z=z, x=x, y=y), headers=UA), timeout=30) as r:
                p.write_bytes(r.read())
            return
        except urllib.error.HTTPError as e:
            if e.code == 404:
                miss.write_text("")
                return
            time.sleep(2)
        except Exception:
            time.sleep(2)


_tile_cache = {}


def tile_class(x, y, px, py):
    from PIL import Image
    key = (x, y)
    if key not in _tile_cache:
        p = TILES / f"{Z}/{x}/{y}.png"
        _tile_cache[key] = Image.open(p).convert("RGBA").load() if p.exists() else None
        if len(_tile_cache) > 4000:
            _tile_cache.pop(next(iter(_tile_cache)))
    im = _tile_cache[key]
    if im is None:
        return 0
    best = 0
    for dx in (0,):
        for dy in (0,):
            r, g, b, a = im[min(255, max(0, px + dx)), min(255, max(0, py + dy))]
            if a > 0:
                best = max(best, FLOOD_COLORS.get((r, g, b), 0))
    return best


def densify(pts, step_km=0.1):
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        d = km(a, b)
        n = max(1, int(d / step_km))
        for k in range(1, n + 1):
            out.append((a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n))
    return out


def point_seg_km(p, a, b):
    lat0 = math.radians(p[0])
    ax, ay = (a[1] - p[1]) * 111.32 * math.cos(lat0), (a[0] - p[0]) * 110.57
    bx, by = (b[1] - p[1]) * 111.32 * math.cos(lat0), (b[0] - p[0]) * 110.57
    dx, dy = bx - ax, by - ay
    L = dx * dx + dy * dy
    t = 0 if L == 0 else max(0, min(1, -(ax * dx + ay * dy) / L))
    return math.hypot(ax + t * dx, ay + t * dy), t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hazard", action="store_true")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "routes").mkdir(exist_ok=True)

    stops = {s["stop_id"]: s for s in read("stops.txt")}
    trips = {t["trip_id"]: t for t in read("trips.txt")}
    st = collections.defaultdict(list)
    for r in read("stop_times.txt"):
        st[r["trip_id"]].append(r)
    for v in st.values():
        v.sort(key=lambda r: int(r["stop_sequence"]))

    # 駅
    codes = sorted({s["stop_code"] for s in stops.values()})
    has_t = {s["stop_code"] for k, s in stops.items() if k[0] == "T"}
    pos = {}
    stations = []
    for c in codes:
        s = stops.get("C" + c) or stops["T" + c]
        pos[c] = (float(s["stop_lat"]), float(s["stop_lon"]))
        name = s["stop_name"]
        kind = "station" if c in has_t else ("ors" if "オフレール" in name else "office")
        stations.append({"c": c, "n": name, "lat": pos[c][0], "lon": pos[c][1], "k": kind, "cargo": ("C" + c) in stops})

    # 列車ごとの発着時刻（1 日の中の分）
    dep_t, arr_t = collections.defaultdict(set), collections.defaultdict(set)
    ors_runs = collections.defaultdict(dict)  # (a, b) → {発の分: 着までの分}
    for t, v in st.items():
        sh = trips[t]["shape_id"].split("_")
        legs = [(sh[i], sh[i + 1], sh[i + 2]) for i in range(0, len(sh) - 2, 2)]
        tm = {r["stop_id"]: r for r in v}
        rail = [l for l in legs if l[1] != "0"]
        if not rail:
            a, _, b = legs[0]
            d0, a0 = hm(v[0]["departure_time"]), hm(v[-1]["arrival_time"])
            ors_runs[(a, b)][d0 % 1440] = a0 - d0
            continue
        a, tr, _ = rail[0]
        r = tm.get("T" + a)
        if r and r["departure_time"]:
            dep_t[(tr, a)].add(hm(r["departure_time"]) % 1440)
        _, tr, b = rail[-1]
        r = tm.get("T" + b)
        if r and r["arrival_time"]:
            arr_t[(tr, b)].add(hm(r["arrival_time"]) % 1440)

    def pick(cands, after):
        return min(align(m, after) for m in cands) if cands else None

    # 経路（発の拠点ごと）
    routes = collections.defaultdict(lambda: collections.defaultdict(list))
    unknown = 0
    for t, v in st.items():
        sh = trips[t]["shape_id"].split("_")
        legs = [(sh[i], sh[i + 1], sh[i + 2]) for i in range(0, len(sh) - 2, 2)]
        tm = {r["stop_id"]: r for r in v}
        out, hand = hm(v[0]["departure_time"]), hm(v[-1]["arrival_time"])
        L, now = [], out
        for i, (a, tr, b) in enumerate(legs):
            last = i == len(legs) - 1
            if tr == "0":  # オフレールステーションとのトラック便
                runs = ors_runs.get((a, b), {})
                if i == 0:
                    d = now
                    ar = d + runs[d % 1440] if d % 1440 in runs else None
                else:
                    ar = hand if last else None
                    d = None
                    if ar is not None:
                        for dm, dur in runs.items():
                            if (dm + dur) % 1440 == ar % 1440:
                                d = ar - dur
                    if d is None and runs:
                        d = pick(set(runs), now)
                        ar = d + runs[d % 1440] if ar is None else ar
            else:
                r = tm.get("T" + a)
                d = hm(r["departure_time"]) if r and r["departure_time"] else pick(dep_t.get((tr, a)), now)
                r = tm.get("T" + b)
                if r and r["arrival_time"]:
                    ar = hm(r["arrival_time"])
                else:
                    ar = pick(arr_t.get((tr, b)), d if d is not None else now)
            if d is None or ar is None:
                unknown += 1
            L.append([a, tr, b, d, ar])
            if ar is not None:
                now = ar
            elif d is not None:
                now = d
        routes[v[0]["stop_id"][1:]][v[-1]["stop_id"][1:]].append({"o": out, "h": hand, "L": L})
    for o, dd in routes.items():
        for lst in dd.values():
            lst.sort(key=lambda x: x["o"] % 1440)
        json.dump(dd, open(OUT / "routes" / f"{o}.json", "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"routes: {sum(len(x) for d in routes.values() for x in d.values())} trips, legs with unknown time {unknown}")

    # 線路の形を駅と駅の区間に切る
    shapes = collections.defaultdict(list)
    for r in read("shapes.txt"):
        shapes[r["shape_id"]].append((int(r["shape_pt_sequence"]), float(r["shape_pt_lat"]), float(r["shape_pt_lon"])))
    segs = {}
    for sid, pts in shapes.items():
        pts.sort()
        pts = [(p[1], p[2]) for p in pts]
        sh = sid.split("_")
        names = sh[0::2]
        trains = sh[1::2]
        idx = [0]
        for s in names[1:-1]:
            p = pos[s]
            start = idx[-1]
            best = min(range(start, len(pts)), key=lambda k: km(pts[k], p))
            idx.append(best)
        idx.append(len(pts) - 1)
        for k in range(len(names) - 1):
            a, b = names[k], names[k + 1]
            key = f"{a}-{b}" if a < b else f"{b}-{a}"
            seg = pts[idx[k]: idx[k + 1] + 1]
            # 経路によって形の点の数がまちまち（数点しかない粗い形もある）。区間ごとに最も点の多い形を使う
            if key in segs and len(segs[key]["pts"]) >= len(seg):
                continue
            if a not in pos or b not in pos:
                continue
            if len(seg) < 2:
                seg = [pos[a], pos[b]]
            if a > b:
                seg = seg[::-1]
            segs[key] = {"pts": seg, "truck": trains[k] == "0"}
    print("segments", len(segs))

    # 元データで形が 2 点の直線しかない区間（長距離を直通する一部の列車）は、形のある区間をつないだ最短の道で補う
    import heapq

    def max_jump(pts):
        return max(km(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
    good = {k: s for k, s in segs.items() if not s["truck"] and max_jump(s["pts"]) < 30}
    graph = collections.defaultdict(list)
    for k, s in good.items():
        a, b = k.split("-")
        L = sum(km(s["pts"][i], s["pts"][i + 1]) for i in range(len(s["pts"]) - 1))
        graph[a].append((b, L, k))
        graph[b].append((a, L, k))
    fixed = 0
    for k, s in segs.items():
        if s["truck"] or k in good:
            continue
        a, b = k.split("-")
        dist, prev, pq = {a: 0}, {}, [(0, a)]
        while pq:
            d, u = heapq.heappop(pq)
            if u == b:
                break
            if d > dist.get(u, 1e18):
                continue
            for v, L, kk in graph[u]:
                if d + L < dist.get(v, 1e18):
                    dist[v] = d + L
                    prev[v] = (u, kk)
                    heapq.heappush(pq, (d + L, v))
        if b not in prev:
            continue
        chain, v = [], b
        while v != a:
            u, kk = prev[v]
            chain.append((u, v, kk))
            v = u
        pts = []
        for u, v, kk in reversed(chain):
            g = good[kk]["pts"] if u < v else good[kk]["pts"][::-1]
            pts += g if not pts else g[1:]
        straight = km(pos[a], pos[b])
        if sum(km(pts[i], pts[i + 1]) for i in range(len(pts) - 1)) > straight * 2.2 + 50:
            continue  # 遠回りすぎるものは補わない
        s["pts"], s["approx"] = pts, True
        fixed += 1
    print("approximated segments", fixed)

    # 近くの駅（線路のある駅だけ。オフレールステーションは折り返せないので入れない）
    track = [c for c in codes if c in has_t]
    for key, s in segs.items():
        pts = s["pts"]
        cum = cumulative(pts)
        la = [p[0] for p in pts]
        lo = [p[1] for p in pts]
        near = []
        for c in track:
            p = pos[c]
            if not (min(la) - 0.03 < p[0] < max(la) + 0.03 and min(lo) - 0.04 < p[1] < max(lo) + 0.04):
                continue
            best = None
            for i in range(len(pts) - 1):
                d, t = point_seg_km(p, pts[i], pts[i + 1])
                if best is None or d < best[0]:
                    best = (d, cum[i] + t * (cum[i + 1] - cum[i]))
            if best and best[0] < 2.5:
                near.append([c, round(best[1], 2)])
        s["near"] = sorted(near, key=lambda x: x[1])
        s["len"] = round(cum[-1], 2)

    # 浸水想定
    if args.hazard:
        need = set()
        dense = {}
        for key, s in segs.items():
            if s["truck"]:
                continue
            d = densify(s["pts"], 0.1)
            dense[key] = d
            for lat, lon in d:
                x, y, _, _ = tile_px(lat, lon)
                need.add((Z, x, y))
        todo = [k for k in need if not (TILES / f"{k[0]}/{k[1]}/{k[2]}.png").exists()
                and not (TILES / f"{k[0]}/{k[1]}/{k[2]}.none").exists()]
        print(f"tiles needed {len(need)}, to fetch {len(todo)}", flush=True)
        t0 = time.time()
        with ThreadPoolExecutor(12) as ex:
            for i, _ in enumerate(ex.map(fetch_tile, todo)):
                if i % 500 == 0:
                    print(f"  fetched {i}/{len(todo)} ({time.time() - t0:.0f}s)", flush=True)
        for key, d in dense.items():
            cum = cumulative(d)
            runs = []
            for i, (lat, lon) in enumerate(d):
                x, y, px, py = tile_px(lat, lon)
                c = tile_class(x, y, px, py)
                if runs and runs[-1][2] == c and abs(runs[-1][1] - cum[max(0, i - 1)]) < 1e-6:
                    runs[-1][1] = cum[i]
                else:
                    runs.append([cum[max(0, i - 1)] if runs else 0.0, cum[i], c])
            # 0.5m 以上（段階 2・3）だけを残し、同じ段階どうしで 200m 以内の切れ目はつなぐ
            # （違う段階をつなぐと浅い所まで深い段階に数えてしまうので、つながない）
            merged = []
            for a, b, c in runs:
                if c < 2:
                    continue
                if merged and merged[-1][2] == c and a - merged[-1][1] <= 0.2:
                    merged[-1][1] = b
                else:
                    merged.append([a, b, c])
            segs[key]["fl"] = [[round(a, 1), round(b, 1), c] for a, b, c in merged if b - a >= 0.05]
        print("hazard done")
    else:
        old = OUT / "flood.json"
        if old.exists():
            prev = json.load(open(old))
            for key, s in segs.items():
                if key in prev:
                    arr, pos, fl = prev[key], 0, []
                    for i in range(0, len(arr), 2):
                        a = pos + arr[i]
                        b = a + (arr[i + 1] >> 1)
                        fl.append([a / 10, b / 10, (arr[i + 1] & 1) + 2])
                        pos = b
                    s["fl"] = fl

    out = {}
    for key, s in segs.items():
        simp = simplify(s["pts"], 0.03)
        o = {"p": encode(simp), "len": s["len"], "near": s["near"]}
        if s["truck"]:
            o["truck"] = 1
        if s.get("approx"):
            o["approx"] = 1
        if not s["truck"] and max_jump(s["pts"]) >= 30:
            o["rough"] = 1  # 補えずに直線のまま（全国の線路の表示からは外す）
        out[key] = o
    json.dump(out, open(OUT / "segments.json", "w"), ensure_ascii=False, separators=(",", ":"))
    # 浸水想定は別のファイル。区間ごとに 100m 単位の整数の並び [前の終わりからの間, 長さ×2＋(段階−2), ...]
    # 段階 2: 0.5〜3m、3: 3m 以上。画面の plan.js の loadBase で元に戻す
    flood = {}
    for k, s in segs.items():
        arr, pos = [], 0
        for a, b, c in s.get("fl", []):
            a10, b10 = round(a * 10), round(b * 10)
            if b10 <= a10 or a10 < pos:
                continue
            arr += [a10 - pos, (b10 - a10) * 2 + (c - 2)]
            pos = b10
        if arr:
            flood[k] = arr
    json.dump(flood, open(OUT / "flood.json", "w"), separators=(",", ":"))
    print("flood.json", (OUT / "flood.json").stat().st_size, "bytes")
    json.dump(stations, open(OUT / "stations.json", "w"), ensure_ascii=False, separators=(",", ":"))
    print("written", (OUT / "segments.json").stat().st_size, "bytes")


if __name__ == "__main__":
    main()

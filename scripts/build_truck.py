#!/usr/bin/env python3
"""貨物駅どうしのトラックの道（全国の幹線道路とフェリーの OSRM）を前もって計算する。

使い方:
    bash scripts/build_roads.sh       # 先に OSRM を localhost:5005 で立てる
    python3 scripts/build_truck.py

出力:
- web/data/truck/<駅コード>.json = { 相手の駅コード: [道路の km, 所要分（乗用車）] }
  フェリーを使う組は [km, 分, 区切り, 航路] にする。
    区切り = [運転の分, フェリーの分, 運転の分, ...]（運転とフェリーが交互。合計が「所要分」）
    航路   = [[航路の名前, km], ...]
  駅コードの小さい側のファイルにだけ入れる（画面で逆向きにも使う）
- web/data/truck/geo/<駅コード>-<相手の駅コード>.txt = 道路の形（encoded polyline、精度 1e-5）
  OSRM の全部の点（overview=full）を、道から TOL_M 以上ずれない範囲で間引いたもの。
  画面は描く組の形だけを取りに行く
- web/data/segments.json のトラック便の区間（オフレールステーションと駅のあいだ）の形と長さを、道路の経路に差し替える
"""
import json
import math
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "data" / "truck"
SEGS = ROOT / "web" / "data" / "segments.json"
OSRM = "http://127.0.0.1:5005"
GEO = OUT / "geo"
TOL_M = 30  # 形を間引くときの許し（m）。overview=simplified は長い組ほど粗く（東京タ〜福岡タで 16km に 1 点）、地図で角ばって見えた
# OSRM の案内に出る航路の名前（OSM の名前。続けて乗る別の航路の名前は出ない）→ 画面に出す港の名前
# 2026-12-04 に使われた航路の始めと終わりの位置で確かめた
FERRY_LABEL = {
    "ノスタルジック航路": "大間〜函館",
    "国道九四フェリー (三崎－佐賀関)": "三崎〜佐賀関",
    "大津島巡航(徳山-大津島)": "徳山〜竹田津",
    "中島汽船西線/東線(高浜港寄港便)": "松山〜柳井",
    "南海フェリー": "和歌山〜徳島",
    "長洲-多比良": "多比良〜長洲",
}


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, [a["lat"], a["lon"], b["lat"], b["lon"]])
    x = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(x))


def thin(pts, tol_m):
    """Douglas-Peucker で間引く。pts = [(lon, lat), ...]"""
    if len(pts) < 3:
        return pts
    kx = 111320 * math.cos(math.radians(pts[0][1]))
    ky = 110540
    P = [(x * kx, y * ky) for x, y in pts]
    keep = [False] * len(P)
    keep[0] = keep[-1] = True
    stack = [(0, len(P) - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = P[i]
        dx, dy = P[j][0] - ax, P[j][1] - ay
        L = dx * dx + dy * dy
        best, bi = -1.0, -1
        for k in range(i + 1, j):
            px, py = P[k][0] - ax, P[k][1] - ay
            t = 0 if L == 0 else max(0, min(1, (px * dx + py * dy) / L))
            d = math.hypot(px - t * dx, py - t * dy)
            if d > best:
                best, bi = d, k
        if best > tol_m:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]


def encode(pts):
    """encoded polyline（緯度・経度の順、精度 1e-5）"""
    out, pla, plo = [], 0, 0
    for lon, lat in pts:
        a, b = round(lat * 1e5), round(lon * 1e5)
        for v in (a - pla, b - plo):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        pla, plo = a, b
    return "".join(out)


def route(a, b):
    url = (f"{OSRM}/route/v1/driving/{a['lon']},{a['lat']};{b['lon']},{b['lat']}"
           "?overview=full&geometries=geojson&steps=true")
    for _ in range(3):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                d = json.load(r)
            break
        except Exception:
            d = None
    if not d or d.get("code") != "Ok":
        return None
    rt = d["routes"][0]
    # 運転とフェリーを交互に並べる
    seq, ferries, mode = [0.0], [], "driving"
    for leg in rt["legs"]:
        for s in leg["steps"]:
            m = "ferry" if s["mode"] == "ferry" else "driving"
            if m != mode:
                seq.append(0.0)
                mode = m
                if m == "ferry":
                    name = s.get("name") or ""
                    ferries.append([FERRY_LABEL.get(name, name or "フェリー"), 0.0])
            seq[-1] += s["duration"] / 60
            if m == "ferry":
                ferries[-1][1] += s["distance"] / 1000
    out = [round(rt["distance"] / 1000, 1), round(rt["duration"] / 60, 1)]
    if ferries:
        out += [[round(x, 1) for x in seq], [[n, round(k, 1)] for n, k in ferries]]
    return out, encode(thin(rt["geometry"]["coordinates"], TOL_M))


def main():
    st = json.load(open(ROOT / "web" / "data" / "stations.json"))
    st = sorted(st, key=lambda s: s["c"])
    GEO.mkdir(parents=True, exist_ok=True)
    for f in GEO.glob("*.txt"):
        f.unlink()
    pairs = [(a, b) for i, a in enumerate(st) for b in st[i + 1:]]
    print("pairs", len(pairs), flush=True)
    res, geo, fail, odd, nferry, gbytes = {}, {}, [], [], 0, 0
    with ThreadPoolExecutor(4) as ex:
        for n, ((a, b), rr) in enumerate(zip(pairs, ex.map(lambda p: route(*p), pairs)), 1):
            if n % 500 == 0:
                print("done", n, "/", len(pairs), "geo bytes", gbytes, flush=True)
            if rr is None:
                fail.append((a["n"], b["n"]))
                continue
            r, g = rr
            (GEO / f"{a['c']}-{b['c']}.txt").write_text(g)
            geo[(a["c"], b["c"])] = g
            gbytes += len(g)
            if len(r) > 2:
                nferry += 1
            elif r[0] > km(a, b) * 3 + 30:  # フェリーを使わずに大回りしている組（つながりの抜けの疑い）
                odd.append((a["n"], b["n"], r[0], round(km(a, b))))
            res.setdefault(a["c"], {})[b["c"]] = r
    total = 0
    for s in st:  # 相手の無い駅も空のファイルを置く（画面で 404 にしない）
        res.setdefault(s["c"], {})
    for c, d in res.items():
        p = OUT / f"{c}.json"
        json.dump(d, open(p, "w"), separators=(",", ":"), ensure_ascii=False)
        total += p.stat().st_size
    print("routes", sum(len(d) for d in res.values()), "with ferry", nferry, "bytes", total, "geo bytes", gbytes)
    print("failed", len(fail), fail[:10])
    print("odd detours", len(odd), odd[:10])

    # トラック便の区間を道路の形に
    segs = json.load(open(SEGS))
    n = 0
    for k, s in segs.items():
        if not s.get("truck"):
            continue
        a, b = k.split("-")
        r = res.get(a, {}).get(b)
        if not r:
            print("no road for truck segment", k)
            continue
        s["p"], s["len"], s["road"] = geo[(a, b)], r[0], 1
        n += 1
    json.dump(segs, open(SEGS, "w"), separators=(",", ":"), ensure_ascii=False)
    print("truck segments replaced", n)


if __name__ == "__main__":
    main()

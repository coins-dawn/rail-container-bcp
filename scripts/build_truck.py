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
- web/data/truck/geo/<駅コード>-<相手の駅コード>.json = { "p": 道路の形, "r": [[点の番号, 段], ...] }
  p は encoded polyline（精度 1e-5）。OSRM の全部の点（overview=full）を、道から TOL_M 以上ずれない範囲で間引いたもの。
  r は道の段の切り替わり（その点から次の切り替わりまで）。段 1〜3 = 緊急輸送道路・重要物流道路（car-ferry.lua の段）、
  0 = 指定なし、9 = フェリー。段は OSRM の区間ごとの「重み ÷ 所要時間」から読む（指定のない道ほど重みを重くしている）。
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


# 重み ÷ 所要時間 → 段（car-ferry.lua の PRIORITY_FACTOR が 1.0・1.2・1.5・2.0）
def tier_of(ratio):
    return 1 if ratio <= 1.1 else 2 if ratio <= 1.35 else 3 if ratio <= 1.75 else 0


def tiers(rt, n):
    """区間（点と点のあいだ）ごとの段。交差点の曲がる時間で割合がぶれるので、0.3km 未満の段は前の段にまとめる"""
    ann = rt["legs"][0]["annotation"]
    dist, dur, wt = ann["distance"], ann["duration"], ann["weight"]
    assert len(dist) == n - 1, (len(dist), n)
    # フェリーの区間（案内の区切りの距離で見る）
    ferry, acc = [], 0.0
    for s in rt["legs"][0]["steps"]:
        if s["mode"] == "ferry":
            ferry.append((acc, acc + s["distance"]))
        acc += s["distance"]
    out, acc, prev = [], 0.0, 1
    for d, u, w in zip(dist, dur, wt):
        mid = acc + d / 2
        acc += d
        if any(f0 <= mid <= f1 for f0, f1 in ferry):
            t = 9
        elif u > 0:
            t = tier_of(w / u)
        else:
            t = prev
        out.append(t)
        prev = t
    # 短い段をならす
    runs = []
    for t, d in zip(out, dist):
        if runs and runs[-1][0] == t:
            runs[-1][1] += d
            runs[-1][2] += 1
        else:
            runs.append([t, d, 1])
    sm = []
    for t, d, k in runs:
        if sm and (d < 300 and t != 9 and sm[-1][0] != 9):
            sm[-1][1] += d
            sm[-1][2] += k
        elif sm and sm[-1][0] == t:
            sm[-1][1] += d
            sm[-1][2] += k
        else:
            sm.append([t, d, k])
    return sm  # [[段, m, 区間の数], ...]


def route(a, b):
    url = (f"{OSRM}/route/v1/driving/{a['lon']},{a['lat']};{b['lon']},{b['lat']}"
           "?overview=full&geometries=geojson&steps=true&annotations=distance,duration,weight")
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
    # 段の切り替わりの点は残したまま、段ごとに間引く
    coords = rt["geometry"]["coordinates"]
    pts, r, i0, km_t = [], [], 0, {}
    for t, m, k in tiers(rt, len(coords)):
        part = thin(coords[i0:i0 + k + 1], TOL_M)
        r.append([max(0, len(pts) - 1) if pts else 0, t])
        pts += part if not pts else part[1:]
        km_t[t] = km_t.get(t, 0) + m / 1000
        i0 += k
    return out, {"p": encode(pts), "r": r}, km_t


def main():
    st = json.load(open(ROOT / "web" / "data" / "stations.json"))
    st = sorted(st, key=lambda s: s["c"])
    GEO.mkdir(parents=True, exist_ok=True)
    for f in list(GEO.glob("*.txt")) + list(GEO.glob("*.json")):
        f.unlink()
    pairs = [(a, b) for i, a in enumerate(st) for b in st[i + 1:]]
    print("pairs", len(pairs), flush=True)
    res, geo, fail, odd, nferry, gbytes, km_all = {}, {}, [], [], 0, 0, {}
    with ThreadPoolExecutor(4) as ex:
        for n, ((a, b), rr) in enumerate(zip(pairs, ex.map(lambda p: route(*p), pairs)), 1):
            if n % 500 == 0:
                print("done", n, "/", len(pairs), "geo bytes", gbytes, flush=True)
            if rr is None:
                fail.append((a["n"], b["n"]))
                continue
            r, g, kt = rr
            txt = json.dumps(g, separators=(",", ":"), ensure_ascii=False)
            (GEO / f"{a['c']}-{b['c']}.json").write_text(txt)
            geo[(a["c"], b["c"])] = g["p"]
            gbytes += len(txt)
            for t, v in kt.items():
                km_all[t] = km_all.get(t, 0) + v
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
    drive = sum(v for t, v in km_all.items() if t != 9)
    print("km by tier (driving):", {t: f"{v / drive * 100:.1f}%" for t, v in sorted(km_all.items()) if t != 9})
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

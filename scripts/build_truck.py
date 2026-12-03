#!/usr/bin/env python3
"""貨物駅どうしのトラックの道（全国の幹線道路の OSRM）を前もって計算する。

使い方:
    ./scripts/build_roads.sh          # 先に OSRM を localhost:5005 で立てる
    python3 scripts/build_truck.py

出力: web/data/truck/<駅コード>.json = { 相手の駅コード: [道路の km, 所要分（乗用車）, encoded polyline] }
      駅コードの小さい側のファイルにだけ入れる（画面で逆向きにも使う）
"""
import json
import math
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "data" / "truck"
OSRM = "http://127.0.0.1:5005"


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, [a["lat"], a["lon"], b["lat"], b["lon"]])
    x = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(x))


def route(a, b):
    url = f"{OSRM}/route/v1/driving/{a['lon']},{a['lat']};{b['lon']},{b['lat']}?overview=simplified&geometries=polyline"
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            d = json.load(r)
        if d.get("code") != "Ok":
            return None
        rt = d["routes"][0]
        return [round(rt["distance"] / 1000, 1), round(rt["duration"] / 60, 1), rt["geometry"]]
    except Exception:
        return None


def main():
    st = json.load(open(ROOT / "web" / "data" / "stations.json"))
    st = sorted(st, key=lambda s: s["c"])
    OUT.mkdir(parents=True, exist_ok=True)
    pairs = [(a, b) for i, a in enumerate(st) for b in st[i + 1:]]
    print("pairs", len(pairs), flush=True)
    res = {}
    with ThreadPoolExecutor(4) as ex:
        for (a, b), r in zip(pairs, ex.map(lambda p: route(*p), pairs)):
            if r is None:
                continue
            # 海を渡る組（北海道・四国・九州と本州）は道路が遠回りになる・フェリーが要るので、直線の 3 倍を超えるものは捨てる
            if r[0] > km(a, b) * 3 + 30:
                continue
            res.setdefault(a["c"], {})[b["c"]] = r
    total = 0
    for s in st:  # 相手の無い駅も空のファイルを置く（画面で 404 にしない）
        res.setdefault(s["c"], {})
    for c, d in res.items():
        p = OUT / f"{c}.json"
        json.dump(d, open(p, "w"), separators=(",", ":"))
        total += p.stat().st_size
    print("routes", sum(len(d) for d in res.values()), "bytes", total)


if __name__ == "__main__":
    main()

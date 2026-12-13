#!/usr/bin/env python3
"""地図の「緊急輸送道路」の層のデータを作る。

使い方:
    python3 scripts/build_eroads.py     # web/data/eroads.json を書く

- 入力: ../data-exploration/data/ksj/gj/N10-24_*.geojson（国土数値情報 緊急輸送道路 2024、都道府県ごと）
- 供用中の道だけ。区分（N01_002）1 = 第 1 次、2 = 第 2 次、3 = 第 3 次、9（その他）は 3 にまとめる
- 区分ごとにつながる線をつなぎ（linemerge）、形を TOL 度（60m ほど）で間引いて、Google の polyline（1e5）で詰める
- 出力: {"1": [polyline, ...], "2": [...], "3": [...]}。画面の plan.js の decodePolyline で戻す
"""
import glob
import json
from pathlib import Path

from shapely.geometry import LineString, MultiLineString
from shapely.ops import linemerge

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT.parent / "data-exploration" / "data" / "ksj" / "gj"
OUT = ROOT / "web" / "data" / "eroads.json"
TOL = 0.0006


def encode(pts):
    out, plat, plon = [], 0, 0
    for lon, lat in pts:
        la, lo = round(lat * 1e5), round(lon * 1e5)
        for d in (la - plat, lo - plon):
            v = ~(d << 1) if d < 0 else d << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = la, lo
    return "".join(out)


def main():
    lines = {1: [], 2: [], 3: []}
    for f in sorted(glob.glob(str(SRC / "N10-24_*.geojson"))):
        for ft in json.load(open(f))["features"]:
            p, g = ft["properties"], ft["geometry"]
            if p.get("N01_009") != "供用中" or not g:
                continue
            k = p["N01_002"] if p["N01_002"] in (1, 2) else 3
            parts = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
            lines[k] += [LineString(c) for c in parts if len(c) >= 2]
    out, nv = {}, 0
    for k, ls in lines.items():
        m = linemerge(MultiLineString(ls))
        geoms = list(m.geoms) if hasattr(m, "geoms") else [m]
        enc = []
        for g in geoms:
            s = g.simplify(TOL, preserve_topology=False)
            if s.length < TOL:
                continue
            enc.append(encode(s.coords))
            nv += len(s.coords)
        out[str(k)] = enc
        print(f"第{k}次: 線 {len(ls)} → {len(enc)}")
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    print(f"点 {nv}、{OUT.stat().st_size / 1e6:.2f} MB → {OUT}")


if __name__ == "__main__":
    main()

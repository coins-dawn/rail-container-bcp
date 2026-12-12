# アメダスの 1 時間降水量（fetch_rain.py の出力）から、地図に重ねる雨のマス目を作る
#
#   python3 scripts/build_rain.py <rain_<名前>.json> <名前>
#   → web/data/rain/<名前>/meta.json と day0.png〜（1 日 24 時間ぶんを 6×4 に並べた灰色の画像）
#
# - マス目は経度 0.05 度ごと、緯度はウェブメルカトルで同じ間隔（地図に重ねたときにずれないように）
# - 値は近くの観測所（20km 以内）の距離の 2 乗に反比例する重みの平均。20km 以内に観測所が無いマスは 0
# - 画素の値 = 降水量(mm) × 2（アメダスは 0.5mm 単位）。上限 255（127.5mm）
import sys, json, math, pathlib
import numpy as np
from PIL import Image

LON0, LON1, LAT0, LAT1, STEP = 128.5, 146.0, 30.5, 45.7, 0.05
R_KM, COLS, ROWS = 20.0, 6, 4

def merc(lat): return math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
def imerc(y): return math.degrees(2 * math.atan(math.exp(y)) - math.pi / 2)

def main(src, name):
    d = json.load(open(src, encoding="utf-8"))
    W = round((LON1 - LON0) / STEP)
    y0, y1 = merc(LAT1), merc(LAT0)
    dy = math.radians(STEP)  # 経度 0.05 度ぶんのメルカトルの高さ
    H = round((y0 - y1) / dy)
    lons = LON0 + (np.arange(W) + 0.5) * STEP
    lats = np.array([imerc(y0 - (j + 0.5) * dy) for j in range(H)])
    st = d["stations"]
    slat = np.array([s["lat"] for s in st]); slon = np.array([s["lon"] for s in st])
    V = np.array([[np.nan if x is None else x for x in s["v"]] for s in st])  # 観測所 × 時間
    hours = V.shape[1]
    # マスごとに、20km 以内の観測所と重み
    LON, LAT = np.meshgrid(lons, lats)
    near = []
    for k in range(len(st)):
        dx = (LON - slon[k]) * 111.32 * np.cos(np.radians(slat[k]))
        dyk = (LAT - slat[k]) * 110.57
        dist = np.sqrt(dx * dx + dyk * dyk)
        m = dist < R_KM
        if m.any():
            js, is_ = np.nonzero(m)
            near.append((k, js, is_, 1.0 / np.maximum(dist[m], 1.0) ** 2))
    out = pathlib.Path("web/data/rain") / name
    out.mkdir(parents=True, exist_ok=True)
    days = hours // 24
    for day in range(days):
        sheet = np.zeros((H * ROWS, W * COLS), dtype=np.uint8)
        for hh in range(24):
            h = day * 24 + hh
            num = np.zeros((H, W)); den = np.zeros((H, W))
            for k, js, is_, w in near:
                v = V[k, h]
                if np.isnan(v): continue
                np.add.at(num, (js, is_), w * v); np.add.at(den, (js, is_), w)
            g = np.where(den > 0, num / np.where(den > 0, den, 1), 0)
            px = np.clip(np.round(g * 2), 0, 255).astype(np.uint8)
            r, c = divmod(hh, COLS)
            sheet[r * H:(r + 1) * H, c * W:(c + 1) * W] = px
        Image.fromarray(sheet, "L").save(out / f"day{day}.png", optimize=True)
    meta = {"name": name, "start": d["start"], "hours": hours, "w": W, "h": H, "cols": COLS, "rows": ROWS,
            "lon0": LON0, "lon1": LON0 + W * STEP, "lat0": imerc(y0 - H * dy), "lat1": LAT1, "scale": 2,
            "stations": len(st)}
    json.dump(meta, open(out / "meta.json", "w"), ensure_ascii=False)
    print(name, "grid", W, "x", H, "hours", hours, "stations", len(st))

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
